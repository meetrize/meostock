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
from concurrent.futures import ThreadPoolExecutor, as_completed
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
    "limit_up_count,fund_flow,stocks,core_stocks,top_n_stocks"
)

# 列表页实时补行情：plate_id -> (fetched_at, fields)
_live_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_live_lock = threading.Lock()
_LIVE_TTL_SEC = 45.0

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
    from xuangubao.gate import ensure_enabled

    ensure_enabled()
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


def _leader_from_row(row: dict[str, Any]) -> tuple[str | None, float | None, str | None]:
    """从 top_n_stocks 取领涨股名称 / 涨幅(%) / 代码。"""
    block = row.get("top_n_stocks")
    items = block.get("items") if isinstance(block, dict) else None
    if not isinstance(items, list) or not items:
        return None, None, None
    top = items[0] if isinstance(items[0], dict) else None
    if not top:
        return None, None, None
    name = str(top.get("stock_chi_name") or "").strip() or None
    chg = _pct_to_percent(top.get("change_percent"))
    sym = str(top.get("symbol") or "").strip().upper()
    code = None
    if sym:
        m = re.match(r"^(\d{6})\.(SS|SH|SZ|BJ)$", sym)
        code = m.group(1) if m else (pure_a_share_code(sym) or None)
    return name, chg, code


def _quote_fields_from_row(row: dict[str, Any]) -> dict[str, Any]:
    """plate/data 单条 → 列表卡片字段。"""
    chg = _pct_to_percent(row.get("core_avg_pcp"))
    fund_flow = row.get("fund_flow")
    try:
        fund_flow_f = float(fund_flow) if fund_flow is not None else None
    except (TypeError, ValueError):
        fund_flow_f = None
    zjjlr = (fund_flow_f / 1e8) if fund_flow_f is not None else None
    leader, leader_chg, leader_code = _leader_from_row(row)
    stocks = row.get("stocks")
    if not isinstance(stocks, list):
        stocks = row.get("core_stocks") if isinstance(row.get("core_stocks"), list) else []
    member_count = len([s for s in stocks if str(s).strip()]) or None
    return {
        "changePercent": chg,
        "riseCount": row.get("rise_count"),
        "fallCount": row.get("fall_count"),
        "stayCount": row.get("stay_count"),
        "limitUpCount": row.get("limit_up_count"),
        "fundFlow": fund_flow_f,
        "zjjlr": zjjlr,
        "memberCount": member_count,
        "companyCount": member_count,
        "leadingStock": leader,
        "leadingStockChangePercent": leader_chg,
        "leadingStockCode": leader_code,
        "plate_name": str(row.get("plate_name") or "").strip() or None,
    }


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
    from xuangubao.gate import XgbDisabledError, get_status, is_enabled

    if not is_enabled():
        st = get_status()
        msg = st.get("message") or "选股宝模块已暂停"
        _set_progress(
            active=False,
            phase="skipped",
            message=msg,
            last_error=None,
        )
        return {
            "ok": True,
            "skipped": True,
            "reason": "xgb_disabled",
            "error_code": XgbDisabledError.error_code,
            "message": msg,
        }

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
            qf = _quote_fields_from_row(row)
            stocks = row.get("stocks")
            if not isinstance(stocks, list):
                stocks = row.get("core_stocks") if isinstance(row.get("core_stocks"), list) else []
            symbols = [str(s).strip() for s in stocks if str(s).strip()]
            cn_codes = []
            for sym in symbols:
                cn = _yahoo_to_cn(sym)
                if cn:
                    cn_codes.append(cn)
            member_count = len(cn_codes) or qf.get("memberCount")
            extra = {
                "plate_id": pid,
                "changePercent": qf.get("changePercent"),
                "riseCount": qf.get("riseCount"),
                "fallCount": qf.get("fallCount"),
                "stayCount": qf.get("stayCount"),
                "limitUpCount": qf.get("limitUpCount"),
                "fundFlow": qf.get("fundFlow"),
                "zjjlr": qf.get("zjjlr"),
                "memberCount": member_count,
                "companyCount": member_count,
                "leadingStock": qf.get("leadingStock"),
                "leadingStockChangePercent": qf.get("leadingStockChangePercent"),
                "leadingStockCode": qf.get("leadingStockCode"),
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


def _plate_id_of_item(item: dict[str, Any]) -> str:
    code = str(item.get("code") or "").strip()
    if code.lower().startswith("xgb:"):
        pid = code.split(":", 1)[1].strip()
        return pid if pid.isdigit() else ""
    if code.isdigit():
        return code
    return ""


def fetch_live_quotes(plate_ids: list[str]) -> dict[str, dict[str, Any]]:
    """批量拉 plate/data 行情，带短缓存；返回 plate_id → 列表字段。"""
    now = time.time()
    ids = [p for p in plate_ids if str(p).isdigit()]
    if not ids:
        return {}
    out: dict[str, dict[str, Any]] = {}
    missing: list[str] = []
    with _live_lock:
        for pid in ids:
            hit = _live_cache.get(pid)
            if hit and now - hit[0] <= _LIVE_TTL_SEC:
                out[pid] = dict(hit[1])
            else:
                missing.append(pid)
    chunks = [missing[i : i + 40] for i in range(0, len(missing), 40)]
    if not chunks:
        return out

    def _one(chunk: list[str]) -> dict[str, dict[str, Any]]:
        try:
            batch = fetch_plate_data_batch(chunk)
        except Exception as e:  # noqa: BLE001
            _log.warning("xgb live quote batch failed: %s", e)
            return {}
        local: dict[str, dict[str, Any]] = {}
        for pid in chunk:
            row = batch.get(pid) or {}
            if not row:
                continue
            local[pid] = _quote_fields_from_row(row)
        return local

    workers = min(8, len(chunks))
    stamped = time.time()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_one, c) for c in chunks]
        for fut in as_completed(futs):
            part = fut.result() or {}
            if not part:
                continue
            with _live_lock:
                for pid, fields in part.items():
                    _live_cache[pid] = (stamped, fields)
                    out[pid] = dict(fields)
    return out


def enrich_xgb_board_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """用实时 plate/data 覆盖选股宝列表的涨幅 / 涨跌家数 / 涨停 / 资金 / 领涨。"""
    if not items:
        return items
    from xuangubao.gate import is_enabled

    if not is_enabled():
        return items
    pids = []
    seen: set[str] = set()
    for it in items:
        pid = _plate_id_of_item(it)
        if pid and pid not in seen:
            seen.add(pid)
            pids.append(pid)
    quotes = fetch_live_quotes(pids)
    if not quotes:
        return items
    for it in items:
        pid = _plate_id_of_item(it)
        q = quotes.get(pid)
        if not q:
            continue
        for key in (
            "changePercent",
            "riseCount",
            "fallCount",
            "stayCount",
            "limitUpCount",
            "fundFlow",
            "zjjlr",
            "leadingStock",
            "leadingStockChangePercent",
            "leadingStockCode",
        ):
            if q.get(key) is not None:
                it[key] = q.get(key)
        if q.get("memberCount") is not None and it.get("memberCount") is None:
            it["memberCount"] = q.get("memberCount")
        it["quoteSource"] = "xgb_plate_data_live"
        it["statsSource"] = "xgb_plate_data_live"
    items.sort(
        key=lambda x: (
            x.get("changePercent") is not None,
            x.get("changePercent") if x.get("changePercent") is not None else -1e18,
            str(x.get("name") or ""),
        ),
        reverse=True,
    )
    for i, row in enumerate(items, start=1):
        row["rank"] = i
    return items


def start_xgb_concept_sync(*, with_members: bool = True) -> dict[str, Any]:
    from xuangubao.gate import XgbDisabledError, get_status, is_enabled

    if not is_enabled():
        st = get_status()
        return {
            "ok": False,
            "started": False,
            "reason": "xgb_disabled",
            "error_code": XgbDisabledError.error_code,
            "error": st.get("message") or "选股宝模块已暂停",
            **dict(_progress),
        }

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
