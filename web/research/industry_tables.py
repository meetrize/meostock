"""申万/东财行业 → 同业组 + 折现率默认表（纲领 §9.0 / §9.2）。

静态表：按行业名关键词匹配东财 `stock_board_map` 行业板块；
可选 `sw_l1` 代码作标签，不强制依赖 Tushare index_classify。
"""

from __future__ import annotations

from typing import Any

from cache.board_concepts import pure_a_share_code


# r / g 对齐纲领：创新偏高折现；成熟偏低；永续 2%–3%
INDUSTRY_PRESETS: list[dict[str, Any]] = [
    {
        "id": "software_app",
        "label": "软件开发 / 应用",
        "sw_l1": "801750",
        "sw_l1_name": "计算机",
        "keywords": ("软件", "软件开发", "IT服务", "云计算", "互联网服务"),
        "peer_group": "申万计算机三级·软件开发 / 东财软件服务成分",
        "template_id": "app_software",
        "r": 0.12,
        "g": 0.03,
        "pe_base": 25,
        "blurb": "应用/SaaS：折现中等偏高，利润率爬坡假设见应用软件模板。",
    },
    {
        "id": "ai_model",
        "label": "人工智能 / 基模",
        "sw_l1": "801750",
        "sw_l1_name": "计算机",
        "keywords": ("人工智能", "机器学习", "大模型", "生成式"),
        "peer_group": "概念·人工智能 + 计算机软件交集（手工可收窄）",
        "template_id": "foundation_model",
        "r": 0.13,
        "g": 0.03,
        "pe_base": 40,
        "blurb": "基模/API：折现偏高，截留比偏低。",
    },
    {
        "id": "semiconductor",
        "label": "半导体 / 算力硬件",
        "sw_l1": "801080",
        "sw_l1_name": "电子",
        "keywords": ("半导体", "芯片", "集成电路", "电子", "元件"),
        "peer_group": "申万电子三级·半导体；东财半导体成分",
        "template_id": "compute_cloud",
        "r": 0.12,
        "g": 0.025,
        "pe_base": 28,
        "blurb": "算力硬件：重资产，永续略低。",
    },
    {
        "id": "telecom_equip",
        "label": "通信设备 / 云基建",
        "sw_l1": "801770",
        "sw_l1_name": "通信",
        "keywords": ("通信设备", "通信", "光模块", "运营商"),
        "peer_group": "申万通信·通信设备",
        "template_id": "compute_cloud",
        "r": 0.11,
        "g": 0.025,
        "pe_base": 22,
        "blurb": "通信/云基建：折现略低于纯软件创新。",
    },
    {
        "id": "media_internet",
        "label": "传媒 / 互联网",
        "sw_l1": "801760",
        "sw_l1_name": "传媒",
        "keywords": ("传媒", "广告", "游戏", "影视", "出版"),
        "peer_group": "申万传媒成分",
        "template_id": "app_software",
        "r": 0.125,
        "g": 0.025,
        "pe_base": 22,
        "blurb": "内容/流量：折现偏高，永续谨慎。",
    },
    {
        "id": "bank",
        "label": "银行",
        "sw_l1": "801780",
        "sw_l1_name": "银行",
        "keywords": ("银行",),
        "peer_group": "申万银行一级成分",
        "template_id": None,
        "r": 0.10,
        "g": 0.02,
        "pe_base": 6,
        "blurb": "成熟金融：低折现、低永续；空间模板不适用时只改 r/g/PE。",
    },
    {
        "id": "nonbank",
        "label": "非银金融",
        "sw_l1": "801790",
        "sw_l1_name": "非银金融",
        "keywords": ("证券", "保险", "多元金融", "非银"),
        "peer_group": "申万非银金融成分",
        "template_id": None,
        "r": 0.105,
        "g": 0.02,
        "pe_base": 12,
        "blurb": "券商/保险：折现略高于银行。",
    },
    {
        "id": "auto",
        "label": "汽车",
        "sw_l1": "801880",
        "sw_l1_name": "汽车",
        "keywords": ("汽车", "汽车零部件", "新能源车"),
        "peer_group": "申万汽车成分",
        "template_id": None,
        "r": 0.11,
        "g": 0.025,
        "pe_base": 18,
        "blurb": "制造周期：中等折现。",
    },
    {
        "id": "machinery",
        "label": "机械设备",
        "sw_l1": "801890",
        "sw_l1_name": "机械设备",
        "keywords": ("机械", "专用设备", "通用设备", "自动化"),
        "peer_group": "申万机械设备成分",
        "template_id": None,
        "r": 0.11,
        "g": 0.025,
        "pe_base": 18,
        "blurb": "设备制造：中等折现。",
    },
    {
        "id": "pharma",
        "label": "医药生物",
        "sw_l1": "801150",
        "sw_l1_name": "医药生物",
        "keywords": ("医药", "生物制品", "化学制药", "医疗器械", "中药"),
        "peer_group": "申万医药生物成分",
        "template_id": None,
        "r": 0.115,
        "g": 0.03,
        "pe_base": 30,
        "blurb": "创新药械：折现中高；永续可略高。",
    },
    {
        "id": "consumer",
        "label": "食品饮料 / 消费",
        "sw_l1": "801120",
        "sw_l1_name": "食品饮料",
        "keywords": ("白酒", "食品", "饮料", "零售", "纺织服饰", "家电"),
        "peer_group": "申万食品饮料/商贸零售成分",
        "template_id": None,
        "r": 0.10,
        "g": 0.025,
        "pe_base": 20,
        "blurb": "消费成熟：偏低折现。",
    },
    {
        "id": "default",
        "label": "默认（未分类）",
        "sw_l1": None,
        "sw_l1_name": None,
        "keywords": (),
        "peer_group": "手工同业组（待填）",
        "template_id": None,
        "r": 0.12,
        "g": 0.03,
        "pe_base": 20,
        "blurb": "无行业命中时的纲领缺省折现。",
    },
]


def list_industry_presets() -> list[dict[str, Any]]:
    return [
        {
            "id": p["id"],
            "label": p["label"],
            "sw_l1": p.get("sw_l1"),
            "sw_l1_name": p.get("sw_l1_name"),
            "peer_group": p["peer_group"],
            "template_id": p.get("template_id"),
            "r": p["r"],
            "g": p["g"],
            "pe_base": p.get("pe_base"),
            "blurb": p.get("blurb") or "",
            "keywords": list(p.get("keywords") or ()),
        }
        for p in INDUSTRY_PRESETS
        if p["id"] != "default"
    ]


_PRIORITY = {
    "ai_model": 12,
    "semiconductor": 6,
    "software_app": 2,
    "telecom_equip": 3,
}


def _score_preset(preset: dict[str, Any], names: list[str]) -> int:
    keys = preset.get("keywords") or ()
    if not keys:
        return 0
    score = 0
    hit = False
    for name in names:
        n = (name or "").strip()
        if not n:
            continue
        for kw in keys:
            if kw and kw in n:
                hit = True
                score += len(kw) + (3 if n == kw else 0)
    if not hit:
        return 0
    return score + int(_PRIORITY.get(str(preset.get("id") or ""), 0))


def resolve_by_names(industry_names: list[str]) -> dict[str, Any]:
    names = [str(x) for x in (industry_names or []) if str(x).strip()]
    best: dict[str, Any] | None = None
    best_score = 0
    for p in INDUSTRY_PRESETS:
        if p["id"] == "default":
            continue
        s = _score_preset(p, names)
        if s > best_score:
            best_score = s
            best = p
    chosen = best or next(p for p in INDUSTRY_PRESETS if p["id"] == "default")
    return {
        "ok": True,
        "matched": best is not None,
        "match_score": best_score,
        "industry_names": names,
        "preset": {
            "id": chosen["id"],
            "label": chosen["label"],
            "sw_l1": chosen.get("sw_l1"),
            "sw_l1_name": chosen.get("sw_l1_name"),
            "peer_group": chosen["peer_group"],
            "template_id": chosen.get("template_id"),
            "r": chosen["r"],
            "g": chosen["g"],
            "pe_base": chosen.get("pe_base"),
            "blurb": chosen.get("blurb") or "",
        },
        "assumption_patch": {
            "r": chosen["r"],
            "g": chosen["g"],
            **({"pe_base": chosen["pe_base"]} if chosen.get("pe_base") is not None else {}),
        },
    }


def resolve_for_symbol(code: str) -> dict[str, Any]:
    pure = pure_a_share_code(code) or (code or "").strip()
    industry_names: list[str] = []
    try:
        from cache.board_concepts import get_stock_items_from_db

        board_map = get_stock_items_from_db([pure], category="board") if pure else {}
        boards = board_map.get(pure) or []
        industry_names = [
            str(b.get("name") or "")
            for b in boards
            if b.get("kind") == "industry" and b.get("name")
        ]
    except Exception as exc:  # noqa: BLE001
        out = resolve_by_names([])
        out["symbol"] = pure
        out["board_error"] = str(exc)
        return out
    out = resolve_by_names(industry_names)
    out["symbol"] = pure
    return out


def get_preset(preset_id: str) -> dict[str, Any] | None:
    for p in INDUSTRY_PRESETS:
        if p["id"] == preset_id:
            return resolve_by_names(
                list(p.get("keywords") or [])[:1] if p["id"] != "default" else []
            )["preset"]
    return None
