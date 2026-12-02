"""宏观利率 HTTP API。"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from macro.jin10_fed_forecast import fetch_fed_rate_forecast
from macro.rates import build_macro_rates

router = APIRouter(prefix="/api/macro", tags=["macro"])
_log = logging.getLogger("macro-rates")


@router.get("/rates")
def macro_rates(force: int = Query(0, description="1=绕过短缓存强制刷新")):
    try:
        payload = build_macro_rates(force=bool(force))
        status = 200 if payload.get("ok") else 502
        return JSONResponse(payload, status_code=status)
    except Exception as exc:  # noqa: BLE001
        _log.exception("macro rates failed")
        return JSONResponse(
            {"ok": False, "error": str(exc), "series": []},
            status_code=502,
        )


@router.get("/fed-rate-forecast")
def fed_rate_forecast(
    force: int = Query(0, description="1=绕过短缓存强制刷新"),
    id: int = Query(68546, description="金十 long-pictures id"),
):
    """美联储利率预测（金十长图 → 各会议目标利率区间概率）。"""
    try:
        payload = fetch_fed_rate_forecast(picture_id=id, force=bool(force))
        status = 200 if payload.get("ok") else 502
        return JSONResponse(payload, status_code=status)
    except Exception as exc:  # noqa: BLE001
        _log.exception("fed rate forecast failed")
        return JSONResponse(
            {"ok": False, "error": str(exc), "provider": "jin10"},
            status_code=502,
        )
