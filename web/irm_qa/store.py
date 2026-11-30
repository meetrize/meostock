"""互动问答本地存储。"""

from __future__ import annotations

import hashlib
import re
import time
from typing import Any

from irm_qa.db import _lock, get_conn, init_db

MARKETS = ("sh", "sz")
# 旧按日游标起点（已弃用，保留兼容）
BACKFILL_START = {"sh": "20200301", "sz": "20101001"}
# 全景网近两年回填
LOOKBACK_YEARS = 2


def _code6(code: str) -> str:
    raw = str(code or "").strip().upper()
    if "." in raw:
        raw = raw.split(".", 1)[0]
    if raw.startswith(("SH", "SZ")) and len(raw) >= 8:
        raw = raw[-6:]
    digits = "".join(ch for ch in raw if ch.isdigit())
    return digits.zfill(6)[-6:]


def _ts_code(code: str) -> str:
    c = _code6(code)
    mkt = "SH" if c.startswith(("5", "6", "9")) else "SZ"
    return f"{c}.{mkt}"


def make_item_id(
    *,
    market: str,
    ts_code: str,
    trade_date: str,
    pub_time: str | None,
    q: str,
) -> str:
    raw = "|".join(
        [
            str(market or "").strip().lower(),
            str(ts_code or "").strip().upper(),
            str(trade_date or "").strip(),
            str(pub_time or "").strip(),
            str(q or "").strip()[:200],
        ]
    )
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def _norm_q_key(q: str) -> str:
    return re.sub(r"\s+", "", str(q or "").strip())[:200]


def existing_question_keys(
    pairs: list[tuple[str, str]],
) -> set[tuple[str, str, str]]:
    """已存在的 (ts_code, trade_date, norm_q) 集合，用于标题+日期去重。"""
    if not pairs:
        return set()
    init_db()
    codes = sorted({_normalize_ts_code(c) for c, _ in pairs if c})
    dates = sorted({str(d).replace("-", "")[:8] for _, d in pairs if d})
    if not codes or not dates:
        return set()
    conn = get_conn()
    out: set[tuple[str, str, str]] = set()
    with _lock:
        # 分批 IN 查询，避免超长 SQL
        for i in range(0, len(codes), 200):
            chunk = codes[i : i + 200]
            placeholders = ",".join("?" * len(chunk))
            date_ph = ",".join("?" * len(dates))
            rows = conn.execute(
                f"""
                SELECT ts_code, trade_date, q FROM irm_qa_item
                WHERE ts_code IN ({placeholders})
                  AND trade_date IN ({date_ph})
                """,
                (*chunk, *dates),
            ).fetchall()
            for r in rows:
                out.add(
                    (
                        str(r["ts_code"]),
                        str(r["trade_date"]),
                        _norm_q_key(str(r["q"] or "")),
                    )
                )
    return out


def upsert_items(rows: list[dict[str, Any]]) -> dict[str, int]:
    """INSERT OR IGNORE；同标题+日期已存在则跳过；若旧行无答复而新行有，则补 a。"""
    if not rows:
        return {"inserted": 0, "unchanged": 0, "updated": 0, "skipped_dup": 0}
    init_db()
    now = time.time()
    payload: list[tuple[Any, ...]] = []
    seen: set[str] = set()
    # a, pub_time, answer_time, ask_time, name, ts_code, trade_date, q
    answer_updates: list[tuple[str, str, str, str, str, str, str, str]] = []
    q_pairs: list[tuple[str, str]] = []
    prepared: list[dict[str, Any]] = []

    for r in rows:
        market = str(r.get("market") or "").strip().lower()
        ts_code = str(r.get("ts_code") or "").strip().upper()
        trade_date = str(r.get("trade_date") or "").strip().replace("-", "")[:8]
        q = str(r.get("q") or "").strip()
        if market not in MARKETS or not ts_code or not trade_date or not q:
            continue
        ask_time = str(r.get("ask_time") or "").strip() or None
        answer_time = str(r.get("answer_time") or "").strip() or None
        if ask_time in ("None", "null"):
            ask_time = None
        if answer_time in ("None", "null"):
            answer_time = None
        pub_time = str(r.get("pub_time") or "").strip() or None
        if pub_time in ("None", "null"):
            pub_time = None
        # 兼容：未显式给 ask/answer 时从 pub_time 推断
        a = str(r.get("a") or "").strip() or None
        if not ask_time and not a and pub_time:
            ask_time = pub_time
        if not answer_time and a and pub_time:
            answer_time = pub_time
        if not pub_time:
            pub_time = answer_time or ask_time
        iid = str(r.get("id") or "").strip() or make_item_id(
            market=market,
            ts_code=ts_code,
            trade_date=trade_date,
            pub_time=pub_time,
            q=q,
        )
        if iid in seen:
            continue
        seen.add(iid)
        q_pairs.append((ts_code, trade_date))
        prepared.append(
            {
                "id": iid,
                "market": market,
                "ts_code": ts_code,
                "name": str(r.get("name") or "").strip() or None,
                "trade_date": trade_date,
                "pub_time": pub_time,
                "ask_time": ask_time,
                "answer_time": answer_time,
                "q": q,
                "a": a,
                "industry": str(r.get("industry") or "").strip() or None,
            }
        )

    existing = existing_question_keys(q_pairs)
    skipped_dup = 0
    for item in prepared:
        key = (item["ts_code"], item["trade_date"], _norm_q_key(item["q"]))
        if key in existing:
            skipped_dup += 1
            if item.get("a"):
                answer_updates.append(
                    (
                        item["a"],
                        item.get("pub_time") or "",
                        item.get("answer_time") or "",
                        item.get("ask_time") or "",
                        item.get("name") or "",
                        item["ts_code"],
                        item["trade_date"],
                        item["q"],
                    )
                )
            continue
        existing.add(key)
        payload.append(
            (
                item["id"],
                item["market"],
                item["ts_code"],
                item["name"],
                item["trade_date"],
                item["pub_time"],
                item["ask_time"],
                item["answer_time"],
                item["q"],
                item["a"],
                item["industry"],
                now,
            )
        )

    inserted = 0
    updated = 0
    conn = get_conn()
    with _lock:
        if payload:
            before = conn.total_changes
            conn.executemany(
                """
                INSERT OR IGNORE INTO irm_qa_item(
                  id, market, ts_code, name, trade_date, pub_time,
                  ask_time, answer_time, q, a, industry, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                payload,
            )
            inserted = max(0, conn.total_changes - before)
        # 补全答复：同票同日同问、旧 a 为空；同时回填更完整的提问/回复时间
        for a, pub_time, answer_time, ask_time, name, ts_code, trade_date, q in answer_updates:
            cur = conn.execute(
                """
                UPDATE irm_qa_item
                SET a = CASE
                      WHEN a IS NULL OR TRIM(a) = '' THEN ?
                      ELSE a
                    END,
                    pub_time = COALESCE(NULLIF(?, ''), pub_time),
                    answer_time = CASE
                      WHEN answer_time IS NULL OR TRIM(answer_time) = ''
                           OR length(trim(answer_time)) <= 10
                        THEN COALESCE(NULLIF(?, ''), answer_time)
                      ELSE answer_time
                    END,
                    ask_time = CASE
                      WHEN ask_time IS NULL OR TRIM(ask_time) = ''
                           OR length(trim(ask_time)) <= 10
                        THEN COALESCE(NULLIF(?, ''), ask_time)
                      ELSE ask_time
                    END,
                    name = COALESCE(NULLIF(?, ''), name),
                    fetched_at = ?
                WHERE ts_code = ? AND trade_date = ? AND q = ?
                """,
                (
                    a,
                    pub_time,
                    answer_time,
                    ask_time,
                    name,
                    now,
                    ts_code,
                    trade_date,
                    q,
                ),
            )
            updated += int(cur.rowcount or 0)
        # 已存在且已有答复：仍可补全缺失/仅日期的 ask_time、answer_time
        for item in prepared:
            if not item.get("ask_time") and not item.get("answer_time"):
                continue
            cur = conn.execute(
                """
                UPDATE irm_qa_item
                SET ask_time = CASE
                      WHEN ask_time IS NULL OR TRIM(ask_time) = ''
                           OR length(trim(ask_time)) <= 10
                        THEN COALESCE(NULLIF(?, ''), ask_time)
                      ELSE ask_time
                    END,
                    answer_time = CASE
                      WHEN ? != '' AND (
                           answer_time IS NULL OR TRIM(answer_time) = ''
                           OR length(trim(answer_time)) <= 10
                         )
                        THEN ?
                      ELSE answer_time
                    END,
                    pub_time = COALESCE(NULLIF(?, ''), pub_time),
                    fetched_at = ?
                WHERE ts_code = ? AND trade_date = ? AND q = ?
                  AND (
                    ask_time IS NULL OR TRIM(ask_time) = '' OR length(trim(ask_time)) <= 10
                    OR (
                      ? != '' AND (
                        answer_time IS NULL OR TRIM(answer_time) = ''
                        OR length(trim(answer_time)) <= 10
                      )
                    )
                  )
                """,
                (
                    item.get("ask_time") or "",
                    item.get("answer_time") or "",
                    item.get("answer_time") or "",
                    item.get("pub_time") or "",
                    now,
                    item["ts_code"],
                    item["trade_date"],
                    item["q"],
                    item.get("answer_time") or "",
                ),
            )
            if int(cur.rowcount or 0):
                updated += int(cur.rowcount or 0)
        conn.commit()
    unchanged = max(0, len(prepared) - inserted - skipped_dup)
    # skipped_dup 里已计入「标题日期重复」；unchanged 仅统计主键冲突等
    return {
        "inserted": inserted,
        "unchanged": unchanged + max(0, skipped_dup - updated),
        "updated": updated,
        "skipped_dup": skipped_dup,
    }


def get_sync_state(market: str) -> dict[str, Any]:
    init_db()
    m = str(market).strip().lower()
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT * FROM irm_qa_sync_state WHERE market = ?", (m,)
        ).fetchone()
    if not row:
        return {
            "market": m,
            "backfill_cursor_date": None,
            "backfill_done": 0,
            "last_incremental_at": None,
            "last_error": None,
            "updated_at": None,
        }
    return dict(row)


def ensure_sync_states() -> None:
    init_db()
    now = time.time()
    conn = get_conn()
    with _lock:
        for m in MARKETS:
            conn.execute(
                """
                INSERT INTO irm_qa_sync_state(
                  market, backfill_cursor_date, backfill_done,
                  last_incremental_at, last_error, updated_at
                ) VALUES (?, NULL, 0, NULL, NULL, ?)
                ON CONFLICT(market) DO NOTHING
                """,
                (m, now),
            )
        conn.commit()


def update_sync_state(
    market: str,
    *,
    backfill_cursor_date: str | None = None,
    backfill_done: bool | None = None,
    last_incremental_at: float | None = None,
    last_error: str | None = None,
    clear_error: bool = False,
) -> None:
    init_db()
    m = str(market).strip().lower()
    now = time.time()
    st = get_sync_state(m)
    cursor = (
        backfill_cursor_date
        if backfill_cursor_date is not None
        else st.get("backfill_cursor_date")
    )
    done = (
        int(bool(backfill_done))
        if backfill_done is not None
        else int(st.get("backfill_done") or 0)
    )
    incr = (
        last_incremental_at
        if last_incremental_at is not None
        else st.get("last_incremental_at")
    )
    if clear_error:
        err: str | None = None
    elif last_error is not None:
        err = str(last_error)[:500]
    else:
        err = st.get("last_error")
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO irm_qa_sync_state(
              market, backfill_cursor_date, backfill_done,
              last_incremental_at, last_error, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(market) DO UPDATE SET
              backfill_cursor_date=excluded.backfill_cursor_date,
              backfill_done=excluded.backfill_done,
              last_incremental_at=excluded.last_incremental_at,
              last_error=excluded.last_error,
              updated_at=excluded.updated_at
            """,
            (m, cursor, done, incr, err, now),
        )
        conn.commit()


def get_stock_state(code: str) -> dict[str, Any]:
    init_db()
    c = _code6(code)
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT * FROM irm_qa_stock_state WHERE code6 = ?", (c,)
        ).fetchone()
    if not row:
        return {
            "code6": c,
            "ts_code": _ts_code(c),
            "name": None,
            "company_pid": None,
            "backfill_done": 0,
            "last_synced_at": None,
            "last_error": None,
            "qa_count": 0,
            "updated_at": None,
        }
    return dict(row)


def upsert_stock_state(
    code: str,
    *,
    name: str | None = None,
    company_pid: str | None = None,
    backfill_done: bool | None = None,
    last_synced_at: float | None = None,
    last_error: str | None = None,
    clear_error: bool = False,
    qa_count: int | None = None,
) -> None:
    init_db()
    c = _code6(code)
    now = time.time()
    st = get_stock_state(c)
    done = (
        int(bool(backfill_done))
        if backfill_done is not None
        else int(st.get("backfill_done") or 0)
    )
    if clear_error:
        err: str | None = None
    elif last_error is not None:
        err = str(last_error)[:500]
    else:
        err = st.get("last_error")
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO irm_qa_stock_state(
              code6, ts_code, name, company_pid, backfill_done,
              last_synced_at, last_error, qa_count, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(code6) DO UPDATE SET
              ts_code=excluded.ts_code,
              name=COALESCE(excluded.name, irm_qa_stock_state.name),
              company_pid=COALESCE(excluded.company_pid, irm_qa_stock_state.company_pid),
              backfill_done=excluded.backfill_done,
              last_synced_at=COALESCE(excluded.last_synced_at, irm_qa_stock_state.last_synced_at),
              last_error=excluded.last_error,
              qa_count=COALESCE(excluded.qa_count, irm_qa_stock_state.qa_count),
              updated_at=excluded.updated_at
            """,
            (
                c,
                _ts_code(c),
                (str(name).strip() if name else None) or st.get("name"),
                (str(company_pid).strip() if company_pid else None)
                or st.get("company_pid"),
                done,
                last_synced_at
                if last_synced_at is not None
                else st.get("last_synced_at"),
                err,
                int(qa_count)
                if qa_count is not None
                else int(st.get("qa_count") or 0),
                now,
            ),
        )
        conn.commit()


def stock_backfill_stats() -> dict[str, int]:
    init_db()
    conn = get_conn()
    with _lock:
        row = conn.execute(
            """
            SELECT
              COUNT(*) AS tracked,
              SUM(CASE WHEN backfill_done = 1 THEN 1 ELSE 0 END) AS done
            FROM irm_qa_stock_state
            """
        ).fetchone()
    tracked = int(row["tracked"] or 0) if row else 0
    done = int(row["done"] or 0) if row else 0
    return {"tracked": tracked, "backfill_done": done, "pending": max(0, tracked - done)}


def list_universe_stocks() -> list[dict[str, str]]:
    """优先巨潮 A 股清单，其次行情 symbol。"""
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    try:
        from cache.db import get_conn as quote_conn
        from cache.db import init_db as quote_init

        quote_init()
        conn = quote_conn()
        rows = conn.execute(
            """
            SELECT code, name, market FROM cninfo_stock
            WHERE category = 'A股' OR category IS NULL OR category = ''
            ORDER BY code
            """
        ).fetchall()
        if not rows:
            rows = conn.execute(
                """
                SELECT code, name, market FROM symbol
                WHERE lower(market) = 'cn' AND (category IS NULL OR category = 'stock')
                ORDER BY code
                """
            ).fetchall()
        for r in rows:
            c = _code6(str(r["code"] or ""))
            if len(c) != 6 or c in seen:
                continue
            # 过滤明显非 A 股代码段
            if not (
                c.startswith(
                    ("000", "001", "002", "003", "300", "301", "600", "601", "603", "605", "688", "689")
                )
            ):
                continue
            seen.add(c)
            out.append(
                {
                    "code": c,
                    "ts_code": _ts_code(c),
                    "name": str(r["name"] or "").strip(),
                    "market": "sh" if c.startswith(("5", "6", "9")) else "sz",
                }
            )
    except Exception:  # noqa: BLE001
        pass
    return out


def list_stocks_for_sync(*, prefer_backfill: bool = True) -> list[dict[str, Any]]:
    """待同步股票：未回填优先，其余按上次同步时间。"""
    universe = list_universe_stocks()
    if not universe:
        return []
    init_db()
    conn = get_conn()
    with _lock:
        states = {
            str(r["code6"]): dict(r)
            for r in conn.execute("SELECT * FROM irm_qa_stock_state").fetchall()
        }
    items: list[dict[str, Any]] = []
    for u in universe:
        st = states.get(u["code"]) or {}
        items.append(
            {
                **u,
                "name": u.get("name") or st.get("name") or "",
                "company_pid": st.get("company_pid"),
                "backfill_done": int(st.get("backfill_done") or 0),
                "last_synced_at": st.get("last_synced_at"),
                "qa_count": int(st.get("qa_count") or 0),
            }
        )
    if prefer_backfill:
        items.sort(
            key=lambda x: (
                0 if not int(x.get("backfill_done") or 0) else 1,
                float(x.get("last_synced_at") or 0.0),
                str(x.get("code") or ""),
            )
        )
    else:
        items.sort(
            key=lambda x: (
                float(x.get("last_synced_at") or 0.0),
                str(x.get("code") or ""),
            )
        )
    return items


def stats() -> dict[str, Any]:
    init_db()
    ensure_sync_states()
    conn = get_conn()
    with _lock:
        total = conn.execute("SELECT COUNT(*) AS n FROM irm_qa_item").fetchone()
        by_m = conn.execute(
            "SELECT market, COUNT(*) AS n FROM irm_qa_item GROUP BY market"
        ).fetchall()
        states = conn.execute("SELECT * FROM irm_qa_sync_state").fetchall()
        codes = conn.execute(
            "SELECT COUNT(DISTINCT ts_code) AS n FROM irm_qa_item"
        ).fetchone()
    bf = stock_backfill_stats()
    return {
        "total": int(total["n"] if total else 0),
        "stocks": int(codes["n"] if codes else 0),
        "by_market": {str(r["market"]): int(r["n"]) for r in by_m},
        "states": [dict(r) for r in states],
        "backfill": bf,
        "source": "p5w",
        "lookback_years": LOOKBACK_YEARS,
        "db_path": str(__import__("irm_qa.db", fromlist=["db_path"]).db_path()),
    }


def _normalize_ts_code(ts_code: str) -> str:
    code = str(ts_code or "").strip().upper()
    if not code:
        return ""
    if code.isdigit() and len(code) == 6:
        if code.startswith(("5", "6", "9")):
            return f"{code}.SH"
        return f"{code}.SZ"
    if code.startswith("SH") and len(code) >= 8:
        return f"{code[-6:]}.SH"
    if code.startswith("SZ") and len(code) >= 8:
        return f"{code[-6:]}.SZ"
    if "." not in code and len(code) == 6:
        return _ts_code(code)
    return code


def list_by_ts_code(
    ts_code: str,
    *,
    limit: int = 50,
    offset: int = 0,
) -> list[dict[str, Any]]:
    init_db()
    code = _normalize_ts_code(ts_code)
    if not code:
        return []
    lim = max(1, min(int(limit), 500))
    off = max(0, int(offset))
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            """
            SELECT id, market, ts_code, name, trade_date, pub_time,
                   ask_time, answer_time, q, a, industry, fetched_at
            FROM irm_qa_item
            WHERE ts_code = ?
            ORDER BY trade_date DESC,
                     COALESCE(answer_time, pub_time, ask_time) DESC,
                     id DESC
            LIMIT ? OFFSET ?
            """,
            (code, lim, off),
        ).fetchall()
    return [dict(r) for r in rows]


def count_by_ts_code(ts_code: str) -> int:
    init_db()
    code = _normalize_ts_code(ts_code)
    if not code:
        return 0
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM irm_qa_item WHERE ts_code = ?",
            (code,),
        ).fetchone()
    return int(row["n"] if row else 0)


def count_by_trade_date(market: str, trade_date: str) -> int:
    init_db()
    m = str(market).strip().lower()
    d = str(trade_date).strip().replace("-", "")[:8]
    conn = get_conn()
    with _lock:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM irm_qa_item WHERE market = ? AND trade_date = ?",
            (m, d),
        ).fetchone()
    return int(row["n"] if row else 0)
