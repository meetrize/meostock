"""把 Agent 正文里的库内股票名称 / 代码换成可点击的 kline: 链接。"""

from __future__ import annotations

import re
import threading
import time
from typing import Any

from agent.tools.db_readonly import open_ro
from cache.db import db_path

# 两字母代码里特别容易撞上英文/缩写的，不自动当股票点
_TICKER_STOP = frozenset(
    {
        "AI",
        "AM",
        "AN",
        "AS",
        "AT",
        "BE",
        "BY",
        "CN",
        "DO",
        "ET",
        "GO",
        "HK",
        "ID",
        "IF",
        "IN",
        "IS",
        "IT",
        "MY",
        "NO",
        "OF",
        "OK",
        "ON",
        "OR",
        "PC",
        "PM",
        "SH",
        "SO",
        "SZ",
        "TO",
        "TV",
        "UK",
        "UP",
        "US",
        "WE",
    }
)

_NAME_MARKETS = frozenset({"cn", "hk", "us"})
_MARKET_RANK = {"cn": 0, "hk": 1, "us": 2}
_PROTECT = re.compile(r"```[\s\S]*?```|`[^`\n]+`|\[[^\]]+\]\([^)]+\)")
_PREFIX = re.compile(r"(?i)^(sh|sz|bj)(\d{6})$|^(hk)(\d{4,5})$|^(us)([A-Za-z][A-Za-z0-9.]{0,9})$")

_lock = threading.Lock()
_cached: dict[str, Any] | None = None
_cached_mtime = 0.0
_cached_at = 0.0


class _Trie:
    __slots__ = ("n", "hit")

    def __init__(self) -> None:
        self.n: dict[str, _Trie] = {}
        self.hit: dict[str, str] | None = None  # kline -> display name; None = 未结束; {} 占位后写入


def _node() -> _Trie:
    return _Trie()


def _kline_of(market: str, code: str, stored: str) -> str:
    s = (stored or "").strip()
    if s:
        return s
    m = (market or "").lower()
    c = (code or "").strip()
    if m == "cn" and c.isdigit() and len(c) == 6:
        prefix = "sh" if c.startswith(("5", "6", "9")) else "sz"
        return f"{prefix}{c}"
    if m == "hk" and c.isdigit():
        return f"hk{c.zfill(5)}"
    if m == "us" and c:
        return f"us{c}"
    return c


def _name_aliases(name: str) -> list[str]:
    raw = (name or "").strip()
    if len(raw) < 2:
        return []
    out = [raw]
    if raw.startswith("*"):
        plain = raw.lstrip("*").strip()
        if len(plain) >= 2:
            out.append(plain)
    # 去重保序
    seen: set[str] = set()
    uniq: list[str] = []
    for n in out:
        if n not in seen:
            seen.add(n)
            uniq.append(n)
    return uniq


def _load() -> dict[str, Any]:
    by_code: dict[str, dict[str, str]] = {}
    by_symbol: dict[str, dict[str, str]] = {}
    trie = _node()
    # name -> {kline: display}
    name_hits: dict[str, dict[str, str]] = {}

    conn = open_ro()
    try:
        rows = conn.execute(
            """
            SELECT market, code, symbol, name
            FROM symbol
            WHERE IFNULL(name, '') != '' OR IFNULL(code, '') != ''
            """
        ).fetchall()
    finally:
        conn.close()

    for r in rows:
        market = str(r["market"] or "").lower()
        code = str(r["code"] or "").strip()
        name = str(r["name"] or "").strip()
        ks = _kline_of(market, code, str(r["symbol"] or ""))
        if not ks:
            continue
        display = name or code or ks
        meta = {"kline": ks, "name": display, "code": code, "market": market}
        if code:
            by_code.setdefault(code, {})
            by_code[code][ks] = display
            by_code.setdefault(code.upper(), {})
            by_code[code.upper()][ks] = display
        by_symbol.setdefault(ks.lower(), {})
        by_symbol[ks.lower()][ks] = display
        if market in _NAME_MARKETS:
            for alias in _name_aliases(name):
                name_hits.setdefault(alias, {})
                name_hits[alias][ks] = (market, display)

    for alias, hits in name_hits.items():
        chosen = _prefer_hit(hits)
        if not chosen:
            continue
        node = trie
        for ch in alias:
            node = node.n.setdefault(ch, _node())
        node.hit = {chosen[0]: chosen[1]}
    return {"by_code": by_code, "by_symbol": by_symbol, "trie": trie}


def _catalog() -> dict[str, Any]:
    global _cached, _cached_mtime, _cached_at
    now = time.time()
    path = db_path()
    try:
        mtime = path.stat().st_mtime if path.is_file() else 0.0
    except OSError:
        mtime = 0.0
    with _lock:
        if _cached is not None and _cached_mtime == mtime and now - _cached_at < 300:
            return _cached
        try:
            data = _load()
        except Exception:
            if _cached is not None:
                return _cached
            data = {"by_code": {}, "by_symbol": {}, "trie": _node()}
        _cached = data
        _cached_mtime = mtime
        _cached_at = now
        return data


def _prefer_hit(hits: dict[str, tuple[str, str]]) -> tuple[str, str] | None:
    """同名多地上市时按 cn > hk > us 取一只；同一市场多只则放弃按名称链接。"""
    if not hits:
        return None
    if len(hits) == 1:
        ks, (_market, display) = next(iter(hits.items()))
        return ks, display
    ranks = {_MARKET_RANK.get(market, 9) for market, _name in hits.values()}
    best_rank = min(ranks)
    chosen = [
        (ks, display)
        for ks, (market, display) in hits.items()
        if _MARKET_RANK.get(market, 9) == best_rank
    ]
    if len(chosen) != 1:
        return None
    return chosen[0]


def _lookup_code(token: str, cat: dict[str, Any]) -> dict[str, str] | None:
    raw = token.strip()
    if not raw:
        return None
    by_symbol: dict[str, dict[str, str]] = cat["by_symbol"]
    by_code: dict[str, dict[str, str]] = cat["by_code"]
    sym = by_symbol.get(raw.lower())
    if sym and len(sym) == 1:
        ks, name = next(iter(sym.items()))
        return {"kline": ks, "name": name, "code": raw}
    pref = _PREFIX.match(raw)
    if pref:
        if pref.group(2):
            code = pref.group(2)
        elif pref.group(4):
            code = pref.group(4).lstrip("0") or pref.group(4)
            # hk 代码在库里可能是 00700 或 700
            hits = by_code.get(pref.group(4)) or by_code.get(code)
            if hits and len(hits) == 1:
                ks, name = next(iter(hits.items()))
                return {"kline": ks, "name": name, "code": pref.group(4)}
            return None
        else:
            code = pref.group(6).upper()
        hits = by_code.get(code) or by_code.get(code.upper())
        if hits and len(hits) == 1:
            ks, name = next(iter(hits.items()))
            return {"kline": ks, "name": name, "code": code}
        # 前缀本身已是唯一 kline
        if sym and len(sym) == 1:
            ks, name = next(iter(sym.items()))
            return {"kline": ks, "name": name, "code": code}
        return None
    if raw.isdigit() and len(raw) == 6:
        hits = by_code.get(raw)
        if hits and len(hits) == 1:
            ks, name = next(iter(hits.items()))
            return {"kline": ks, "name": name, "code": raw}
        # 多市场同代码时优先 A 股
        if hits:
            for ks, name in hits.items():
                if ks.lower().startswith(("sh", "sz", "bj")):
                    return {"kline": ks, "name": name, "code": raw}
    if raw.isdigit() and len(raw) == 5 and raw.startswith("0"):
        hits = by_code.get(raw) or by_code.get(raw.lstrip("0"))
        if hits and len(hits) == 1:
            ks, name = next(iter(hits.items()))
            return {"kline": ks, "name": name, "code": raw}
    if re.fullmatch(r"[A-Z][A-Z0-9.]{1,7}", raw) and raw not in _TICKER_STOP:
        hits = by_code.get(raw)
        if hits and len(hits) == 1:
            ks, name = next(iter(hits.items()))
            return {"kline": ks, "name": name, "code": raw}
    return None


def _longest_name(text: str, i: int, trie: _Trie) -> tuple[int, dict[str, str] | None]:
    node = trie
    best_len = 0
    best: dict[str, str] | None = None
    j = i
    n = len(text)
    while j < n and text[j] in node.n:
        node = node.n[text[j]]
        j += 1
        if node.hit and len(node.hit) == 1:
            best_len = j - i
            ks, name = next(iter(node.hit.items()))
            best = {"kline": ks, "name": name, "code": ""}
    return best_len, best


def _match_token(text: str, i: int, cat: dict[str, Any]) -> tuple[int, dict[str, str] | None]:
    n = len(text)
    ch = text[i]
    # 名称：从当前字符走 trie（中文、*ST 等）
    name_len, name_hit = _longest_name(text, i, cat["trie"])
    code_len = 0
    code_hit = None
    if ch.isdigit() or ("A" <= ch <= "Z") or ("a" <= ch <= "z"):
        prev_ok = i == 0 or not (text[i - 1].isalnum() or text[i - 1] in "._")
        if prev_ok:
            j = i
            while j < n and (text[j].isalnum() or text[j] in "._"):
                j += 1
            token = text[i:j]
            # 去掉末尾孤立点
            token = token.rstrip(".")
            hit = _lookup_code(token, cat)
            if hit:
                code_len = len(token)
                code_hit = hit
    if name_len >= 2 and name_hit:
        label = text[i : i + name_len]
        if label.isascii():
            end = i + name_len
            prev_ok = i == 0 or not (text[i - 1].isalnum() or text[i - 1] in "._")
            next_ok = end >= n or not (text[end].isalnum() or text[end] in "._")
            if not (prev_ok and next_ok):
                name_len, name_hit = 0, None
    if code_len > name_len and code_hit:
        return code_len, code_hit
    if name_len >= 2 and name_hit:
        return name_len, name_hit
    if code_hit:
        return code_len, code_hit
    return 0, None


def linkify_stock_mentions(
    text: str,
    *,
    limit_entities: int = 60,
) -> tuple[str, list[dict[str, Any]]]:
    """返回替换后的 markdown，以及去重后的标的列表（供底部芯片）。"""
    if not text:
        return text, []
    cat = _catalog()
    protected: list[str] = []

    def _hold(m: re.Match[str]) -> str:
        protected.append(m.group(0))
        return f"\x00{len(protected) - 1}\x00"

    masked = _PROTECT.sub(_hold, text)
    out: list[str] = []
    entities: list[dict[str, Any]] = []
    seen: set[str] = set()
    i = 0
    n = len(masked)
    while i < n:
        if masked[i] == "\x00":
            j = masked.find("\x00", i + 1)
            if j < 0:
                out.append(masked[i:])
                break
            out.append(masked[i : j + 1])
            i = j + 1
            continue
        span, hit = _match_token(masked, i, cat)
        if not hit or span <= 0:
            out.append(masked[i])
            i += 1
            continue
        label = masked[i : i + span]
        ks = hit["kline"]
        out.append(f"[{label}](kline:{ks})")
        if ks not in seen and len(entities) < limit_entities:
            seen.add(ks)
            entities.append(
                {
                    "name": hit.get("name") or label,
                    "code": hit.get("code") or "",
                    "klineSymbol": ks,
                    "klineUrl": f"/?symbol={ks}",
                    "market": "",
                }
            )
        i += span

    linked = "".join(out)

    def _restore(m: re.Match[str]) -> str:
        return protected[int(m.group(1))]

    linked = re.sub(r"\x00(\d+)\x00", _restore, linked)
    return linked, entities
