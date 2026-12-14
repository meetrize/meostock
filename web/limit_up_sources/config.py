"""涨停数据源上游 URL 配置（可热更新，API 失效时可改）。"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parents[2]
_lock = threading.Lock()

DEFAULT_SOURCES: dict[str, dict[str, Any]] = {
    "cls": {
        "id": "cls",
        "name": "财联社",
        "label": "涨停驱动（财联社）",
        "url_template": (
            "https://x-quote.cls.cn/v2/quote/a/plate/up_down_analysis"
            "?date={date}&up_limit=1"
        ),
        "note": "板块驱动因素 + 各涨停股涨停原因；{date}=YYYYMMDD",
        "placeholders": ["date"],
    },
    "xuangubao": {
        "id": "xuangubao",
        "name": "选股宝",
        "label": "涨停池（选股宝）",
        "url_template": (
            "https://flash-api.xuangubao.cn/api/pool/detail"
            "?pool_name={pool_name}"
        ),
        "note": "按概念分组的涨停池；{pool_name}、可选 {date}=YYYY-MM-DD",
        "placeholders": ["pool_name", "date"],
    },
}


def _config_path() -> Path:
    data_dir = os.environ.get("MEOSTOCK_DATA_DIR")
    base = Path(data_dir).expanduser() if data_dir else (_REPO_ROOT / "data")
    return base / "limit_up_sources.json"


def _normalize_entry(key: str, raw: Any) -> dict[str, Any]:
    base = dict(DEFAULT_SOURCES.get(key) or {"id": key, "name": key, "label": key})
    if not isinstance(raw, dict):
        return base
    out = {**base, **{k: v for k, v in raw.items() if v is not None}}
    out["id"] = key
    tpl = str(out.get("url_template") or base.get("url_template") or "").strip()
    out["url_template"] = tpl
    return out


def load_config() -> dict[str, Any]:
    path = _config_path()
    sources = {k: dict(v) for k, v in DEFAULT_SOURCES.items()}
    if path.is_file():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            raw = {}
        if isinstance(raw, dict):
            block = raw.get("sources") if isinstance(raw.get("sources"), dict) else raw
            if isinstance(block, dict):
                for key in ("cls", "xuangubao"):
                    if key in block:
                        sources[key] = _normalize_entry(key, block[key])
    return {"sources": sources, "path": str(path)}


def list_sources() -> list[dict[str, Any]]:
    cfg = load_config()
    return [cfg["sources"][k] for k in ("cls", "xuangubao") if k in cfg["sources"]]


def get_source(source_id: str) -> dict[str, Any]:
    key = (source_id or "").strip().lower()
    cfg = load_config()
    src = cfg["sources"].get(key)
    if not src:
        raise KeyError(f"unknown source: {source_id}")
    return dict(src)


def save_source_url(source_id: str, url_template: str) -> dict[str, Any]:
    key = (source_id or "").strip().lower()
    if key not in DEFAULT_SOURCES:
        raise KeyError(f"unknown source: {source_id}")
    tpl = (url_template or "").strip()
    if not tpl.startswith("http://") and not tpl.startswith("https://"):
        raise ValueError("url_template 须以 http:// 或 https:// 开头")
    if "{date}" not in tpl and key == "cls":
        raise ValueError("财联社模板须包含 {date} 占位符（YYYYMMDD）")
    if key == "xuangubao" and "{pool_name}" not in tpl:
        raise ValueError("选股宝模板须包含 {pool_name} 占位符")

    path = _config_path()
    with _lock:
        cfg = load_config()
        sources = cfg["sources"]
        entry = dict(sources.get(key) or DEFAULT_SOURCES[key])
        entry["url_template"] = tpl
        entry["id"] = key
        sources[key] = entry
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "sources": {
                sid: {
                    "name": sources[sid].get("name"),
                    "label": sources[sid].get("label"),
                    "url_template": sources[sid].get("url_template"),
                    "note": sources[sid].get("note"),
                }
                for sid in ("cls", "xuangubao")
                if sid in sources
            }
        }
        path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    return get_source(key)
