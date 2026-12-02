"""行业空间估值计算器（设计文档 §9.0）。

单位约定（默认）：
- N：客户数（家）
- ARPU：万元/年
- rev_pool / op_pool / industry_pv：亿元
- Volume × Attach：若 Attach 为元，则 Volume×Attach×Pen / 1e8 → 亿元
"""

from __future__ import annotations

from typing import Any


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def rev_pool_bottom_up(n: float, p_pay: float, arpu_wan: float) -> float:
    """客户法：亿元 = N × 渗透 × ARPU(万元) / 10000。"""
    return (n * p_pay * arpu_wan) / 10000.0


def rev_pool_top_down(volume: float, attach_yuan: float, pen: float) -> float:
    """产量法：亿元 = Volume × Attach(元) × Pen / 1e8。"""
    return (volume * attach_yuan * pen) / 1e8


def cross_check(rev_a: float, rev_b: float | None) -> dict[str, Any]:
    if rev_b is None:
        return {
            "has_b": False,
            "gap_pct": None,
            "base_rev": rev_a,
            "lead_rev": None,
            "confidence": "中",
            "rule": "仅路径 A",
        }
    if rev_a <= 0 and rev_b <= 0:
        gap = 0.0
    else:
        mid = max(abs(rev_a), abs(rev_b), 1e-9)
        gap = abs(rev_a - rev_b) / mid
    if gap > 0.5:
        low, high = (rev_a, rev_b) if rev_a <= rev_b else (rev_b, rev_a)
        return {
            "has_b": True,
            "gap_pct": round(gap * 100, 2),
            "base_rev": low,
            "lead_rev": high,
            "confidence": "低",
            "rule": "相差>50%：偏低作基准，偏高仅乐观",
        }
    return {
        "has_b": True,
        "gap_pct": round(gap * 100, 2),
        "base_rev": rev_a,
        "lead_rev": max(rev_a, rev_b),
        "confidence": "中" if gap > 0.25 else "高",
        "rule": "相差≤50%，主路径 A 作基准",
    }


def build_path(
    *,
    n0: float,
    n_t: float,
    p0: float,
    p_t: float,
    arpu0: float,
    arpu_t: float,
    r_link0: float,
    r_link_t: float,
    op_m0: float,
    op_m_t: float,
    years: int = 5,
) -> list[dict[str, float]]:
    """年 0…T 线性插值路径。"""
    rows: list[dict[str, float]] = []
    t_horizon = max(years, 1)
    for y in range(0, t_horizon + 1):
        u = 0.0 if t_horizon == 0 else y / t_horizon
        n = lerp(n0, n_t, u)
        p = lerp(p0, p_t, u)
        arpu = lerp(arpu0, arpu_t, u)
        r_link = lerp(r_link0, r_link_t, u)
        op_m = lerp(op_m0, op_m_t, u)
        rev = rev_pool_bottom_up(n, p, arpu)
        rev_link = rev * r_link
        op = rev_link * op_m
        rows.append(
            {
                "year": float(y),
                "N": round(n, 2),
                "p_pay": round(p, 4),
                "ARPU": round(arpu, 4),
                "r_link": round(r_link, 4),
                "OP_m": round(op_m, 4),
                "rev_pool": round(rev, 4),
                "rev_pool_link": round(rev_link, 4),
                "op_pool": round(op, 4),
            }
        )
    return rows


def industry_pv(
    op_by_year: list[float],
    *,
    r: float = 0.12,
    g: float = 0.03,
    tax: float = 0.0,
) -> dict[str, float]:
    """
    op_by_year: 第 1…T 年经营利润（亿元），不含年 0。
    TV = op_T*(1+g)/(r-g)；需 r>g。
    """
    if r <= g:
        raise ValueError("折现率 r 必须大于永续增速 g")
    pv = 0.0
    t = 0
    for op in op_by_year:
        t += 1
        after_tax = op * (1.0 - tax)
        pv += after_tax / ((1.0 + r) ** t)
    op_t = op_by_year[-1] * (1.0 - tax) if op_by_year else 0.0
    tv = op_t * (1.0 + g) / (r - g)
    pv += tv / ((1.0 + r) ** t) if t else 0.0
    return {
        "industry_pv": round(pv, 4),
        "TV": round(tv, 4),
        "r": r,
        "g": g,
        "tax": tax,
        "T": float(t),
    }


def compute_industry_space(payload: dict[str, Any]) -> dict[str, Any]:
    """完整计算入口。"""
    years = int(payload.get("years", 5))
    n0 = float(payload.get("n0", 40000))
    n_t = float(payload.get("n_t", 50000))
    p0 = float(payload.get("p0", 0.08))
    p_t = float(payload.get("p_t", 0.40))
    arpu0 = float(payload.get("arpu0", 8.0))
    arpu_t = float(payload.get("arpu_t", 12.0))
    r_link0 = float(payload.get("r_link0", 1.0))
    r_link_t = float(payload.get("r_link_t", 1.0))
    op_m0 = float(payload.get("op_m0", -0.10))
    op_m_t = float(payload.get("op_m_t", 0.15))
    discount_r = float(payload.get("r", 0.12))
    g = float(payload.get("g", 0.03))
    tax = float(payload.get("tax", 0.0))

    path = build_path(
        n0=n0,
        n_t=n_t,
        p0=p0,
        p_t=p_t,
        arpu0=arpu0,
        arpu_t=arpu_t,
        r_link0=r_link0,
        r_link_t=r_link_t,
        op_m0=op_m0,
        op_m_t=op_m_t,
        years=years,
    )
    rev_a_t = path[-1]["rev_pool"]
    rev_b_t = None
    if payload.get("volume_t") is not None:
        rev_b_t = rev_pool_top_down(
            float(payload["volume_t"]),
            float(payload.get("attach_yuan", 0.0)),
            float(payload.get("pen_t", p_t)),
        )
    cross = cross_check(rev_a_t, rev_b_t)

    # 三情景：退出/基准/领先 — 用终点渗透与 ARPU 缩放路径利润
    def scenario_scale(p_end: float, arpu_end: float, op_end: float) -> dict[str, Any]:
        sp = build_path(
            n0=n0,
            n_t=n_t,
            p0=p0,
            p_t=p_end,
            arpu0=arpu0,
            arpu_t=arpu_end,
            r_link0=r_link0,
            r_link_t=r_link_t,
            op_m0=op_m0,
            op_m_t=op_end,
            years=years,
        )
        ops = [row["op_pool"] for row in sp[1:]]
        pv = industry_pv(ops, r=discount_r, g=g, tax=tax)
        return {
            "rev_pool_T": sp[-1]["rev_pool"],
            "op_pool_T": sp[-1]["op_pool"],
            "industry_pv": pv["industry_pv"],
            "TV": pv["TV"],
            "path": sp,
        }

    # 交叉冲突时：基准用偏低收入对应的主路径仍按 A 输入，但标记；
    # 同时把 lead 的 rev 提到路径 B（若更高）
    base = scenario_scale(p_t, arpu_t, op_m_t)
    exit_s = scenario_scale(max(p0, p_t * 0.45), arpu0 * 0.95, max(op_m0, op_m_t * 0.4))
    lead = scenario_scale(min(0.95, p_t * 1.25), arpu_t * 1.15, min(0.35, op_m_t * 1.2))

    if cross.get("gap_pct") is not None and cross["gap_pct"] > 50 and rev_b_t is not None:
        # 偏低作基准展示：按比例缩放 base 的三输出（简化落地）
        scale = cross["base_rev"] / rev_a_t if rev_a_t else 1.0
        base = {
            **base,
            "rev_pool_T": round(base["rev_pool_T"] * scale, 4),
            "op_pool_T": round(base["op_pool_T"] * scale, 4),
            "industry_pv": round(base["industry_pv"] * scale, 4),
            "scaled_for_cross": True,
        }
        lead = {
            **lead,
            "rev_pool_T": round(max(lead["rev_pool_T"], cross["lead_rev"] or lead["rev_pool_T"]), 4),
        }

    warnings: list[str] = []
    if cross.get("gap_pct") is not None and cross["gap_pct"] > 50:
        warnings.append(cross["rule"])

    return {
        "ok": True,
        "unit": {"rev_pool": "亿元", "op_pool": "亿元", "industry_pv": "亿元", "ARPU": "万元"},
        "path": path,
        "cross_check": {
            "bottom_up": round(rev_a_t, 4),
            "top_down": None if rev_b_t is None else round(rev_b_t, 4),
            **{k: v for k, v in cross.items() if k not in ("base_rev", "lead_rev")},
            "base_rev": round(cross["base_rev"], 4) if cross.get("base_rev") is not None else None,
            "lead_rev": None if cross.get("lead_rev") is None else round(cross["lead_rev"], 4),
        },
        "scenarios": {"exit": exit_s, "base": base, "lead": lead},
        "warnings": warnings,
        "data_gap": rev_b_t is None,
        "params": {
            "years": years,
            "r": discount_r,
            "g": g,
            "tax": tax,
            "n0": n0,
            "n_t": n_t,
            "p0": p0,
            "p_t": p_t,
            "arpu0": arpu0,
            "arpu_t": arpu_t,
        },
    }
