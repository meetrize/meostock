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
  lixinger_stock_id INTEGER,
  controllers_source TEXT,
  profile_synced_at REAL,
  updated_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_listed_company_ctrl_sync
  ON listed_company (controllers_ok, controllers_synced_at);

CREATE TABLE IF NOT EXISTS listed_company_controller (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  actual_controller_name TEXT NOT NULL DEFAULT '',
  actual_controller_types_json TEXT,
  actual_controller_type_labels_json TEXT,
  direct_controller_name TEXT,
  direct_holder_name TEXT,
  control_type TEXT,
  control_type_label TEXT,
  holding_ratio REAL,
  holding_shares REAL,
  report_date TEXT,
  declaration_date TEXT,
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
        _migrate_listed_company(conn)
        _migrate_controller_table(conn)
        conn.commit()


def _table_columns(conn: Any, table: str) -> set[str]:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    names: set[str] = set()
    for row in rows:
        name = row["name"] if hasattr(row, "keys") else row[1]
        names.add(str(name))
    return names


def _migrate_listed_company(conn: Any) -> None:
    cols = _table_columns(conn, "listed_company")
    if not cols:
        return
    if "lixinger_stock_id" not in cols:
        conn.execute("ALTER TABLE listed_company ADD COLUMN lixinger_stock_id INTEGER")
    if "controllers_source" not in cols:
        conn.execute("ALTER TABLE listed_company ADD COLUMN controllers_source TEXT")


def _migrate_controller_table(conn: Any) -> None:
    cols = _table_columns(conn, "listed_company_controller")
    if not cols:
        return
    if "actual_controller_name" in cols:
        return
    conn.execute("DROP TABLE IF EXISTS listed_company_controller")
    conn.execute(
        """
        UPDATE listed_company
        SET controllers_ok = 0,
            controllers_total = 0,
            controllers_error = 'schema migrated to lixinger',
            controllers_source = NULL
        """
    )
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS listed_company_controller (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL,
          actual_controller_name TEXT NOT NULL DEFAULT '',
          actual_controller_types_json TEXT,
          actual_controller_type_labels_json TEXT,
          direct_controller_name TEXT,
          direct_holder_name TEXT,
          control_type TEXT,
          control_type_label TEXT,
          holding_ratio REAL,
          holding_shares REAL,
          report_date TEXT,
          declaration_date TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          synced_at REAL NOT NULL,
          FOREIGN KEY (code) REFERENCES listed_company(code) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_listed_company_controller_code
          ON listed_company_controller (code, sort_order);
        """
    )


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


def format_holding_ratio(ratio: Any) -> str | None:
    if ratio is None or ratio == "":
        return None
    try:
        pct = float(ratio) * 100.0
    except (TypeError, ValueError):
        return None
    text = f"{pct:.4f}".rstrip("0").rstrip(".")
    return f"{text}%"


def _collapse_space_repeated_name(name: str) -> str:
    """折叠「同一主体用空格重复拼接」的脏数据（理杏仁偶发）。

    例：西藏自治区人民政府国有资产监督管理委员会 × N → 保留一份。
    """
    text = re.sub(r"\s+", " ", str(name or "").strip()).rstrip("?").strip()
    if not text or " " not in text:
        return text
    parts = [p for p in text.split(" ") if p]
    if len(parts) < 2:
        return text
    first = parts[0].rstrip("?")
    if not first:
        return text
    cleaned = [p.rstrip("?") for p in parts]
    if all(p == first for p in cleaned):
        return first
    # 前若干段完整重复，末段被截断
    if len(cleaned) >= 2 and all(p == first for p in cleaned[:-1]):
        last = cleaned[-1]
        if first.startswith(last) or last.startswith(first[: max(2, len(last) // 2)]):
            return first
    # 同一主体出现 ≥3 次，视为重复脏数据
    if sum(1 for p in cleaned if p == first) >= 3:
        return first
    return text


def sanitize_controller_name(name: str) -> str:
    """清洗实控人姓名：去空格重复拼接；分号多人分别清洗后再拼接。"""
    text = str(name or "").strip()
    if not text:
        return ""
    if ";" in text or "；" in text:
        parts = [
            _collapse_space_repeated_name(p)
            for p in split_controller_persons(text)
        ]
        out: list[str] = []
        for p in parts:
            if p and (not out or out[-1] != p):
                out.append(p)
        return ";".join(out)
    return _collapse_space_repeated_name(text)


def snapshot_item(raw: dict[str, Any] | None) -> dict[str, Any]:
    rec = raw if isinstance(raw, dict) else {}
    types = rec.get("actual_controller_types")
    labels = rec.get("actual_controller_type_labels")
    if not isinstance(types, list):
        types = []
    if not isinstance(labels, list):
        labels = []
    types = [str(x) for x in types if str(x).strip()]
    labels = [str(x) for x in labels if str(x).strip()]
    name = sanitize_controller_name(
        str(rec.get("actual_controller_name") or rec.get("controller_name") or "")
    )
    ratio = rec.get("holding_ratio")
    try:
        holding_ratio = float(ratio) if ratio is not None and ratio != "" else None
    except (TypeError, ValueError):
        holding_ratio = None
    shares = rec.get("holding_shares")
    try:
        holding_shares: int | float | None = (
            float(shares) if shares is not None and shares != "" else None
        )
        if holding_shares is not None and float(holding_shares).is_integer():
            holding_shares = int(holding_shares)
    except (TypeError, ValueError):
        holding_shares = None
    return {
        "controller_name": name,
        "actual_controller_name": name or None,
        "actual_controller_types": types,
        "actual_controller_type_labels": labels,
        "direct_controller_name": str(rec.get("direct_controller_name") or "").strip()
        or None,
        "direct_holder_name": str(rec.get("direct_holder_name") or "").strip() or None,
        "control_type": str(rec.get("control_type") or "").strip() or None,
        "control_type_label": str(rec.get("control_type_label") or "").strip() or None,
        "holding_ratio": holding_ratio,
        "holding_shares": holding_shares,
        "benefit_ratio": format_holding_ratio(holding_ratio),
        "report_date": str(rec.get("report_date") or "").strip() or None,
        "declaration_date": str(rec.get("declaration_date") or "").strip() or None,
    }


def _row_to_dict(row: Any) -> dict[str, Any]:
    return {k: row[k] for k in row.keys()}


def _loads_list(raw: Any) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return []
    if not isinstance(parsed, list):
        return []
    return [str(x) for x in parsed if str(x).strip()]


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
        item = snapshot_item(
            {
                "actual_controller_name": r["actual_controller_name"],
                "actual_controller_types": _loads_list(r["actual_controller_types_json"]),
                "actual_controller_type_labels": _loads_list(
                    r["actual_controller_type_labels_json"]
                ),
                "direct_controller_name": r["direct_controller_name"],
                "direct_holder_name": r["direct_holder_name"],
                "control_type": r["control_type"],
                "control_type_label": r["control_type_label"],
                "holding_ratio": r["holding_ratio"],
                "holding_shares": r["holding_shares"],
                "report_date": r["report_date"],
                "declaration_date": r["declaration_date"],
            }
        )
        out.append(item)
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

    latest = items[0] if items else snapshot_item({})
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
        "company_name": company.get("company_name")
        or company.get("short_name")
        or "",
        "stock_code": company.get("code") or "",
        "stock_name": company.get("short_name") or "",
        "stock_id": company.get("lixinger_stock_id"),
        "total": int(company.get("controllers_total") or len(items)),
        "record_count": len(items),
        "items": items,
        "cached": True,
        "source": company.get("controllers_source") or "db",
        "profile": profile,
        "synced_at": company.get("controllers_synced_at"),
        "from_db": True,
        **latest,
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
    """成功写入：整批替换关联表快照。返回写入条数。"""
    ensure_tables()
    pure = pure_code(code)
    if not pure:
        return 0
    now = time.time()
    profile = payload.get("profile") if isinstance(payload.get("profile"), dict) else {}
    short_from_api = str(payload.get("stock_name") or "").strip()
    if short_from_api and isinstance(profile, dict):
        profile = {**profile, "short_name": profile.get("short_name") or short_from_api}
    upsert_company_profile(
        code=pure,
        symbol=symbol or payload.get("exchange"),
        profile=profile,
        company_name=str(
            payload.get("company_name")
            or profile.get("company_name")
            or payload.get("stock_name")
            or ""
        ),
    )
    raw_items = payload.get("items") if isinstance(payload.get("items"), list) else []
    if not raw_items and isinstance(payload.get("records"), list):
        raw_items = payload.get("records") or []
    items = [snapshot_item(x) for x in raw_items if isinstance(x, dict)]
    if not items and payload.get("actual_controller_name"):
        items = [snapshot_item(payload)]
    total = int(payload.get("record_count") or payload.get("total") or len(items))
    stock_id = payload.get("stock_id")
    try:
        stock_id_int = int(stock_id) if stock_id is not None else None
    except (TypeError, ValueError):
        stock_id_int = None

    conn = get_conn()
    with _lock:
        conn.execute("DELETE FROM listed_company_controller WHERE code = ?", (pure,))
        written = 0
        for idx, item in enumerate(items):
            conn.execute(
                """
                INSERT INTO listed_company_controller(
                  code, actual_controller_name,
                  actual_controller_types_json, actual_controller_type_labels_json,
                  direct_controller_name, direct_holder_name,
                  control_type, control_type_label,
                  holding_ratio, holding_shares,
                  report_date, declaration_date,
                  sort_order, synced_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pure,
                    str(item.get("actual_controller_name") or ""),
                    json.dumps(item.get("actual_controller_types") or [], ensure_ascii=False),
                    json.dumps(
                        item.get("actual_controller_type_labels") or [],
                        ensure_ascii=False,
                    ),
                    item.get("direct_controller_name"),
                    item.get("direct_holder_name"),
                    item.get("control_type"),
                    item.get("control_type_label"),
                    item.get("holding_ratio"),
                    item.get("holding_shares"),
                    item.get("report_date"),
                    item.get("declaration_date"),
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
                lixinger_stock_id = COALESCE(?, lixinger_stock_id),
                controllers_source = 'lixinger',
                short_name = CASE
                  WHEN ? != '' THEN ?
                  ELSE short_name END,
                updated_at = ?
            WHERE code = ?
            """,
            (
                now,
                total,
                stock_id_int,
                short_from_api,
                short_from_api,
                now,
                pure,
            ),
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


def codes_with_actual_controller() -> set[str]:
    """已落库且实际控制人姓名非空的股票代码。"""
    ensure_tables()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT DISTINCT code
            FROM listed_company_controller
            WHERE TRIM(IFNULL(actual_controller_name, '')) != ''
            """
        ).fetchall()
    return {str(r["code"]) for r in rows if r["code"]}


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


def split_controller_persons(name: str) -> list[str]:
    """将「甲;乙」或「甲；乙」拆成独立实控人姓名。"""
    text = str(name or "").replace("；", ";").strip()
    if not text:
        return []
    return [p.strip() for p in text.split(";") if p.strip()]


def get_codes_by_controller_person(person: str) -> list[str]:
    """按「最新一条」实控人或直接控制人分段姓名精确匹配，返回股票代码。

    例如实控人为「梁俊丰;梁健锋」、直接控制人为「甲;乙」时，任一分段均可命中。
    """
    target = str(person or "").strip()
    if not target:
        return []
    ensure_tables()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT c.code AS code,
                   c.actual_controller_name AS actual_controller_name,
                   c.direct_controller_name AS direct_controller_name,
                   c.sort_order AS sort_order,
                   c.id AS id
            FROM listed_company_controller c
            INNER JOIN listed_company lc
              ON lc.code = c.code AND lc.controllers_ok = 1
            WHERE TRIM(IFNULL(c.actual_controller_name, '')) != ''
               OR TRIM(IFNULL(c.direct_controller_name, '')) != ''
            ORDER BY c.code ASC, c.sort_order ASC, c.id ASC
            """
        ).fetchall()

    out: list[str] = []
    seen: set[str] = set()
    for r in rows:
        code = str(r["code"] or "").strip()
        if not code or code in seen:
            continue
        # 与 ultimate 展示一致：每只股票只看排序第一条
        seen.add(code)
        ultimate = split_controller_persons(str(r["actual_controller_name"] or ""))
        direct = split_controller_persons(str(r["direct_controller_name"] or ""))
        if target in ultimate or target in direct:
            out.append(code)
    return out


def get_codes_by_controller_type(type_label: str) -> list[str]:
    """按「最新一条」实控人类型标签精确匹配，返回股票代码。

    例如 type_labels 为「国有」「自然人」等；多标签时命中其一即可。
    """
    target = str(type_label or "").strip()
    if not target:
        return []
    ensure_tables()
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT c.code AS code,
                   c.actual_controller_type_labels_json AS type_labels_json,
                   c.sort_order AS sort_order,
                   c.id AS id
            FROM listed_company_controller c
            INNER JOIN listed_company lc
              ON lc.code = c.code AND lc.controllers_ok = 1
            ORDER BY c.code ASC, c.sort_order ASC, c.id ASC
            """
        ).fetchall()

    out: list[str] = []
    seen: set[str] = set()
    for r in rows:
        code = str(r["code"] or "").strip()
        if not code or code in seen:
            continue
        seen.add(code)
        labels = [
            str(x).strip()
            for x in (_loads_list(r["type_labels_json"]) or [])
            if str(x).strip()
        ]
        if target in labels:
            out.append(code)
    return out


def get_ultimate_controllers_map(codes: list[str]) -> dict[str, dict[str, Any]]:
    """批量取每只股票最新一条实际控制人。

    返回 { "000158": { "name": "...", "benefit_ratio": "48.06%", ... } }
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
                   c.actual_controller_name AS actual_controller_name,
                   c.actual_controller_type_labels_json AS type_labels_json,
                   c.direct_controller_name AS direct_controller_name,
                   c.control_type_label AS control_type_label,
                   c.holding_ratio AS holding_ratio,
                   c.report_date AS report_date,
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
        name = sanitize_controller_name(str(r["actual_controller_name"] or ""))
        if not name:
            continue
        ratio = r["holding_ratio"]
        labels = _loads_list(r["type_labels_json"])
        out[code] = {
            "name": name,
            "benefit_ratio": format_holding_ratio(ratio),
            "holding_ratio": float(ratio) if ratio is not None else None,
            "type_labels": labels,
            "direct_controller_name": str(r["direct_controller_name"] or "").strip()
            or None,
            "control_type_label": str(r["control_type_label"] or "").strip() or None,
            "report_date": str(r["report_date"] or "").strip() or None,
        }
    return out
