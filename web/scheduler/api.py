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
from scheduler.finance_calendar_sync import get_progress as cal_progress
from scheduler.ths_concept_sync import get_progress as ths_progress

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
def scheduler_job_run(job_id: str) -> JSONResponse:
    init_db()
    if not jobs_mod.get_job(job_id):
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    result = runner_mod.run_job_async(job_id)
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


@router.get("/em-board/progress")
def em_board_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **em_progress()})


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
