"""示范票工作纸种子（未持久化时 GET profile 可附带 sample 建议，不强制覆盖手改）。

数值为公开信息粗校准的「可演示」假设，不构成投资建议。
"""

from __future__ import annotations

from typing import Any

from research.industry_tables import resolve_for_symbol

# 纯代码 key（无后缀）；字段与 DEFAULT_ASSUMPTIONS 对齐，避免循环 import
SAMPLE_WORKSHEETS: dict[str, dict[str, Any]] = {
    "600036": {
        "label": "招商银行 · 成熟银行示范",
        "narrative": (
            "成熟股份制银行：空间页以相对估值与折现为主，漏斗 V0 仅作占位；"
            "份额用同业市值份额作初值，PE 取银行档。"
        ),
        "assumptions": {
            "n0": 0,
            "n_t": 0,
            "p0": 0.0,
            "p_t": 0.0,
            "arpu0": 0.0,
            "arpu_t": 0.0,
            "r_link0": 1.0,
            "r_link_t": 1.0,
            "op_m0": 0.35,
            "op_m_t": 0.35,
            "years": 5,
            "r": 0.10,
            "g": 0.02,
            "tax": 0.0,
            "share": 0.18,  # 可被 L2 市值份额覆盖
            "volume_t": None,
            "attach_yuan": None,
            "pen_t": None,
            "pe_exit": 5,
            "pe_base": 6,
            "pe_lead": 8,
            "v0": 20.0,
        },
    },
    "002230": {
        "label": "科大讯飞 · 应用/AI 示范",
        "narrative": (
            "应用软件 + AI：采用应用软件模板骨架，渗透与 ARPU 偏教育/政企语音；"
            "折现略高，PE 给成长溢价。"
        ),
        "assumptions": {
            "n0": 8000,
            "n_t": 20000,
            "p0": 0.05,
            "p_t": 0.28,
            "arpu0": 6.0,
            "arpu_t": 10.0,
            "r_link0": 0.55,
            "r_link_t": 0.62,
            "op_m0": -0.08,
            "op_m_t": 0.12,
            "years": 5,
            "r": 0.125,
            "g": 0.03,
            "tax": 0.0,
            "share": 0.10,
            "volume_t": None,
            "attach_yuan": None,
            "pen_t": None,
            "pe_exit": 18,
            "pe_base": 35,
            "pe_lead": 55,
            "v0": 80.0,
        },
    },
    "300750": {
        "label": "宁德时代 · 制造/动力电池示范",
        "narrative": (
            "重资产制造环节：产量法更贴切；此处用客户法占位 + 偏低折现；"
            "份额初值接近龙头市值份额量级，需用同业树图复核。"
        ),
        "assumptions": {
            "n0": 200,
            "n_t": 400,
            "p0": 0.35,
            "p_t": 0.45,
            "arpu0": 800.0,
            "arpu_t": 900.0,
            "r_link0": 0.7,
            "r_link_t": 0.72,
            "op_m0": 0.12,
            "op_m_t": 0.15,
            "years": 5,
            "r": 0.11,
            "g": 0.025,
            "tax": 0.0,
            "share": 0.35,
            "volume_t": 800.0,
            "attach_yuan": 1.2e5,
            "pen_t": 0.45,
            "pe_exit": 12,
            "pe_base": 20,
            "pe_lead": 28,
            "v0": 200.0,
        },
    },
}


def _bare(code: str) -> str:
    c = (code or "").strip().upper()
    if "." in c:
        c = c.split(".", 1)[0]
    return c


def get_sample_worksheet(symbol: str) -> dict[str, Any] | None:
    bare = _bare(symbol)
    raw = SAMPLE_WORKSHEETS.get(bare)
    if not raw:
        return None
    # 叠加行业表 r/g（不覆盖样例里已写死的值时可选用；此处显式以样例为准）
    hint = None
    try:
        hint = resolve_for_symbol(bare)
    except Exception:  # noqa: BLE001
        hint = None
    return {
        "ok": True,
        "symbol": bare,
        "label": raw["label"],
        "narrative": raw["narrative"],
        "assumptions": dict(raw["assumptions"]),
        "industry_hint": hint,
        "disclaimer": "示范假设，仅供界面演示；不构成投资建议",
    }


def list_sample_symbols() -> list[dict[str, str]]:
    return [
        {"symbol": k, "label": str(v.get("label") or k)}
        for k, v in SAMPLE_WORKSHEETS.items()
    ]
