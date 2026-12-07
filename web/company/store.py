"""A 股上市公司 / 实际控制人落库读写。"""

from __future__ import annotations

import json
import re
import time
from typing import Any

from cache.db import _lock, get_conn, init_db

_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS listed_company (
  code TEXT PRIMARY KEY,
  symbol TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  short_name TEXT NOT NULL DEFAULT '',
  em_code TEXT,
  legal_person TEXT,
  chairman TEXT,
  industry TEXT,
  website TEXT,
  controllers_synced_at REAL,
  controllers_ok INTEGER NOT NULL DEFAULT 0,
  controllers_error TEXT,
  controllers_total INTEGER NOT NULL DEFAULT 0,
  controllers_order_no TEXT,
  profile_synced_at REAL,
  updated_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_listed_company_ctrl_sync
  ON listed_company (controllers_ok, controllers_synced_at);

CREATE TABLE IF NOT EXISTS listed_company_controller (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  controller_name TEXT NOT NULL DEFAULT '',
  controller_id TEXT,
  type INTEGER,
  benefit_type TEXT,
  benefit_ratio TEXT,
  vote_ratio TEXT,
  ent_status TEXT,
  ent_status_risk_level TEXT,
  risk_tags_json TEXT,
  controlled_company_count INTEGER,
  benefit_kind INTEGER,
  controller_type_code TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  synced_at REAL NOT NULL,
  FOREIGN KEY (code) REFERENCES listed_company(code) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_listed_company_controller_code
  ON listed_company_controller (code, sort_order);
"""


def ensure_tables() -> None:
    init_db()
    conn = get_conn()
    with _lock:
        conn.executescript(_TABLE_SQL)
        conn.commit()


def pure_code(raw: str) -> str:
    s = str(raw or "").strip()
    s = re.sub(r"^(sh|sz|bj)", "", s, flags=re.I)
    s = re.sub(r"\.(SH|SZ|BJ|SS)$", "", s, flags=re.I)
    return "".join(ch for ch in s if ch.isdigit())


def market_symbol(code: str, symbol_hint: str | None = None) -> str:
    """000158 / SZ000158 / sz000158 → sz000158。"""
    hint = str(symbol_hint or "").strip().lower()
    if re.fullmatch(r"(sh|sz|bj)\d{6}", hint):
        return hint
    pure = pure_code(code)
    if not pure or len(pure) != 6:
        return hint or str(code or "").strip().lower()
    raw = str(code or "").strip().lower()
    if re.fullmatch(r"(sh|sz|bj)\d{6}", raw):
        return raw
    if pure.startswith("92") or pure.startswith(("8", "4")):
        return f"bj{pure}"
    if pure.startswith(("5", "6", "9")):
        return f"sh{pure}"
    return f"sz{pure}"


def _row_to_dict(row: Any) -> dict[str, Any]:
    return {k: row[k] for k in row.keys()}


def get_company(code: str) -> dict[str, Any] | None:
    ensure_tables()
    pure = pure_code(code)
    if not pure:
        return None
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT * FROM listed_company WHERE code = ?", (pure,)
        ).fetchone()
    return _row_to_dict(row) if row else None


def list_controllers(code: str) -> list[dict[str, Any]]:
    ensure_tables()
    pure = pure_code(code)
    if not pure:
        return []
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT * FROM listed_company_controller
            WHERE code = ?
            ORDER BY sort_order ASC, id ASC
            """,
            (pure,),
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        tags_raw = r["risk_tags_json"]
        tags: list[str] = []
        if tags_raw:
            try:
                parsed = json.loads(tags_raw)
                if isinstance(parsed, list):
                    tags = [str(x) for x in parsed if str(x).strip()]
            except json.JSONDecodeError:
                tags = []
        out.append(
            {
                "type": r["type"],
                "controller_name": r["controller_name"],
                "controller_id": r["controller_id"],
                "benefit_type": r["benefit_type"],
                "benefit_ratio": r["benefit_ratio"],
                "vote_ratio": r["vote_ratio"],
                "ent_status": r["ent_status"],
                "ent_status_risk_level": r["ent_status_risk_level"],
                "risk_tags": tags,
                "controlled_company_count": r["controlled_company_count"],
                "benefit_kind": r["benefit_kind"],
                "controller_type_code": r["controller_type_code"],
            }
        )
    return out


def get_controllers_payload(code: str) -> dict[str, Any] | None:
    """成功同步过（或仍有历史明细）则返回 API 同构 payload；否则 None 触发实时回填。"""
    company = get_company(code)
    if not company:
        return None
    items = list_controllers(code)
    ok = int(company.get("controllers_ok") or 0) == 1
    if not ok and not items:
        return None

    profile = {
        "company_name": company.get("company_name") or None,
        "short_name": company.get("short_name") or None,
        "em_code": company.get("em_code") or None,
        "legal_person": company.get("legal_person"),
        "chairman": company.get("chairman"),
        "industry": company.get("industry"),
    }
    return {
        "ok": True,
        "company_name": company.get("company_name") or "",
        "order_no": company.get("controllers_order_no") or "",
        "total": int(company.get("controllers_total") or len(items)),
        "items": items,
        "cached": True,
        "source": "db",
        "profile": profile,
        "synced_at": company.get("controllers_synced_at"),
        "from_db": True,
    }


def upsert_company_profile(
    *,
    code: str,
    symbol: str | None = None,
    profile: dict[str, Any] | None = None,
    company_name: str | None = None,
) -> None:
    ensure_tables()
    pure = pure_code(code)
    if not pure:
        return
    now = time.time()
    prof = profile or {}
    sym = market_symbol(pure, symbol or str(prof.get("em_code") or ""))
    name = str(company_name or prof.get("company_name") or "").strip()
    short_name = str(prof.get("short_name") or "").strip()
    em_code = str(prof.get("em_code") or "").strip() or None
    legal_person = str(prof.get("legal_person") or "").strip() or None
    chairman = str(prof.get("chairman") or "").strip() or None
    industry = str(prof.get("industry") or "").strip() or None
    website = str(prof.get("website") or "").strip() or None

    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO listed_company(
              code, symbol, company_name, short_name, em_code,
              legal_person, chairman, industry, website,
              profile_synced_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(code) DO UPDATE SET
              symbol=COALESCE(NULLIF(excluded.symbol, ''), listed_company.symbol),
              company_name=CASE
                WHEN excluded.company_name != '' THEN excluded.company_name
                ELSE listed_company.company_name END,
              short_name=CASE
                WHEN excluded.short_name != '' THEN excluded.short_name
                ELSE listed_company.short_name END,
              em_code=COALESCE(excluded.em_code, listed_company.em_code),
              legal_person=COALESCE(excluded.legal_person, listed_company.legal_person),
              chairman=COALESCE(excluded.chairman, listed_company.chairman),
              industry=COALESCE(excluded.industry, listed_company.industry),
              website=COALESCE(excluded.website, listed_company.website),
              profile_synced_at=excluded.profile_synced_at,
              updated_at=excluded.updated_at
            """,
            (
                pure,
                sym,
                name,
                short_name,
                em_code,
                legal_person,
                chairman,
                industry,
                website,
                now,
                now,
            ),
        )
        conn.commit()


def save_controllers_success(
    *,
    code: str,
    symbol: str | None = None,
    payload: dict[str, Any],
) -> int:
    """成功写入：整批替换关联表控制人。返回写入条数。"""
    ensure_tables()
    pure = pure_code(code)
    if not pure:
        return 0
    now = time.time()
    profile = payload.get("profile") if isinstance(payload.get("profile"), dict) else {}
    upsert_company_profile(
        code=pure,
        symbol=symbol,
        profile=profile,
        company_name=str(payload.get("company_name") or profile.get("company_name") or ""),
    )
    items = payload.get("items") if isinstance(payload.get("items"), list) else []
    total = int(payload.get("total") or len(items))
    order_no = str(payload.get("order_no") or "") or None

    conn = get_conn()
    with _lock:
        conn.execute("DELETE FROM listed_company_controller WHERE code = ?", (pure,))
        written = 0
        for idx, raw in enumerate(items):
            if not isinstance(raw, dict):
                continue
            name = str(raw.get("controller_name") or "").strip()
            tags = raw.get("risk_tags")
            tags_json = None
            if isinstance(tags, list):
                tags_json = json.dumps(
                    [str(x) for x in tags if str(x).strip()],
                    ensure_ascii=False,
                )
            conn.execute(
                """
                INSERT INTO listed_company_controller(
                  code, controller_name, controller_id, type,
                  benefit_type, benefit_ratio, vote_ratio,
                  ent_status, ent_status_risk_level, risk_tags_json,
                  controlled_company_count, benefit_kind, controller_type_code,
                  sort_order, synced_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pure,
                    name,
                    str(raw.get("controller_id") or "").strip() or None,
                    raw.get("type"),
                    str(raw.get("benefit_type") or "").strip() or None,
                    str(raw.get("benefit_ratio") or "").strip() or None,
                    str(raw.get("vote_ratio") or "").strip() or None,
                    str(raw.get("ent_status") or "").strip() or None,
                    str(raw.get("ent_status_risk_level") or "").strip() or None,
                    tags_json,
                    raw.get("controlled_company_count"),
                    raw.get("benefit_kind"),
                    str(raw.get("controller_type_code") or "").strip() or None,
                    idx,
                    now,
                ),
            )
            written += 1
        conn.execute(
            """
            UPDATE listed_company
            SET controllers_synced_at = ?,
                controllers_ok = 1,
                controllers_error = NULL,
                controllers_total = ?,
                controllers_order_no = ?,
                updated_at = ?
            WHERE code = ?
            """,
            (now, total, order_no, now, pure),
        )
        conn.commit()
    return written


def save_controllers_failure(
    *,
    code: str,
    symbol: str | None = None,
    error: str,
    profile: dict[str, Any] | None = None,
    company_name: str | None = None,
) -> None:
    """失败只更新状态，保留已有控制人明细（若有）。"""
    ensure_tables()
    pure = pure_code(code)
    if not pure:
        return
    now = time.time()
    upsert_company_profile(
        code=pure,
        symbol=symbol,
        profile=profile,
        company_name=company_name,
    )
    err = str(error or "同步失败")[:500]
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            UPDATE listed_company
            SET controllers_synced_at = ?,
                controllers_ok = 0,
                controllers_error = ?,
                updated_at = ?
            WHERE code = ?
            """,
            (now, err, now, pure),
        )
        conn.commit()


def list_cn_universe() -> list[dict[str, str]]:
    """全 A 同步队列：优先未成功同步，其次最久未同步。"""
    ensure_tables()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT s.code AS code, s.symbol AS symbol, s.name AS name,
                   c.controllers_synced_at AS controllers_synced_at,
                   c.controllers_ok AS controllers_ok
            FROM symbol s
            LEFT JOIN listed_company c ON c.code = s.code
            WHERE s.market = 'cn' AND s.status = 'active'
            ORDER BY
              CASE
                WHEN c.controllers_synced_at IS NULL THEN 0
                WHEN IFNULL(c.controllers_ok, 0) = 0 THEN 1
                ELSE 2
              END ASC,
              c.controllers_synced_at ASC,
              s.code ASC
            """
        ).fetchall()
    out: list[dict[str, str]] = []
    for r in rows:
        code = pure_code(str(r["code"] or ""))
        if not code:
            continue
        out.append(
            {
                "code": code,
                "symbol": market_symbol(code, str(r["symbol"] or "")),
                "name": str(r["name"] or ""),
            }
        )
    return out


def sync_stats() -> dict[str, int]:
    ensure_tables()
    conn = get_conn()
    with _lock:
        universe = conn.execute(
            """
            SELECT COUNT(*) AS c FROM symbol
            WHERE market = 'cn' AND status = 'active'
            """
        ).fetchone()
        ok = conn.execute(
            """
            SELECT COUNT(*) AS c FROM listed_company
            WHERE controllers_ok = 1
            """
        ).fetchone()
        failed = conn.execute(
            """
            SELECT COUNT(*) AS c FROM listed_company
            WHERE controllers_synced_at IS NOT NULL AND controllers_ok = 0
            """
        ).fetchone()
        pending = int(universe["c"] if universe else 0) - int(ok["c"] if ok else 0)
    return {
        "universe": int(universe["c"] if universe else 0),
        "ok": int(ok["c"] if ok else 0),
        "failed": int(failed["c"] if failed else 0),
        "pending": max(0, pending),
    }


def get_ultimate_controllers_map(codes: list[str]) -> dict[str, dict[str, Any]]:
    """批量取每只股票排序第一的控制人（视为最终实控人）。

    返回 { "000158": { "name": "...", "benefit_ratio": "...", "controller_id": "..." } }
    已成功同步但无控制人的 code 不会出现在 map 中。
    """
    ensure_tables()
    pures: list[str] = []
    seen: set[str] = set()
    for raw in codes:
        pure = pure_code(raw)
        if pure and pure not in seen:
            seen.add(pure)
            pures.append(pure)
    if not pures:
        return {}

    placeholders = ",".join("?" for _ in pures)
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            f"""
            SELECT c.code AS code,
                   c.controller_name AS controller_name,
                   c.controller_id AS controller_id,
                   c.benefit_ratio AS benefit_ratio,
                   c.sort_order AS sort_order,
                   c.id AS id
            FROM listed_company_controller c
            INNER JOIN listed_company lc
              ON lc.code = c.code AND lc.controllers_ok = 1
            WHERE c.code IN ({placeholders})
            ORDER BY c.code ASC, c.sort_order ASC, c.id ASC
            """,
            pures,
        ).fetchall()

    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        code = str(r["code"] or "")
        if not code or code in out:
            continue
        name = str(r["controller_name"] or "").strip()
        if not name:
            continue
        out[code] = {
            "name": name,
            "controller_id": str(r["controller_id"] or "").strip() or None,
            "benefit_ratio": str(r["benefit_ratio"] or "").strip() or None,
        }
    return out
