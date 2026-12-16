"""本地行情缓存 HTTP API。"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from cache import kline_models, models
from cache.providers.kline_fetch import (
    fetch_cn_intraday_day,
    fetch_kline_bars,
    fetch_kline_bars_before,
    normalize_period,
    normalize_symbol,
    parse_intraday_date,
    patch_daily_live_bar,
)
from cache.providers.lazy_markets import enrich_index_quotes
from cache import board_concepts as board_concepts_mod
from cache.sync_worker import (
    enqueue,
    get_progress,
    is_syncing,
    start_sync,
    start_sync_all,
    sync_now,
)
from cache.ttl import (
    daily_bars_missing_today,
    daily_bars_multi_day_gap,
    daily_bars_need_live_patch,
    is_stale,
    kline_is_stale,
    kline_ttl_seconds,
    normalize_mode,
    should_auto_sync,
    ttl_seconds,
)

router = APIRouter(prefix="/api/cache", tags=["quote-cache"])
_log = logging.getLogger("quote-cache")

_ENABLED = os.environ.get("QUOTE_CACHE_ENABLED", "1").strip() not in ("0", "false", "False")

# K 线后台刷新去重（market, symbol, period）
_kline_bg_lock = threading.Lock()
_kline_bg_inflight: set[tuple[str, str, str]] = set()
_portal_live_lock = threading.Lock()
_portal_live_inflight = False


def _serialize_kline_bar(b: dict[str, Any], *, slim: bool = False) -> dict[str, Any]:
    """对外 K 线字段。slim=True 时仅 timestamp/close/volume（portal 面积图）。"""
    if slim:
        return {
            "timestamp": b["timestamp"],
            "close": b["close"],
            "volume": b.get("volume") or 0,
        }
    out: dict[str, Any] = {
        "timestamp": b["timestamp"],
        "open": b["open"],
        "high": b["high"],
        "low": b["low"],
        "close": b["close"],
        "volume": b.get("volume") or 0,
    }
    amt = b.get("amount")
    if amt is not None and amt != "":
        try:
            out["amount"] = float(amt)
        except (TypeError, ValueError):
            pass
    return out


def _serialize_bars(
    bars: list[dict[str, Any]], *, slim: bool = False, max_bars: int | None = None
) -> list[dict[str, Any]]:
    seq = bars
    if max_bars is not None and max_bars > 0 and len(seq) > max_bars:
        seq = seq[-max_bars:]
    return [_serialize_kline_bar(b, slim=slim) for b in seq]


def _refresh_kline_background(norm: dict[str, str], period_n: str) -> None:
    """有旧缓存时的后台拉网落库（不阻塞 HTTP）。"""
    market = norm["market"]
    sym = norm["symbol"]
    key = (market, sym, period_n)
    try:
        fresh, fetch_name, fetch_source = fetch_kline_bars(norm, period_n)
        if fresh:
            # upsert 最近窗，保留已向前加载的更早历史
            kline_models.upsert_kline_bars(
                market,
                sym,
                period_n,
                fresh,
                source=fetch_source,
                name=fetch_name,
                touch_as_of=True,
            )
    except Exception as e:
        _log.warning("kline bg refresh failed %s/%s %s: %s", market, sym, period_n, e)
    finally:
        with _kline_bg_lock:
            _kline_bg_inflight.discard(key)


def _schedule_kline_bg(norm: dict[str, str], period_n: str) -> bool:
    market = norm["market"]
    sym = norm["symbol"]
    key = (market, sym, period_n)
    with _kline_bg_lock:
        if key in _kline_bg_inflight:
            return False
        _kline_bg_inflight.add(key)
    th = threading.Thread(
        target=_refresh_kline_background,
        args=(norm, period_n),
        name=f"kline-bg-{market}-{sym}-{period_n}",
        daemon=True,
    )
    th.start()
    return True


def _portal_live_batch_worker(norms: list[dict[str, str]], period_n: str) -> None:
    """Portal 批量后台补当日：串行限流，避免 26 路同时打网。"""
    global _portal_live_inflight
    try:
        for norm in norms:
            market = norm["market"]
            sym = norm["symbol"]
            try:
                bars = kline_models.read_kline_bars(market, sym, period_n)
                if not bars:
                    fresh, name, source = fetch_kline_bars(norm, period_n)
                    if fresh:
                        kline_models.upsert_kline_bars(
                            market,
                            sym,
                            period_n,
                            fresh,
                            source=source,
                            name=name,
                            touch_as_of=True,
                        )
                    continue
                if daily_bars_multi_day_gap(market, bars, symbol=sym):
                    _schedule_kline_bg(norm, period_n)
                    continue
                if not daily_bars_need_live_patch(market, bars, symbol=sym):
                    continue
                patched, patch_name, changed = patch_daily_live_bar(norm, bars)
                if not changed:
                    continue
                tail_n = 12 if market in ("yf", "futures") else 5
                kline_models.upsert_kline_bars(
                    market,
                    sym,
                    period_n,
                    patched[-tail_n:],
                    source="portal-live",
                    name=patch_name,
                    touch_as_of=True,
                )
            except Exception as e:  # noqa: BLE001
                _log.warning(
                    "portal live batch fail %s/%s: %s", market, sym, e
                )
    finally:
        with _portal_live_lock:
            _portal_live_inflight = False


def _schedule_portal_live_batch(norms: list[dict[str, str]], period_n: str) -> bool:
    global _portal_live_inflight
    if not norms:
        return False
    with _portal_live_lock:
        if _portal_live_inflight:
            return False
        _portal_live_inflight = True
    th = threading.Thread(
        target=_portal_live_batch_worker,
        args=(list(norms), period_n),
        name="portal-kline-live-batch",
        daemon=True,
    )
    th.start()
    return True


class ModeBody(BaseModel):
    mode: str = Field(..., description="speed|balanced|realtime")


class SyncBody(BaseModel):
    market: str
    force: bool = True
    # 默认后台入队（不挡 UI）；False=阻塞跑完（兼容旧脚本）
    background: bool = True


class SyncAllBody(BaseModel):
    force: bool = True
    markets: list[str] | None = None
    lanes: list[str] | None = None  # em-sina | lazy-catalog | yfinance


class ClearBody(BaseModel):
    market: str | None = None
    what: str = "snapshot"  # snapshot|all


class UpsertBody(BaseModel):
    market: str
    items: list[dict[str, Any]] = Field(default_factory=list)
    source: str = "client"


class SourceBody(BaseModel):
    source: str = Field(..., description="auto|local|network")


class KlineWarmupBody(BaseModel):
    """预热本地 K 线缓存（默认门户期货主连日线）。"""

    symbols: list[str] | None = None  # 如 ["fut:AUM","fut:SCM"]；空则用默认清单
    period: str = "1d"
    force: bool = False


class KlineBatchBody(BaseModel):
    """Portal 面积图批量日 K。"""

    symbols: list[str] = Field(default_factory=list)
    period: str = "1d"
    max_bars: int = 60
    defer_live: bool = True
    cache_only: bool = False
    slim: bool = True


class KlineBulkSyncBody(BaseModel):
    """日 K 入库（约半年，默认 ≥120 根交易日）。cn=全 A；us=精选池（非全市场）。"""

    market: str = "cn"  # cn | us
    period: str = "1d"
    min_bars: int = 120
    force: bool = False
    concurrency: int = 3
    max_symbols: int | None = None  # 调试可截断


class GcBody(BaseModel):
    max_age_days: float = 30.0
    # 全量日 K 入库后可达近 6000 组，默认放宽以免误删
    max_series: int = 10000


def _market_key(market: str) -> str:
    m = (market or "").strip()
    if m.lower().startswith("yf:"):
        return "yf:" + m[3:].upper()
    return m.lower()


def _parse_codes(codes: str | None) -> list[str] | None:
    if not codes or not str(codes).strip():
        return None
    parts = [p.strip() for p in str(codes).replace(";", ",").split(",")]
    out = [p for p in parts if p]
    return out or None


@router.get("/status")
def cache_status() -> JSONResponse:
    if not _ENABLED:
        return JSONResponse(
            {
                "ok": True,
                "enabled": False,
                "mode": models.get_mode(),
                "quote_source": models.get_quote_source(),
                "markets": [],
            }
        )
    payload = models.dump_status(models.get_mode())
    payload["enabled"] = True
    payload["syncing"] = is_syncing()
    return JSONResponse(payload)


@router.get("/snapshot")
def cache_snapshot(
    market: str = Query(..., description="cn|hk|us|fund|index|futures|yf:COMMODITIES"),
    force: int = Query(0, description="1=强制同步"),
    mode: str | None = Query(None, description="可选覆盖全局模式"),
    codes: str | None = Query(None, description="逗号分隔，过滤 code/kline_symbol"),
    slim: int = Query(
        1,
        description="1=列表瘦身（省略 null 与多余字段，默认）；0=完整字段",
    ),
) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)

    market = _market_key(market)
    active_mode = normalize_mode(mode) if mode else models.get_mode()
    quote_source = models.get_quote_source()
    code_list = _parse_codes(codes)
    use_slim = bool(slim)
    models.set_config("last_market", market)

    meta = models.get_market_meta(market)
    # 用 row_count 判断是否有缓存，避免为 need_sync 再全表读一遍
    has_cache = models.snapshot_row_count(market) > 0
    items = (
        models.read_snapshot(market, codes=code_list, slim=use_slim)
        if code_list
        else models.read_snapshot(market, slim=use_slim)
    )
    now = time.time()
    as_of = float(meta["snapshot_as_of"]) if meta and meta.get("snapshot_as_of") else None
    synced_at = float(meta["snapshot_synced_at"]) if meta and meta.get("snapshot_synced_at") else None
    age = (now - as_of) if as_of is not None else None
    stale = is_stale(age, active_mode, market)
    syncing = is_syncing(market)
    source = (meta or {}).get("source")

    # local：不入队；按码查询不因 network 每次强制全市场同步（自选轮询会拖垮读锁）
    allow_net = quote_source != "local"
    need_sync = False
    if allow_net:
        if code_list:
            need_sync = bool(force) or (not has_cache) or (stale and should_auto_sync(active_mode))
        elif quote_source == "network":
            need_sync = bool(force) or (not has_cache) or should_auto_sync(active_mode)
        else:
            need_sync = bool(force) or (not has_cache) or (stale and should_auto_sync(active_mode))

    # 无缓存：后台入队后立即返回（先本地秒开语义），不再阻塞等待最多 8s
    if not has_cache:
        if allow_net and not is_syncing(market):
            enqueue(market, force=True, priority=0)
        meta = models.get_market_meta(market)
        as_of = float(meta["snapshot_as_of"]) if meta and meta.get("snapshot_as_of") else None
        synced_at = float(meta["snapshot_synced_at"]) if meta and meta.get("snapshot_synced_at") else None
        age = (time.time() - as_of) if as_of is not None else None
        stale = True
        syncing = is_syncing(market) or (meta or {}).get("sync_state") == "running"
        source = (meta or {}).get("source")
        items = (
            models.read_snapshot(market, codes=code_list, slim=use_slim)
            if code_list
            else models.read_snapshot(market, slim=use_slim)
        )
        if not items and not syncing:
            if quote_source == "local":
                return JSONResponse(
                    {
                        "ok": True,
                        "market": market,
                        "mode": active_mode,
                        "quote_source": quote_source,
                        "as_of": None,
                        "synced_at": None,
                        "age_sec": None,
                        "ttl_sec": ttl_seconds(active_mode, market),
                        "stale": True,
                        "offline": True,
                        "syncing": False,
                        "source": None,
                        "total": 0,
                        "items": [],
                    }
                )
            err = (meta or {}).get("last_error") or "sync failed"
            return JSONResponse(
                {
                    "ok": False,
                    "error": err,
                    "market": market,
                    "offline": True,
                },
                status_code=502,
            )
        if not items and syncing:
            # 冷启动：立刻返回空 + syncing，前端可先用 sdk 补缺或稍后重试
            return JSONResponse(
                {
                    "ok": True,
                    "market": market,
                    "mode": active_mode,
                    "quote_source": quote_source,
                    "as_of": None,
                    "synced_at": None,
                    "age_sec": None,
                    "ttl_sec": ttl_seconds(active_mode, market),
                    "stale": True,
                    "offline": False,
                    "syncing": True,
                    "source": source,
                    "total": 0,
                    "filtered": bool(code_list),
                    "items": [],
                }
            )
    elif need_sync and not syncing and allow_net:
        # 按码查询：后台慢同步即可，避免自选打开时抢写锁
        if code_list and not force:
            enqueue(market, force=False, priority=2)
            syncing = True
        elif force or active_mode == "realtime" or quote_source == "network":
            enqueue(market, force=True, priority=0)
            syncing = True
            stale = True
        else:
            enqueue(market, force=False, priority=2)
            syncing = True

    # 指数：快照无价时用本地日 K 收盘价回填（缓存模式下闭市也应显示最近价）
    if market == "index" and items:
        missing = [it for it in items if it.get("price") is None]
        if missing:
            try:
                filled = enrich_index_quotes(
                    missing, max_workers=4, allow_network=allow_net
                )
            except Exception as e:
                _log.warning("index quote hydrate failed: %s", e)
                filled = []
            by_code = {str(it.get("code")): it for it in filled if it.get("price") is not None}
            if by_code:
                hydrated: list[dict[str, Any]] = []
                for it in items:
                    patch = by_code.get(str(it.get("code")))
                    hydrated.append({**it, **patch} if patch else it)
                items = hydrated
                # 写回库，避免每次请求重复回填
                try:
                    models.upsert_snapshot_rows(
                        market,
                        [it for it in items if it.get("price") is not None],
                        source="kline" if quote_source == "local" else (source or "kline"),
                    )
                except Exception as e:
                    _log.warning("index quote persist failed: %s", e)

    return JSONResponse(
        {
            "ok": True,
            "market": market,
            "mode": active_mode,
            "quote_source": quote_source,
            "as_of": as_of,
            "synced_at": synced_at,
            "age_sec": age,
            "ttl_sec": ttl_seconds(active_mode, market),
            "stale": bool(stale),
            "offline": False,
            "syncing": bool(syncing or is_syncing(market)),
            "source": source,
            "total": len(items),
            "filtered": bool(code_list),
            "items": items,
        }
    )


@router.get("/symbols/search")
def cache_symbols_search(
    market: str = Query(..., description="cn|hk|us|…"),
    q: str = Query(..., description="代码或中文名关键字"),
    limit: int = Query(50, ge=1, le=200),
) -> JSONResponse:
    """代码表模糊搜索（代码/名称），含尚无行情快照的标的。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    market = _market_key(market)
    needle = (q or "").strip()
    if not needle:
        return JSONResponse({"ok": True, "market": market, "q": "", "items": [], "total": 0})
    try:
        items = models.search_symbols(market, needle, limit=limit)
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
    # 尽量补上已有快照报价
    codes = [str(it.get("code") or "") for it in items if it.get("code")]
    quotes = models.read_snapshot(market, codes=codes, slim=True, pad_seeds=False) if codes else []
    by_code = {str(x.get("code") or "").upper(): x for x in quotes}
    merged: list[dict[str, Any]] = []
    for it in items:
        code = str(it.get("code") or "")
        hit = by_code.get(code.upper())
        merged.append({**it, **hit} if hit else it)
    return JSONResponse(
        {
            "ok": True,
            "market": market,
            "q": needle,
            "total": len(merged),
            "items": merged,
        }
    )


@router.post("/sync")
def cache_sync(body: SyncBody) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    market = _market_key(body.market)
    if body.background:
        result = start_sync(market, force=bool(body.force))
        return JSONResponse(result)
    if body.force:
        result = sync_now(market, force=True)
        return JSONResponse(result, status_code=200 if result.get("ok") else 502)
    enqueue(market, force=False, priority=1)
    return JSONResponse({"ok": True, "queued": True, "market": market})


@router.post("/sync-all")
def cache_sync_all(body: SyncAllBody) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    result = start_sync_all(
        force=bool(body.force),
        markets=body.markets,
        lanes=body.lanes,
    )
    return JSONResponse(result)


@router.post("/board-concepts/sync")
def board_concepts_sync(force: int = Query(0, description="1=强制全量")) -> JSONResponse:
    """全量拉取东财+同花顺板块/概念并入库。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "cache disabled"}, status_code=503)
    from cache.db import init_db

    init_db()
    result = board_concepts_mod.start_full_sync(force=bool(force))
    return JSONResponse(result)


@router.post("/board-concepts/sync-bj")
def board_concepts_sync_bj() -> JSONResponse:
    """补同步北交所个股概念/板块（修复 92 前缀误判后）。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "cache disabled"}, status_code=503)
    from cache.db import init_db

    init_db()
    return JSONResponse(board_concepts_mod.start_bj_resync())


@router.get("/board-concepts/sync/progress")
def board_concepts_sync_progress() -> JSONResponse:
    return JSONResponse({"ok": True, **board_concepts_mod.get_sync_progress()})


@router.get("/board-concepts/stats")
def board_concepts_stats() -> JSONResponse:
    from cache.db import init_db

    init_db()
    return JSONResponse({"ok": True, **board_concepts_mod.db_stats()})


@router.get("/board-concepts/by-name")
def board_concepts_by_name(
    names: str = Query(..., description="概念/板块名，逗号分隔"),
    category: str = Query("concept", description="concept|board|all"),
    match: str = Query("and", description="and|or"),
) -> JSONResponse:
    """按概念名反查成分股代码（读库）。"""
    from cache.db import init_db

    init_db()
    cat = (category or "concept").lower().strip()
    if cat not in ("concept", "board", "all"):
        return JSONResponse(
            {"ok": False, "error": "category must be concept|board|all"},
            status_code=400,
        )
    m = (match or "and").lower().strip()
    if m not in ("and", "or"):
        return JSONResponse({"ok": False, "error": "match must be and|or"}, status_code=400)
    parts = [p.strip() for p in (names or "").split(",") if p.strip()]
    kind = "all" if cat == "all" else cat
    codes = board_concepts_mod.get_codes_by_concept_names(parts, kind=kind, match=m)
    return JSONResponse(
        {
            "ok": True,
            "source": "db",
            "names": parts,
            "match": m,
            "category": cat,
            "count": len(codes),
            "codes": codes,
        }
    )


@router.get("/board-concepts/stock")
def board_concepts_stock(
    codes: str = Query(..., description="逗号分隔代码"),
    category: str = Query("all", description="all|concept|board"),
) -> JSONResponse:
    """从库读取个股板块/概念。category=board 含行业+地域。"""
    from cache.db import init_db

    init_db()
    cat = (category or "all").lower().strip()
    if cat not in ("all", "concept", "board"):
        return JSONResponse(
            {"ok": False, "error": "category must be all|concept|board"},
            status_code=400,
        )
    parts = [p.strip() for p in (codes or "").split(",") if p.strip()]
    data = board_concepts_mod.get_stock_items_from_db(parts, category=cat)
    concepts = {
        code: [
            x
            for x in items
            if str(x.get("kind") or "") == "concept"
            or "concept" in (x.get("kinds") or [])
        ]
        for code, items in data.items()
    }
    boards = {
        code: [
            x
            for x in items
            if str(x.get("kind") or "") in ("industry", "region")
            or any(k in ("industry", "region") for k in (x.get("kinds") or []))
        ]
        for code, items in data.items()
    }
    concepts = {k: v for k, v in concepts.items() if v}
    boards = {k: v for k, v in boards.items() if v}
    return JSONResponse(
        {
            "ok": True,
            "source": "db",
            "category": cat,
            "requested": len(parts),
            "concepts": concepts if cat in ("all", "concept") else {},
            "boards": boards if cat in ("all", "board") else {},
            "items": data if cat == "all" else (concepts if cat == "concept" else boards),
        }
    )


@router.get("/sync/progress")
def cache_sync_progress() -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    prog = get_progress()
    return JSONResponse({"ok": True, **prog, "syncing": is_syncing()})


@router.get("/sync/catalog")
def cache_sync_catalog() -> JSONResponse:
    """来源轨 × 市场对照 + 各市场 meta（供徽章/设置矩阵）。"""
    from cache.source_lanes import catalog_payload

    payload = catalog_payload()
    metas = {m["market"]: m for m in models.list_market_meta()} if _ENABLED else {}
    for lane in payload.get("lanes") or []:
        for node in lane.get("markets") or []:
            mid = node["id"]
            meta = metas.get(mid) or metas.get(mid.lower())
            if meta:
                node["synced_at"] = meta.get("snapshot_synced_at")
                node["row_count"] = meta.get("row_count")
                node["source"] = meta.get("source")
                node["sync_state"] = meta.get("sync_state")
    return JSONResponse(payload)


@router.post("/mode")
def cache_mode(body: ModeBody) -> JSONResponse:
    m = models.set_mode(body.mode)
    return JSONResponse({"ok": True, "mode": m})


@router.get("/source")
def cache_source_get() -> JSONResponse:
    return JSONResponse({"ok": True, "source": models.get_quote_source()})


@router.post("/source")
def cache_source_set(body: SourceBody) -> JSONResponse:
    s = models.set_quote_source(body.source)
    return JSONResponse({"ok": True, "source": s})


@router.post("/gc")
def cache_gc(body: GcBody | None = None) -> JSONResponse:
    """清理久未访问的 K 线缓存。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    from cache.db import init_db

    init_db()
    b = body or GcBody()
    result = kline_models.gc_kline(max_age_days=b.max_age_days, max_series=b.max_series)
    return JSONResponse(result)


@router.post("/clear")
def cache_clear(body: ClearBody) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    market = _market_key(body.market) if body.market else None
    what = body.what if body.what in ("snapshot", "all") else "snapshot"
    models.clear_market(market, what)
    return JSONResponse({"ok": True, "market": market, "what": what})


@router.post("/upsert")
def cache_upsert(body: UpsertBody) -> JSONResponse:
    """前端补齐行情后回写 SQLite，避免期货/yf 每次重拉。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    market = _market_key(body.market)
    rows: list[dict[str, Any]] = []
    for it in body.items or []:
        if not isinstance(it, dict):
            continue
        code = str(it.get("code") or "").strip()
        if not code:
            continue
        rows.append(
            {
                "code": code,
                "name": it.get("name") or code,
                "klineSymbol": it.get("klineSymbol") or code,
                "quoteReady": bool(it.get("quoteReady", True)),
                "price": it.get("price"),
                "change": it.get("change"),
                "changePercent": it.get("changePercent"),
                "open": it.get("open"),
                "prevClose": it.get("prevClose"),
                "high": it.get("high"),
                "low": it.get("low"),
                "volume": it.get("volume"),
                "amount": it.get("amount"),
                "turnoverRate": it.get("turnoverRate"),
                "volumeRatio": it.get("volumeRatio"),
                "amplitude": it.get("amplitude"),
                "pe": it.get("pe"),
                "pb": it.get("pb"),
                "totalMarketCap": it.get("totalMarketCap"),
                "circulatingMarketCap": it.get("circulatingMarketCap"),
            }
        )
    if not rows:
        return JSONResponse({"ok": True, "upserted": 0, "market": market})
    n = models.upsert_snapshot_rows(market, rows, source=body.source or "client")
    return JSONResponse({"ok": True, "upserted": n, "market": market})


@router.get("/kline")
def cache_kline(
    symbol: str = Query(..., description="如 usNVDA / sh600036 / yf:BTC-USD / fut:AUM"),
    period: str = Query("1d", description="1m|5m|15m|1h|1d|1w|fs"),
    force: int = Query(0, description="1=强制重拉（阻塞等待）"),
    local_first: int = Query(
        0,
        description="1=有缓存立即返回，过期时后台刷新（多面板加速）",
    ),
    cache_only: int = Query(
        0,
        description="1=只读本地 SQLite，不拉网、不后台刷新（前端「缓存模式」）",
    ),
    defer_live: int = Query(
        0,
        description="1=不阻塞补当日（portal 用）；有需要则后台补",
    ),
    before_ts: int | None = Query(
        None,
        description="毫秒时间戳；有则向前续拉更早 K 线（缩放触左缘）",
    ),
    limit: int = Query(500, description="向前续拉每页根数，默认 500，上限 1000"),
    max_bars: int | None = Query(
        None,
        description="只返回末 N 根（portal 面积图建议 60）；空=服务端默认窗",
    ),
    slim: int = Query(0, description="1=仅 timestamp/close/volume"),
    mode: str | None = Query(None),
    date: str | None = Query(
        None,
        description="YYYY-MM-DD / YYYYMMDD；仅 fs|1m，按日取 A 股分时（不落库）",
    ),
) -> JSONResponse:
    """K 线本地缓存：先读盘，过期或 force 再拉源并落库。

    ``local_first=1``：只要盘上有 bars 就立刻返回，需要联网时后台刷新（对齐列表 snapshot 的 stale-while-revalidate）。
    ``cache_only=1``：仅返回已缓存 bars，无缓存则 404。
    ``defer_live=1``：有盘时跳过同步 live 补棒，改后台（portal 多面板）。
    ``before_ts``：向前续拉，返回严格早于该时间的一页 bars。
    ``date``：按交易日取分时/1m（A 股）；今日腾讯、历史东财；不写 SQLite。
    """
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)

    try:
        norm = normalize_symbol(symbol)
    except ValueError as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=400)

    period_n = normalize_period(period)
    market = norm["market"]
    sym = norm["symbol"]
    active_mode = normalize_mode(mode) if mode else models.get_mode()
    quote_source = models.get_quote_source()
    only_cache = bool(cache_only)
    defer = bool(defer_live)
    slim_out = bool(slim)
    tail_n = max(1, min(int(max_bars), 2000)) if max_bars else None
    page_limit = max(1, min(int(limit or 500), 1000))

    # —— 按日分时（双击日 K 浮层）：不走常规缓存键 ——
    date_raw = str(date or "").strip()
    if date_raw:
        if period_n != "1m":
            return JSONResponse(
                {
                    "ok": False,
                    "error": "date 仅支持 period=fs|1m",
                    "market": market,
                    "symbol": sym,
                },
                status_code=400,
            )
        if market != "cn":
            return JSONResponse(
                {
                    "ok": False,
                    "error": "按日分时暂仅支持 A 股",
                    "market": market,
                    "symbol": sym,
                },
                status_code=400,
            )
        try:
            day = parse_intraday_date(date_raw)
        except ValueError as e:
            return JSONResponse(
                {"ok": False, "error": str(e), "market": market, "symbol": sym},
                status_code=400,
            )
        if only_cache or quote_source == "local":
            return JSONResponse(
                {
                    "ok": False,
                    "error": "按日分时需联网拉取，当前为缓存/本地源模式",
                    "market": market,
                    "symbol": sym,
                    "date": day.isoformat(),
                },
                status_code=404,
            )
        try:
            bars, fetch_name, fetch_source = fetch_cn_intraday_day(sym, day)
        except Exception as e:  # noqa: BLE001
            _log.warning("intraday day fetch failed %s %s: %s", sym, day, e)
            return JSONResponse(
                {
                    "ok": False,
                    "error": str(e),
                    "market": market,
                    "symbol": sym,
                    "date": day.isoformat(),
                },
                status_code=502,
            )
        if not bars:
            return JSONResponse(
                {
                    "ok": False,
                    "error": f"无分时数据: {sym} {day.isoformat()}",
                    "market": market,
                    "symbol": sym,
                    "date": day.isoformat(),
                },
                status_code=404,
            )
        out_bars = _serialize_bars(bars, slim=slim_out, max_bars=tail_n)
        return JSONResponse(
            {
                "ok": True,
                "market": "CN",
                "symbol": norm.get("display") or sym,
                "code": sym,
                "name": fetch_name or sym,
                "period": "1m",
                "date": day.isoformat(),
                "bars": out_bars,
                "count": len(out_bars),
                "source": fetch_source,
                "from_cache": False,
                "stale": False,
                "refreshing": False,
                "mode": active_mode,
                "has_more": False,
                "exhausted": True,
            }
        )

    # 确保表存在（旧库升级）
    from cache.db import init_db

    init_db()

    kline_models.touch_access(market, sym, period_n)
    meta = kline_models.get_kline_meta(market, sym, period_n)

    # —— 向前续拉（缩放触左缘）——
    if before_ts is not None and int(before_ts) > 0:
        cut = int(before_ts)
        exhausted = bool(meta and int(meta.get("history_exhausted") or 0))
        local_older = kline_models.read_kline_bars_before(
            market, sym, period_n, cut, limit=page_limit
        )
        source = (meta or {}).get("source")
        name = (meta or {}).get("name") or sym
        from_cache = bool(local_older)
        allow_net = (not only_cache) and quote_source != "local"

        # 本地已有满页更早数据：直接返回
        if len(local_older) >= page_limit:
            out_bars = [_serialize_kline_bar(b) for b in local_older]
            return JSONResponse(
                {
                    "ok": True,
                    "market": market.upper() if market in ("cn", "hk", "us") else market,
                    "symbol": norm.get("display") or sym,
                    "code": sym,
                    "name": name,
                    "period": period_n,
                    "bars": out_bars,
                    "count": len(out_bars),
                    "source": source,
                    "from_cache": True,
                    "direction": "backward",
                    "has_more": not exhausted,
                    "exhausted": exhausted,
                    "before_ts": cut,
                }
            )

        need_fetch = allow_net and not exhausted and len(local_older) < page_limit
        if need_fetch:
            try:
                older, fetch_name, fetch_source, src_exhausted = fetch_kline_bars_before(
                    norm, period_n, cut, limit=page_limit
                )
                if older:
                    kline_models.upsert_kline_bars(
                        market,
                        sym,
                        period_n,
                        older,
                        source=fetch_source,
                        name=fetch_name,
                        history_exhausted=bool(src_exhausted),
                        touch_as_of=False,
                    )
                    source = fetch_source
                    name = fetch_name or name
                    from_cache = False
                    exhausted = bool(src_exhausted)
                else:
                    exhausted = True
                    kline_models.set_history_exhausted(market, sym, period_n, True)
            except Exception as e:
                if not local_older:
                    return JSONResponse(
                        {
                            "ok": False,
                            "error": str(e),
                            "market": market,
                            "symbol": sym,
                            "direction": "backward",
                        },
                        status_code=502,
                    )
                _log.warning(
                    "kline backward fetch failed %s/%s %s: %s",
                    market,
                    sym,
                    period_n,
                    e,
                )

        # 再读盘合并返回
        out_list = kline_models.read_kline_bars_before(
            market, sym, period_n, cut, limit=page_limit
        )
        if not out_list and local_older:
            out_list = local_older
        out_bars = [_serialize_kline_bar(b) for b in out_list]
        has_more = (not exhausted) and len(out_bars) >= page_limit
        if not out_bars:
            exhausted = True
            has_more = False
        return JSONResponse(
            {
                "ok": True,
                "market": market.upper() if market in ("cn", "hk", "us") else market,
                "symbol": norm.get("display") or sym,
                "code": sym,
                "name": name,
                "period": period_n,
                "bars": out_bars,
                "count": len(out_bars),
                "source": source,
                "from_cache": from_cache,
                "direction": "backward",
                "has_more": has_more,
                "exhausted": exhausted,
                "before_ts": cut,
            }
        )

    read_limit = tail_n if tail_n else 800
    bars = kline_models.read_kline_bars(market, sym, period_n, limit=read_limit)
    now = time.time()
    as_of = float(meta["as_of"]) if meta and meta.get("as_of") else None
    age = (now - as_of) if as_of is not None else None
    ttl_stale = kline_is_stale(age, active_mode, period_n, market)
    missing_today = period_n == "1d" and daily_bars_missing_today(
        market, bars, symbol=sym
    )
    need_live = period_n == "1d" and daily_bars_need_live_patch(
        market, bars, symbol=sym
    )
    stale = bool(ttl_stale or missing_today)
    allow_net = (not only_cache) and quote_source != "local"

    from_cache = bool(bars)
    source = (meta or {}).get("source")
    name = (meta or {}).get("name") or sym
    refreshing = False
    live_patched = False

    # —— 缓存模式：只读盘，有则立即返回，无则 404 ——
    if only_cache:
        if not bars:
            return JSONResponse(
                {
                    "ok": False,
                    "error": f"本地无 K 线缓存: {symbol}/{period_n}",
                    "market": market,
                    "symbol": sym,
                },
                status_code=404,
            )
        out_bars = _serialize_bars(bars, slim=slim_out, max_bars=tail_n)
        return JSONResponse(
            {
                "ok": True,
                "market": market.upper() if market in ("cn", "hk", "us") else market,
                "symbol": norm.get("display") or sym,
                "code": sym,
                "name": name,
                "period": period_n,
                "bars": out_bars,
                "count": len(out_bars),
                "source": source,
                "from_cache": True,
                "stale": bool(stale),
                "refreshing": False,
                "mode": active_mode,
                "ttl_sec": kline_ttl_seconds(active_mode, period_n, market),
                "as_of": as_of,
                "cache_only": True,
            }
        )

    # 落后超过 1 个交易日：现价只能补「当日」，中间空洞必须全量重拉
    multi_gap = period_n == "1d" and daily_bars_multi_day_gap(
        market, bars, symbol=sym
    )

    # —— 日 K：本地历史 + 实时/现价轻量补当日（比全量重拉快）——
    # defer_live：portal 多面板不阻塞，改后台补
    if (
        period_n == "1d"
        and bars
        and allow_net
        and need_live
        and not multi_gap
        and not defer
    ):
        try:
            patched, patch_name, changed = patch_daily_live_bar(norm, bars)
            if changed:
                patch_tail = 12 if market in ("yf", "futures") else 5
                kline_models.upsert_kline_bars(
                    market,
                    sym,
                    period_n,
                    patched[-patch_tail:],
                    source=(f"{source}+live" if source else "live"),
                    name=patch_name or name,
                    touch_as_of=True,
                )
                bars = patched
                if patch_name:
                    name = patch_name
                source = f"{source}+live" if source else "live"
                live_patched = True
                as_of = time.time()
                missing_today = daily_bars_missing_today(market, bars, symbol=sym)
                need_live = daily_bars_need_live_patch(market, bars, symbol=sym)
                stale = bool(ttl_stale or missing_today)
        except Exception as e:  # noqa: BLE001
            _log.warning("kline live patch failed %s/%s: %s", market, sym, e)

    # 全量拉网：无缓存 / force / 历史 TTL 过期 / 多日空洞；轻量补棒失败且仍缺当日也回退。
    # 日 K 有本地时不再因 quote_source=network 每次全量重拉（当日已由 live patch 保证）。
    if not allow_net:
        need_net = False
    else:
        need_full = bool(force) or (not bars)
        if should_auto_sync(active_mode):
            if ttl_stale or multi_gap or (missing_today and not live_patched and not defer):
                need_full = True
            # 非日 K：network 源仍可每次同步；日 K 走「本地历史 + 当日 live」
            if quote_source == "network" and period_n != "1d":
                need_full = True
        need_net = need_full

    # —— 多面板加速：有缓存则先返回；当日已 live 补齐，历史过期再后台全量 ——
    # 多日空洞时不走 local_first（否则首屏会缺中间交易日）
    # defer_live：有盘即返回，live/全量都丢后台
    if local_first and bars and not force and (not multi_gap or defer):
        if defer and allow_net and (need_live or multi_gap or (ttl_stale and should_auto_sync(active_mode))):
            refreshing = _schedule_portal_live_batch([norm], period_n) or _schedule_kline_bg(
                norm, period_n
            )
            stale = True
        elif need_net and allow_net:
            refreshing = _schedule_kline_bg(norm, period_n)
            stale = True
        out_bars = _serialize_bars(bars, slim=slim_out, max_bars=tail_n)
        return JSONResponse(
            {
                "ok": True,
                "market": market.upper() if market in ("cn", "hk", "us") else market,
                "symbol": norm.get("display") or sym,
                "code": sym,
                "name": name,
                "period": period_n,
                "bars": out_bars,
                "count": len(out_bars),
                "source": source,
                "from_cache": True,
                "live_patched": live_patched,
                "stale": bool(stale),
                "refreshing": refreshing,
                "deferred_live": defer,
                "mode": active_mode,
                "ttl_sec": kline_ttl_seconds(active_mode, period_n, market),
                "as_of": as_of,
            }
        )

    if need_net:
        try:
            fresh, fetch_name, fetch_source = fetch_kline_bars(norm, period_n)
            if fresh:
                # upsert 最近窗，保留已向前加载的更早历史
                kline_models.upsert_kline_bars(
                    market,
                    sym,
                    period_n,
                    fresh,
                    source=fetch_source,
                    name=fetch_name,
                    touch_as_of=True,
                )
                bars = kline_models.read_kline_bars(
                    market, sym, period_n, limit=read_limit
                )
                name = fetch_name or name
                source = fetch_source
                from_cache = False
                stale = False
                live_patched = False
                as_of = time.time()
            elif not bars:
                return JSONResponse(
                    {"ok": False, "error": f"无 K 线数据: {symbol}", "market": market, "symbol": sym},
                    status_code=404,
                )
            else:
                # 拉空但有旧缓存：继续用旧的
                stale = True
        except Exception as e:
            if not bars:
                kline_models.set_kline_error(market, sym, period_n, str(e))
                return JSONResponse(
                    {"ok": False, "error": str(e), "market": market, "symbol": sym},
                    status_code=502,
                )
            stale = True

    out_bars = _serialize_bars(bars, slim=slim_out, max_bars=tail_n)
    hist_exhausted = bool(meta and int(meta.get("history_exhausted") or 0))
    # 日/周默认可向后；已耗尽则关闭
    can_backward = period_n in ("1d", "1w", "1M") and not hist_exhausted

    return JSONResponse(
        {
            "ok": True,
            "market": market.upper() if market in ("cn", "hk", "us") else market,
            "symbol": norm.get("display") or sym,
            "code": sym,
            "name": name,
            "period": period_n,
            "bars": out_bars,
            "count": len(out_bars),
            "source": source,
            "from_cache": from_cache,
            "live_patched": live_patched,
            "stale": bool(stale),
            "refreshing": False,
            "mode": active_mode,
            "ttl_sec": kline_ttl_seconds(active_mode, period_n, market),
            "as_of": as_of,
            "has_more": can_backward,
            "exhausted": hist_exhausted,
        }
    )


# 总览 spark 面板 K 线预热清单（portal_curves 单一事实源）
def _default_spark_kline_symbols() -> tuple[str, ...]:
    try:
        from cache.portal_curves import portal_symbols_all

        return tuple(portal_symbols_all())
    except Exception:  # noqa: BLE001
        return (
            "sh000001",
            "sz399001",
            "fut:AUM",
            "yf:^GSPC",
            "yf:BTC-USD",
        )


_DEFAULT_SPARK_KLINE = _default_spark_kline_symbols()


def warmup_kline_symbols(
    symbols: list[str] | None = None,
    *,
    period: str = "1d",
    force: bool = False,
) -> dict[str, Any]:
    """同步预热若干 K 线到 SQLite（供总览面积图）。"""
    from cache.db import init_db

    init_db()
    period_n = normalize_period(period)
    targets = [s.strip() for s in (symbols or list(_DEFAULT_SPARK_KLINE)) if s and s.strip()]
    ok_list: list[dict[str, Any]] = []
    fail_list: list[dict[str, Any]] = []
    for raw in targets:
        try:
            norm = normalize_symbol(raw)
            market = norm["market"]
            sym = norm["symbol"]
            existing = kline_models.read_kline_bars(market, sym, period_n)
            if existing and not force:
                ok_list.append(
                    {
                        "symbol": raw,
                        "count": len(existing),
                        "source": "cache",
                        "skipped": True,
                    }
                )
                continue
            fresh, name, source = fetch_kline_bars(norm, period_n)
            if not fresh:
                fail_list.append({"symbol": raw, "error": "empty bars"})
                continue
            kline_models.upsert_kline_bars(
                market, sym, period_n, fresh, source=source, name=name, touch_as_of=True
            )
            ok_list.append(
                {
                    "symbol": raw,
                    "count": len(fresh),
                    "source": source,
                    "name": name,
                    "skipped": False,
                }
            )
        except Exception as e:  # noqa: BLE001
            fail_list.append({"symbol": raw, "error": str(e)})
            _log.warning("kline warmup failed %s: %s", raw, e)
    return {
        "ok": True,
        "period": period_n,
        "ok_count": len(ok_list),
        "fail_count": len(fail_list),
        "items": ok_list,
        "fail": fail_list,
    }


@router.get("/kline/portal-symbols")
def cache_kline_portal_symbols() -> JSONResponse:
    """Portal 曲线符号清单（EOD / 前端对齐用）。"""
    from cache.portal_curves import list_portal_curve_specs, portal_symbols_all

    specs = list_portal_curve_specs()
    return JSONResponse(
        {
            "ok": True,
            "count": len(specs),
            "symbols": portal_symbols_all(),
            "specs": specs,
        }
    )


def _kline_batch_read(
    raw_symbols: list[str],
    *,
    period: str = "1d",
    max_bars: int = 60,
    defer_live: bool = True,
    cache_only: bool = False,
    slim: bool = True,
) -> dict[str, Any]:
    """批量只读本地日 K；缺日/盘中统一丢一个后台 worker 补。"""
    from cache.db import init_db

    init_db()
    period_n = normalize_period(period)
    tail = max(1, min(int(max_bars or 60), 500))
    quote_source = models.get_quote_source()
    allow_net = (not cache_only) and quote_source != "local"
    series: dict[str, Any] = {}
    need_live_norms: list[dict[str, str]] = []
    miss: list[str] = []

    for raw in raw_symbols:
        s = str(raw or "").strip()
        if not s:
            continue
        try:
            norm = normalize_symbol(s)
        except ValueError as e:
            miss.append(s)
            series[s] = {"ok": False, "error": str(e), "bars": []}
            continue
        market = norm["market"]
        sym = norm["symbol"]
        display = norm.get("display") or s
        kline_models.touch_access(market, sym, period_n)
        meta = kline_models.get_kline_meta(market, sym, period_n)
        bars = kline_models.read_kline_bars(market, sym, period_n, limit=tail)
        name = (meta or {}).get("name") or sym
        source = (meta or {}).get("source")
        if not bars:
            miss.append(s)
            series[s] = {
                "ok": False,
                "error": "no_cache",
                "symbol": display,
                "code": sym,
                "market": market,
                "bars": [],
            }
            if allow_net:
                need_live_norms.append(norm)
            continue
        missing = daily_bars_missing_today(market, bars, symbol=sym)
        need_live = daily_bars_need_live_patch(market, bars, symbol=sym)
        multi_gap = daily_bars_multi_day_gap(market, bars, symbol=sym)
        if allow_net and (need_live or multi_gap or missing):
            need_live_norms.append(norm)
        series[s] = {
            "ok": True,
            "symbol": display,
            "code": sym,
            "name": name,
            "market": market.upper() if market in ("cn", "hk", "us") else market,
            "period": period_n,
            "bars": _serialize_bars(bars, slim=slim, max_bars=tail),
            "count": min(len(bars), tail),
            "source": source,
            "from_cache": True,
            "stale": bool(missing or need_live or multi_gap),
            "missing_today": bool(missing),
        }

    refreshing = False
    if defer_live and allow_net and need_live_norms:
        refreshing = _schedule_portal_live_batch(need_live_norms, period_n)
    elif (not defer_live) and allow_net and need_live_norms and not cache_only:
        # 非 defer：仍走后台，避免 batch 同步打爆；调用方要阻塞请用单票接口
        refreshing = _schedule_portal_live_batch(need_live_norms, period_n)

    return {
        "ok": True,
        "period": period_n,
        "max_bars": tail,
        "slim": slim,
        "deferred_live": bool(defer_live),
        "refreshing": refreshing,
        "requested": len(raw_symbols),
        "hit": sum(1 for v in series.values() if v.get("ok")),
        "miss": miss,
        "series": series,
    }


@router.get("/kline/batch")
def cache_kline_batch_get(
    symbols: str = Query(..., description="逗号分隔符号"),
    period: str = Query("1d"),
    max_bars: int = Query(60, ge=1, le=500),
    defer_live: int = Query(1),
    cache_only: int = Query(0),
    slim: int = Query(1),
) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    parts = [p.strip() for p in (symbols or "").split(",") if p.strip()]
    if len(parts) > 120:
        parts = parts[:120]
    return JSONResponse(
        _kline_batch_read(
            parts,
            period=period,
            max_bars=max_bars,
            defer_live=bool(defer_live),
            cache_only=bool(cache_only),
            slim=bool(slim),
        )
    )


@router.post("/kline/batch")
def cache_kline_batch_post(body: KlineBatchBody | None = None) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    b = body or KlineBatchBody()
    parts = [str(s).strip() for s in (b.symbols or []) if str(s).strip()]
    if len(parts) > 120:
        parts = parts[:120]
    return JSONResponse(
        _kline_batch_read(
            parts,
            period=b.period,
            max_bars=b.max_bars,
            defer_live=bool(b.defer_live),
            cache_only=bool(b.cache_only),
            slim=bool(b.slim),
        )
    )


@router.post("/kline/warmup")
def cache_kline_warmup(body: KlineWarmupBody | None = None) -> JSONResponse:
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    b = body or KlineWarmupBody()
    # 后台跑，避免阻塞门户首屏
    result_box: dict[str, Any] = {"started": True}

    def _run() -> None:
        try:
            result_box.update(
                warmup_kline_symbols(b.symbols, period=b.period, force=bool(b.force))
            )
        except Exception as e:  # noqa: BLE001
            result_box["ok"] = False
            result_box["error"] = str(e)

    th = threading.Thread(target=_run, name="kline-warmup", daemon=True)
    th.start()
    return JSONResponse(
        {
            "ok": True,
            "queued": True,
            "message": "K 线预热已在后台开始",
            "symbols": b.symbols or list(_DEFAULT_SPARK_KLINE),
            "period": b.period,
        }
    )


@router.post("/ytd-secondary/recalc")
def cache_ytd_secondary_recalc() -> JSONResponse:
    """手动重算 A 股「年初至今」为二级市场口径（年内新股按上市首日收盘）。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    from cache.models import correct_change_percent_ytd_secondary

    result = correct_change_percent_ytd_secondary("cn")
    return JSONResponse(result)


@router.post("/kline/bulk-sync")
def cache_kline_bulk_sync(body: KlineBulkSyncBody | None = None) -> JSONResponse:
    """日 K 入库（约半年）后台执行：cn=全 A 代码表；us=精选 ETF/大盘+近期访问。"""
    if not _ENABLED:
        return JSONResponse({"ok": False, "error": "quote cache disabled"}, status_code=503)
    from cache.kline_bulk_sync import start_bulk_kline_sync

    b = body or KlineBulkSyncBody()
    result = start_bulk_kline_sync(
        market=b.market,
        period=b.period,
        min_bars=b.min_bars,
        force=bool(b.force),
        concurrency=b.concurrency,
        max_symbols=b.max_symbols,
    )
    status = 200 if result.get("ok") else 409 if result.get("error") == "already_running" else 400
    return JSONResponse(result, status_code=status)


@router.get("/kline/bulk-sync/progress")
def cache_kline_bulk_sync_progress() -> JSONResponse:
    from cache.kline_bulk_sync import get_bulk_progress

    # ok 必须放最后，避免进度计数字段覆盖
    return JSONResponse({**get_bulk_progress(), "ok": True})


@router.post("/kline/bulk-sync/cancel")
def cache_kline_bulk_sync_cancel() -> JSONResponse:
    from cache.kline_bulk_sync import cancel_bulk_kline_sync

    return JSONResponse(cancel_bulk_kline_sync())
