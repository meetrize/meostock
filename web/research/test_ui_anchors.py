"""纲领 <!-- ui:… --> 必须覆盖前端 MODULE_COPY 全部 moduleId。"""

from pathlib import Path

from research.docs_serve import extract_ui_anchors, load_doc

# 与 apps/.../explain/copy.ts MODULE_COPY 键保持同步
REQUIRED_MODULE_IDS = {
    "decision_strip",
    "kpi_industry_pv",
    "kpi_equity",
    "kpi_odds",
    "radar_l1",
    "radar_l2",
    "radar_l3",
    "radar_l4",
    "radar_l5",
    "funnel_mini",
    "funnel_full",
    "space_flow",
    "space_treemap",
    "space_path",
    "space_cross",
    "position_chain",
    "share_slider",
    "finance_waterfall",
    "finance_gauges",
    "gates_list",
    "conflicts",
    "reverse_panel",
    "assumption_field",
}


def test_ui_anchors_cover_module_copy():
    doc = load_doc("fundamental-assessment-model")
    assert doc["ok"], doc.get("error")
    anchors = set(doc["ui_anchors"] or extract_ui_anchors(doc["markdown"]))
    missing = sorted(REQUIRED_MODULE_IDS - anchors)
    assert not missing, f"纲领缺少 ui 锚点: {missing}"


def test_copy_ts_keys_match_required():
    root = Path(__file__).resolve().parents[2]
    copy_ts = (
        root
        / "apps/stock-dashboard/src/pages/StockDetail/fundamental/explain/copy.ts"
    ).read_text(encoding="utf-8")
    # 粗匹配 moduleId: 'xxx'
    import re

    found = set(re.findall(r"moduleId:\s*'([a-z0-9_]+)'", copy_ts))
    assert found == REQUIRED_MODULE_IDS, (
        f"copy.ts 与 REQUIRED 不一致: only_ts={found - REQUIRED_MODULE_IDS} "
        f"only_req={REQUIRED_MODULE_IDS - found}"
    )
