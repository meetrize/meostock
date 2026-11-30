"""沪深互动问答同步：全景网 ir.p5w.net 按股票回填近两年（替代 Tushare）。"""

from __future__ import annotations

import logging
import os
import threading
import time
from datetime import date, timedelta
from typing import Any

from irm_qa import p5w_client
from irm_qa import store as irm_store
from irm_qa.db import init_db

_log = logging.getLogger("irm_qa.sync")

MIN_INTERVAL_SEC = float(os.environ.get("IRM_QA_MIN_INTERVAL_SEC", "0.45"))
PAGE_DELAY_SEC = float(os.environ.get("IRM_QA_PAGE_DELAY_SEC", "0.35"))
DEFAULT_MAX_STOCKS = int(os.environ.get("IRM_QA_MAX_STOCKS", "80"))
LOOKBACK_YEARS = int(os.environ.get("IRM_QA_LOOKBACK_YEARS", str(irm_store.LOOKBACK_YEARS)))
INCR_LOOKBACK_DAYS = int(os.environ.get("IRM_QA_INCR_DAYS", "14"))


class SyncCancelled(Exception):
    """用户请求停止同步。"""


_cancel = threading.Event()

_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "mode": "",
    "market": "",
    "trade_date": "",
    "current_code": "",
    "current_name": "",
    "done": 0,
    "total": 0,
    "done_days": 0,  # 兼容旧 UI：映射为已处理股票数
    "total_days": 0,
    "inserted": 0,
    "unchanged": 0,
    "requests": 0,
    "message": "",
    "last_error": None,
    "synced_at": None,
    "source": "p5w",
}


def _check_cancel() -> None:
    if _cancel.is_set():
        raise SyncCancelled("用户停止")


def cancel_irm_qa_sync() -> dict[str, Any]:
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
    # 旧字段同步
    if "done" in kwargs and "done_days" not in kwargs:
        _progress["done_days"] = kwargs["done"]
    if "total" in kwargs and "total_days" not in kwargs:
        _progress["total_days"] = kwargs["total"]


def _sleep_visible(seconds: float, *, label: str) -> None:
    left = max(0.0, float(seconds))
    while left > 0:
        _check_cancel()
        _set_progress(
            message=f"{label}（约 {int(left)}s）",
            current_code=_progress.get("current_code") or "—",
            current_name=_progress.get("current_name") or "等待中",
        )
        step = min(1.0, left)
        time.sleep(step)
        left -= step


def _window_for_stock(*, backfill_done: bool) -> tuple[date, date]:
    end = date.today()
    if backfill_done:
        begin = end - timedelta(days=max(1, INCR_LOOKBACK_DAYS) - 1)
    else:
        begin = date(end.year - max(1, LOOKBACK_YEARS), end.month, end.day)
    return begin, end


def _sync_one_stock(stock: dict[str, Any]) -> dict[str, Any]:
    code = str(stock.get("code") or "")
    name = str(stock.get("name") or "") or None
    company_pid = str(stock.get("company_pid") or "").strip() or None
    already = bool(int(stock.get("backfill_done") or 0))
    begin, end = _window_for_stock(backfill_done=already)
    mode_label = "增量" if already else "回填近两年"

    _set_progress(
        market=str(stock.get("market") or p5w_client.market_of(code)),
        current_code=p5w_client.ts_code_of(code),
        current_name=name or "准备拉取",
        trade_date=f"{begin.isoformat()}~{end.isoformat()}",
        message=f"{mode_label} {code} {name or ''}".strip(),
    )

    def on_page(*, page: int, total: int, got: int) -> None:
        _check_cancel()
        _set_progress(
            requests=int(_progress.get("requests") or 0) + 1,
            current_code=p5w_client.ts_code_of(code),
            current_name=name or "拉取中",
            message=(
                f"{mode_label} {code} {name or ''} · "
                f"第 {page} 页 / 约 {total} 条"
            ).strip(),
        )

    if MIN_INTERVAL_SEC > 0:
        _sleep_visible(MIN_INTERVAL_SEC, label=f"{code} 限速")

    _check_cancel()
    result = p5w_client.iter_replies_since(
        code,
        begin=begin,
        end=end,
        company_pid=company_pid,
        name=name,
        page_delay=PAGE_DELAY_SEC,
        on_page=on_page,
        cancel_check=_check_cancel,
    )
    if not result.get("ok"):
        err = str(result.get("error") or "fetch_failed")
        irm_store.upsert_stock_state(code, name=name, last_error=err)
        return {
            "ok": False,
            "code": code,
            "error": err,
            "inserted": 0,
            "unchanged": 0,
            "fetched": 0,
        }

    rows = result.get("rows") or []
    pid = result.get("company_pid")
    got_name = result.get("name") or name
    _set_progress(
        current_code=p5w_client.ts_code_of(code),
        current_name=got_name or "入库中",
        message=f"{code} {got_name or ''} 入库 {len(rows)} 条".strip(),
    )
    stats = irm_store.upsert_items(rows)
    inserted = int(stats.get("inserted") or 0)
    unchanged = int(stats.get("unchanged") or 0)

    # 统计该股库内条数（近两年窗口外旧数据也算进 qa_count）
    existing = irm_store.list_by_ts_code(p5w_client.ts_code_of(code), limit=1)
    qa_count = int(result.get("total") or len(rows))
    irm_store.upsert_stock_state(
        code,
        name=got_name,
        company_pid=str(pid) if pid else None,
        backfill_done=True,
        last_synced_at=time.time(),
        clear_error=True,
        qa_count=qa_count if qa_count else (1 if existing else 0),
    )
    return {
        "ok": True,
        "code": code,
        "name": got_name,
        "inserted": inserted,
        "unchanged": unchanged,
        "fetched": len(rows),
        "pages": int(result.get("pages") or 0),
        "total": int(result.get("total") or 0),
        "window": f"{begin.isoformat()}~{end.isoformat()}",
    }


def _finish_cancelled(
    *,
    mode: str,
    started: float,
    total_ins: int,
    total_skip: int,
    done: int,
) -> dict[str, Any]:
    out = {
        "ok": True,
        "cancelled": True,
        "mode": mode,
        "source": "p5w",
        "elapsed_sec": round(time.time() - started, 2),
        "stocks": done,
        "inserted": total_ins,
        "unchanged": total_skip,
        "stats": irm_store.stats(),
    }
    _set_progress(
        active=False,
        phase="cancelled",
        message=f"已停止 · 本轮处理 {done} 只 · +{total_ins} / 跳过 {total_skip}",
        synced_at=time.time(),
        inserted=total_ins,
        unchanged=total_skip,
        current_name="已停止",
    )
    return out


def run_backfill(*, max_stocks: int | None = None) -> dict[str, Any]:
    """优先处理未回填股票，每只拉近 LOOKBACK_YEARS 年。"""
    return _run_sync(mode="backfill", max_stocks=max_stocks, prefer_backfill=True)


def run_incremental(*, max_stocks: int | None = None) -> dict[str, Any]:
    """已回填股票补近 INCR_LOOKBACK_DAYS 天。"""
    return _run_sync(mode="incremental", max_stocks=max_stocks, prefer_backfill=False)


def _run_sync(
    *,
    mode: str,
    max_stocks: int | None,
    prefer_backfill: bool,
) -> dict[str, Any]:
    init_db()
    stocks = irm_store.list_stocks_for_sync(prefer_backfill=prefer_backfill)
    if mode == "backfill":
        stocks = [s for s in stocks if not int(s.get("backfill_done") or 0)]
    elif mode == "incremental":
        stocks = [s for s in stocks if int(s.get("backfill_done") or 0)]

    cap = int(max_stocks) if max_stocks is not None else DEFAULT_MAX_STOCKS
    cap = max(1, cap)
    targets = stocks[:cap]
    started = time.time()
    total_ins = total_skip = done = 0
    errors = 0
    _cancel.clear()
    _set_progress(
        active=True,
        phase=mode,
        mode=mode,
        source="p5w",
        done=0,
        total=len(targets),
        done_days=0,
        total_days=len(targets),
        inserted=0,
        unchanged=0,
        requests=0,
        message=f"开始全景网{('回填' if mode == 'backfill' else '增量')}… 本轮 {len(targets)} 只",
        last_error=None,
        current_code="",
        current_name="",
    )

    try:
        if not targets:
            msg = "本轮无待处理股票"
            _set_progress(
                active=False,
                phase="done",
                message=msg,
                synced_at=time.time(),
            )
            return {
                "ok": True,
                "mode": mode,
                "source": "p5w",
                "stocks": 0,
                "inserted": 0,
                "unchanged": 0,
                "message": msg,
                "stats": irm_store.stats(),
            }

        for i, stock in enumerate(targets):
            _check_cancel()
            code = str(stock.get("code") or "")
            try:
                one = _sync_one_stock(stock)
                if one.get("ok"):
                    total_ins += int(one.get("inserted") or 0)
                    total_skip += int(one.get("unchanged") or 0)
                else:
                    errors += 1
                    _set_progress(last_error=f"{code}: {one.get('error')}")
            except SyncCancelled:
                raise
            except Exception as exc:  # noqa: BLE001
                errors += 1
                _log.warning("p5w sync fail %s: %s", code, exc)
                irm_store.upsert_stock_state(code, last_error=str(exc)[:500])
                _set_progress(last_error=f"{code}: {exc}")
            done = i + 1
            _set_progress(
                done=done,
                done_days=done,
                inserted=total_ins,
                unchanged=total_skip,
            )

        out = {
            "ok": True,
            "mode": mode,
            "source": "p5w",
            "elapsed_sec": round(time.time() - started, 2),
            "stocks": done,
            "inserted": total_ins,
            "unchanged": total_skip,
            "errors": errors,
            "stats": irm_store.stats(),
        }
        _set_progress(
            active=False,
            phase="done",
            message=(
                f"{'回填' if mode == 'backfill' else '增量'}完成 · "
                f"{done} 只 · +{total_ins} / 跳过 {total_skip}"
                + (f" · 失败 {errors}" if errors else "")
            ),
            synced_at=time.time(),
            inserted=total_ins,
            unchanged=total_skip,
        )
        return out
    except SyncCancelled:
        return _finish_cancelled(
            mode=mode,
            started=started,
            total_ins=total_ins,
            total_skip=total_skip,
            done=done,
        )
    except Exception as exc:  # noqa: BLE001
        _log.exception("irm_qa sync failed")
        _set_progress(
            active=False,
            phase="error",
            message=str(exc),
            last_error=str(exc),
        )
        return {"ok": False, "error": str(exc), "source": "p5w"}
    finally:
        _cancel.clear()


def run_irm_qa_sync(*, mode: str = "auto") -> dict[str, Any]:
    """调度入口。

    - auto：还有未回填则 backfill，否则 incremental
    - backfill / incremental：强制模式
    """
    init_db()
    key = (mode or "auto").strip().lower()
    if key == "incremental":
        return run_incremental()
    if key == "backfill":
        return run_backfill()

    stocks = irm_store.list_stocks_for_sync(prefer_backfill=True)
    need = any(not int(s.get("backfill_done") or 0) for s in stocks)
    if need:
        return run_backfill()
    return run_incremental()
