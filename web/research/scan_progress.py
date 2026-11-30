"""研判扫描进度（策略选股 /scanner 与形态扫描共用风格的进程内状态）。"""

from __future__ import annotations

import threading
import time
import uuid
from typing import Any, Callable

_lock = threading.Lock()
_cancel = threading.Event()
_runner: threading.Thread | None = None
_result: dict[str, Any] | None = None
_progress: dict[str, Any] = {
    "active": False,
    "run_id": None,
    "done": 0,
    "total": 0,
    "hit_count": 0,
    "stage": "",
    "message": "",
    "current": None,
    "error": None,
    "template_id": None,
    "started_at": None,
    "updated_at": None,
    "finished_at": None,
    "cancel_requested": False,
}


def get_progress() -> dict[str, Any]:
    with _lock:
        return dict(_progress)


def get_result(run_id: str | None = None) -> dict[str, Any] | None:
    with _lock:
        if _result is None:
            return None
        if run_id and _progress.get("run_id") and run_id != _progress.get("run_id"):
            return None
        return dict(_result)


def scan_cancelled() -> bool:
    return _cancel.is_set()


def emit_progress(
    *,
    done: int | None = None,
    total: int | None = None,
    hit_count: int | None = None,
    stage: str | None = None,
    message: str | None = None,
    current: str | None = None,
    error: str | None = None,
) -> None:
    with _lock:
        if done is not None:
            _progress["done"] = int(done)
        if total is not None:
            _progress["total"] = int(total)
        if hit_count is not None:
            _progress["hit_count"] = int(hit_count)
        if stage is not None:
            _progress["stage"] = stage
        if message is not None:
            _progress["message"] = message
        if current is not None:
            _progress["current"] = current
        if error is not None:
            _progress["error"] = error
        _progress["updated_at"] = time.time()


def cancel_scan() -> dict[str, Any]:
    _cancel.set()
    with _lock:
        _progress["cancel_requested"] = True
        _progress["message"] = "正在取消…"
        _progress["updated_at"] = time.time()
    return {"ok": True, "cancel_requested": True, "progress": get_progress()}


def start_scan_job(
    runner: Callable[[], dict[str, Any]],
    *,
    template_id: str,
    label: str = "扫描",
) -> dict[str, Any]:
    """后台启动一次扫描；已有任务时返回 error。"""
    global _runner, _result

    with _lock:
        if _progress.get("active") and _runner and _runner.is_alive():
            return {
                "ok": False,
                "error": "已有扫描在进行",
                "progress": dict(_progress),
            }
        run_id = "sc" + uuid.uuid4().hex[:12]
        _cancel.clear()
        _result = None
        now = time.time()
        _progress.update(
            {
                "active": True,
                "run_id": run_id,
                "done": 0,
                "total": 0,
                "hit_count": 0,
                "stage": "准备中",
                "message": f"开始{label}…",
                "current": None,
                "error": None,
                "template_id": template_id,
                "started_at": now,
                "updated_at": now,
                "finished_at": None,
                "cancel_requested": False,
            }
        )

        def _job() -> None:
            global _runner, _result
            try:
                emit_progress(stage="扫描中", message=f"正在{label}…")
                payload = runner()
                if scan_cancelled():
                    with _lock:
                        _result = {
                            "ok": False,
                            "error": "已取消",
                            "cancelled": True,
                            **(payload if isinstance(payload, dict) else {}),
                        }
                        _progress.update(
                            {
                                "active": False,
                                "stage": "已取消",
                                "message": "扫描已取消",
                                "finished_at": time.time(),
                                "updated_at": time.time(),
                            }
                        )
                    return
                with _lock:
                    _result = payload if isinstance(payload, dict) else {"ok": True, "data": payload}
                    done = int(_progress.get("done") or 0)
                    total = int(_progress.get("total") or 0)
                    hits = int(
                        (_result or {}).get("hit_count")
                        if isinstance(_result, dict)
                        else _progress.get("hit_count")
                        or 0
                    )
                    if total <= 0:
                        total = max(done, 1)
                        done = total
                    _progress.update(
                        {
                            "active": False,
                            "done": done if done else total,
                            "total": total,
                            "hit_count": hits,
                            "stage": "完成",
                            "message": f"{label}完成（命中 {hits}）",
                            "finished_at": time.time(),
                            "updated_at": time.time(),
                            "error": None
                            if (_result or {}).get("ok", True)
                            else str((_result or {}).get("error") or "失败"),
                        }
                    )
            except Exception as exc:  # noqa: BLE001
                with _lock:
                    _result = {"ok": False, "error": str(exc)}
                    _progress.update(
                        {
                            "active": False,
                            "stage": "失败",
                            "message": f"{label}失败: {exc}",
                            "error": str(exc),
                            "finished_at": time.time(),
                            "updated_at": time.time(),
                        }
                    )
            finally:
                with _lock:
                    _runner = None

        t = threading.Thread(target=_job, name=f"research-scanner-{run_id}", daemon=True)
        _runner = t
        t.start()

    return {"ok": True, "run_id": run_id, "queued": True, "progress": get_progress()}
