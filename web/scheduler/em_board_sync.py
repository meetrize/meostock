"""东财行业/概念目录 + 个股板块严格对齐同步。

拆成两路，避免一次跑太久：
1. catalog：概念资金流目录 + 行业目录入库
2. stocks：全库个股 F10「所属板块」严格对齐 eastmoney 来源

打开板块页优先读库，避免实时打东财 clist。
"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from cache.board_concepts import (
    fetch_em_board_catalog,
    fetch_em_stock_boards_result,
    list_cn_codes,
    probe_em_board_catalog,
    reconcile_stock_em_boards,
    save_board_catalog,
)

_log = logging.getLogger("scheduler.em-board")

_sync_lock = threading.Lock()
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "mode": "",
    "done": 0,
    "total": 0,
    "ok_count": 0,
    "failed": 0,
    "tagged": 0,
    "removed": 0,
    "skipped": 0,
    "message": "",
    "synced_at": None,
    "last_error": None,
}
_thread: threading.Thread | None = None


def get_progress() -> dict[str, Any]:
    with _sync_lock:
        return dict(_progress)


def _set_progress(**kwargs: Any) -> None:
    with _sync_lock:
        _progress.update(kwargs)


def _sync_one_stock(code: str) -> dict[str, Any]:
    try:
        boards, fetch_ok = fetch_em_stock_boards_result(code)
        if not fetch_ok:
            return {
                "ok": False,
                "code": code,
                "error": "fetch_failed",
                "skipped": True,
            }
        stats = reconcile_stock_em_boards(code, boards)
        return {
            "ok": True,
            "code": code,
            "boards": len(boards),
            **stats,
        }
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": code, "error": str(e)}


def run_em_catalog_sync() -> dict[str, Any]:
    """仅同步东财概念资金流目录 + 行业目录。"""
    started = time.time()
    _set_progress(
        active=True,
        phase="probe",
        mode="catalog",
        done=0,
        total=0,
        ok_count=0,
        failed=0,
        tagged=0,
        removed=0,
        skipped=0,
        message="并行探测概念/行业总页数…",
        last_error=None,
    )

    # 并行探测两边页数：更快，且一开始就得到完整 total
    probes: dict[str, dict[str, Any]] = {}

    def _probe_one(board_type: str) -> tuple[str, dict[str, Any]]:
        label = "概念" if board_type == "concept" else "行业"
        try:
            return board_type, probe_em_board_catalog(board_type)
        except Exception as e:  # noqa: BLE001
            _log.warning("em probe %s failed: %s", board_type, e)
            return board_type, {
                "board_type": board_type,
                "label": label,
                "total_hint": 0,
                "total_pages": 0,
                "probe": None,
            }

    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(_probe_one, bt) for bt in ("concept", "industry")]
        for fut in as_completed(futs):
            board_type, row = fut.result()
            probes[board_type] = row
            done_n = len(probes)
            _set_progress(
                phase="probe",
                done=done_n,
                total=2,
                message=(
                    f"探测进度 {done_n}/2 · "
                    f"{row.get('label')} "
                    f"{int(row.get('total_pages') or 0)} 页"
                    f"（{int(row.get('total_hint') or 0)} 条）"
                ),
            )

    concept_pages = int(probes["concept"].get("total_pages") or 0)
    industry_pages = int(probes["industry"].get("total_pages") or 0)
    grand_total = max(0, concept_pages) + max(0, industry_pages)
    _set_progress(
        phase="catalog",
        done=0,
        total=grand_total,
        message=(
            f"探测完成：概念 {concept_pages} 页"
            f"（{int(probes['concept'].get('total_hint') or 0)} 条）"
            f" + 行业 {industry_pages} 页"
            f"（{int(probes['industry'].get('total_hint') or 0)} 条），开始拉取"
        ),
    )

    catalogs: list[dict[str, Any]] = []
    catalog_counts: dict[str, int] = {}
    page_offset = 0
    stage_pages = {"concept": concept_pages, "industry": industry_pages}

    def _on_page(info: dict[str, Any]) -> None:
        nonlocal grand_total
        page = int(info.get("page") or 0)
        total_pages = int(info.get("total_pages") or 0)
        fetched = int(info.get("fetched") or 0)
        label = str(info.get("label") or "")
        board_type = str(info.get("board_type") or "")
        if bool(info.get("probing")) or page <= 0:
            return
        # 某阶段实际页数变大时，整体 total 跟着涨
        if board_type in stage_pages and total_pages > stage_pages[board_type]:
            delta = total_pages - stage_pages[board_type]
            stage_pages[board_type] = total_pages
            grand_total += delta
        done = page_offset + page
        _set_progress(
            done=done,
            total=max(grand_total, done),
            message=f"东财{label}目录第 {page}/{total_pages or '?'} 页 · 已收 {fetched}",
        )

    for board_type in ("concept", "industry"):
        try:
            part = fetch_em_board_catalog(
                board_type,
                on_progress=_on_page,
                probe=probes.get(board_type),
            )
            catalogs.extend(part)
            catalog_counts[board_type] = len(part)
            # 下一阶段从本阶段实际完成页数接着算
            page_offset = int(_progress.get("done") or page_offset)
            if board_type == "concept":
                stage_pages["concept"] = page_offset
                grand_total = page_offset + int(stage_pages.get("industry") or 0)
            else:
                grand_total = page_offset
            _set_progress(done=page_offset, total=max(grand_total, page_offset))
            _log.info("em catalog %s: %s", board_type, len(part))
        except Exception as e:  # noqa: BLE001
            catalog_counts[board_type] = 0
            _log.warning("em catalog %s failed: %s", board_type, e)

    n_cat = save_board_catalog(catalogs) if catalogs else 0
    finished = time.time()
    result = {
        "catalog": n_cat,
        "catalog_counts": catalog_counts,
        "stocks": 0,
        "ok": 0,
        "failed": 0,
        "skipped": 0,
        "tagged": 0,
        "removed": 0,
        "empty_boards": 0,
        "elapsed_sec": round(finished - started, 1),
        "mode": "catalog",
        "samples": [],
        "note": "东财概念资金流目录+行业目录已入库（未同步个股 F10）",
    }
    final_done = int(_progress.get("done") or 0)
    final_total = int(_progress.get("total") or final_done or 1)
    _set_progress(
        active=False,
        phase="done",
        mode="catalog",
        done=final_total,
        total=final_total,
        ok_count=n_cat,
        failed=0,
        skipped=0,
        tagged=0,
        removed=0,
        message=(
            f"东财目录同步完成 · 概念 {catalog_counts.get('concept', 0)} · "
            f"行业 {catalog_counts.get('industry', 0)}"
        ),
        synced_at=finished,
        last_error=None,
    )
    return result


def run_em_stocks_sync(*, delay: float = 0.05, workers: int = 6) -> dict[str, Any]:
    """仅同步全库个股东财所属板块（F10），不拉目录。"""
    started = time.time()
    codes = list_cn_codes()
    total = len(codes)
    _set_progress(
        active=True,
        phase="stocks",
        mode="stocks",
        done=0,
        total=total,
        ok_count=0,
        failed=0,
        tagged=0,
        removed=0,
        skipped=0,
        message=f"同步个股东财板块 0/{total}",
        last_error=None,
    )

    ok = 0
    failed = 0
    skipped = 0
    tagged = 0
    removed = 0
    empty = 0
    done = 0
    samples: list[dict[str, Any]] = []

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = {pool.submit(_sync_one_stock, c): c for c in codes}
        for fut in as_completed(futures):
            done += 1
            row = fut.result()
            if row.get("ok"):
                ok += 1
                tagged += int(row.get("added") or 0)
                removed += int(row.get("removed") or 0)
                if int(row.get("boards") or 0) == 0:
                    empty += 1
                if len(samples) < 30 and (
                    int(row.get("added") or 0) or int(row.get("removed") or 0)
                ):
                    samples.append(row)
            elif row.get("skipped"):
                skipped += 1
            else:
                failed += 1
                if len(samples) < 40:
                    samples.append(row)
            if done % 20 == 0 or done == total:
                _set_progress(
                    done=done,
                    total=total,
                    ok_count=ok,
                    failed=failed,
                    skipped=skipped,
                    tagged=tagged,
                    removed=removed,
                    message=(
                        f"同步个股东财板块 {done}/{total} · "
                        f"新增 {tagged} · 移除 {removed} · 跳过 {skipped}"
                    ),
                )
            if delay > 0:
                time.sleep(delay / max(1, workers))

    finished = time.time()
    result = {
        "catalog": 0,
        "catalog_counts": {},
        "stocks": total,
        "ok": ok,
        "failed": failed,
        "skipped": skipped,
        "tagged": tagged,
        "removed": removed,
        "empty_boards": empty,
        "elapsed_sec": round(finished - started, 1),
        "mode": "stocks",
        "samples": samples[:30],
        "note": "仅个股 F10 所属板块严格对齐；未刷新概念/行业目录",
    }
    _set_progress(
        active=False,
        phase="done",
        mode="stocks",
        done=total,
        total=total,
        ok_count=ok,
        failed=failed,
        skipped=skipped,
        tagged=tagged,
        removed=removed,
        message="东财概念个股同步完成",
        synced_at=finished,
        last_error=None,
    )
    return result


def run_em_board_sync(
    *,
    delay: float = 0.05,
    workers: int = 6,
    catalog_only: bool = False,
    stocks_only: bool = False,
) -> dict[str, Any]:
    """兼容旧入口：可只跑目录 / 只跑个股 / 两者串联。"""
    if stocks_only:
        return run_em_stocks_sync(delay=delay, workers=workers)
    if catalog_only:
        return run_em_catalog_sync()
    catalog_result = run_em_catalog_sync()
    stocks_result = run_em_stocks_sync(delay=delay, workers=workers)
    return {
        **stocks_result,
        "catalog": catalog_result.get("catalog") or 0,
        "catalog_counts": catalog_result.get("catalog_counts") or {},
        "mode": "all",
        "note": "东财目录+个股 F10 板块严格对齐；列表/详情优先读库",
        "elapsed_sec": round(
            float(catalog_result.get("elapsed_sec") or 0)
            + float(stocks_result.get("elapsed_sec") or 0),
            1,
        ),
    }


def _start_worker(target: Any, *, name: str) -> dict[str, Any]:
    global _thread
    with _sync_lock:
        if _progress.get("active") and _thread and _thread.is_alive():
            return {
                "ok": True,
                "started": False,
                "reason": "already_running",
                **get_progress(),
            }

        def _run() -> None:
            try:
                target()
            except Exception as e:  # noqa: BLE001
                _log.exception("em board sync crashed")
                _set_progress(
                    active=False,
                    phase="error",
                    last_error=str(e),
                    message="东财板块/概念同步失败",
                )

        t = threading.Thread(target=_run, name=name, daemon=True)
        _thread = t
        t.start()
    return {"ok": True, "started": True, **get_progress()}


def start_em_catalog_sync() -> dict[str, Any]:
    return _start_worker(run_em_catalog_sync, name="em-board-catalog-sync")


def start_em_stocks_sync(*, delay: float = 0.05) -> dict[str, Any]:
    return _start_worker(
        lambda: run_em_stocks_sync(delay=delay),
        name="em-board-stocks-sync",
    )


def start_em_board_sync(
    *,
    delay: float = 0.05,
    catalog_only: bool = False,
    stocks_only: bool = False,
) -> dict[str, Any]:
    """兼容旧调用。"""
    if stocks_only:
        return start_em_stocks_sync(delay=delay)
    if catalog_only:
        return start_em_catalog_sync()
    return _start_worker(
        lambda: run_em_board_sync(delay=delay, catalog_only=False, stocks_only=False),
        name="em-board-sync",
    )
