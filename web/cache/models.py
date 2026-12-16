"""缓存表读写。"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from cache.db import _lock, get_conn
from cache.ttl import normalize_mode

_log = logging.getLogger("quote-cache.models")
_CST = timezone(timedelta(hours=8))


def get_config(key: str, default: str | None = None) -> str | None:
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT value FROM cache_config WHERE key = ?", (key,)
        ).fetchone()
    if row is None:
        return default
    return str(row["value"])


def set_config(key: str, value: str) -> None:
    conn = get_conn()
    now = time.time()
    with _lock:
        conn.execute(
            """
            INSERT INTO cache_config(key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (key, value, now),
        )
        conn.commit()


def get_mode() -> str:
    return normalize_mode(get_config("mode", "balanced"))


def set_mode(mode: str) -> str:
    m = normalize_mode(mode)
    set_config("mode", m)
    return m


QUOTE_SOURCES = ("auto", "local", "network")


def normalize_quote_source(source: str | None) -> str:
    s = (source or "auto").strip().lower()
    return s if s in QUOTE_SOURCES else "auto"


def get_quote_source() -> str:
    return normalize_quote_source(get_config("quote_source", "auto"))


def set_quote_source(source: str) -> str:
    s = normalize_quote_source(source)
    set_config("quote_source", s)
    return s


def get_market_meta(market: str) -> dict[str, Any] | None:
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT * FROM market_meta WHERE market = ?", (market,)
        ).fetchone()
    if row is None:
        return None
    return dict(row)


def list_market_meta() -> list[dict[str, Any]]:
    conn = get_conn()
    with _lock:
        rows = conn.execute("SELECT * FROM market_meta ORDER BY market").fetchall()
    return [dict(r) for r in rows]


def upsert_market_meta(market: str, **fields: Any) -> None:
    conn = get_conn()
    existing = get_market_meta(market) or {}
    merged = {
        "market": market,
        "snapshot_as_of": existing.get("snapshot_as_of"),
        "snapshot_synced_at": existing.get("snapshot_synced_at"),
        "symbols_synced_at": existing.get("symbols_synced_at"),
        "row_count": existing.get("row_count") or 0,
        "source": existing.get("source"),
        "sync_state": existing.get("sync_state") or "idle",
        "last_error": existing.get("last_error"),
        "etag": existing.get("etag"),
    }
    merged.update({k: v for k, v in fields.items() if k != "market"})
    with _lock:
        conn.execute(
            """
            INSERT INTO market_meta(
              market, snapshot_as_of, snapshot_synced_at, symbols_synced_at,
              row_count, source, sync_state, last_error, etag
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(market) DO UPDATE SET
              snapshot_as_of = excluded.snapshot_as_of,
              snapshot_synced_at = excluded.snapshot_synced_at,
              symbols_synced_at = excluded.symbols_synced_at,
              row_count = excluded.row_count,
              source = excluded.source,
              sync_state = excluded.sync_state,
              last_error = excluded.last_error,
              etag = excluded.etag
            """,
            (
                market,
                merged["snapshot_as_of"],
                merged["snapshot_synced_at"],
                merged["symbols_synced_at"],
                int(merged["row_count"] or 0),
                merged["source"],
                merged["sync_state"],
                merged["last_error"],
                merged["etag"],
            ),
        )
        conn.commit()


# API key → DB column（可选扩展：阶段涨幅 + 腾讯快照扩展）
_OPTIONAL_FIELDS: tuple[tuple[str, str], ...] = (
    ("changePercent5d", "change_percent_5d"),
    ("changePercent10d", "change_percent_10d"),
    ("changePercent20d", "change_percent_20d"),
    ("changePercent60d", "change_percent_60d"),
    ("changePercentYtd", "change_percent_ytd"),
    ("outerVolume", "outer_volume"),
    ("innerVolume", "inner_volume"),
    ("limitUp", "limit_up"),
    ("limitDown", "limit_down"),
    ("orderDiff", "order_diff"),
    ("avgPrice", "avg_price"),
    ("peDynamic", "pe_dynamic"),
    ("peStatic", "pe_static"),
    ("riseSpeed", "rise_speed"),
    ("high52w", "high_52w"),
    ("low52w", "low_52w"),
    ("floatShares", "float_shares"),
    ("totalShares", "total_shares"),
    ("quoteTime", "quote_time"),
    ("stockType", "stock_type"),
    ("currency", "currency"),
    ("suspended", "suspended"),
)
_OPTIONAL_TEXT_KEYS = frozenset({"quoteTime", "stockType", "currency"})
_PERIOD_FIELDS = _OPTIONAL_FIELDS  # 兼容旧引用


def _optional_val(r: dict[str, Any], key: str) -> Any:
    v = r.get(key)
    if v is None or v == "" or v == "-":
        return None
    if key in _OPTIONAL_TEXT_KEYS:
        s = str(v).strip()
        return s or None
    if key == "suspended":
        try:
            return 1 if int(float(v)) else 0
        except (TypeError, ValueError):
            return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if x != x:
        return None
    return x


def _resolve_optional_values(
    r: dict[str, Any], old: dict[str, Any] | None = None
) -> list[Any]:
    old = old or {}
    out: list[Any] = []
    for api_key, _col in _OPTIONAL_FIELDS:
        val = _optional_val(r, api_key)
        if val is None:
            val = old.get(api_key)
        out.append(val)
    return out


def _load_prev_optional(conn: Any, market: str) -> dict[str, dict[str, Any]]:
    """全量替换前读出旧扩展字段，供新快照缺字段时回填。"""
    cols = ", ".join(col for _, col in _OPTIONAL_FIELDS)
    try:
        rows = conn.execute(
            f"SELECT code, {cols} FROM quote_snapshot WHERE market = ?",
            (market,),
        ).fetchall()
    except Exception:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for row in rows:
        code = str(row["code"] or "")
        if not code:
            continue
        out[code] = {api_key: row[col] for api_key, col in _OPTIONAL_FIELDS}
    return out


def replace_snapshot(market: str, rows: list[dict[str, Any]], *, source: str) -> int:
    """事务替换某市场全部快照，并更新 meta。"""
    now = time.time()
    as_of = now
    conn = get_conn()
    payload: list[tuple[Any, ...]] = []
    opt_cols = ", ".join(col for _, col in _OPTIONAL_FIELDS)
    opt_placeholders = ", ".join("?" for _ in _OPTIONAL_FIELDS)
    with _lock:
        conn.execute("BEGIN IMMEDIATE")
        try:
            prev_opt = _load_prev_optional(conn, market)
            for r in rows:
                code = str(r.get("code") or "")
                old = prev_opt.get(code) or {}
                opt_vals = _resolve_optional_values(r, old)
                payload.append(
                    (
                        market,
                        code,
                        str(r.get("name") or ""),
                        r.get("price"),
                        r.get("change"),
                        r.get("changePercent"),
                        *opt_vals,
                        r.get("open"),
                        r.get("prevClose"),
                        r.get("high"),
                        r.get("low"),
                        r.get("volume"),
                        r.get("amount"),
                        r.get("turnoverRate"),
                        r.get("volumeRatio"),
                        r.get("amplitude"),
                        r.get("pe"),
                        r.get("pb"),
                        r.get("totalMarketCap"),
                        r.get("circulatingMarketCap"),
                        r.get("klineSymbol"),
                        1 if r.get("quoteReady", True) else 0,
                        as_of,
                        source,
                        now,
                    )
                )
            conn.execute("DELETE FROM quote_snapshot WHERE market = ?", (market,))
            conn.executemany(
                f"""
                INSERT INTO quote_snapshot(
                  market, code, name, price, change_amt, change_percent,
                  {opt_cols},
                  open, prev_close, high, low, volume, amount,
                  turnover_rate, volume_ratio, amplitude, pe, pb,
                  total_market_cap, circulating_market_cap, kline_symbol,
                  quote_ready, as_of, source, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, {opt_placeholders}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                payload,
            )
            # 同步写入 symbol 表（active）
            sym_rows = [
                (
                    market,
                    str(r.get("code") or ""),
                    str(r.get("klineSymbol") or r.get("code") or ""),
                    str(r.get("name") or ""),
                    None,
                    "stock" if market in ("cn", "hk", "us") else market,
                    "active",
                    None,
                    now,
                    now,
                )
                for r in rows
                if r.get("code")
            ]
            if sym_rows:
                conn.executemany(
                    """
                    INSERT INTO symbol(
                      market, code, symbol, name, exchange, category, status,
                      extra_json, updated_at, last_seen_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(market, code) DO UPDATE SET
                      symbol = excluded.symbol,
                      name = excluded.name,
                      status = 'active',
                      updated_at = excluded.updated_at,
                      last_seen_at = excluded.last_seen_at
                    """,
                    sym_rows,
                )
            conn.execute(
                """
                INSERT INTO market_meta(
                  market, snapshot_as_of, snapshot_synced_at, symbols_synced_at,
                  row_count, source, sync_state, last_error, etag
                ) VALUES (?, ?, ?, ?, ?, ?, 'idle', NULL, NULL)
                ON CONFLICT(market) DO UPDATE SET
                  snapshot_as_of = excluded.snapshot_as_of,
                  snapshot_synced_at = excluded.snapshot_synced_at,
                  symbols_synced_at = excluded.symbols_synced_at,
                  row_count = excluded.row_count,
                  source = excluded.source,
                  sync_state = 'idle',
                  last_error = NULL
                """,
                (market, as_of, now, now, len(payload), source),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    n = len(payload)
    # A 股：年内新股 YTD 改为上市首日收盘起算（剔除发行价打新收益）
    if market == "cn" and n > 0:
        try:
            correct_change_percent_ytd_secondary("cn")
        except Exception:
            _log.exception("correct_change_percent_ytd_secondary failed")
    return n


def _calendar_year_start_ms(*, now: float | None = None) -> int:
    """当前日历年（东八区）起点的毫秒时间戳。"""
    dt = datetime.fromtimestamp(now if now is not None else time.time(), _CST)
    return int(datetime(dt.year, 1, 1, tzinfo=_CST).timestamp() * 1000)


def correct_change_percent_ytd_secondary(
    market: str = "cn",
    *,
    on_progress: Any | None = None,
) -> dict[str, Any]:
    """将年内新股的 change_percent_ytd 改为「上市首日收盘 → 现价」二级市场口径。

    行情源对年内新股以发行价为基准（含打新/首日效应）。本函数用 kline_bar
    日 K 首根收盘价重算，使行情页「年初至今」与二级市场直觉一致；上年已上市
    标的保持源站值不动。无日 K 的新股无法纠正，保留源站值。

    实现注意：按 quote_snapshot 逐票查首根日 K（走主键索引），避免对 kline_bar
    全表 GROUP BY（约三百万行会卡死）。
    on_progress：可选回调，接收 done/total/phase/message 等字段供任务卡片展示。
    """
    if market != "cn":
        return {"ok": True, "market": market, "corrected": 0, "skipped": "not_cn"}

    def _emit(**kwargs: Any) -> None:
        if on_progress is None:
            return
        try:
            on_progress(**kwargs)
        except Exception:  # noqa: BLE001
            pass

    year_start_ms = _calendar_year_start_ms()
    t0 = time.time()
    conn = get_conn()
    with _lock:
        _emit(phase="scan", message="读取 A 股快照…", done=0, total=0)
        snaps = conn.execute(
            """
            SELECT code, price, kline_symbol
            FROM quote_snapshot
            WHERE market = ?
              AND price IS NOT NULL
              AND kline_symbol IS NOT NULL
              AND kline_symbol != ''
            """,
            (market,),
        ).fetchall()
        total = len(snaps)
        _emit(
            phase="compute",
            message=f"逐票查首日收盘（共 {total}）…",
            done=0,
            total=total,
        )
        payload: list[tuple[float, str, str]] = []
        no_kline = 0
        old_listings = 0
        for i, snap in enumerate(snaps):
            code = str(snap["code"] or "")
            price = snap["price"]
            symbol = str(snap["kline_symbol"] or "")
            if not code or price is None or not symbol:
                continue
            bar = conn.execute(
                """
                SELECT ts, close FROM kline_bar
                WHERE market = ? AND period = '1d' AND symbol = ?
                ORDER BY ts ASC
                LIMIT 1
                """,
                (market, symbol),
            ).fetchone()
            if bar is None or bar["close"] is None or bar["ts"] is None:
                no_kline += 1
            elif int(bar["ts"]) < year_start_ms:
                old_listings += 1
            else:
                fc = float(bar["close"])
                if fc > 0:
                    ytd = (float(price) / fc - 1.0) * 100.0
                    payload.append((ytd, market, code))
            if on_progress is not None and (i % 80 == 0 or i + 1 == total):
                _emit(
                    phase="compute",
                    done=i + 1,
                    total=total,
                    current_code=code or None,
                    corrected=len(payload),
                    old_listings=old_listings,
                    no_kline=no_kline,
                    message=f"计算中 {i + 1}/{total}",
                )
        if payload:
            _emit(
                phase="write",
                done=total,
                total=total,
                current_code=None,
                message=f"写入 {len(payload)} 只新股…",
                corrected=len(payload),
            )
            conn.executemany(
                """
                UPDATE quote_snapshot
                SET change_percent_ytd = ?
                WHERE market = ? AND code = ?
                """,
                payload,
            )
            conn.commit()
    corrected = len(payload)
    elapsed = round(time.time() - t0, 2)
    msg = f"年初至今二级口径重算：改写 {corrected} 只年内新股"
    _log.info(
        "ytd secondary corrected=%s old=%s no_kline=%s scanned=%s elapsed=%.2fs",
        corrected,
        old_listings,
        no_kline,
        total,
        elapsed,
    )
    _emit(
        phase="done",
        done=total,
        total=total,
        current_code=None,
        corrected=corrected,
        old_listings=old_listings,
        no_kline=no_kline,
        message=msg,
    )
    return {
        "ok": True,
        "market": market,
        "corrected": corrected,
        "old_listings": old_listings,
        "no_kline": no_kline,
        "scanned": total,
        "total": total,
        "year_start_ms": year_start_ms,
        "elapsed_sec": elapsed,
        "message": msg,
    }


def upsert_snapshot_rows(market: str, rows: list[dict[str, Any]], *, source: str) -> int:
    """懒加载市场：按行 upsert，不删其它行。"""
    if not rows:
        return 0
    now = time.time()
    conn = get_conn()
    payload: list[tuple[Any, ...]] = []
    opt_cols = ", ".join(col for _, col in _OPTIONAL_FIELDS)
    opt_placeholders = ", ".join("?" for _ in _OPTIONAL_FIELDS)
    opt_updates = ",\n              ".join(
        f"{col} = COALESCE(excluded.{col}, quote_snapshot.{col})"
        for _, col in _OPTIONAL_FIELDS
    )
    for r in rows:
        payload.append(
            (
                market,
                str(r.get("code") or ""),
                str(r.get("name") or ""),
                r.get("price"),
                r.get("change"),
                r.get("changePercent"),
                *_resolve_optional_values(r),
                r.get("open"),
                r.get("prevClose"),
                r.get("high"),
                r.get("low"),
                r.get("volume"),
                r.get("amount"),
                r.get("turnoverRate"),
                r.get("volumeRatio"),
                r.get("amplitude"),
                r.get("pe"),
                r.get("pb"),
                r.get("totalMarketCap"),
                r.get("circulatingMarketCap"),
                r.get("klineSymbol"),
                1 if r.get("quoteReady", True) else 0,
                now,
                source,
                now,
            )
        )
    with _lock:
        conn.executemany(
            f"""
            INSERT INTO quote_snapshot(
              market, code, name, price, change_amt, change_percent,
              {opt_cols},
              open, prev_close, high, low, volume, amount,
              turnover_rate, volume_ratio, amplitude, pe, pb,
              total_market_cap, circulating_market_cap, kline_symbol,
              quote_ready, as_of, source, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, {opt_placeholders}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(market, code) DO UPDATE SET
              name = excluded.name,
              price = excluded.price,
              change_amt = excluded.change_amt,
              change_percent = excluded.change_percent,
              {opt_updates},
              open = excluded.open,
              prev_close = excluded.prev_close,
              high = excluded.high,
              low = excluded.low,
              volume = excluded.volume,
              amount = excluded.amount,
              turnover_rate = excluded.turnover_rate,
              volume_ratio = excluded.volume_ratio,
              amplitude = excluded.amplitude,
              pe = excluded.pe,
              pb = excluded.pb,
              total_market_cap = excluded.total_market_cap,
              circulating_market_cap = excluded.circulating_market_cap,
              kline_symbol = excluded.kline_symbol,
              quote_ready = excluded.quote_ready,
              as_of = excluded.as_of,
              source = excluded.source,
              updated_at = excluded.updated_at
            """,
            payload,
        )
        count = conn.execute(
            "SELECT COUNT(*) AS c FROM quote_snapshot WHERE market = ?", (market,)
        ).fetchone()["c"]
        conn.execute(
            """
            INSERT INTO market_meta(
              market, snapshot_as_of, snapshot_synced_at, symbols_synced_at,
              row_count, source, sync_state, last_error, etag
            ) VALUES (?, ?, ?, NULL, ?, ?, 'idle', NULL, NULL)
            ON CONFLICT(market) DO UPDATE SET
              snapshot_as_of = excluded.snapshot_as_of,
              snapshot_synced_at = excluded.snapshot_synced_at,
              row_count = excluded.row_count,
              source = excluded.source,
              sync_state = 'idle',
              last_error = NULL
            """,
            (market, now, now, int(count), source),
        )
        conn.commit()
    return len(payload)


def _code_match_keys(raw: str) -> set[str]:
    """生成用于匹配 code / kline_symbol 的候选键。"""
    s = (raw or "").strip()
    if not s:
        return set()
    low = s.lower()
    keys = {s, low, s.upper()}
    # sh600036 / sz000001 / bj8xxxxx / hk00700 / usAAPL
    for pfx in ("sh", "sz", "bj", "hk", "us"):
        if low.startswith(pfx) and len(low) > len(pfx):
            body = s[len(pfx) :]
            keys.add(body)
            keys.add(body.lower())
            keys.add(body.upper())
            keys.add(f"{pfx}{body}")
            keys.add(f"{pfx}{body.lower()}")
    # 纯数字 → 可能带交易所前缀
    digits = "".join(ch for ch in s if ch.isdigit())
    if digits:
        keys.add(digits)
        for pfx in ("sh", "sz", "bj"):
            keys.add(f"{pfx}{digits}")
    return {k for k in keys if k}


def snapshot_row_count(market: str) -> int:
    """廉价判断某市场是否已有快照（避免为 need_sync 全表读）。"""
    meta = get_market_meta(market)
    if meta and meta.get("row_count") is not None:
        try:
            return int(meta["row_count"] or 0)
        except (TypeError, ValueError):
            pass
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT COUNT(*) AS c FROM quote_snapshot WHERE market = ?", (market,)
        ).fetchone()
    return int(row["c"] if row else 0)


def symbol_row_count(market: str) -> int:
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT COUNT(*) AS c FROM symbol WHERE market = ? AND status = 'active'",
            (market,),
        ).fetchone()
    return int(row["c"] if row else 0)


def read_symbol_seeds(market: str) -> list[dict[str, Any]]:
    """代码表种子（code / name / klineSymbol），用于腾讯等按码补价。"""
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT code, symbol, name FROM symbol
            WHERE market = ? AND status = 'active'
            ORDER BY code
            """,
            (market,),
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        code = str(r["code"] or "").strip()
        if not code:
            continue
        kline = str(r["symbol"] or "").strip() or code
        out.append(
            {
                "code": code,
                "name": str(r["name"] or "") or code,
                "klineSymbol": kline,
                "quoteReady": False,
            }
        )
    return out


def pad_snapshot_with_seeds(
    rows: list[dict[str, Any]],
    seeds: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """用代码表补齐缺失标的（无报价也保留，避免全表被裁成一两千只）。"""
    if not seeds:
        return list(rows or [])
    by_code: dict[str, dict[str, Any]] = {}
    for r in rows or []:
        if not isinstance(r, dict):
            continue
        code = str(r.get("code") or "").strip()
        if code:
            by_code[code] = r
    for seed in seeds:
        code = str(seed.get("code") or "").strip()
        if not code or code in by_code:
            continue
        by_code[code] = {
            "code": code,
            "name": str(seed.get("name") or code),
            "klineSymbol": str(seed.get("klineSymbol") or seed.get("symbol") or code),
            "quoteReady": False,
            "price": None,
            "change": None,
            "changePercent": None,
            "volume": None,
            "amount": None,
            "pb": None,
            "pe": None,
            "totalMarketCap": None,
            "circulatingMarketCap": None,
            "open": None,
            "prevClose": None,
            "high": None,
            "low": None,
            "turnoverRate": None,
            "volumeRatio": None,
            "amplitude": None,
        }
    return list(by_code.values())


_SLIM_KEEP_ALWAYS = frozenset({"code", "name", "klineSymbol", "quoteReady"})


def search_symbols(
    market: str,
    q: str,
    *,
    limit: int = 50,
) -> list[dict[str, Any]]:
    """按代码/中文名模糊搜代码表（含尚无快照报价的标的）。"""
    needle = (q or "").strip()
    if not needle:
        return []
    lim = max(1, min(int(limit or 50), 200))
    like = f"%{needle}%"
    # 去市场前缀后再匹配代码（usORCL / ORCL）
    bare = needle
    for p in ("sh", "sz", "bj", "hk", "us", "SH", "SZ", "BJ", "HK", "US"):
        if bare.startswith(p) and len(bare) > len(p):
            bare = bare[len(p) :]
            break
    like_bare = f"%{bare}%"
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT code, symbol, name FROM symbol
            WHERE market = ? AND status = 'active'
              AND (
                code LIKE ? COLLATE NOCASE
                OR IFNULL(symbol, '') LIKE ? COLLATE NOCASE
                OR IFNULL(name, '') LIKE ?
                OR code LIKE ? COLLATE NOCASE
                OR IFNULL(symbol, '') LIKE ? COLLATE NOCASE
              )
            ORDER BY
              CASE
                WHEN upper(code) = upper(?) THEN 0
                WHEN upper(code) = upper(?) THEN 1
                WHEN IFNULL(name, '') = ? THEN 2
                WHEN upper(code) LIKE upper(?) THEN 3
                WHEN IFNULL(name, '') LIKE ? THEN 4
                ELSE 5
              END,
              length(code) ASC,
              code ASC
            LIMIT ?
            """,
            (
                market,
                like,
                like,
                like,
                like_bare,
                like_bare,
                bare,
                needle,
                needle,
                f"{bare}%",
                like,
                lim,
            ),
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        code = str(r["code"] or "").strip()
        if not code:
            continue
        kline = str(r["symbol"] or "").strip() or code
        out.append(
            {
                "code": code,
                "name": str(r["name"] or "") or code,
                "klineSymbol": kline,
                "quoteReady": False,
            }
        )
    return out


def read_snapshot(
    market: str,
    *,
    codes: list[str] | None = None,
    slim: bool = False,
    pad_seeds: bool = True,
) -> list[dict[str, Any]]:
    conn = get_conn()
    wanted: set[str] = set()
    if codes:
        for c in codes:
            wanted |= _code_match_keys(c)
        if not wanted:
            return []

    with _lock:
        if not wanted:
            rows = conn.execute(
                "SELECT * FROM quote_snapshot WHERE market = ?", (market,)
            ).fetchall()
        else:
            # 按码 SQL 过滤，自选/少量 codes 不再全表扫（us 约 1 万行时尤为明显）
            keys = list(wanted)
            placeholders = ",".join("?" for _ in keys)
            rows = conn.execute(
                f"""
                SELECT * FROM quote_snapshot
                WHERE market = ?
                  AND (
                    lower(code) IN ({placeholders})
                    OR lower(IFNULL(kline_symbol, '')) IN ({placeholders})
                  )
                """,
                (market, *[k.lower() for k in keys], *[k.lower() for k in keys]),
            ).fetchall()

    out: list[dict[str, Any]] = []
    for r in rows:
        out.append(row_to_quote_item(dict(r), slim=slim))
    if not codes:
        # 全市场列表：用代码表补齐未出快照的标的（如美股 ORCL），便于搜索
        if pad_seeds and market in ("cn", "hk", "us"):
            seeds = read_symbol_seeds(market)
            if seeds:
                out = pad_snapshot_with_seeds(out, seeds)
        return out

    filtered: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in out:
        code = str(item.get("code") or "")
        kline = str(item.get("klineSymbol") or "")
        keys = _code_match_keys(code) | _code_match_keys(kline)
        if keys & wanted:
            uid = code or kline
            if uid in seen:
                continue
            seen.add(uid)
            filtered.append(item)
    # 按码查询时也回退代码表，避免「有码无快照」搜不到
    if pad_seeds and market in ("cn", "hk", "us") and codes:
        have = {str(x.get("code") or "").upper() for x in filtered}
        seeds = read_symbol_seeds(market)
        for seed in seeds:
            code = str(seed.get("code") or "").strip()
            kline = str(seed.get("klineSymbol") or seed.get("symbol") or code)
            keys = _code_match_keys(code) | _code_match_keys(kline)
            if not (keys & wanted):
                continue
            if code.upper() in have:
                continue
            filtered.append(
                {
                    "code": code,
                    "name": str(seed.get("name") or code),
                    "klineSymbol": kline,
                    "quoteReady": False,
                    "price": None,
                    "change": None,
                    "changePercent": None,
                }
            )
            have.add(code.upper())
    return filtered


def row_to_quote_item(r: dict[str, Any], *, slim: bool = False) -> dict[str, Any]:
    item: dict[str, Any] = {
        "code": r.get("code"),
        "name": r.get("name") or "",
        "klineSymbol": r.get("kline_symbol") or r.get("code"),
        "quoteReady": bool(r.get("quote_ready", 1)),
        "price": r.get("price"),
        "change": r.get("change_amt"),
        "changePercent": r.get("change_percent"),
        "volume": r.get("volume"),
        "amount": r.get("amount"),
        "pb": r.get("pb"),
        "pe": r.get("pe"),
        "totalMarketCap": r.get("total_market_cap"),
        "circulatingMarketCap": r.get("circulating_market_cap"),
        "open": r.get("open"),
        "prevClose": r.get("prev_close"),
        "high": r.get("high"),
        "low": r.get("low"),
        "turnoverRate": r.get("turnover_rate"),
        "volumeRatio": r.get("volume_ratio"),
        "amplitude": r.get("amplitude"),
    }
    for api_key, col in _OPTIONAL_FIELDS:
        val = r.get(col)
        if slim and val is None:
            continue
        item[api_key] = val
    if not slim:
        return item
    # 列表页：丢掉 null，显著缩小 us/hk 全市场 JSON（可从 ~10MB 降到数 MB）
    return {
        k: v
        for k, v in item.items()
        if k in _SLIM_KEEP_ALWAYS or v is not None
    }


def clear_market(market: str | None, what: str = "snapshot") -> None:
    conn = get_conn()
    with _lock:
        if market:
            if what in ("snapshot", "all"):
                conn.execute("DELETE FROM quote_snapshot WHERE market = ?", (market,))
                conn.execute(
                    """
                    UPDATE market_meta SET snapshot_as_of = NULL, snapshot_synced_at = NULL,
                      row_count = 0, sync_state = 'idle', last_error = NULL
                    WHERE market = ?
                    """,
                    (market,),
                )
            if what == "all":
                conn.execute("DELETE FROM symbol WHERE market = ?", (market,))
                conn.execute("DELETE FROM market_meta WHERE market = ?", (market,))
        else:
            if what in ("snapshot", "all"):
                conn.execute("DELETE FROM quote_snapshot")
                conn.execute(
                    """
                    UPDATE market_meta SET snapshot_as_of = NULL, snapshot_synced_at = NULL,
                      row_count = 0, sync_state = 'idle', last_error = NULL
                    """
                )
            if what == "all":
                conn.execute("DELETE FROM symbol")
                conn.execute("DELETE FROM market_meta")
        conn.commit()


def dump_status(mode: str) -> dict[str, Any]:
    metas = list_market_meta()
    now = time.time()
    markets = []
    for m in metas:
        as_of = m.get("snapshot_as_of")
        age = (now - float(as_of)) if as_of else None
        markets.append(
            {
                "market": m["market"],
                "as_of": as_of,
                "synced_at": m.get("snapshot_synced_at"),
                "age_sec": age,
                "row_count": m.get("row_count") or 0,
                "source": m.get("source"),
                "sync_state": m.get("sync_state"),
                "last_error": m.get("last_error"),
            }
        )
    return {
        "ok": True,
        "mode": mode,
        "quote_source": get_quote_source(),
        "db": str(__import__("cache.db", fromlist=["db_path"]).db_path()),
        "markets": markets,
    }
