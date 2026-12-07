"""全 A 实际控制人同步（理杏仁 → SQLite）。

mode:
  incremental — 定时任务：20 小时内已成功的跳过
  full — 全量：全部重拉
  fill — 同步补充：已有实际控制人的不请求
"""

from __future__ import annotations

import logging
import random
import threading
import time
from typing import Any

from company import store as company_store
from company.api import fetch_actual_controllers

_log = logging.getLogger("scheduler.listed-company-controllers")


class SyncCancelled(Exception):
    """用户请求停止同步。"""


_sync_lock = threading.Lock()
_cancel = threading.Event()
_manual_mode: str | None = None
_manual_mode_lock = threading.Lock()
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "mode": "",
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
    "held": 0,
    "started_at": None,
}


def queue_manual_mode(mode: str | None) -> None:
    """手动运行前写入模式；定时任务不写，handler 取到 None 即增量。"""
    global _manual_mode
    with _manual_mode_lock:
        _manual_mode = mode


def take_manual_mode() -> str | None:
    global _manual_mode
    with _manual_mode_lock:
        mode = _manual_mode
        _manual_mode = None
        return mode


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


def _check_cancel() -> None:
    if _cancel.is_set():
        raise SyncCancelled("用户停止")


def cancel_listed_company_controllers_sync() -> dict[str, Any]:
    if not _progress.get("active"):
        return {"ok": True, "cancelled": False, "message": "当前无进行中的任务"}
    _cancel.set()
    _set_progress(
        phase="cancelling",
        message="正在停止…",
        current_name="停止中",
    )
    return {"ok": True, "cancelled": True, "message": "已请求停止，等待当前股票结束"}


def _sleep_interruptible(seconds: float) -> None:
    left = max(0.0, float(seconds))
    while left > 0:
        _check_cancel()
        step = min(0.25, left)
        time.sleep(step)
        left -= step


def _human_gap(requested: int, *, next_short: int, next_long: int) -> tuple[float, str, int, int]:
    """模拟人工浏览：常规 2–5 秒，偶尔短停，隔一段再歇一会儿。"""
    gap = random.uniform(1.8, 4.6)
    kind = "idle"
    if requested > 0 and requested >= next_long:
        gap += random.uniform(22.0, 48.0)
        kind = "rest"
        next_long = requested + random.randint(28, 52)
        next_short = requested + random.randint(8, 16)
    elif requested > 0 and requested >= next_short:
        gap += random.uniform(8.0, 18.0)
        kind = "pause"
        next_short = requested + random.randint(8, 16)
    elif random.random() < 0.16:
        gap += random.uniform(1.2, 3.8)
        kind = "hesitate"
    return gap, kind, next_short, next_long


def run_listed_company_controllers_sync(
    *,
    delay: float | None = None,
    max_stocks: int | None = None,
    force: bool = False,
    mode: str | None = None,
) -> dict[str, Any]:
    """遍历 A 股代码表，拉理杏仁实控人并落库。

    mode=incremental：20 小时内已成功同步的跳过（定时任务）。
    mode=full：全量重拉。force=True 与之等价。
    mode=fill：已有实际控制人姓名的不请求，只补缺口。
    max_stocks：单轮上限（None=全市场）。
    """
    if mode not in ("full", "fill", "incremental"):
        mode = "full" if force else "incremental"
    mode_label = {"full": "全量", "fill": "补充", "incremental": "增量"}[mode]
    if not _sync_lock.acquire(blocking=False):
        return {"ok": False, "error": "busy", "progress": get_progress()}

    started = time.time()
    _cancel.clear()
    try:
        # 立刻标 active，避免建表/列股票池时前端仍显示空闲
        _set_progress(
            active=True,
            phase="prepare",
            mode=mode,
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
            held=0,
            started_at=started,
        )

        company_store.ensure_tables()
        _check_cancel()
        _set_progress(message="读取 A 股代码表…", phase="prepare")
        universe = company_store.list_cn_universe()
        held = 0
        if mode == "fill":
            have = company_store.codes_with_actual_controller()
            pending_rows = []
            for stock in universe:
                if stock["code"] in have:
                    held += 1
                else:
                    pending_rows.append(stock)
            universe = pending_rows
        if max_stocks is not None:
            universe = universe[: max(1, int(max_stocks))]

        stats0 = company_store.sync_stats()
        if mode == "fill":
            plan_msg = (
                f"同步补充 {len(universe)} 只 · 已有实控人跳过 {held}"
            )
        elif mode == "full":
            plan_msg = f"全量同步 {len(universe)} 只"
        else:
            plan_msg = (
                f"计划同步 {len(universe)} 只 · 待成功 "
                f"{stats0.get('pending') or 0}/{stats0.get('universe') or 0}"
            )
        _set_progress(
            phase="sync",
            mode=mode,
            done=0,
            total=len(universe),
            held=held,
            message=plan_msg,
            universe=stats0.get("universe") or 0,
            pending=stats0.get("pending") or 0,
            db_ok=stats0.get("ok") or 0,
        )

        ok_count = failed = written = skipped = 0
        last_error: str | None = None
        rate_streak = 0
        requested = 0
        next_short_rest = random.randint(8, 14)
        next_long_rest = random.randint(30, 48)
        humanize = delay is None or delay > 0

        for idx, stock in enumerate(universe):
            _check_cancel()
            code = stock["code"]
            symbol = stock["symbol"]
            name = stock.get("name") or ""

            if mode == "incremental":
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
                    f"{idx + 1}/{len(universe)} 请求理杏仁 "
                    f"{symbol or code} {name}"
                ),
            )

            if humanize:
                _sleep_interruptible(random.uniform(0.25, 1.1))
                _check_cancel()

            try:
                data = fetch_actual_controllers(symbol=symbol)
            except Exception as exc:  # noqa: BLE001
                data = {"ok": False, "error": str(exc)}

            _check_cancel()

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
                rate_streak = 0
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
                    "last_detail": f"写入 {n} 期快照（接口 {items_n}）",
                    "message": (
                        f"{idx + 1}/{len(universe)} 成功 {symbol or code} {name}"
                        f" · 快照 {n}"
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
                err_l = err.lower()
                limited = (
                    "频繁" in err
                    or "频控" in err
                    or "too:fast" in err_l
                    or "rate" in err_l
                    or "429" in err_l
                    or "登录" in err
                    or "401" in err
                )
                if limited:
                    rate_streak += 1
                    # 连续限频：先停 20 秒；再失败就结束本轮，避免把全市场打成失败
                    if rate_streak >= 8:
                        msg = (
                            f"理杏仁连续限频/登录失败，已停止本轮"
                            f"（成功 {ok_count} 失败 {failed}）。请稍后重跑，失败票会优先续跑。"
                        )
                        _set_progress(message=msg, last_error=err, phase="cancelled")
                        raise SyncCancelled(msg)
                    cool = random.uniform(25.0, 55.0) if rate_streak >= 3 else random.uniform(8.0, 18.0)
                    _set_progress(
                        phase="idle",
                        message=f"上游偏快，休息 {cool:.0f}s 后再继续…",
                    )
                    _sleep_interruptible(cool)
                else:
                    rate_streak = 0

            requested += 1
            if humanize:
                gap, kind, next_short_rest, next_long_rest = _human_gap(
                    requested,
                    next_short=next_short_rest,
                    next_long=next_long_rest,
                )
                if delay is not None:
                    gap = max(gap, float(delay))
                label = {
                    "rest": "稍长休息",
                    "pause": "停顿翻页",
                    "hesitate": "犹豫一下",
                    "idle": "浏览间隔",
                }.get(kind, "浏览间隔")
                _set_progress(
                    phase="idle",
                    message=(
                        f"{idx + 1}/{len(universe)} {label} {gap:.0f}s"
                        f" · 下一只前稍等"
                    ),
                    last_detail=f"{label} {gap:.1f}s",
                )
                _sleep_interruptible(gap)
            elif delay and delay > 0:
                _sleep_interruptible(delay)

        elapsed = time.time() - started
        stats1 = company_store.sync_stats()
        held_bit = f" · 已有实控人 {held}" if mode == "fill" else ""
        msg = (
            f"{mode_label}完成 ok={ok_count} fail={failed} skip={skipped} "
            f"rows={written}{held_bit} · 库内成功 {stats1.get('ok')}/{stats1.get('universe')} "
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
            held=held,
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
            "mode": mode,
            "skipped": skipped,
            "written": written,
            "held": held,
            "total": len(universe),
            "elapsed_sec": round(elapsed, 1),
            "stats": stats1,
            "message": msg,
            "last_error": last_error,
        }
    except SyncCancelled as exc:
        stats1 = company_store.sync_stats()
        reason = str(exc).strip()
        msg = reason or (
            f"已停止 · 成功 {_progress.get('ok_count') or 0} "
            f"失败 {_progress.get('failed') or 0} "
            f"跳过 {_progress.get('skipped') or 0}"
        )
        _set_progress(
            active=False,
            phase="cancelled",
            message=msg,
            synced_at=time.time(),
            current_code="",
            current_name="",
            universe=stats1.get("universe") or 0,
            pending=stats1.get("pending") or 0,
            db_ok=stats1.get("ok") or 0,
        )
        _log.info("listed company controllers sync cancelled")
        return {
            "ok": True,
            "cancelled": True,
            "message": msg,
            "ok_count": int(_progress.get("ok_count") or 0),
            "failed": int(_progress.get("failed") or 0),
            "skipped": int(_progress.get("skipped") or 0),
            "written": int(_progress.get("written") or 0),
            "stats": stats1,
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
        _cancel.clear()
        _sync_lock.release()
