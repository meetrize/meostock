"""定时任务定义与持久化。"""

from __future__ import annotations

import json
import logging
import time
from typing import Any, Callable

from cache.db import _lock, get_conn, init_db

_log = logging.getLogger("scheduler.jobs")

JobHandler = Callable[[], dict[str, Any]]

# 内置任务注册表
_HANDLERS: dict[str, JobHandler] = {}

DEFAULT_JOBS: list[dict[str, Any]] = [
    {
        "id": "ths_concept_sync",
        "name": "同花顺概念目录同步",
        "job_type": "ths_concept_sync",
        "enabled": 1,
        "interval_minutes": 1440,
        # 每天 11:00 抓取概念目录（字母表 + gnSection）
        "align_next_11am": True,
    },
    {
        "id": "em_board_sync",
        "name": "东财概念目录同步",
        "job_type": "em_board_sync",
        "enabled": 0,
        "interval_minutes": 360,
    },
    {
        "id": "xgb_concept_sync",
        "name": "选股宝概念目录同步",
        "job_type": "xgb_concept_sync",
        # 默认可关；另受 xuangubao.gate 全局开关约束
        "enabled": 0,
        "interval_minutes": 1440,
        # 每天晚上 23:00 全量同步概念 + 成份
        "align_next_11pm": True,
    },
    {
        "id": "finance_calendar_sync",
        "name": "东财财经日历同步",
        "job_type": "finance_calendar_sync",
        "enabled": 1,
        "interval_minutes": 1440,
        "align_next_2am": True,
    },
    {
        "id": "cninfo_announcement_sync",
        "name": "巨潮A股公告同步",
        "job_type": "cninfo_announcement_sync",
        "enabled": 1,
        "interval_minutes": 1440,
        # 深夜 02:00 全市场同步（非白天小批量）
        "align_next_2am": True,
    },
    {
        "id": "cninfo_announcement_impact",
        "name": "巨潮公告影响力评估",
        "job_type": "cninfo_announcement_impact",
        "enabled": 1,
        "interval_minutes": 1440,
        # 深夜 03:00（同步之后）全量待评估
        "align_next_3am": True,
    },
    {
        "id": "irm_qa_sync",
        "name": "沪深互动问答同步",
        "job_type": "irm_qa_sync",
        "enabled": 1,
        "interval_minutes": 1440,
        # 02:30 续跑历史回填 / 回填完成后做近几日增量
        "align_next_230am": True,
    },
    {
        "id": "irm_cninfo_sz_track",
        "name": "深证互动易当日跟踪",
        "job_type": "irm_cninfo_sz_track",
        "enabled": 1,
        # 源头平台增量：每 2 小时扫当日新问答
        "interval_minutes": 120,
    },
    {
        "id": "irm_sseinfo_sh_track",
        "name": "上证e互动当日跟踪",
        "job_type": "irm_sseinfo_sh_track",
        "enabled": 1,
        # 源头平台增量：每 2 小时扫 feeds 当日新问答
        "interval_minutes": 120,
    },
    {
        "id": "zt_pool_eod_snapshot",
        "name": "涨停驱动盘后快照（财联社）",
        "job_type": "zt_pool_eod_snapshot",
        "enabled": 1,
        "interval_minutes": 30,
        "align_zt_eod": True,
    },
    {
        "id": "cn_daily_eod_patch",
        "name": "A股收盘日K补全",
        "job_type": "cn_daily_eod_patch",
        "enabled": 1,
        "interval_minutes": 30,
        "align_cn_kline_eod": True,
    },
    {
        # 依赖日 K 首根；新股入库/日K补全后可点「立即运行」重算。
        # 快照全量替换与收盘日K任务末尾也会自动跑，本任务主要作手动兜底。
        "id": "cn_ytd_secondary_recalc",
        "name": "年初至今二级口径重算",
        "job_type": "cn_ytd_secondary_recalc",
        "enabled": 0,
        "interval_minutes": 1440,
    },
    # Dashboard portal 曲线：按市场盘后分 lane 补全日 K
    {
        "id": "portal_kline_eod_cn",
        "name": "Portal日K·A股/期货",
        "job_type": "portal_kline_eod_cn",
        "enabled": 1,
        "interval_minutes": 30,
        "align_portal_kline_eod": "cn",
    },
    {
        "id": "portal_kline_eod_asia",
        "name": "Portal日K·亚太",
        "job_type": "portal_kline_eod_asia",
        "enabled": 1,
        "interval_minutes": 30,
        "align_portal_kline_eod": "asia",
    },
    {
        "id": "portal_kline_eod_eu",
        "name": "Portal日K·欧洲",
        "job_type": "portal_kline_eod_eu",
        "enabled": 1,
        "interval_minutes": 30,
        "align_portal_kline_eod": "eu",
    },
    {
        "id": "portal_kline_eod_us",
        "name": "Portal日K·美股宏观",
        "job_type": "portal_kline_eod_us",
        "enabled": 1,
        "interval_minutes": 30,
        "align_portal_kline_eod": "us",
    },
    {
        "id": "portal_kline_eod_crypto",
        "name": "Portal日K·加密",
        "job_type": "portal_kline_eod_crypto",
        "enabled": 1,
        "interval_minutes": 60,
        "align_portal_kline_eod": "crypto",
    },
    {
        "id": "listed_company_controllers_sync",
        "name": "A股实际控制人同步",
        "job_type": "listed_company_controllers_sync",
        "enabled": 1,
        "interval_minutes": 1440,
        # 每天 22:00 增量扫理杏仁实控人（20 小时内已成功的跳过）
        "align_next_10pm": True,
    },
]


def register_handler(job_type: str, handler: JobHandler) -> None:
    _HANDLERS[job_type] = handler


def _default_job_meta(job_id: str) -> dict[str, Any]:
    for job in DEFAULT_JOBS:
        if job.get("id") == job_id:
            return job
    return {}


def _default_next_run(job: dict[str, Any], now: float) -> float:
    if job.get("align_next_2am"):
        try:
            from scheduler.finance_calendar_sync import next_2am_ts

            return next_2am_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_next_3am"):
        try:
            from scheduler.finance_calendar_sync import next_3am_ts

            return next_3am_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_next_230am"):
        try:
            from scheduler.finance_calendar_sync import next_230am_ts

            return next_230am_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_next_11am"):
        try:
            from scheduler.finance_calendar_sync import next_local_hour_ts

            return next_local_hour_ts(11, now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_next_10pm"):
        try:
            from scheduler.finance_calendar_sync import next_local_hour_ts

            return next_local_hour_ts(22, now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_next_11pm"):
        try:
            from scheduler.finance_calendar_sync import next_local_hour_ts

            return next_local_hour_ts(23, now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_zt_eod") or job.get("id") == "zt_pool_eod_snapshot":
        try:
            from zt_history.schedule import next_slot_ts

            return next_slot_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if job.get("align_cn_kline_eod") or job.get("id") == "cn_daily_eod_patch":
        try:
            from scheduler.cn_daily_eod_patch import next_cn_kline_eod_ts

            return next_cn_kline_eod_ts(now)
        except Exception:  # noqa: BLE001
            pass
    lane = job.get("align_portal_kline_eod")
    if lane or str(job.get("id") or "").startswith("portal_kline_eod_"):
        try:
            from scheduler.portal_kline_eod import next_portal_kline_eod_ts

            lane_id = str(lane or str(job.get("id")).removeprefix("portal_kline_eod_"))
            return next_portal_kline_eod_ts(lane_id, now)
        except Exception:  # noqa: BLE001
            pass
    return now + int(job.get("interval_minutes") or 360) * 60


def ensure_default_jobs() -> None:
    init_db()
    now = time.time()
    conn = get_conn()
    with _lock:
        for job in DEFAULT_JOBS:
            row = conn.execute(
                "SELECT id, interval_minutes, next_run_at FROM scheduled_job WHERE id = ?",
                (job["id"],),
            ).fetchone()
            if row:
                # 选股宝概念同步：全局闸门关闭时强制停用定时任务
                if job.get("id") == "xgb_concept_sync":
                    try:
                        from xuangubao.gate import is_enabled as _xgb_on

                        if not _xgb_on():
                            conn.execute(
                                """
                                UPDATE scheduled_job
                                SET enabled = 0, updated_at = ?
                                WHERE id = ? AND enabled != 0
                                """,
                                (now, job["id"]),
                            )
                    except Exception:  # noqa: BLE001
                        pass
                # 涨停盘后快照：同步展示名（数据源已切到财联社）
                if job.get("id") == "zt_pool_eod_snapshot" and job.get("name"):
                    conn.execute(
                        """
                        UPDATE scheduled_job
                        SET name = ?, updated_at = ?
                        WHERE id = ? AND IFNULL(name, '') != ?
                        """,
                        (job["name"], now, job["id"], job["name"]),
                    )
                # 深夜对齐任务：把已有行的周期/下次运行纠正到 02:00 / 02:30 / 03:00
                if (
                    job.get("align_next_2am")
                    or job.get("align_next_3am")
                    or job.get("align_next_230am")
                    or job.get("align_next_11am")
                    or job.get("align_next_10pm")
                    or job.get("align_next_11pm")
                ):
                    want_interval = int(job.get("interval_minutes") or 1440)
                    want_next = _default_next_run(job, now)
                    cur_interval = int(row["interval_minutes"] or 0)
                    cur_next = row["next_run_at"]
                    need_fix = cur_interval != want_interval
                    if cur_next is None:
                        need_fix = True
                    else:
                        local = time.localtime(float(cur_next))
                        if job.get("align_next_230am"):
                            want_hour, want_min = 2, 30
                        elif job.get("align_next_3am"):
                            want_hour, want_min = 3, 0
                        elif job.get("align_next_11am"):
                            want_hour, want_min = 11, 0
                        elif job.get("align_next_10pm"):
                            want_hour, want_min = 22, 0
                        elif job.get("align_next_11pm"):
                            want_hour, want_min = 23, 0
                        else:
                            want_hour, want_min = 2, 0
                        if local.tm_hour != want_hour or local.tm_min != want_min:
                            need_fix = True
                    # 同花顺概念：确保开启 + 改名
                    if job.get("align_next_11am"):
                        conn.execute(
                            """
                            UPDATE scheduled_job
                            SET name = ?, enabled = 1, interval_minutes = ?,
                                next_run_at = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                job.get("name") or row["id"],
                                want_interval,
                                want_next if need_fix else (cur_next or want_next),
                                now,
                                job["id"],
                            ),
                        )
                    elif need_fix:
                        conn.execute(
                            """
                            UPDATE scheduled_job
                            SET interval_minutes = ?, next_run_at = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (want_interval, want_next, now, job["id"]),
                        )
                continue
            conn.execute(
                """
                INSERT INTO scheduled_job(
                  id, name, job_type, enabled, interval_minutes,
                  last_run_at, next_run_at, last_status, last_error,
                  last_result_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, NULL, ?, 'idle', NULL, NULL, ?)
                """,
                (
                    job["id"],
                    job["name"],
                    job["job_type"],
                    int(job.get("enabled") or 0),
                    int(job.get("interval_minutes") or 360),
                    _default_next_run(job, now),
                    now,
                ),
            )
        conn.commit()


def reconcile_orphaned_running(*, except_job_id: str | None = None) -> int:
    """清理残留 running（进程重启 / 任务已结束后库状态未回写）。

    except_job_id：当前进程内真正在跑的任务，予以保留。
    """
    ensure_default_jobs()
    now = time.time()
    alive = str(except_job_id or "").strip() or None
    cleared = 0
    conn = get_conn()
    with _lock:
        if alive:
            cur = conn.execute(
                """
                UPDATE scheduled_job_run
                SET status = 'cancelled', finished_at = ?, message = ?
                WHERE status = 'running' AND job_id != ?
                """,
                (now, "进程中断后清理残留 running", alive),
            )
        else:
            cur = conn.execute(
                """
                UPDATE scheduled_job_run
                SET status = 'cancelled', finished_at = ?, message = ?
                WHERE status = 'running'
                """,
                (now, "进程中断后清理残留 running"),
            )
        cleared += int(cur.rowcount or 0)

        if alive:
            cur = conn.execute(
                """
                UPDATE scheduled_job
                SET last_status = 'interrupted', updated_at = ?
                WHERE last_status = 'running' AND id != ?
                """,
                (now, alive),
            )
        else:
            cur = conn.execute(
                """
                UPDATE scheduled_job
                SET last_status = 'interrupted', updated_at = ?
                WHERE last_status = 'running'
                """,
                (now,),
            )
        cleared += int(cur.rowcount or 0)
        conn.commit()
    return cleared


def list_jobs() -> list[dict[str, Any]]:
    ensure_default_jobs()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT id, name, job_type, enabled, interval_minutes,
                   last_run_at, next_run_at, last_status, last_error,
                   last_result_json, updated_at
            FROM scheduled_job
            ORDER BY name
            """
        ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["enabled"] = bool(item.get("enabled"))
        raw = item.pop("last_result_json", None)
        try:
            item["last_result"] = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            item["last_result"] = None
        out.append(item)
    return out


def get_job(job_id: str) -> dict[str, Any] | None:
    for j in list_jobs():
        if j["id"] == job_id:
            return j
    return None


def update_job(
    job_id: str,
    *,
    enabled: bool | None = None,
    interval_minutes: int | None = None,
) -> dict[str, Any] | None:
    ensure_default_jobs()
    conn = get_conn()
    now = time.time()
    with _lock:
        row = conn.execute(
            "SELECT * FROM scheduled_job WHERE id = ?", (job_id,)
        ).fetchone()
        if not row:
            return None
        en = int(row["enabled"] if enabled is None else (1 if enabled else 0))
        interval = int(
            row["interval_minutes"]
            if interval_minutes is None
            else max(5, int(interval_minutes))
        )
        next_run = row["next_run_at"]
        if enabled is True:
            next_run = now + interval * 60
        if interval_minutes is not None and row["last_run_at"]:
            next_run = float(row["last_run_at"]) + interval * 60
        elif interval_minutes is not None:
            next_run = now + interval * 60
        conn.execute(
            """
            UPDATE scheduled_job
            SET enabled = ?, interval_minutes = ?, next_run_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (en, interval, next_run, now, job_id),
        )
        conn.commit()
    return get_job(job_id)


def _write_run_start(job_id: str) -> int:
    conn = get_conn()
    now = time.time()
    with _lock:
        cur = conn.execute(
            """
            INSERT INTO scheduled_job_run(job_id, started_at, status, message)
            VALUES (?, ?, 'running', ?)
            """,
            (job_id, now, "运行中"),
        )
        conn.execute(
            """
            UPDATE scheduled_job
            SET last_status = 'running', last_error = NULL, updated_at = ?
            WHERE id = ?
            """,
            (now, job_id),
        )
        conn.commit()
        return int(cur.lastrowid)


def _next_run_after_finish(job_id: str, now: float, interval_minutes: int) -> float:
    meta = _default_job_meta(job_id)
    if meta.get("align_next_2am") or job_id == "finance_calendar_sync":
        try:
            from scheduler.finance_calendar_sync import next_2am_ts

            return next_2am_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if meta.get("align_next_3am"):
        try:
            from scheduler.finance_calendar_sync import next_3am_ts

            return next_3am_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if meta.get("align_next_230am"):
        try:
            from scheduler.finance_calendar_sync import next_230am_ts

            return next_230am_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if meta.get("align_next_11am") or job_id == "ths_concept_sync":
        try:
            from scheduler.finance_calendar_sync import next_local_hour_ts

            return next_local_hour_ts(11, now)
        except Exception:  # noqa: BLE001
            pass
    if meta.get("align_next_10pm") or job_id == "listed_company_controllers_sync":
        try:
            from scheduler.finance_calendar_sync import next_local_hour_ts

            return next_local_hour_ts(22, now)
        except Exception:  # noqa: BLE001
            pass
    if meta.get("align_next_11pm") or job_id == "xgb_concept_sync":
        try:
            from scheduler.finance_calendar_sync import next_local_hour_ts

            return next_local_hour_ts(23, now)
        except Exception:  # noqa: BLE001
            pass
    if job_id == "zt_pool_eod_snapshot":
        try:
            from zt_history.schedule import next_slot_ts

            return next_slot_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if job_id == "cn_daily_eod_patch":
        try:
            from scheduler.cn_daily_eod_patch import next_cn_kline_eod_ts

            return next_cn_kline_eod_ts(now)
        except Exception:  # noqa: BLE001
            pass
    if job_id.startswith("portal_kline_eod_"):
        try:
            from scheduler.portal_kline_eod import next_portal_kline_eod_ts

            return next_portal_kline_eod_ts(job_id.removeprefix("portal_kline_eod_"), now)
        except Exception:  # noqa: BLE001
            pass
    return now + max(5, interval_minutes) * 60


def _write_run_finish(
    run_id: int,
    job_id: str,
    *,
    status: str,
    message: str,
    result: dict[str, Any] | None,
    error: str | None,
    interval_minutes: int,
    preserve_next_run: bool = False,
) -> None:
    conn = get_conn()
    now = time.time()
    with _lock:
        conn.execute(
            """
            UPDATE scheduled_job_run
            SET finished_at = ?, status = ?, message = ?, detail_json = ?
            WHERE id = ?
            """,
            (
                now,
                status,
                message,
                json.dumps(result, ensure_ascii=False) if result is not None else None,
                run_id,
            ),
        )
        if preserve_next_run:
            # 手动「立即运行」只更新执行状态，不改下次定时点
            conn.execute(
                """
                UPDATE scheduled_job
                SET last_run_at = ?, last_status = ?,
                    last_error = ?, last_result_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    now,
                    status,
                    error,
                    json.dumps(result, ensure_ascii=False) if result is not None else None,
                    now,
                    job_id,
                ),
            )
        else:
            next_run = _next_run_after_finish(job_id, now, interval_minutes)
            conn.execute(
                """
                UPDATE scheduled_job
                SET last_run_at = ?, next_run_at = ?, last_status = ?,
                    last_error = ?, last_result_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    now,
                    next_run,
                    status,
                    error,
                    json.dumps(result, ensure_ascii=False) if result is not None else None,
                    now,
                    job_id,
                ),
            )
        conn.commit()


def list_recent_runs(job_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
    ensure_default_jobs()
    conn = get_conn()
    with _lock:
        if job_id:
            rows = conn.execute(
                """
                SELECT id, job_id, started_at, finished_at, status, message, detail_json
                FROM scheduled_job_run
                WHERE job_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (job_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, job_id, started_at, finished_at, status, message, detail_json
                FROM scheduled_job_run
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        raw = item.pop("detail_json", None)
        try:
            item["detail"] = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            item["detail"] = None
        out.append(item)
    return out


def due_jobs(now: float | None = None) -> list[dict[str, Any]]:
    ensure_default_jobs()
    ts = now if now is not None else time.time()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT id, name, job_type, enabled, interval_minutes, next_run_at
            FROM scheduled_job
            WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?)
            ORDER BY next_run_at ASC
            """,
            (ts,),
        ).fetchall()
    return [dict(r) for r in rows]


def run_job(job_id: str, *, trigger: str = "manual") -> dict[str, Any]:
    """执行任务（阻塞）。同花顺概念同步内部会再启线程时需特殊处理。"""
    job = get_job(job_id)
    if not job:
        return {"ok": False, "error": "job not found"}
    handler = _HANDLERS.get(str(job["job_type"]))
    if not handler:
        return {"ok": False, "error": f"no handler for {job['job_type']}"}

    run_id = _write_run_start(job_id)
    interval = int(job.get("interval_minutes") or 360)
    # 手动触发不改写 next_run_at，避免「立即运行」把深夜排期推走
    preserve_next = trigger == "manual"
    try:
        result = handler()
        # 若返回 started 异步任务，把状态记为 running，由轮询补完
        if isinstance(result, dict) and result.get("async"):
            _write_run_finish(
                run_id,
                job_id,
                status="running",
                message=f"{trigger}: 已启动后台任务",
                result=result,
                error=None,
                interval_minutes=interval,
                preserve_next_run=preserve_next,
            )
            return {"ok": True, "run_id": run_id, "async": True, "result": result}

        cancelled = isinstance(result, dict) and bool(result.get("cancelled"))
        _write_run_finish(
            run_id,
            job_id,
            status="cancelled" if cancelled else "success",
            message=f"{trigger}: {'已停止' if cancelled else '完成'}",
            result=result if isinstance(result, dict) else {"result": result},
            error=None,
            interval_minutes=interval,
            preserve_next_run=preserve_next,
        )
        return {"ok": True, "run_id": run_id, "result": result, "cancelled": cancelled}
    except Exception as e:  # noqa: BLE001
        _log.exception("job %s failed", job_id)
        _write_run_finish(
            run_id,
            job_id,
            status="error",
            message=str(e),
            result=None,
            error=str(e),
            interval_minutes=interval,
            preserve_next_run=preserve_next,
        )
        return {"ok": False, "run_id": run_id, "error": str(e)}


def mark_job_result(
    job_id: str,
    *,
    status: str,
    message: str,
    result: dict[str, Any] | None = None,
    error: str | None = None,
    preserve_next_run: bool = False,
) -> None:
    """供异步任务完成后回写最近一条 running 记录。"""
    job = get_job(job_id)
    interval = int((job or {}).get("interval_minutes") or 360)
    conn = get_conn()
    with _lock:
        row = conn.execute(
            """
            SELECT id, message FROM scheduled_job_run
            WHERE job_id = ? AND status = 'running'
            ORDER BY id DESC LIMIT 1
            """,
            (job_id,),
        ).fetchone()
        run_id = int(row["id"]) if row else -1
        # 启动消息含 manual: 时视为手动触发，收尾不改 next_run
        run_msg = str(row["message"] or "") if row else ""
    preserve = preserve_next_run or run_msg.startswith("manual:")
    if run_id < 0:
        # 没有 running 记录则直接更新 job
        now = time.time()
        with _lock:
            if preserve:
                conn.execute(
                    """
                    UPDATE scheduled_job
                    SET last_run_at = ?, last_status = ?,
                        last_error = ?, last_result_json = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        now,
                        status,
                        error,
                        json.dumps(result, ensure_ascii=False) if result else None,
                        now,
                        job_id,
                    ),
                )
            else:
                next_run = _next_run_after_finish(job_id, now, interval)
                conn.execute(
                    """
                    UPDATE scheduled_job
                    SET last_run_at = ?, next_run_at = ?, last_status = ?,
                        last_error = ?, last_result_json = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        now,
                        next_run,
                        status,
                        error,
                        json.dumps(result, ensure_ascii=False) if result else None,
                        now,
                        job_id,
                    ),
                )
            conn.commit()
        return
    _write_run_finish(
        run_id,
        job_id,
        status=status,
        message=message,
        result=result,
        error=error,
        interval_minutes=interval,
        preserve_next_run=preserve,
    )
