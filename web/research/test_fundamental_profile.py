"""fundamental-profile 工作纸持久化测试。"""

from __future__ import annotations

from research.fundamental_profile import delete_profile, get_profile, put_profile


def test_default_then_persist_and_reset():
    sym = "TEST.P4.FUND"
    delete_profile(sym)

    g0 = get_profile(sym)
    assert g0["ok"]
    assert g0["persisted"] is False
    assert abs(g0["computed"]["industry_space"]["scenarios"]["base"]["rev_pool_T"] - 24.0) < 0.05
    assert "evidence" in g0
    assert "layers" in g0["evidence"]

    put_profile(sym, assumptions={"p_t": 0.5, "share": 0.2}, change_note="提渗透")
    g1 = get_profile(sym)
    assert g1["persisted"] is True
    assert g1["assumptions"]["p_t"] == 0.5
    assert g1["assumptions"]["share"] == 0.2
    assert g1["overrides"]
    assert g1["overrides"][-1]["action"] == "patch"

    put_profile(sym, reset=True)
    g2 = get_profile(sym)
    assert g2["assumptions"]["p_t"] == 0.4
    assert g2["overrides"][-1]["action"] == "reset"

    delete_profile(sym)
