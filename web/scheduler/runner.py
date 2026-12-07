"""定时任务调度循环。"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

from scheduler import jobs as jobs_mod
from scheduler.em_board_sync import get_progress as em_progress
from scheduler.em_board_sync import run_em_board_sync
from scheduler.finance_calendar_sync import get_progress as cal_progress
from scheduler.finance_calendar_sync import run_finance_calendar_sync
from scheduler.ths_concept_sync import get_progress as ths_progress
from scheduler.ths_concept_sync import run_ths_concept_sync
from scheduler.xgb_concept_sync import get_progress as xgb_progress
from scheduler.xgb_concept_sync import run_xgb_concept_sync

_log = logging.getLogger("scheduler.runner")

_stop = threading.Event()
_thread: threading.Thread | None = None
_run_lock = threading.Lock()
_running_job_id: str | None = None


def _register_handlers() -> None:
    def ths_handler() -> dict[str, Any]:
        # 每日 11:00 / 手动：仅目录（字母表+gnSection）；个股全量对齐另走手动全量
        return run_ths_concept_sync(delay=0.2, workers=6, catalog_only=True)

    def em_handler() -> dict[str, Any]:
        # 定时任务只刷目录（概念资金流 clist）；个股 F10 对齐走手动「同步东财概念个股」
        return run_em_board_sync(delay=0.05, workers=6, catalog_only=True)

    def xgb_handler() -> dict[str, Any]:
        # 每天 23:00 / 手动：选股宝全概念 + 成份
        return run_xgb_concept_sync(with_members=True)

    def cal_handler() -> dict[str, Any]:
        return run_finance_calendar_sync(page_delay=0.12)

    def cninfo_ann_handler() -> dict[str, Any]:
        from cninfo.sync import run_cninfo_announcement_sync

        # 深夜全量：覆盖全 A，提高请求预算（不再每轮只啃几百只）
        return run_cninfo_announcement_sync(
            mode="auto",
            page_delay=0.06,
            max_stocks=12000,
            max_requests=80000,
            backfill_years=2,
            incremental_days=14,
        )

    def cninfo_impact_handler() -> dict[str, Any]:
        from cninfo.impact_sync import run_cninfo_announcement_impact

        # 深夜全量：扫更长窗口的全部待评估公告（标题全量；PDF/LLM 高上限）
        return run_cninfo_announcement_impact(
            days=14,
            limit=50000,
            max_pdf=3000,
            max_llm=2000,
        )

    def irm_qa_handler() -> dict[str, Any]:
        from irm_qa.sync import run_irm_qa_sync

        # auto：未回填完续跑历史；完成后近几日增量
        return run_irm_qa_sync(mode="auto")

    def irm_cninfo_sz_handler() -> dict[str, Any]:
        from irm_qa.cninfo_sync import run_cninfo_sz_today

        return run_cninfo_sz_today()

    def irm_sseinfo_sh_handler() -> dict[str, Any]:
        from irm_qa.sseinfo_sync import run_sseinfo_sh_today

        return run_sseinfo_sh_today()

    def zt_eod_handler() -> dict[str, Any]:
        from zt_history.capture import capture_eod

        return capture_eod(force=False)

    def cn_daily_eod_handler() -> dict[str, Any]:
        from scheduler.cn_daily_eod_patch import run_cn_daily_eod_patch

        return run_cn_daily_eod_patch(force_snapshot=True, skip_non_trade_day=True)

    def cn_ytd_secondary_handler() -> dict[str, Any]:
        from cache.models import correct_change_percent_ytd_secondary

        return correct_change_percent_ytd_secondary("cn")

    def _portal_eod(lane: str):
        def _handler() -> dict[str, Any]:
            from scheduler.portal_kline_eod import run_portal_kline_eod

            return run_portal_kline_eod(lane, force=True, skip_non_trade_day=True)

        return _handler

    jobs_mod.register_handler("ths_concept_sync", ths_handler)
    jobs_mod.register_handler("em_board_sync", em_handler)
    jobs_mod.register_handler("xgb_concept_sync", xgb_handler)
    jobs_mod.register_handler("finance_calendar_sync", cal_handler)
    jobs_mod.register_handler("cninfo_announcement_sync", cninfo_ann_handler)
    jobs_mod.register_handler("cninfo_announcement_impact", cninfo_impact_handler)
    jobs_mod.register_handler("irm_qa_sync", irm_qa_handler)
    jobs_mod.register_handler("irm_cninfo_sz_track", irm_cninfo_sz_handler)
    jobs_mod.register_handler("irm_sseinfo_sh_track", irm_sseinfo_sh_handler)
    jobs_mod.register_handler("zt_pool_eod_snapshot", zt_eod_handler)
    jobs_mod.register_handler("cn_daily_eod_patch", cn_daily_eod_handler)
    jobs_mod.register_handler("cn_ytd_secondary_recalc", cn_ytd_secondary_handler)
    for _lane in ("cn", "asia", "eu", "us", "crypto"):
        jobs_mod.register_handler(f"portal_kline_eod_{_lane}", _portal_eod(_lane))

    def listed_company_controllers_handler() -> dict[str, Any]:
        from scheduler.listed_company_controllers_sync import (
            run_listed_company_controllers_sync,
            take_manual_mode,
        )

        # 定时：增量。手动全量 / 补充由 run_job_async 预先写入 mode。
        mode = take_manual_mode()
        return run_listed_company_controllers_sync(mode=mode or "incremental")

    jobs_mod.register_handler(
        "listed_company_controllers_sync", listed_company_controllers_handler
    )


def _tick() -> None:
    global _running_job_id
    if not _run_lock.acquire(blocking=False):
        return
    try:
        due = jobs_mod.due_jobs()
        if not due:
            return
        job = due[0]
        job_id = str(job["id"])
        _running_job_id = job_id
        _log.info("scheduler run job %s", job_id)
        jobs_mod.run_job(job_id, trigger="schedule")
    finally:
        _running_job_id = None
        _run_lock.release()


def _loop() -> None:
    jobs_mod.ensure_default_jobs()
    _register_handlers()
    while not _stop.is_set():
        try:
            _tick()
        except Exception:  # noqa: BLE001
            _log.exception("scheduler tick failed")
        _stop.wait(20.0)


def start_scheduler() -> None:
    global _thread
    if _thread and _thread.is_alive():
        return
    _stop.clear()
    try:
        # 重启后内存中无任务在跑，清理上次残留 running
        n = jobs_mod.reconcile_orphaned_running(except_job_id=None)
        if n:
            _log.info("reconciled %s orphaned running job/run rows", n)
    except Exception:  # noqa: BLE001
        _log.exception("reconcile orphaned running failed")
    _thread = threading.Thread(target=_loop, name="job-scheduler", daemon=True)
    _thread.start()
    _log.info("job scheduler started")


def stop_scheduler() -> None:
    _stop.set()


def run_job_async(job_id: str, *, mode: str | None = None) -> dict[str, Any]:
    """手动触发：后台线程执行。mode 仅实控人任务：full 全量 / fill 补充。"""
    _register_handlers()
    if mode is not None and mode not in ("full", "fill"):
        return {"ok": False, "error": "mode 仅支持 full 或 fill"}
    if not _run_lock.acquire(blocking=False):
        return {
            "ok": False,
            "error": f"busy:{_running_job_id or 'unknown'}",
            "running": _running_job_id,
        }

    apply_mode: str | None = None
    if mode:
        job = jobs_mod.get_job(job_id)
        if job and str(job.get("job_type") or "") == "listed_company_controllers_sync":
            apply_mode = mode

    def _run() -> None:
        global _running_job_id
        try:
            _running_job_id = job_id
            if apply_mode:
                from scheduler.listed_company_controllers_sync import queue_manual_mode

                queue_manual_mode(apply_mode)
            jobs_mod.run_job(job_id, trigger="manual")
        finally:
            if apply_mode:
                from scheduler.listed_company_controllers_sync import queue_manual_mode

                queue_manual_mode(None)
            _running_job_id = None
            _run_lock.release()

    threading.Thread(target=_run, name=f"job-{job_id}", daemon=True).start()
    return {"ok": True, "started": True, "job_id": job_id}


def runtime_status() -> dict[str, Any]:
    return {
        "scheduler_alive": bool(_thread and _thread.is_alive()),
        "running_job_id": _running_job_id,
        "ths_concept_sync": ths_progress(),
        "em_board_sync": em_progress(),
        "xgb_concept_sync": xgb_progress(),
        "finance_calendar_sync": cal_progress(),
    }
