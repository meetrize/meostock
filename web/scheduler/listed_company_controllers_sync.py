"""全 A 实际控制人夜间同步（风鸟 → SQLite）。"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

from company import store as company_store
from company.api import fetch_actual_controllers

_log = logging.getLogger("scheduler.listed-company-controllers")

_sync_lock = threading.Lock()
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "done": 0,
    "total": 0,
    "ok_count": 0,
    "failed": 0,
    "written": 0,
    "skipped": 0,
    "current_code": "",
    "current_name": "",
    "message": "",
    "synced_at": None,
    "last_error": None,
    "last_status": None,  # ok | fail | skip
    "last_detail": None,
    "universe": 0,
    "pending": 0,
    "db_ok": 0,
    "started_at": None,
}


def get_progress() -> dict[str, Any]:
    out = dict(_progress)
    # 空闲时附带库内统计，方便任务卡片展示整体进度
    if not out.get("active"):
        try:
            stats = company_store.sync_stats()
            out["universe"] = int(stats.get("universe") or 0)
            out["pending"] = int(stats.get("pending") or 0)
            out["db_ok"] = int(stats.get("ok") or 0)
        except Exception:  # noqa: BLE001
            pass
    return out


def _set_progress(**kwargs: Any) -> None:
    _progress.update(kwargs)


def run_listed_company_controllers_sync(
    *,
    delay: float = 0.2,
    max_stocks: int | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """遍历 A 股代码表，拉风鸟实控人并落库。

    force=False：20 小时内已成功同步的跳过。
    max_stocks：单轮上限（None=全市场）。
    """
    if not _sync_lock.acquire(blocking=False):
        return {"ok": False, "error": "busy", "progress": get_progress()}

    started = time.time()
    try:
        # 立刻标 active，避免建表/列股票池时前端仍显示空闲
        _set_progress(
            active=True,
            phase="prepare",
            done=0,
            total=0,
            ok_count=0,
            failed=0,
            written=0,
            skipped=0,
            current_code="",
            current_name="",
            message="准备股票池…",
            synced_at=None,
            last_error=None,
            last_status=None,
            last_detail=None,
            universe=0,
            pending=0,
            db_ok=0,
            started_at=started,
        )

        company_store.ensure_tables()
        _set_progress(message="读取 A 股代码表…", phase="prepare")
        universe = company_store.list_cn_universe()
        if max_stocks is not None:
            universe = universe[: max(1, int(max_stocks))]

        stats0 = company_store.sync_stats()
        _set_progress(
            phase="sync",
            done=0,
            total=len(universe),
            message=(
                f"计划同步 {len(universe)} 只 · 待成功 "
                f"{stats0.get('pending') or 0}/{stats0.get('universe') or 0}"
            ),
            universe=stats0.get("universe") or 0,
            pending=stats0.get("pending") or 0,
            db_ok=stats0.get("ok") or 0,
        )

        ok_count = failed = written = skipped = 0
        last_error: str | None = None

        for idx, stock in enumerate(universe):
            code = stock["code"]
            symbol = stock["symbol"]
            name = stock.get("name") or ""

            if not force:
                existing = company_store.get_company(code)
                if existing and int(existing.get("controllers_ok") or 0) == 1:
                    synced_at = existing.get("controllers_synced_at")
                    if synced_at is not None:
                        age_h = (time.time() - float(synced_at)) / 3600.0
                        if age_h < 20:
                            skipped += 1
                            _set_progress(
                                phase="skip",
                                done=idx + 1,
                                current_code=symbol or code,
                                current_name=name,
                                skipped=skipped,
                                ok_count=ok_count,
                                failed=failed,
                                written=written,
                                last_status="skip",
                                last_detail="20h 内已同步，跳过",
                                message=(
                                    f"{idx + 1}/{len(universe)} 跳过 {symbol or code} {name}"
                                ),
                            )
                            continue

            _set_progress(
                phase="request",
                done=idx,
                current_code=symbol or code,
                current_name=name,
                ok_count=ok_count,
                failed=failed,
                written=written,
                skipped=skipped,
                last_status=None,
                last_detail=None,
                message=(
                    f"{idx + 1}/{len(universe)} 请求风鸟 "
                    f"{symbol or code} {name}"
                ),
            )

            try:
                data = fetch_actual_controllers(symbol=symbol)
            except Exception as exc:  # noqa: BLE001
                data = {"ok": False, "error": str(exc)}

            if data.get("ok"):
                _set_progress(
                    phase="save",
                    message=(
                        f"{idx + 1}/{len(universe)} 写入 "
                        f"{symbol or code} {name}"
                    ),
                )
                n = company_store.save_controllers_success(
                    code=code, symbol=symbol, payload=data
                )
                ok_count += 1
                written += n
                items_n = (
                    len(data.get("items") or [])
                    if isinstance(data.get("items"), list)
                    else n
                )
                prog: dict[str, Any] = {
                    "phase": "sync",
                    "done": idx + 1,
                    "ok_count": ok_count,
                    "written": written,
                    "last_status": "ok",
                    "last_detail": f"写入 {n} 人（接口 {items_n}）",
                    "message": (
                        f"{idx + 1}/{len(universe)} 成功 {symbol or code} {name}"
                        f" · 控制人 {n}"
                    ),
                }
                # 每 25 只刷新一次库内总量，进度条旁「库内成功」会跟着动
                if ok_count == 1 or ok_count % 25 == 0:
                    try:
                        st = company_store.sync_stats()
                        prog["db_ok"] = st.get("ok") or 0
                        prog["pending"] = st.get("pending") or 0
                        prog["universe"] = st.get("universe") or 0
                    except Exception:  # noqa: BLE001
                        pass
                _set_progress(**prog)
            else:
                err = str(data.get("error") or "实控人同步失败")
                last_error = err
                company_store.save_controllers_failure(
                    code=code,
                    symbol=symbol,
                    error=err,
                    profile=data.get("profile")
                    if isinstance(data.get("profile"), dict)
                    else None,
                    company_name=str(data.get("company_name") or "") or None,
                )
                failed += 1
                _set_progress(
                    phase="sync",
                    done=idx + 1,
                    failed=failed,
                    last_error=err,
                    last_status="fail",
                    last_detail=err[:200],
                    message=(
                        f"{idx + 1}/{len(universe)} 失败 {symbol or code} {name}"
                        f" · {err[:80]}"
                    ),
                )
                _log.warning("controllers sync fail %s: %s", symbol or code, err)

            if delay and delay > 0:
                time.sleep(delay)

        elapsed = time.time() - started
        stats1 = company_store.sync_stats()
        msg = (
            f"完成 ok={ok_count} fail={failed} skip={skipped} "
            f"rows={written} · 库内成功 {stats1.get('ok')}/{stats1.get('universe')} "
            f"· {elapsed:.0f}s"
        )
        _set_progress(
            active=False,
            phase="done",
            done=len(universe),
            current_code="",
            current_name="",
            message=msg,
            synced_at=time.time(),
            ok_count=ok_count,
            failed=failed,
            written=written,
            skipped=skipped,
            universe=stats1.get("universe") or 0,
            pending=stats1.get("pending") or 0,
            db_ok=stats1.get("ok") or 0,
            last_error=last_error,
            last_status=None,
            last_detail=None,
        )
        _log.info("listed company controllers sync: %s", msg)
        return {
            "ok": failed == 0 or ok_count > 0,
            "ok_count": ok_count,
            "failed": failed,
            "skipped": skipped,
            "written": written,
            "total": len(universe),
            "elapsed_sec": round(elapsed, 1),
            "stats": stats1,
            "message": msg,
            "last_error": last_error,
        }
    except Exception as exc:  # noqa: BLE001
        _log.exception("listed company controllers sync crashed")
        _set_progress(
            active=False,
            phase="error",
            message=str(exc),
            last_error=str(exc),
            last_status="fail",
            last_detail=str(exc),
        )
        return {"ok": False, "error": str(exc), "progress": get_progress()}
    finally:
        _sync_lock.release()
