"""定时任务 HTTP API。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from cache.db import init_db
from scheduler import jobs as jobs_mod
from scheduler import runner as runner_mod
from scheduler.em_board_sync import get_progress as em_progress
from scheduler.em_board_sync import start_em_board_sync
from scheduler.em_board_sync import start_em_catalog_sync
from scheduler.em_board_sync import start_em_stocks_sync
from scheduler.finance_calendar_sync import get_progress as cal_progress
from scheduler.ths_concept_sync import dismiss_new_concept_notice
from scheduler.ths_concept_sync import get_progress as ths_progress
from scheduler.ths_concept_sync import load_new_concept_notice
from scheduler.ths_concept_sync import start_ths_concept_sync
from scheduler.xgb_concept_sync import get_progress as xgb_progress
from scheduler.xgb_concept_sync import start_xgb_concept_sync

try:
    from cninfo.sync import get_progress as cninfo_progress
except Exception:  # noqa: BLE001

    def cninfo_progress() -> dict:  # type: ignore[misc]
        return {"active": False, "message": ""}


try:
    from cninfo.impact_sync import get_progress as cninfo_impact_progress
except Exception:  # noqa: BLE001

    def cninfo_impact_progress() -> dict:  # type: ignore[misc]
        return {"active": False, "message": ""}

router = APIRouter(prefix="/api/scheduler", tags=["scheduler"])


class JobUpdateBody(BaseModel):
    enabled: bool | None = None
    interval_minutes: int | None = Field(default=None, ge=5, le=10080)


@router.get("/status")
def scheduler_status() -> JSONResponse:
    init_db()
    jobs_mod.ensure_default_jobs()
    return JSONResponse({"ok": True, **runner_mod.runtime_status()})


@router.get("/jobs")
def scheduler_jobs() -> JSONResponse:
    init_db()
    # 列表前按进程内真实 running 纠正库里残留状态，避免 UI 假「同步中/停止」
    alive = runner_mod.runtime_status().get("running_job_id")
    jobs_mod.reconcile_orphaned_running(except_job_id=alive)
    return JSONResponse({"ok": True, "jobs": jobs_mod.list_jobs()})


@router.get("/jobs/{job_id}")
def scheduler_job(job_id: str) -> JSONResponse:
    init_db()
    job = jobs_mod.get_job(job_id)
    if not job:
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    return JSONResponse({"ok": True, "job": job})


@router.patch("/jobs/{job_id}")
def scheduler_job_update(job_id: str, body: JobUpdateBody) -> JSONResponse:
    init_db()
    job = jobs_mod.update_job(
        job_id,
        enabled=body.enabled,
        interval_minutes=body.interval_minutes,
    )
    if not job:
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    return JSONResponse({"ok": True, "job": job})


@router.post("/jobs/{job_id}/run")
def scheduler_job_run(
    job_id: str,
    mode: str | None = Query(
        None, description="实控人任务：full 全量 / fill 只补还没有实际控制人的"
    ),
) -> JSONResponse:
    init_db()
    if not jobs_mod.get_job(job_id):
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    if mode is not None and mode not in ("full", "fill"):
        return JSONResponse(
            {"ok": False, "error": "mode 仅支持 full 或 fill"},
            status_code=400,
        )
    result = runner_mod.run_job_async(job_id, mode=mode)
    status = 200 if result.get("ok") else 409
    return JSONResponse(result, status_code=status)


@router.get("/runs")
def scheduler_runs(
    job_id: str | None = Query(None),
    limit: int = Query(20, ge=1, le=100),
) -> JSONResponse:
    init_db()
    return JSONResponse(
        {"ok": True, "runs": jobs_mod.list_recent_runs(job_id=job_id, limit=limit)}
    )


@router.get("/ths-concept/progress")
def ths_concept_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **ths_progress()})


@router.post("/ths-concept/sync")
def ths_concept_sync_start(
    catalog_only: int = Query(1, description="1=仅概念目录；0=目录+个股全量"),
) -> JSONResponse:
    """手动触发同花顺概念同步（默认仅目录，适合板块页按钮）。"""
    init_db()
    result = start_ths_concept_sync(catalog_only=bool(catalog_only))
    return JSONResponse(result)


@router.get("/ths-concept/new")
def ths_concept_new() -> JSONResponse:
    notice = load_new_concept_notice()
    if not notice:
        return JSONResponse({"ok": True, "count": 0, "items": []})
    return JSONResponse(
        {
            "ok": True,
            "count": int(notice.get("count") or 0),
            "items": notice.get("items") or [],
            "at": notice.get("at"),
        }
    )


@router.post("/ths-concept/new/dismiss")
def ths_concept_new_dismiss() -> JSONResponse:
    return JSONResponse(dismiss_new_concept_notice())


@router.get("/em-board/progress")
def em_board_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **em_progress()})


@router.get("/xgb-concept/progress")
def xgb_concept_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **xgb_progress()})


@router.post("/xgb-concept/sync")
def xgb_concept_sync_start(
    with_members: int = Query(1, description="1=目录+成份；0=仅目录"),
) -> JSONResponse:
    """手动触发选股宝概念同步（默认目录+成份）。"""
    init_db()
    result = start_xgb_concept_sync(with_members=bool(with_members))
    return JSONResponse(result)


@router.post("/em-board/sync/catalog")
def em_board_sync_catalog() -> JSONResponse:
    """仅同步东财概念资金流目录 + 行业目录（快）。"""
    init_db()
    return JSONResponse(start_em_catalog_sync())


@router.post("/em-board/sync/stocks")
def em_board_sync_stocks() -> JSONResponse:
    """仅同步全库个股东财所属板块 F10（慢；不拉目录）。"""
    init_db()
    return JSONResponse(start_em_stocks_sync())


@router.post("/em-board/sync")
def em_board_sync_start(
    catalog_only: int = Query(0, description="1=仅目录；兼容旧参数"),
    stocks_only: int = Query(0, description="1=仅个股；兼容旧参数"),
) -> JSONResponse:
    """兼容旧入口。推荐改用 /em-board/sync/catalog 与 /em-board/sync/stocks。"""
    init_db()
    result = start_em_board_sync(
        catalog_only=bool(catalog_only),
        stocks_only=bool(stocks_only),
    )
    return JSONResponse(result)


@router.get("/finance-calendar/progress")
def finance_calendar_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **cal_progress()})


@router.get("/cninfo-announcement/progress")
def cninfo_announcement_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **cninfo_progress()})


@router.get("/cninfo-announcement-impact/progress")
def cninfo_announcement_impact_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **cninfo_impact_progress()})


@router.get("/irm-qa/progress")
def irm_qa_sync_progress() -> JSONResponse:
    try:
        from irm_qa.sync import get_progress as irm_progress
    except Exception:  # noqa: BLE001
        return JSONResponse({"ok": True, "active": False, "message": ""})
    return JSONResponse({"ok": True, **irm_progress()})


@router.post("/irm-qa/stop")
def irm_qa_sync_stop() -> JSONResponse:
    try:
        from irm_qa.sync import cancel_irm_qa_sync
    except Exception as exc:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse(cancel_irm_qa_sync())


@router.get("/irm-cninfo-sz/progress")
def irm_cninfo_sz_progress() -> JSONResponse:
    try:
        from irm_qa.cninfo_sync import get_progress as cninfo_progress
    except Exception:  # noqa: BLE001
        return JSONResponse({"ok": True, "active": False, "message": ""})
    return JSONResponse({"ok": True, **cninfo_progress()})


@router.post("/irm-cninfo-sz/stop")
def irm_cninfo_sz_stop() -> JSONResponse:
    try:
        from irm_qa.cninfo_sync import cancel_cninfo_track
    except Exception as exc:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse(cancel_cninfo_track())


@router.get("/irm-sseinfo-sh/progress")
def irm_sseinfo_sh_progress() -> JSONResponse:
    try:
        from irm_qa.sseinfo_sync import get_progress as sseinfo_progress
    except Exception:  # noqa: BLE001
        return JSONResponse({"ok": True, "active": False, "message": ""})
    return JSONResponse({"ok": True, **sseinfo_progress()})


@router.post("/irm-sseinfo-sh/stop")
def irm_sseinfo_sh_stop() -> JSONResponse:
    try:
        from irm_qa.sseinfo_sync import cancel_sseinfo_track
    except Exception as exc:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse(cancel_sseinfo_track())


@router.get("/listed-company-controllers/progress")
def listed_company_controllers_progress() -> JSONResponse:
    try:
        from scheduler.listed_company_controllers_sync import get_progress
    except Exception:  # noqa: BLE001
        return JSONResponse({"ok": True, "active": False, "message": ""})
    return JSONResponse({"ok": True, **get_progress()})


@router.get("/ytd-secondary/progress")
def ytd_secondary_progress() -> JSONResponse:
    try:
        from scheduler.ytd_secondary_recalc import get_progress
    except Exception:  # noqa: BLE001
        return JSONResponse({"ok": True, "active": False, "message": ""})
    return JSONResponse({"ok": True, **get_progress()})


@router.post("/listed-company-controllers/stop")
def listed_company_controllers_stop() -> JSONResponse:
    try:
        from scheduler.listed_company_controllers_sync import (
            cancel_listed_company_controllers_sync,
        )
    except Exception as exc:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    return JSONResponse(cancel_listed_company_controllers_sync())
