from research.industry_tables import list_industry_presets, resolve_by_names


def test_list_presets_nonempty():
    rows = list_industry_presets()
    assert len(rows) >= 5
    assert all("r" in r and "peer_group" in r for r in rows)


def test_resolve_software():
    out = resolve_by_names(["软件开发"])
    assert out["matched"] is True
    assert out["preset"]["id"] == "software_app"
    assert abs(out["assumption_patch"]["r"] - 0.12) < 1e-9


def test_resolve_ai_over_software():
    out = resolve_by_names(["计算机应用", "人工智能"])
    assert out["preset"]["id"] == "ai_model"
    assert out["assumption_patch"]["r"] >= 0.13


def test_resolve_default():
    out = resolve_by_names(["完全不存在的板块名xyz"])
    assert out["matched"] is False
    assert out["preset"]["id"] == "default"
