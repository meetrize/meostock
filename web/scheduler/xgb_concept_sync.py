"""选股宝概念目录同步。

数据源：
1. flash-api /api/plate/rank — 全量 plate_id
2. flash-api /api/plate/data — 名称 / 涨跌幅 / 涨跌家数 / 资金流 / 成分代码

写入 board_catalog(source=xuangubao) + stock_board_map(sources 含 xuangubao)。
定时：每天 23:00；板块页可手动触发。
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from cache.board_concepts import (
    concept_name_key,
    pure_a_share_code,
    save_board_catalog,
    upsert_stock_concept_source,
)
from cache.db import _lock, get_conn, init_db

_log = logging.getLogger("scheduler.xgb-concept")

_RANK_URL = "https://flash-api.xuangubao.cn/api/plate/rank"
_DATA_URL = "https://flash-api.xuangubao.cn/api/plate/data"
_FIELDS = (
    "plate_name,core_avg_pcp,rise_count,fall_count,stay_count,"
    "limit_up_count,fund_flow,stocks,core_stocks"
)

_sync_lock = threading.Lock()
_progress: dict[str, Any] = {
    "active": False,
    "phase": "",
    "mode": "catalog",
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
    "catalog_count": 0,
    "member_links": 0,
}
_thread: threading.Thread | None = None


def get_progress() -> dict[str, Any]:
    with _sync_lock:
        return dict(_progress)


def _set_progress(**kwargs: Any) -> None:
    with _sync_lock:
        _progress.update(kwargs)


def _http_get_json(url: str, *, timeout: float = 30.0) -> Any:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; mootdx-xgb-concept/0.1)",
            "Accept": "application/json",
            "Referer": "https://xuangubao.cn/zhutiku",
            "Origin": "https://xuangubao.cn",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    return json.loads(raw)


def _yahoo_to_cn(symbol: str) -> str:
    s = (symbol or "").strip().upper()
    m = re.match(r"^(\d{6})\.(SS|SH|SZ|BJ)$", s)
    if m:
        code, exch = m.group(1), m.group(2)
        if exch in ("SS", "SH"):
            return f"sh{code}"
        if exch == "BJ":
            return f"bj{code}"
        return f"sz{code}"
    pure = pure_a_share_code(s)
    if not pure or len(pure) != 6:
        return ""
    if pure.startswith(("5", "6", "9")):
        return f"sh{pure}"
    if pure.startswith(("4", "8")) or pure.startswith("92"):
        return f"bj{pure}"
    return f"sz{pure}"


def _pct_to_percent(raw: Any) -> float | None:
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return None
    if abs(v) < 1.5:
        return v * 100.0
    return v


def fetch_all_plate_ids() -> list[str]:
    url = f"{_RANK_URL}?{urllib.parse.urlencode({'count': 10000, 'field': 'core_avg_pcp'})}"
    payload = _http_get_json(url)
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise ValueError("unexpected plate/rank payload")
    out: list[str] = []
    seen: set[str] = set()
    for x in data:
        pid = str(x).strip()
        if pid.isdigit() and pid not in seen:
            seen.add(pid)
            out.append(pid)
    return out


def fetch_plate_data_batch(plate_ids: list[str]) -> dict[str, dict[str, Any]]:
    ids = [p for p in plate_ids if p.isdigit()]
    if not ids:
        return {}
    url = (
        f"{_DATA_URL}?"
        + urllib.parse.urlencode({"plates": ",".join(ids), "fields": _FIELDS})
    )
    payload = _http_get_json(url)
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for k, v in data.items():
        if isinstance(v, dict):
            out[str(k)] = v
    return out


def _replace_xgb_members_for_plate(
    *,
    name: str,
    name_key: str,
    cn_codes: list[str],
) -> dict[str, int]:
    """按概念严格对齐 xuangubao 成份：多删少补（只动 xuangubao 来源）。"""
    name = str(name or "").strip()
    key = str(name_key or "").strip() or concept_name_key(name)
    if not name or not key:
        return {"added": 0, "removed": 0, "kept": 0}

    desired = {c for c in (pure_a_share_code(x) for x in cn_codes) if c}
    init_db()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT code, sources_json FROM stock_board_map
            WHERE name_key = ? AND kind = 'concept'
            """,
            (key,),
        ).fetchall()

    current_xgb: set[str] = set()
    for r in rows:
        try:
            sources = json.loads(r["sources_json"] or "[]")
        except json.JSONDecodeError:
            sources = []
        if not isinstance(sources, list):
            sources = []
        srcs = [str(s).lower() for s in sources if str(s).strip()]
        if "xuangubao" in srcs:
            current_xgb.add(str(r["code"]))

    added = 0
    kept = 0
    removed = 0
    for code in desired:
        if code in current_xgb:
            kept += 1
        if upsert_stock_concept_source(
            code, name=name, source="xuangubao", kind="concept"
        ):
            if code not in current_xgb:
                added += 1

    for code in current_xgb - desired:
        # 仅去掉 xuangubao 来源
        from cache.board_concepts import remove_stock_concept_source

        if remove_stock_concept_source(
            code, name=name, name_key=key, source="xuangubao", kind="concept"
        ):
            removed += 1

    return {"added": added, "removed": removed, "kept": kept}


def run_xgb_concept_sync(*, with_members: bool = True) -> dict[str, Any]:
    """同步选股宝全概念目录；默认同时写入成份映射。"""
    started = time.time()
    _set_progress(
        active=True,
        phase="rank",
        mode="catalog",
        done=0,
        total=0,
        ok_count=0,
        failed=0,
        tagged=0,
        removed=0,
        skipped=0,
        message="拉取选股宝概念 ID…",
        last_error=None,
        catalog_count=0,
        member_links=0,
    )
    try:
        ids = fetch_all_plate_ids()
    except Exception as e:  # noqa: BLE001
        _set_progress(
            active=False,
            phase="error",
            message=f"rank 失败: {e}",
            last_error=str(e),
        )
        return {"ok": False, "error": str(e)}

    total_batches = (len(ids) + 39) // 40
    _set_progress(
        phase="catalog",
        total=len(ids),
        done=0,
        message=f"拉取概念详情 0/{len(ids)}…",
    )

    catalog_rows: list[dict[str, Any]] = []
    plate_members: list[tuple[str, str, list[str]]] = []  # name, name_key, cn_codes
    failed = 0
    done = 0

    for i in range(0, len(ids), 40):
        chunk = ids[i : i + 40]
        try:
            batch = fetch_plate_data_batch(chunk)
        except Exception as e:  # noqa: BLE001
            failed += len(chunk)
            _log.warning("xgb plate/data batch failed: %s", e)
            done += len(chunk)
            _set_progress(
                done=done,
                failed=failed,
                message=f"拉取概念详情 {done}/{len(ids)}（部分失败）…",
            )
            continue

        for pid in chunk:
            row = batch.get(pid) or {}
            name = str(row.get("plate_name") or "").strip()
            if not name:
                failed += 1
                done += 1
                continue
            code = f"xgb:{pid}"
            nk = concept_name_key(name)
            chg = _pct_to_percent(row.get("core_avg_pcp"))
            fund_flow = row.get("fund_flow")
            try:
                fund_flow_f = float(fund_flow) if fund_flow is not None else None
            except (TypeError, ValueError):
                fund_flow_f = None
            zjjlr = (fund_flow_f / 1e8) if fund_flow_f is not None else None
            stocks = row.get("stocks")
            if not isinstance(stocks, list):
                stocks = row.get("core_stocks") if isinstance(row.get("core_stocks"), list) else []
            symbols = [str(s).strip() for s in stocks if str(s).strip()]
            cn_codes = []
            for sym in symbols:
                cn = _yahoo_to_cn(sym)
                if cn:
                    cn_codes.append(cn)
            member_count = len(cn_codes) or None
            extra = {
                "plate_id": pid,
                "changePercent": chg,
                "riseCount": row.get("rise_count"),
                "fallCount": row.get("fall_count"),
                "stayCount": row.get("stay_count"),
                "limitUpCount": row.get("limit_up_count"),
                "fundFlow": fund_flow_f,
                "zjjlr": zjjlr,
                "memberCount": member_count,
                "companyCount": member_count,
                "quote_source": "xgb_plate_data",
                "stocks": symbols[:80],
            }
            catalog_rows.append(
                {
                    "source": "xuangubao",
                    "kind": "concept",
                    "code": code,
                    "name": name,
                    "name_key": nk,
                    "extra": extra,
                }
            )
            if with_members and cn_codes:
                plate_members.append((name, nk, cn_codes))
            done += 1

        _set_progress(
            done=done,
            failed=failed,
            ok_count=len(catalog_rows),
            message=f"拉取概念详情 {done}/{len(ids)} · 批 {i // 40 + 1}/{total_batches}",
        )

    n_cat = save_board_catalog(catalog_rows)
    _set_progress(
        phase="members" if with_members else "done",
        catalog_count=n_cat,
        message=f"目录已写入 {n_cat}，开始对齐成份…" if with_members else f"完成，目录 {n_cat}",
        done=0,
        total=len(plate_members) if with_members else n_cat,
    )

    member_links = 0
    removed = 0
    if with_members and plate_members:
        for idx, (name, nk, codes) in enumerate(plate_members, start=1):
            stats = _replace_xgb_members_for_plate(name=name, name_key=nk, cn_codes=codes)
            member_links += int(stats.get("added") or 0) + int(stats.get("kept") or 0)
            removed += int(stats.get("removed") or 0)
            if idx % 20 == 0 or idx == len(plate_members):
                _set_progress(
                    done=idx,
                    tagged=member_links,
                    removed=removed,
                    message=f"对齐成份 {idx}/{len(plate_members)}…",
                )

    elapsed = round(time.time() - started, 1)
    _set_progress(
        active=False,
        phase="done",
        done=n_cat,
        total=n_cat,
        ok_count=n_cat,
        failed=failed,
        tagged=member_links,
        removed=removed,
        catalog_count=n_cat,
        member_links=member_links,
        synced_at=time.time(),
        message=f"完成：概念 {n_cat} · 成份链 {member_links} · {elapsed}s",
        last_error=None,
    )
    return {
        "ok": True,
        "catalog_count": n_cat,
        "member_links": member_links,
        "removed": removed,
        "failed": failed,
        "elapsed_sec": elapsed,
    }


def start_xgb_concept_sync(*, with_members: bool = True) -> dict[str, Any]:
    global _thread
    with _sync_lock:
        if _progress.get("active"):
            return {"ok": True, "started": False, "reason": "already_running", **dict(_progress)}

        def _run() -> None:
            try:
                run_xgb_concept_sync(with_members=with_members)
            except Exception as e:  # noqa: BLE001
                _log.exception("xgb concept sync crashed")
                _set_progress(
                    active=False,
                    phase="error",
                    message=str(e),
                    last_error=str(e),
                )

        _thread = threading.Thread(target=_run, name="xgb-concept-sync", daemon=True)
        _thread.start()
    return {"ok": True, "started": True, **get_progress()}
