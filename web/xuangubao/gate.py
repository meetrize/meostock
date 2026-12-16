"""选股宝模块全局启停闸门。

暂停后：禁止一切对外选股宝 HTTP（flash-api / api.xuangubao），
定时任务与抓取走选股宝的路径直接跳过；可在设置页或 API 手动恢复。
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

_lock = threading.RLock()
_STATE: dict[str, Any] | None = None

# 当前默认暂停（上游 SSL/连通性不稳时避免无意义重试）
_DEFAULT_ENABLED = False
_DEFAULT_NOTE = "选股宝上游暂不可用，已暂停对外请求；可在设置中手动开启"


class XgbDisabledError(RuntimeError):
    """选股宝模块已暂停。"""

    error_code = "xgb_disabled"

    def __init__(self, message: str | None = None) -> None:
        super().__init__(message or "选股宝模块已暂停，可在设置中重新开启")


def _repo_root() -> Path:
    # web/xuangubao/gate.py → repo root
    return Path(__file__).resolve().parents[2]


def _state_path() -> Path:
    return _repo_root() / "data" / "xuangubao_gate.json"


def _default_state() -> dict[str, Any]:
    return {
        "enabled": _DEFAULT_ENABLED,
        "updated_at": None,
        "note": _DEFAULT_NOTE,
    }


def _load_unlocked() -> dict[str, Any]:
    global _STATE
    if _STATE is not None:
        return _STATE
    path = _state_path()
    state = _default_state()
    if path.is_file():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if "enabled" in raw:
                    state["enabled"] = bool(raw["enabled"])
                if raw.get("updated_at") is not None:
                    state["updated_at"] = raw.get("updated_at")
                if isinstance(raw.get("note"), str) and raw["note"].strip():
                    state["note"] = raw["note"].strip()
        except (OSError, json.JSONDecodeError, TypeError, ValueError):
            pass
    _STATE = state
    return state


def _save_unlocked(state: dict[str, Any]) -> None:
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    payload = {
        "enabled": bool(state.get("enabled")),
        "updated_at": state.get("updated_at"),
        "note": state.get("note") or "",
    }
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def get_status() -> dict[str, Any]:
    with _lock:
        st = dict(_load_unlocked())
    return {
        "ok": True,
        "enabled": bool(st.get("enabled")),
        "updated_at": st.get("updated_at"),
        "note": st.get("note") or "",
        "message": (
            "选股宝模块运行中"
            if st.get("enabled")
            else (st.get("note") or "选股宝模块已暂停")
        ),
    }


def is_enabled() -> bool:
    with _lock:
        return bool(_load_unlocked().get("enabled"))


def set_enabled(enabled: bool, *, note: str | None = None) -> dict[str, Any]:
    with _lock:
        st = _load_unlocked()
        st["enabled"] = bool(enabled)
        st["updated_at"] = int(time.time())
        if note is not None:
            text = str(note).strip()
            st["note"] = text or (_DEFAULT_NOTE if not enabled else "")
        elif enabled:
            st["note"] = ""
        elif not (st.get("note") or "").strip():
            st["note"] = _DEFAULT_NOTE
        _save_unlocked(st)
        out = dict(st)
    return {
        "ok": True,
        "enabled": bool(out.get("enabled")),
        "updated_at": out.get("updated_at"),
        "note": out.get("note") or "",
        "message": (
            "选股宝模块已开启"
            if out.get("enabled")
            else (out.get("note") or "选股宝模块已暂停")
        ),
    }


def ensure_enabled() -> None:
    if not is_enabled():
        st = get_status()
        raise XgbDisabledError(st.get("note") or None)


def disabled_payload(*, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    st = get_status()
    out: dict[str, Any] = {
        "ok": False,
        "error": st.get("message") or "选股宝模块已暂停",
        "error_code": XgbDisabledError.error_code,
        "xgb_enabled": False,
        "note": st.get("note") or "",
    }
    if extra:
        out.update(extra)
    return out
