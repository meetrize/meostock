"""互动问答只读 API + 同步进度。"""

from __future__ import annotations

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from irm_qa import store as irm_store
from irm_qa.cninfo_sync import get_progress as cninfo_progress
from irm_qa.cninfo_sync import run_cninfo_sz_today
from irm_qa.db import init_db
from irm_qa.sseinfo_sync import get_progress as sseinfo_progress
from irm_qa.sseinfo_sync import run_sseinfo_sh_today
from irm_qa.sync import get_progress, run_irm_qa_sync

router = APIRouter(prefix="/api/irm-qa", tags=["irm-qa"])


@router.get("/stats")
def irm_qa_stats() -> JSONResponse:
    init_db()
    return JSONResponse({"ok": True, **irm_store.stats()})


@router.get("/progress")
def irm_qa_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **get_progress()})


@router.get("/list")
def irm_qa_list(
    symbol: str = Query(..., description="600000 / 600000.SH / sh600000"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
) -> JSONResponse:
    init_db()
    rows = irm_store.list_by_ts_code(symbol, limit=limit, offset=offset)
    total = irm_store.count_by_ts_code(symbol)
    return JSONResponse(
        {
            "ok": True,
            "symbol": symbol,
            "count": len(rows),
            "total": total,
            "offset": offset,
            "items": rows,
        }
    )


@router.post("/sync")
def irm_qa_sync_now(
    mode: str = Query("auto", description="auto | backfill | incremental"),
) -> JSONResponse:
    """同步触发（阻塞）。调度页请走 /api/scheduler/jobs/irm_qa_sync/run。"""
    init_db()
    result = run_irm_qa_sync(mode=mode)
    status = 200 if result.get("ok") else 500
    return JSONResponse(result, status_code=status)


@router.post("/cninfo-sz/sync")
def irm_cninfo_sz_sync_now(
    day: str | None = Query(None, description="YYYYMMDD / YYYY-MM-DD，默认今天"),
) -> JSONResponse:
    """深证互动易当日增量（阻塞）。调度页：/api/scheduler/jobs/irm_cninfo_sz_track/run。"""
    init_db()
    result = run_cninfo_sz_today(day=day)
    status = 200 if result.get("ok") else 500
    return JSONResponse(result, status_code=status)


@router.get("/cninfo-sz/progress")
def irm_cninfo_sz_progress_api() -> JSONResponse:
    return JSONResponse({"ok": True, **cninfo_progress()})


@router.post("/sseinfo-sh/sync")
def irm_sseinfo_sh_sync_now(
    day: str | None = Query(None, description="YYYYMMDD / YYYY-MM-DD，默认今天"),
) -> JSONResponse:
    """上证 e 互动当日增量（阻塞）。调度页：/api/scheduler/jobs/irm_sseinfo_sh_track/run。"""
    init_db()
    result = run_sseinfo_sh_today(day=day)
    status = 200 if result.get("ok") else 500
    return JSONResponse(result, status_code=status)


@router.get("/sseinfo-sh/progress")
def irm_sseinfo_sh_progress_api() -> JSONResponse:
    return JSONResponse({"ok": True, **sseinfo_progress()})
