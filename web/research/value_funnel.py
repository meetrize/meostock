"""价值漏斗 V0–V5 计算器（设计文档 §3 / §9.2）。"""

from __future__ import annotations

from typing import Any


def compute_value_funnel(payload: dict[str, Any]) -> dict[str, Any]:
    """
    输入金额默认「亿元」。
    V0: Q × (S - C_err) ；若直接给 v0 则用直接值。
    V1: N × p × ARPU(万元)/10000 或直接 v1
    V2: V1 × r_link × OP_m_link  → 环节利润池
    V3: 客户滚动（此处用份额路径简化：公司收入 = V1_link × share）
    V4: 公司利润 = 公司收入 × company_op_m
    V5: 股权价值情景 = 公司利润 × 倍数（或简化 PE）
    """
    errors: list[str] = []
    warnings: list[str] = []

    if payload.get("v0") is not None:
        v0 = float(payload["v0"])
    else:
        q = float(payload.get("Q", 0))
        s = float(payload.get("S", 0))  # 元/任务
        c_err = float(payload.get("C_err", 0))
        # 亿元
        v0 = q * (s - c_err) / 1e8

    if payload.get("v1") is not None:
        v1 = float(payload["v1"])
    else:
        n = float(payload.get("N", 0))
        p = float(payload.get("p_pay", 0))
        arpu = float(payload.get("ARPU", 0))
        v1 = (n * p * arpu) / 10000.0

    if v1 > v0 + 1e-9 and v0 > 0:
        errors.append("V1>V0：愿付市场不应大于创造价值（校验失败）")

    r_link = float(payload.get("r_link", 1.0))
    op_m_link = float(payload.get("OP_m_link", 0.15))
    v2_rev = v1 * r_link
    v2 = v2_rev * op_m_link

    share = float(payload.get("share", 0.1))
    company_rev = v2_rev * share
    company_op_m = float(payload.get("company_op_m", op_m_link))
    v4 = company_rev * company_op_m

    pe_exit = float(payload.get("pe_exit", 8))
    pe_base = float(payload.get("pe_base", 12))
    pe_lead = float(payload.get("pe_lead", 18))
    prob_exit = float(payload.get("prob_exit", 0.25))
    prob_base = float(payload.get("prob_base", 0.50))
    prob_lead = float(payload.get("prob_lead", 0.25))
    if abs(prob_exit + prob_base + prob_lead - 1.0) > 0.02:
        warnings.append("三情景概率之和应≈1")

    v5_exit = v4 * pe_exit
    v5_base = v4 * pe_base
    v5_lead = v4 * pe_lead
    v5_expected = v5_exit * prob_exit + v5_base * prob_base + v5_lead * prob_lead

    n_cap = payload.get("n_capacity")
    if n_cap is not None and float(payload.get("N", 0)) > float(n_cap):
        errors.append("目标客户数超过下游产能/企业数上限")

    return {
        "ok": len(errors) == 0,
        "layers": {
            "V0": round(v0, 4),
            "V1": round(v1, 4),
            "V2_rev_link": round(v2_rev, 4),
            "V2_op_pool": round(v2, 4),
            "V3_company_rev": round(company_rev, 4),
            "V4_company_op": round(v4, 4),
            "V5_exit": round(v5_exit, 4),
            "V5_base": round(v5_base, 4),
            "V5_lead": round(v5_lead, 4),
            "V5_expected": round(v5_expected, 4),
        },
        "errors": errors,
        "warnings": warnings,
        "unit": "亿元",
    }
