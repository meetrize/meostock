"""基本面工作纸：assumptions + overrides 日志（SQLite，与 research 同库）。"""

from __future__ import annotations

import json
import time
from typing import Any

from cache.db import _lock, get_conn, init_db
from research.consistency import check_consistency
from research.industry_space import compute_industry_space
from research.scorecard import build_scorecard
from research.value_funnel import compute_value_funnel

_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS research_fundamental_profile (
  symbol TEXT PRIMARY KEY,
  assumptions_json TEXT NOT NULL DEFAULT '{}',
  overrides_json TEXT NOT NULL DEFAULT '[]',
  narrative TEXT NOT NULL DEFAULT '',
  updated_at REAL NOT NULL
);
"""

# 与前端 defaultAssumptions / §9.0.6 演示默认对齐
DEFAULT_ASSUMPTIONS: dict[str, Any] = {
    "n0": 40000,
    "n_t": 50000,
    "p0": 0.08,
    "p_t": 0.40,
    "arpu0": 8.0,
    "arpu_t": 12.0,
    "r_link0": 1.0,
    "r_link_t": 1.0,
    "op_m0": -0.10,
    "op_m_t": 0.15,
    "years": 5,
    "r": 0.12,
    "g": 0.03,
    "tax": 0.0,
    "share": 0.15,
    "volume_t": None,
    "attach_yuan": None,
    "pen_t": None,
    "pe_exit": 8,
    "pe_base": 12,
    "pe_lead": 18,
    "v0": 50.0,
}


def ensure_table() -> None:
    init_db()
    conn = get_conn()
    with _lock:
        conn.executescript(_TABLE_SQL)
        conn.commit()


def _norm_symbol(symbol: str) -> str:
    return (symbol or "").strip().upper()


def _merge_assumptions(saved: dict[str, Any] | None) -> dict[str, Any]:
    out = dict(DEFAULT_ASSUMPTIONS)
    if saved:
        for k, v in saved.items():
            if k in out or k in DEFAULT_ASSUMPTIONS:
                out[k] = v
            else:
                out[k] = v
    return out


def _gather_evidence(symbol: str) -> dict[str, Any]:
    """P5：接入财务/估值/冲突；公告红线尽力而为。"""
    gaps: list[str] = []
    gates: list[dict[str, Any]] = []
    try:
        card = build_scorecard(symbol, strategy_template_id="long")
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "error": str(exc),
            "layers": {"L3": None, "L5": None},
            "data_gaps": ["scorecard"],
            "gates": [],
            "conflicts": [],
            "fina": None,
            "valuation": None,
        }

    dims = card.get("dimensions") or {}
    fina = dims.get("fina") or {}
    valuation = dims.get("valuation") or {}
    if fina.get("data_gap") or fina.get("score") is None:
        gaps.append("L3_fina")
    if valuation.get("data_gap") or valuation.get("score") is None:
        gaps.append("L5_valuation")

    try:
        cons = check_consistency(symbol, scorecard=card)
        conflicts = cons.get("conflicts") or []
    except Exception:  # noqa: BLE001
        conflicts = []
        gaps.append("consistency")

    # 公告影响：高分负面作软/硬闸门候选
    try:
        from cninfo.store import list_impacts

        items, _n = list_impacts(code=symbol, limit=8, hide_small=True, min_score=60)
        for it in items:
            level = str(it.get("final_level") or "").upper()
            direction = str(it.get("direction") or "").lower()
            title = it.get("title") or ""
            score = it.get("score")
            hard = level in ("XL", "L") and direction in ("bearish", "negative", "down", "利空")
            # 关键词兜底
            risk_kw = any(k in title for k in ("立案", "处罚", "非标", "保留意见无法表示意见", "欺诈", "违规担保"))
            if hard or risk_kw:
                gates.append(
                    {
                        "type": "hard_fail" if (risk_kw or level == "XL") else "soft_cap",
                        "source": "cninfo_impact",
                        "title": title[:120],
                        "level": level,
                        "score": score,
                        "announcement_id": it.get("announcement_id"),
                    }
                )
            elif level in ("M", "L", "XL"):
                gates.append(
                    {
                        "type": "info",
                        "source": "cninfo_impact",
                        "title": title[:120],
                        "level": level,
                        "score": score,
                        "announcement_id": it.get("announcement_id"),
                    }
                )
        if not items:
            gaps.append("L4_announcement")
    except Exception:  # noqa: BLE001
        gaps.append("L4_announcement")

    # L2：同业板块市值份额（B 级可复算；非收入份额，标注口径）
    position: dict[str, Any] | None = None
    l2_score: float | None = None
    try:
        from research.peer_pool import peer_treemap

        peers = peer_treemap(symbol, limit=50)
        items = peers.get("items") or []
        caps = [(it, float(it["totalMarketCap"])) for it in items if it.get("totalMarketCap")]
        total_cap = sum(c for _, c in caps)
        self_row = next((it for it, _ in caps if it.get("self")), None)
        self_cap = float(self_row["totalMarketCap"]) if self_row else None
        share_mkt = (self_cap / total_cap) if (self_cap and total_cap > 0) else None
        # 市值排名（1=最大）
        ranked = sorted(caps, key=lambda x: -x[1])
        rank = next((i + 1 for i, (it, _) in enumerate(ranked) if it.get("self")), None)
        peer_n = len(caps)
        if share_mkt is not None and rank is not None:
            # 粗分：份额高 + 名次靠前 → 高分；禁止伪满分
            l2_score = round(
                min(88.0, 40.0 + share_mkt * 100.0 * 0.7 + max(0, 12 - rank) * 2.5),
                1,
            )
            position = {
                "board": peers.get("board"),
                "peer_count": peer_n,
                "rank": rank,
                "self_mkt_cap": self_cap,
                "peer_mkt_cap_sum": round(total_cap, 2),
                "share_mkt_cap": round(share_mkt, 4),
                "share_suggested": round(share_mkt, 4),
                "score": l2_score,
                "label": "市值份额代理",
                "evidence_level": "B",
                "note": "同业成分总市值占比，非收入/利润份额；可作 share 初值",
                "data_gap": False,
            }
        else:
            gaps.append("L2_share")
            position = {
                "board": peers.get("board"),
                "data_gap": True,
                "note": peers.get("message") or "缺市值或同业映射",
            }
    except Exception:  # noqa: BLE001
        gaps.append("L2_share")
        position = {"data_gap": True, "note": "peer_treemap 失败"}

    hard = any(g.get("type") == "hard_fail" for g in gates)
    return {
        "ok": True,
        "name": card.get("name") or "",
        "layers": {
            "L2": l2_score,
            "L3": fina.get("score"),
            "L5": valuation.get("score"),
        },
        "position": position,
        "fina": {
            "score": fina.get("score"),
            "label": fina.get("label"),
            "metrics": fina.get("metrics") or {},
            "data_gap": bool(fina.get("data_gap")),
            "source": fina.get("source"),
        },
        "valuation": {
            "score": valuation.get("score"),
            "label": valuation.get("label") or valuation.get("band"),
            "pe": valuation.get("pe"),
            "pb": valuation.get("pb"),
            "pe_percentile": valuation.get("pe_percentile"),
            "pb_percentile": valuation.get("pb_percentile"),
            "data_gap": bool(valuation.get("data_gap")),
        },
        "conflicts": conflicts,
        "gates": gates[:12],
        "gate_status": "red" if hard else ("yellow" if gates else "green"),
        "data_gaps": sorted(set(gaps)),
        "fina_probe": card.get("fina_probe"),
        "disclaimer": card.get("disclaimer"),
    }


def _compute(assumptions: dict[str, Any]) -> dict[str, Any]:
    space_payload = {
        "n0": assumptions.get("n0"),
        "n_t": assumptions.get("n_t"),
        "p0": assumptions.get("p0"),
        "p_t": assumptions.get("p_t"),
        "arpu0": assumptions.get("arpu0"),
        "arpu_t": assumptions.get("arpu_t"),
        "r_link0": assumptions.get("r_link0", 1.0),
        "r_link_t": assumptions.get("r_link_t", 1.0),
        "op_m0": assumptions.get("op_m0"),
        "op_m_t": assumptions.get("op_m_t"),
        "years": int(assumptions.get("years") or 5),
        "r": assumptions.get("r", 0.12),
        "g": assumptions.get("g", 0.03),
        "tax": assumptions.get("tax", 0.0),
    }
    if assumptions.get("volume_t") is not None:
        space_payload["volume_t"] = assumptions["volume_t"]
        space_payload["attach_yuan"] = assumptions.get("attach_yuan") or 0
        space_payload["pen_t"] = assumptions.get("pen_t") or assumptions.get("p_t")

    space = compute_industry_space(space_payload)
    base = space["scenarios"]["base"]
    share = float(assumptions.get("share") or 0.1)
    pe_base = float(assumptions.get("pe_base") or 12)
    pe_exit = float(assumptions.get("pe_exit") or 8)
    pe_lead = float(assumptions.get("pe_lead") or 18)

    funnel = compute_value_funnel(
        {
            "v0": assumptions.get("v0", 50),
            "v1": base["rev_pool_T"],
            "r_link": assumptions.get("r_link_t", 1.0),
            "OP_m_link": assumptions.get("op_m_t", 0.15),
            "share": share,
            "company_op_m": assumptions.get("op_m_t", 0.15),
            "pe_exit": pe_exit,
            "pe_base": pe_base,
            "pe_lead": pe_lead,
        }
    )

    company_op = base["op_pool_T"] * share
    equity_base = round(company_op * pe_base, 4)
    equity_exit = round(space["scenarios"]["exit"]["op_pool_T"] * share * pe_exit, 4)
    equity_lead = round(space["scenarios"]["lead"]["op_pool_T"] * share * pe_lead, 4)

    return {
        "industry_space": space,
        "value_funnel": funnel,
        "equity": {
            "exit": equity_exit,
            "base": equity_base,
            "lead": equity_lead,
            "upside": round(equity_lead - equity_base, 4),
            "downside": round(max(0.1, equity_base - equity_exit), 4),
        },
    }


def get_profile(symbol: str) -> dict[str, Any]:
    ensure_table()
    sym = _norm_symbol(symbol)
    if not sym:
        return {"ok": False, "error": "symbol required"}

    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT assumptions_json, overrides_json, narrative, updated_at "
            "FROM research_fundamental_profile WHERE symbol=?",
            (sym,),
        ).fetchone()

    if row:
        assumptions = _merge_assumptions(json.loads(row["assumptions_json"] or "{}"))
        overrides = json.loads(row["overrides_json"] or "[]")
        narrative = row["narrative"] or ""
        updated_at = row["updated_at"]
        persisted = True
    else:
        assumptions = _merge_assumptions(None)
        overrides = []
        narrative = ""
        updated_at = None
        persisted = False

    computed = _compute(assumptions)
    evidence = _gather_evidence(sym)
    industry_hint: dict[str, Any] | None = None
    try:
        from research.industry_tables import resolve_for_symbol

        industry_hint = resolve_for_symbol(sym)
    except Exception:  # noqa: BLE001
        industry_hint = None

    sample = None
    try:
        from research.sample_worksheets import get_sample_worksheet

        sample = get_sample_worksheet(sym)
    except Exception:  # noqa: BLE001
        sample = None

    # 未落库且有示范票：用样例假设作展示起点（不写库，除非用户保存）
    if not persisted and sample and sample.get("assumptions"):
        assumptions = _merge_assumptions(sample["assumptions"])
        if sample.get("narrative") and not narrative:
            narrative = str(sample["narrative"])
        computed = _compute(assumptions)

    return {
        "ok": True,
        "symbol": sym,
        "persisted": persisted,
        "assumptions": assumptions,
        "defaults": DEFAULT_ASSUMPTIONS,
        "overrides": overrides,
        "narrative": narrative,
        "updated_at": updated_at,
        "computed": computed,
        "evidence": evidence,
        "industry_hint": industry_hint,
        "sample": (
            {
                "available": True,
                "label": sample.get("label"),
                "disclaimer": sample.get("disclaimer"),
            }
            if sample
            else {"available": False}
        ),
        "disclaimer": "不构成投资建议；工作纸可手改假设并留痕；L2/L3/L5/闸门来自公开数据尽力聚合",
    }


def put_profile(
    symbol: str,
    *,
    assumptions: dict[str, Any] | None = None,
    narrative: str | None = None,
    reset: bool = False,
    change_note: str = "",
) -> dict[str, Any]:
    ensure_table()
    sym = _norm_symbol(symbol)
    if not sym:
        raise ValueError("symbol required")

    now = time.time()
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT assumptions_json, overrides_json, narrative FROM research_fundamental_profile WHERE symbol=?",
            (sym,),
        ).fetchone()
        prev = json.loads(row["assumptions_json"] or "{}") if row else {}
        prev_overrides = json.loads(row["overrides_json"] or "[]") if row else []
        prev_narrative = row["narrative"] if row else ""

        if reset:
            next_assumptions = dict(DEFAULT_ASSUMPTIONS)
            log_entry = {
                "ts": now,
                "action": "reset",
                "note": change_note or "恢复默认假设",
            }
            next_overrides = [*prev_overrides, log_entry][-100:]
            next_narrative = narrative if narrative is not None else ""
        else:
            next_assumptions = _merge_assumptions({**prev, **(assumptions or {})})
            diffs: list[dict[str, Any]] = []
            for k, v in (assumptions or {}).items():
                old = prev.get(k, DEFAULT_ASSUMPTIONS.get(k))
                if old != v:
                    diffs.append({"field": k, "from": old, "to": v})
            if diffs or change_note:
                prev_overrides.append(
                    {
                        "ts": now,
                        "action": "patch",
                        "note": change_note or "",
                        "diffs": diffs,
                    }
                )
            next_overrides = prev_overrides[-100:]
            next_narrative = narrative if narrative is not None else (prev_narrative or "")

        conn.execute(
            """
            INSERT INTO research_fundamental_profile(
              symbol, assumptions_json, overrides_json, narrative, updated_at
            ) VALUES(?,?,?,?,?)
            ON CONFLICT(symbol) DO UPDATE SET
              assumptions_json=excluded.assumptions_json,
              overrides_json=excluded.overrides_json,
              narrative=excluded.narrative,
              updated_at=excluded.updated_at
            """,
            (
                sym,
                json.dumps(next_assumptions, ensure_ascii=False),
                json.dumps(next_overrides, ensure_ascii=False),
                (next_narrative or "")[:4000],
                now,
            ),
        )
        conn.commit()

    return get_profile(sym)


def delete_profile(symbol: str) -> dict[str, Any]:
    ensure_table()
    sym = _norm_symbol(symbol)
    conn = get_conn()
    with _lock:
        conn.execute("DELETE FROM research_fundamental_profile WHERE symbol=?", (sym,))
        conn.commit()
    return {"ok": True, "symbol": sym, "deleted": True}
