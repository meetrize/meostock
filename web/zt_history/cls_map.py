"""财联社涨停驱动 → 涨跌停历史快照字段映射。"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from zt_history import store

_SH = ZoneInfo("Asia/Shanghai")
_UP_NUM_RE = re.compile(r"(\d+)\s*天\s*(\d+)\s*板")
_BOARD_RE = re.compile(r"(\d+)\s*板")


def sina_to_yahoo(secu: str) -> str:
    """sh600376 / sz000158 / bj430047 → 600376.SS / 000158.SZ / 430047.BJ"""
    s = str(secu or "").strip().lower()
    m = re.match(r"^(sh|sz|bj)(\d{6})$", s)
    if m:
        exch, code = m.group(1), m.group(2)
        suffix = {"sh": "SS", "sz": "SZ", "bj": "BJ"}[exch]
        return f"{code}.{suffix}"
    digits = "".join(c for c in s if c.isdigit())
    if len(digits) == 6:
        if digits.startswith("6"):
            return f"{digits}.SS"
        if digits.startswith(("0", "3")):
            return f"{digits}.SZ"
        return f"{digits}.BJ"
    return s.upper()


def parse_limit_up_days(up_num: Any) -> int:
    text = str(up_num or "").strip()
    if not text:
        return 1
    m = _UP_NUM_RE.search(text)
    if m:
        try:
            return max(1, int(m.group(2)))
        except ValueError:
            pass
    m2 = _BOARD_RE.search(text)
    if m2:
        try:
            return max(1, int(m2.group(1)))
        except ValueError:
            pass
    if "首板" in text:
        return 1
    return 1


def parse_up_num_span(up_num: Any) -> tuple[int, int]:
    """解析 up_num → (天数, 板数)。无天数时天数=板数；空/首板 → (1, 1)。"""
    text = str(up_num or "").strip()
    if not text or "首板" in text:
        return 1, 1
    m = _UP_NUM_RE.search(text)
    if m:
        try:
            days = max(1, int(m.group(1)))
            boards = max(1, int(m.group(2)))
            return days, boards
        except ValueError:
            pass
    boards = parse_limit_up_days(text)
    return boards, boards


def build_continuous_ladder_from_plates(plates: list[Any]) -> list[dict[str, Any]]:
    """按表格 up_num 汇总连板梯队（≥2 板），忽略上游 continuous_limit_up。

    按完整 up_num 文案分组（如「6天4板」与「4天3板」分开），板数降序、天数降序。
    """
    if not isinstance(plates, list):
        return []
    by_code: dict[str, dict[str, Any]] = {}
    for plate in plates:
        if not isinstance(plate, dict):
            continue
        for stock in plate.get("stock_list") or []:
            if not isinstance(stock, dict):
                continue
            code = str(stock.get("secu_code") or "").strip().lower()
            name = str(stock.get("secu_name") or "").strip()
            key = code or name
            if not key or key in by_code:
                continue
            up_num = str(stock.get("up_num") or "").strip()
            days, boards = parse_up_num_span(up_num)
            if boards < 2:
                continue
            label = up_num or f"{boards}板"
            by_code[key] = {
                "secu_code": stock.get("secu_code") or "",
                "secu_name": name,
                "up_num": up_num,
                "label": label,
                "days": days,
                "height": boards,
            }

    groups: dict[str, dict[str, Any]] = {}
    for item in by_code.values():
        label = str(item["label"])
        g = groups.get(label)
        if g is None:
            g = {
                "height": item["height"],
                "days": item["days"],
                "label": label,
                "stock_list": [],
            }
            groups[label] = g
        g["stock_list"].append(
            {
                "secu_code": item["secu_code"],
                "secu_name": item["secu_name"],
                "up_num": item["up_num"],
            }
        )

    ordered = sorted(
        groups.values(),
        key=lambda g: (-int(g["height"]), -int(g["days"]), str(g["label"])),
    )
    return ordered


def parse_limit_ts(time_str: Any) -> int | None:
    text = str(time_str or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%H:%M:%S"):
        try:
            if fmt == "%H:%M:%S":
                today = datetime.now(_SH).strftime("%Y-%m-%d")
                dt = datetime.strptime(f"{today} {text}", "%Y-%m-%d %H:%M:%S").replace(
                    tzinfo=_SH
                )
            else:
                dt = datetime.strptime(text, fmt).replace(tzinfo=_SH)
            return int(dt.timestamp())
        except ValueError:
            continue
    return None


def build_from_cls_plates(
    plates: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """把 plate_stock 转成 store.replace_day_snapshot 所需 stocks/themes/memberships。

    stocks[].raw 写成选股宝兼容结构，便于历史页 xgb-pool 回放。
    """
    stocks_by_symbol: dict[str, dict[str, Any]] = {}
    themes: list[dict[str, Any]] = []
    memberships: list[dict[str, Any]] = []

    for sort_i, plate in enumerate(plates):
        if not isinstance(plate, dict):
            continue
        plate_name = str(plate.get("secu_name") or "").strip() or "未命名"
        plate_code = str(plate.get("secu_code") or "").strip()
        plate_id = plate_code or f"_cls:{plate_name}"
        plate_reason = str(plate.get("up_reason") or "").strip()
        stock_list = plate.get("stock_list") if isinstance(plate.get("stock_list"), list) else []
        symbols: list[str] = []

        for stock in stock_list:
            if not isinstance(stock, dict):
                continue
            secu = str(stock.get("secu_code") or "").strip()
            if not secu:
                continue
            symbol = sina_to_yahoo(secu)
            code = store.symbol_to_code(symbol)
            name = str(stock.get("secu_name") or "")
            change = stock.get("change")
            try:
                change_f = float(change) if change is not None else None
            except (TypeError, ValueError):
                change_f = None
            # 若上游给的是百分数（>1.5），压成小数
            if change_f is not None and abs(change_f) > 1.5:
                change_f = change_f / 100.0
            price = stock.get("last_px")
            limit_up_days = parse_limit_up_days(stock.get("up_num"))
            stock_reason = str(stock.get("up_reason") or "").strip()
            tags = stock.get("up_tags") if isinstance(stock.get("up_tags"), list) else []
            ts = parse_limit_ts(stock.get("time"))

            raw = {
                "symbol": symbol,
                "stock_chi_name": name,
                "price": price,
                "change_percent": change_f,
                "limit_up_days": limit_up_days,
                "limit_down_days": 0,
                "break_limit_up_times": 0,
                "break_limit_down_times": 0,
                "first_limit_up": ts or 0,
                "last_limit_up": ts or 0,
                "first_limit_down": 0,
                "last_limit_down": 0,
                "m_days_n_boards_boards": limit_up_days,
                "m_days_n_boards_days": limit_up_days,
                "surge_reason": {
                    "stock_reason": stock_reason,
                    "related_plates": [
                        {
                            "plate_id": plate_id,
                            "plate_name": plate_name,
                            "plate_reason": plate_reason,
                        }
                    ],
                },
                "up_tags": tags,
                "cmc": stock.get("cmc"),
                "cls_secu_code": secu,
                "cls_up_num": stock.get("up_num"),
                "cls_time": stock.get("time"),
                "_source": "cls",
            }

            if symbol not in stocks_by_symbol:
                stocks_by_symbol[symbol] = {
                    "symbol": symbol,
                    "code": code,
                    "name": name,
                    "price": price,
                    "change_percent": change_f,
                    "limit_up_days": limit_up_days,
                    "limit_down_days": 0,
                    "break_times": 0,
                    "first_limit_ts": ts,
                    "last_limit_ts": ts,
                    "stock_reason": stock_reason,
                    "raw": raw,
                }
            else:
                # 多概念：追加 related_plates，保留更长原因
                prev = stocks_by_symbol[symbol]
                prev_raw = prev.get("raw") if isinstance(prev.get("raw"), dict) else {}
                surge = (
                    prev_raw.get("surge_reason")
                    if isinstance(prev_raw.get("surge_reason"), dict)
                    else {}
                )
                related = surge.get("related_plates")
                if not isinstance(related, list):
                    related = []
                if not any(
                    isinstance(p, dict) and str(p.get("plate_id")) == plate_id for p in related
                ):
                    related.append(
                        {
                            "plate_id": plate_id,
                            "plate_name": plate_name,
                            "plate_reason": plate_reason,
                        }
                    )
                surge["related_plates"] = related
                if stock_reason and (
                    not surge.get("stock_reason")
                    or len(stock_reason) > len(str(surge.get("stock_reason") or ""))
                ):
                    surge["stock_reason"] = stock_reason
                    prev["stock_reason"] = stock_reason
                prev_raw["surge_reason"] = surge
                prev["raw"] = prev_raw

            if symbol not in symbols:
                symbols.append(symbol)
            memberships.append({"symbol": symbol, "plate_id": plate_id})

        try:
            core_pcp = float(plate.get("change")) if plate.get("change") is not None else None
        except (TypeError, ValueError):
            core_pcp = None
        if core_pcp is not None and abs(core_pcp) <= 1.5:
            # 存成与选股宝类似的小数；展示侧可自行 *100
            pass
        themes.append(
            {
                "plate_id": plate_id,
                "plate_name": plate_name,
                "plate_reason": plate_reason,
                "stock_count": len(symbols),
                "sort_order": sort_i,
                "symbols": symbols,
                "core_avg_pcp": core_pcp,
                "limit_up_count": plate.get("plate_stock_up_num")
                if plate.get("plate_stock_up_num") is not None
                else len(symbols),
            }
        )

    if not themes and stocks_by_symbol:
        themes.append(
            {
                "plate_id": store.OTHER_PLATE_ID,
                "plate_name": "其他",
                "plate_reason": "",
                "stock_count": len(stocks_by_symbol),
                "sort_order": 0,
                "symbols": list(stocks_by_symbol.keys()),
            }
        )
        for symbol in stocks_by_symbol:
            memberships.append(
                {"symbol": symbol, "plate_id": store.OTHER_PLATE_ID, "is_primary": True}
            )

    # is_primary：每个股票只保留第一次出现的概念为主概念
    seen_primary: set[str] = set()
    fixed_memberships: list[dict[str, Any]] = []
    for m in memberships:
        sym = m["symbol"]
        is_primary = sym not in seen_primary
        if is_primary:
            seen_primary.add(sym)
        fixed_memberships.append(
            {"symbol": sym, "plate_id": m["plate_id"], "is_primary": is_primary}
        )

    return list(stocks_by_symbol.values()), themes, fixed_memberships


def day_snapshot_to_cls_payload(data: dict[str, Any]) -> dict[str, Any]:
    """把 load_day 结果还原成涨停驱动页可用的 plate_stock 结构。"""
    themes = data.get("themes") if isinstance(data.get("themes"), list) else []
    stocks = data.get("stocks") if isinstance(data.get("stocks"), list) else []
    by_symbol = {
        str(s.get("symbol") or ""): s for s in stocks if isinstance(s, dict) and s.get("symbol")
    }

    plate_stock: list[dict[str, Any]] = []
    for t in themes:
        if not isinstance(t, dict):
            continue
        symbols = t.get("symbols") if isinstance(t.get("symbols"), list) else []
        stock_list: list[dict[str, Any]] = []
        for sym in symbols:
            item = by_symbol.get(str(sym))
            if not isinstance(item, dict):
                continue
            snap = item.get("_snap") if isinstance(item.get("_snap"), dict) else {}
            # item 本身是 raw_json 展开
            secu = str(item.get("cls_secu_code") or "")
            if not secu:
                symbol = str(item.get("symbol") or "")
                code = store.symbol_to_code(symbol)
                if symbol.endswith(".SS") or symbol.upper().startswith("SH"):
                    secu = f"sh{code}"
                elif symbol.endswith(".BJ") or symbol.upper().startswith("BJ"):
                    secu = f"bj{code}"
                else:
                    secu = f"sz{code}"
            stock_list.append(
                {
                    "secu_code": secu,
                    "secu_name": item.get("stock_chi_name") or snap.get("name") or "",
                    "change": item.get("change_percent"),
                    "last_px": item.get("price"),
                    "cmc": item.get("cmc"),
                    "time": item.get("cls_time")
                    or (
                        datetime.fromtimestamp(int(item["first_limit_up"]), _SH).strftime(
                            "%Y-%m-%d %H:%M:%S"
                        )
                        if item.get("first_limit_up")
                        else ""
                    ),
                    "up_num": item.get("cls_up_num")
                    or (
                        f"{item.get('limit_up_days')}板"
                        if item.get("limit_up_days")
                        else ""
                    ),
                    "up_reason": (item.get("surge_reason") or {}).get("stock_reason")
                    if isinstance(item.get("surge_reason"), dict)
                    else (snap.get("stock_reason") or ""),
                    "up_tags": item.get("up_tags")
                    if isinstance(item.get("up_tags"), list)
                    else [],
                }
            )
        plate_stock.append(
            {
                "secu_code": str(t.get("plate_id") or ""),
                "secu_name": t.get("plate_name") or "",
                "up_reason": t.get("plate_reason") or "",
                "change": t.get("core_avg_pcp"),
                "plate_stock_up_num": t.get("limit_up_count") or len(stock_list),
                "stock_list": stock_list,
            }
        )

    return {
        "ok": True,
        "source": "zt_history",
        "source_name": "涨跌停历史",
        "date": data.get("trade_date"),
        "captured_at": data.get("captured_at"),
        "continuous_limit_up": build_continuous_ladder_from_plates(plate_stock),
        "plate_stock": plate_stock,
        "plate_count": len(plate_stock),
        "stock_count": sum(len(p.get("stock_list") or []) for p in plate_stock),
    }
