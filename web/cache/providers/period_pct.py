"""多日涨幅回填：快照缺 30 日字段时，用腾讯日 K / 本地日 K 计算。"""

from __future__ import annotations

import json
import logging
import threading
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from cache import models
from cache.db import _lock, get_conn

_log = logging.getLogger("quote-cache.period-pct")

_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

_enrich_lock = threading.Lock()
_enrich_running: set[str] = set()


def _pct_from_closes(closes: list[float], days: int) -> float | None:
    """相对 N 个交易日前收盘的涨跌幅（%）。需要至少 days+1 根 K。"""
    n = int(days)
    if n <= 0 or len(closes) <= n:
        return None
    base = closes[-(n + 1)]
    last = closes[-1]
    if base is None or last is None or base == 0:
        return None
    try:
        return round((float(last) / float(base) - 1.0) * 100.0, 2)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def _fetch_tencent_day_closes(symbol: str, *, limit: int = 70) -> list[float]:
    """symbol 形如 sh600519 / sz000001。"""
    sym = (symbol or "").strip().lower()
    if not sym:
        return []
    lmt = max(40, min(int(limit), 120))
    url = (
        "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?"
        f"param={sym},day,,,{lmt},qfq"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _BROWSER_UA,
            "Referer": "https://finance.qq.com/",
            "Accept": "application/json,text/plain,*/*",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    data = json.loads(raw)
    node = (data.get("data") or {}).get(sym) or {}
    rows = node.get("qfqday") or node.get("day") or []
    closes: list[float] = []
    for row in rows:
        if not isinstance(row, (list, tuple)) or len(row) < 3:
            continue
        try:
            closes.append(float(row[2]))
        except (TypeError, ValueError):
            continue
    return closes


def _local_day_closes(market: str, symbol: str, *, limit: int = 70) -> list[float]:
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT close FROM kline_bar
            WHERE market=? AND symbol=? AND period='day' AND close IS NOT NULL
            ORDER BY ts ASC
            """,
            (market, symbol),
        ).fetchall()
    closes = [float(r["close"]) for r in rows if r["close"] is not None]
    if limit > 0 and len(closes) > limit:
        closes = closes[-limit:]
    return closes


def _resolve_tx_symbol(market: str, code: str, kline_symbol: str) -> str | None:
    raw = (kline_symbol or code or "").strip().lower()
    if not raw:
        return None
    if raw.startswith(("sh", "sz", "bj")) and len(raw) >= 8:
        return raw
    digits = "".join(ch for ch in raw if ch.isdigit()) or "".join(
        ch for ch in code if ch.isdigit()
    )
    if not digits:
        return None
    if market == "hk":
        return None  # 港股日 K 源另议；一期只回填 A 股 30 日
    if digits.startswith(("5", "6", "9")):
        return f"sh{digits}"
    if digits.startswith(("4", "8")) or digits.startswith("92"):
        return f"bj{digits}"
    return f"sz{digits}"


def _missing_30d_rows(market: str) -> list[dict[str, str]]:
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT code, IFNULL(kline_symbol, code) AS kline_symbol
            FROM quote_snapshot
            WHERE market = ?
              AND change_percent_30d IS NULL
              AND code IS NOT NULL
              AND code != ''
            """,
            (market,),
        ).fetchall()
    return [
        {"code": str(r["code"]), "klineSymbol": str(r["kline_symbol"] or r["code"])}
        for r in rows
    ]


def enrich_change_percent_30d(
    market: str,
    *,
    max_workers: int = 12,
    limit: int | None = None,
) -> int:
    """为缺 30 日涨幅的标的回填；优先本地日 K，否则拉腾讯日 K。"""
    if market != "cn":
        return 0
    rows = _missing_30d_rows(market)
    if limit is not None:
        rows = rows[: max(0, int(limit))]
    if not rows:
        return 0

    def _one(item: dict[str, str]) -> dict[str, Any] | None:
        code = item["code"]
        kline = item["klineSymbol"]
        closes = _local_day_closes(market, kline, limit=70)
        if len(closes) <= 30:
            tx = _resolve_tx_symbol(market, code, kline)
            if tx:
                try:
                    closes = _fetch_tencent_day_closes(tx, limit=70)
                except (
                    urllib.error.URLError,
                    TimeoutError,
                    json.JSONDecodeError,
                    KeyError,
                    TypeError,
                    ValueError,
                ):
                    return None
        pct30 = _pct_from_closes(closes, 30)
        if pct30 is None:
            return None
        return {"code": code, "changePercent30d": pct30}

    patches: list[dict[str, Any]] = []
    workers = max(1, min(int(max_workers), 24))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_one, row) for row in rows]
        for fut in as_completed(futs):
            try:
                hit = fut.result()
            except Exception:
                continue
            if hit:
                patches.append(hit)
            if len(patches) >= 200:
                models.update_period_pct_rows(market, patches)
                patches = []
    if patches:
        models.update_period_pct_rows(market, patches)
    return len(rows)


def schedule_enrich_change_percent_30d(market: str) -> None:
    """同步完成后后台补 30 日，不阻塞行情首屏。"""
    if market != "cn":
        return
    with _enrich_lock:
        if market in _enrich_running:
            return
        _enrich_running.add(market)

    def _run() -> None:
        try:
            n = enrich_change_percent_30d(market)
            if n:
                _log.info("enriched changePercent30d candidates=%s market=%s", n, market)
        except Exception:
            _log.exception("enrich changePercent30d failed market=%s", market)
        finally:
            with _enrich_lock:
                _enrich_running.discard(market)

    threading.Thread(
        target=_run,
        name=f"period-pct-30d-{market}",
        daemon=True,
    ).start()
