"""A 股「年初至今」二级市场口径重算（带进度，供定时任务页卡片展示）。"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

_log = logging.getLogger("scheduler.ytd-secondary")

_lock = threading.Lock()
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "done": 0,
    "total": 0,
    "corrected": 0,
    "old_listings": 0,
    "no_kline": 0,
    "current_code": None,
    "message": "",
    "last_error": None,
    "started_at": None,
    "elapsed_sec": None,
}


def get_progress() -> dict[str, Any]:
    with _lock:
        return dict(_progress)


def _set_progress(**kwargs: Any) -> None:
    with _lock:
        _progress.update(kwargs)


def run_ytd_secondary_recalc() -> dict[str, Any]:
    """手动/定时触发：重算并写入进度供前端卡片轮询。"""
    with _lock:
        if _progress.get("active"):
            return {
                "ok": False,
                "error": "already_running",
                "message": "年初至今二级口径重算正在进行中",
            }
        _progress.update(
            {
                "active": True,
                "phase": "prepare",
                "done": 0,
                "total": 0,
                "corrected": 0,
                "old_listings": 0,
                "no_kline": 0,
                "current_code": None,
                "message": "准备重算…",
                "last_error": None,
                "started_at": time.time(),
                "elapsed_sec": None,
            }
        )

    def on_progress(**kwargs: Any) -> None:
        patch = dict(kwargs)
        # 卡片进度始终保持 active，直到本函数收尾
        patch.setdefault("active", True)
        _set_progress(**patch)

    try:
        from cache.models import correct_change_percent_ytd_secondary

        result = correct_change_percent_ytd_secondary("cn", on_progress=on_progress)
        msg = str(result.get("message") or "重算完成")
        _set_progress(
            active=False,
            phase="done",
            done=int(result.get("scanned") or result.get("total") or _progress.get("done") or 0),
            total=int(result.get("scanned") or result.get("total") or _progress.get("total") or 0),
            corrected=int(result.get("corrected") or 0),
            old_listings=int(result.get("old_listings") or 0),
            no_kline=int(result.get("no_kline") or 0),
            current_code=None,
            message=msg,
            last_error=None,
            elapsed_sec=result.get("elapsed_sec"),
        )
        return {**result, "ok": True}
    except Exception as e:  # noqa: BLE001
        _log.exception("ytd secondary recalc failed")
        _set_progress(
            active=False,
            phase="error",
            message=f"重算失败：{e}",
            last_error=str(e)[:300],
            current_code=None,
        )
        return {"ok": False, "error": str(e), "message": str(e)}
