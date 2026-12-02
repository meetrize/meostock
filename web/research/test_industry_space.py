"""行业空间 / 漏斗计算器测试（对齐设计文档 §9.0.6 样例）。"""

from __future__ import annotations

import pytest

from research.industry_space import (
    compute_industry_space,
    cross_check,
    industry_pv,
    rev_pool_bottom_up,
    rev_pool_top_down,
)
from research.value_funnel import compute_value_funnel


def test_rev_pool_sample_year0():
    # 40000 × 8% × 8万 = 2.56 亿
    assert abs(rev_pool_bottom_up(40000, 0.08, 8) - 2.56) < 1e-6


def test_rev_pool_sample_year5():
    # 50000 × 40% × 12万 = 24 亿
    assert abs(rev_pool_bottom_up(50000, 0.4, 12) - 24.0) < 1e-6


def test_op_pool_and_pv_sample():
    ops = [-0.2, 0.3, 1.0, 2.2, 3.6]
    out = industry_pv(ops, r=0.12, g=0.03)
    assert out["T"] == 5
    # TV = 3.6*1.03/(0.12-0.03) ≈ 41.2
    assert abs(out["TV"] - 41.2) < 0.05
    assert out["industry_pv"] > 20  # 含折现后终值


def test_cross_check_over_50():
    c = cross_check(24.0, 60.0)
    assert c["gap_pct"] > 50
    assert c["base_rev"] == 24.0
    assert c["confidence"] == "低"


def test_top_down_units():
    # 2e8 次 × 0.1 元 × 40% = 0.08 亿
    assert abs(rev_pool_top_down(2e8, 0.1, 0.4) - 0.08) < 1e-6


def test_compute_industry_space_base():
    out = compute_industry_space(
        {
            "n0": 40000,
            "n_t": 50000,
            "p0": 0.08,
            "p_t": 0.40,
            "arpu0": 8,
            "arpu_t": 12,
            "r_link0": 1,
            "r_link_t": 1,
            "op_m0": -0.10,
            "op_m_t": 0.15,
            "years": 5,
            "r": 0.12,
            "g": 0.03,
        }
    )
    assert out["ok"]
    base = out["scenarios"]["base"]
    assert abs(base["rev_pool_T"] - 24.0) < 0.05
    assert abs(base["op_pool_T"] - 3.6) < 0.05
    assert base["industry_pv"] > 0
    assert len(out["path"]) == 6  # 0..5


def test_funnel_v1_gt_v0_fails():
    out = compute_value_funnel({"v0": 10, "v1": 12, "share": 0.1})
    assert out["ok"] is False
    assert any("V1>V0" in e for e in out["errors"])


def test_funnel_happy():
    out = compute_value_funnel(
        {
            "v0": 50,
            "N": 50000,
            "p_pay": 0.4,
            "ARPU": 12,
            "r_link": 1,
            "OP_m_link": 0.15,
            "share": 0.15,
            "company_op_m": 0.15,
            "pe_base": 12,
        }
    )
    assert out["ok"]
    assert out["layers"]["V1"] == 24.0
    assert abs(out["layers"]["V5_base"] - out["layers"]["V4_company_op"] * 12) < 1e-6


def test_pv_r_le_g_raises():
    with pytest.raises(ValueError):
        industry_pv([1.0, 1.0], r=0.03, g=0.03)
