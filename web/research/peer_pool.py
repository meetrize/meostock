"""同业成分市值树图数据（驾驶舱行业空间页）。"""

from __future__ import annotations

from typing import Any

from cache.board_concepts import (
    concept_name_key,
    get_stock_items_from_db,
    pure_a_share_code,
)
from cache.db import _lock, get_conn, init_db


def peer_treemap(symbol: str, *, limit: int = 40) -> dict[str, Any]:
    pure = pure_a_share_code(symbol) or (symbol or "").strip()
    if not pure:
        return {"ok": False, "error": "symbol required"}

    board_map = get_stock_items_from_db([pure], category="board")
    boards = board_map.get(pure) or []
    industries = [b for b in boards if b.get("kind") == "industry" and b.get("name")]
    if not industries:
        return {
            "ok": True,
            "symbol": pure,
            "board": None,
            "items": [],
            "data_gap": True,
            "message": "无行业板块映射，无法画同业树图",
        }

    industries.sort(key=lambda b: len(str(b.get("name") or "")), reverse=True)
    board_name = str(industries[0]["name"])
    name_key = concept_name_key(board_name)

    init_db()
    conn = get_conn()
    lim = max(5, min(int(limit), 80))
    with _lock:
        rows = conn.execute(
            """
            SELECT
              m.code AS code,
              COALESCE(q.name, m.code) AS name,
              q.change_percent AS change_percent,
              q.total_market_cap AS total_market_cap,
              q.pe AS pe
            FROM stock_board_map m
            LEFT JOIN quote_snapshot q
              ON q.market = 'cn' AND q.code = m.code
            WHERE m.name_key = ? AND m.kind = 'industry'
            ORDER BY q.total_market_cap DESC NULLS LAST, m.code
            LIMIT ?
            """,
            (name_key, lim),
        ).fetchall()

    items: list[dict[str, Any]] = []
    for r in rows:
        cap = float(r["total_market_cap"]) if r["total_market_cap"] is not None else None
        items.append(
            {
                "code": str(r["code"]),
                "name": str(r["name"] or r["code"]),
                "totalMarketCap": cap,
                "changePercent": (
                    float(r["change_percent"]) if r["change_percent"] is not None else None
                ),
                "pe": float(r["pe"]) if r["pe"] is not None else None,
                "self": str(r["code"]) == pure,
            }
        )

    return {
        "ok": True,
        "symbol": pure,
        "board": {"name": board_name, "name_key": name_key, "kind": "industry"},
        "count": len(items),
        "items": items,
        "data_gap": len(items) == 0,
        "unit": {"totalMarketCap": "亿元（快照，与 quote_snapshot 一致）"},
    }
