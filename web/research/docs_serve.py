"""研判纲领文档单源读取（仓库 docs/*.md）。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DOCS = _REPO_ROOT / "docs"

# 仅允许白名单文件名，防止路径穿越
_ALLOWED = {
    "fundamental-assessment-model": "fundamental-assessment-model.md",
    "dev-plan-fundamental-assessment": "dev-plan-fundamental-assessment.md",
}

_UI_RE = re.compile(r"<!--\s*ui:([a-z0-9_]+)\s*-->", re.I)
_HEADING_RE = re.compile(r"^(#{1,3})\s+(.+?)\s*$", re.M)


def resolve_doc(doc_id: str) -> Path | None:
    name = _ALLOWED.get(doc_id.strip())
    if not name:
        return None
    path = (_DOCS / name).resolve()
    if not str(path).startswith(str(_DOCS.resolve())):
        return None
    if not path.is_file():
        return None
    return path


def extract_toc(markdown: str) -> list[dict[str, Any]]:
    toc: list[dict[str, Any]] = []
    for m in _HEADING_RE.finditer(markdown):
        level = len(m.group(1))
        title = m.group(2).strip()
        # 去掉标题里的 markdown 强调
        title_plain = re.sub(r"[*_`]", "", title)
        slug = re.sub(r"\s+", "-", title_plain.lower())
        slug = re.sub(r"[^\w\u4e00-\u9fff\-]+", "", slug)
        toc.append({"level": level, "title": title_plain, "slug": slug})
    return toc


def extract_ui_anchors(markdown: str) -> list[str]:
    return sorted(set(_UI_RE.findall(markdown)))


def load_doc(doc_id: str) -> dict[str, Any]:
    path = resolve_doc(doc_id)
    if path is None:
        return {
            "ok": False,
            "error": f"unknown or missing doc: {doc_id}",
            "allowed": sorted(_ALLOWED.keys()),
        }
    text = path.read_text(encoding="utf-8")
    return {
        "ok": True,
        "id": doc_id,
        "path": str(path.relative_to(_REPO_ROOT)),
        "title": path.stem,
        "markdown": text,
        "toc": extract_toc(text),
        "ui_anchors": extract_ui_anchors(text),
        "bytes": len(text.encode("utf-8")),
    }
