"""自选/批量：五层近似分（轻量，限制并发与数量）。"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from cache import models as cache_models
from research.scorecard import build_scorecard


def _f(v: Any) -> float | None:
    try:
        if v is None or v == "":
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


def _route(code: str) -> str:
    c = (code or "").strip().upper()
    if not c:
        return ""
    if "." in c:
        return c
    if c.startswith(("5", "6", "9")):
        return f"{c}.SH"
    return f"{c}.SZ"


def score_one(code: str, *, quotes: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    sym = _route(code)
    if not sym:
        return {"ok": False, "symbol": code, "error": "bad_symbol"}
    try:
        card = build_scorecard(sym, quotes=quotes)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "symbol": sym, "error": str(exc)}
    dims = card.get("dimensions") or {}
    fina = dims.get("fina") or {}
    val = dims.get("valuation") or {}
    l3 = _f(fina.get("score"))
    l5 = _f(val.get("score"))
    l1 = l2 = 50.0
    l4 = 55.0
    parts: list[tuple[float, float]] = [(0.25, l1), (0.2, l2), (0.15, l4)]
    if l3 is not None:
        parts.append((0.25, l3))
    if l5 is not None:
        parts.append((0.15, l5))
    wsum = sum(w for w, _ in parts) or 1.0
    total = sum(w * s for w, s in parts) / wsum
    gaps = list(card.get("data_gaps") or [])
    if l3 is None:
        gaps.append("L3")
    if l5 is None:
        gaps.append("L5")
    gate = "green"
    if (l5 is not None and l5 < 35) and (l3 is not None and l3 < 40):
        total *= 0.85
        gate = "yellow"
    return {
        "ok": True,
        "symbol": sym,
        "name": card.get("name") or "",
        "model_total": round(total, 2),
        "L1": l1,
        "L2": l2,
        "L3": l3,
        "L4": l4,
        "L5": l5,
        "gate": gate,
        "data_gaps": sorted(set(gaps)),
    }


def batch_score(codes: list[str], *, concurrency: int = 4, limit: int = 40) -> dict[str, Any]:
    uniq: list[str] = []
    seen: set[str] = set()
    for c in codes:
        r = _route(c)
        if r and r not in seen:
            seen.add(r)
            uniq.append(r)
        if len(uniq) >= max(1, min(int(limit), 60)):
            break
    quotes = cache_models.read_snapshot("cn") or []
    results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=max(1, min(concurrency, 8))) as pool:
        futs = {pool.submit(score_one, c, quotes=quotes): c for c in uniq}
        for fut in as_completed(futs):
            try:
                results.append(fut.result())
            except Exception as exc:  # noqa: BLE001
                results.append({"ok": False, "symbol": futs[fut], "error": str(exc)})
    results.sort(key=lambda x: (-(x.get("model_total") or 0), x.get("symbol") or ""))
    return {
        "ok": True,
        "count": len(results),
        "results": results,
        "disclaimer": "不构成投资建议；L1/L2 无工作纸时用中性分。",
    }
