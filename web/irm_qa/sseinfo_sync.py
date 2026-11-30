"""上证 e 互动（sns.sseinfo.com）当日增量跟踪。

与全景网历史回填、深证互动易分离：每两小时扫 feeds 当日流，
只入库新问答；同票同日同标题已存在则跳过（可补全答复）。
"""

from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from irm_qa import sseinfo_client
from irm_qa import store as irm_store
from irm_qa.db import init_db

_log = logging.getLogger("irm_qa.sseinfo_sync")
_SH = ZoneInfo("Asia/Shanghai")

PAGE_DELAY_SEC = float(os.environ.get("IRM_SSEINFO_PAGE_DELAY_SEC", "0.2"))
PAGE_SIZE = int(os.environ.get("IRM_SSEINFO_PAGE_SIZE", "30"))
MAX_PAGES = int(os.environ.get("IRM_SSEINFO_MAX_PAGES", "80"))


class SyncCancelled(Exception):
    """用户请求停止。"""


_cancel = threading.Event()

_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "mode": "sseinfo_today",
    "market": "sh",
    "trade_date": "",
    "current_code": "",
    "current_name": "",
    "done": 0,
    "total": 0,
    "done_days": 0,
    "total_days": 0,
    "inserted": 0,
    "unchanged": 0,
    "updated": 0,
    "requests": 0,
    "message": "",
    "last_error": None,
    "synced_at": None,
    "source": "sseinfo",
}


def _check_cancel() -> None:
    if _cancel.is_set():
        raise SyncCancelled("用户停止")


def cancel_sseinfo_track() -> dict[str, Any]:
    if not _progress.get("active"):
        return {"ok": True, "cancelled": False, "message": "当前无进行中的任务"}
    _cancel.set()
    _set_progress(message="正在停止…", current_name="停止中")
    return {"ok": True, "cancelled": True, "message": "已请求停止，等待当前步骤结束"}


def get_progress() -> dict[str, Any]:
    out = dict(_progress)
    try:
        out["stats"] = irm_store.stats()
    except Exception:  # noqa: BLE001
        out["stats"] = {}
    return out


def _set_progress(**kwargs: Any) -> None:
    _progress.update(kwargs)
    if "done" in kwargs and "done_days" not in kwargs:
        _progress["done_days"] = kwargs["done"]
    if "total" in kwargs and "total_days" not in kwargs:
        _progress["total_days"] = kwargs["total"]


def run_sseinfo_sh_today(*, day: str | None = None) -> dict[str, Any]:
    """采集上证 e 互动「当日」问答（feeds 翻页 + 去重入库）。"""
    init_db()
    if day:
        target = datetime.strptime(str(day).replace("-", "")[:8], "%Y%m%d").date()
    else:
        target = datetime.now(_SH).date()

    started = time.time()
    _cancel.clear()
    _set_progress(
        active=True,
        phase="sseinfo_today",
        mode="sseinfo_today",
        source="sseinfo",
        market="sh",
        trade_date=target.isoformat(),
        done=0,
        total=0,
        inserted=0,
        unchanged=0,
        updated=0,
        requests=0,
        message=f"上证 e 互动当日采集开始 · {target.isoformat()}",
        last_error=None,
        current_code="",
        current_name="feeds 最新流",
        synced_at=None,
    )

    try:

        def on_page(*, page: int, got: int, active: int, kept: int) -> None:
            _check_cancel()
            _set_progress(
                requests=int(_progress.get("requests") or 0) + 1,
                done=page,
                total=max(page, int(_progress.get("total") or 0)),
                current_code="—",
                current_name=f"第 {page} 页",
                message=(
                    f"上证 e 互动 {target.isoformat()} · "
                    f"第 {page} 页 · 本页当日 {active} / 入库候选 {kept}"
                ),
            )

        result = sseinfo_client.iter_today_feeds(
            day=target,
            page_size=max(10, min(PAGE_SIZE, 50)),
            max_pages=max(1, MAX_PAGES),
            page_delay=PAGE_DELAY_SEC,
            sh_only=True,
            on_page=on_page,
            cancel_check=_check_cancel,
        )
        rows = result.get("rows") or []
        _set_progress(
            current_name="入库中",
            message=f"规范化 {len(rows)} 条，去重入库…",
            total=int(result.get("pages") or 0),
            done=int(result.get("pages") or 0),
        )
        stats = irm_store.upsert_items(rows)
        inserted = int(stats.get("inserted") or 0)
        unchanged = int(stats.get("unchanged") or 0)
        updated = int(stats.get("updated") or 0)
        skipped_dup = int(stats.get("skipped_dup") or 0)

        irm_store.update_sync_state(
            "sh",
            last_incremental_at=time.time(),
            clear_error=True,
        )

        out = {
            "ok": True,
            "mode": "sseinfo_today",
            "source": "sseinfo",
            "market": "sh",
            "day": target.isoformat(),
            "elapsed_sec": round(time.time() - started, 2),
            "pages": int(result.get("pages") or 0),
            "fetched": len(rows),
            "inserted": inserted,
            "unchanged": unchanged,
            "updated": updated,
            "skipped_dup": skipped_dup,
            "stats": irm_store.stats(),
        }
        _set_progress(
            active=False,
            phase="done",
            message=(
                f"上证 e 互动完成 · {target.isoformat()} · "
                f"抓取 {len(rows)} · +{inserted}"
                + (f" · 补答复 {updated}" if updated else "")
                + (f" · 已存在跳过 {skipped_dup}" if skipped_dup else "")
            ),
            inserted=inserted,
            unchanged=unchanged,
            updated=updated,
            synced_at=time.time(),
            last_error=None,
            current_name="完成",
        )
        return out
    except SyncCancelled:
        out = {
            "ok": True,
            "cancelled": True,
            "mode": "sseinfo_today",
            "source": "sseinfo",
            "elapsed_sec": round(time.time() - started, 2),
            "inserted": int(_progress.get("inserted") or 0),
            "stats": irm_store.stats(),
        }
        _set_progress(
            active=False,
            phase="cancelled",
            message="已停止上证 e 互动当日采集",
            synced_at=time.time(),
            current_name="已停止",
        )
        return out
    except Exception as exc:  # noqa: BLE001
        _log.exception("sseinfo sh today sync failed")
        try:
            irm_store.update_sync_state("sh", last_error=str(exc)[:500])
        except Exception:  # noqa: BLE001
            pass
        _set_progress(
            active=False,
            phase="error",
            message=str(exc),
            last_error=str(exc),
            synced_at=time.time(),
        )
        return {"ok": False, "error": str(exc), "source": "sseinfo"}
    finally:
        _cancel.clear()
