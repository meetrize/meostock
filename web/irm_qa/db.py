"""互动问答独立 SQLite（data/irm_qa.db），不与 quote_cache.db 共用锁。"""

from __future__ import annotations

import os
import sqlite3
import threading
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_DB = _ROOT / "data" / "irm_qa.db"

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS irm_qa_item (
  id TEXT PRIMARY KEY,
  market TEXT NOT NULL,
  ts_code TEXT NOT NULL,
  name TEXT,
  trade_date TEXT NOT NULL,
  pub_time TEXT,
  ask_time TEXT,
  answer_time TEXT,
  q TEXT NOT NULL,
  a TEXT,
  industry TEXT,
  fetched_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_irm_qa_ts_date
  ON irm_qa_item(ts_code, trade_date DESC);

CREATE INDEX IF NOT EXISTS idx_irm_qa_date
  ON irm_qa_item(trade_date);

CREATE INDEX IF NOT EXISTS idx_irm_qa_market_date
  ON irm_qa_item(market, trade_date);

-- ask_time / answer_time 索引在 _ensure_columns 中创建（兼容旧库先 ALTER）

CREATE TABLE IF NOT EXISTS irm_qa_sync_state (
  market TEXT PRIMARY KEY,
  backfill_cursor_date TEXT,
  backfill_done INTEGER NOT NULL DEFAULT 0,
  last_incremental_at REAL,
  last_error TEXT,
  updated_at REAL
);

-- 按股票回填状态（全景网 p5w 源）
CREATE TABLE IF NOT EXISTS irm_qa_stock_state (
  code6 TEXT PRIMARY KEY,
  ts_code TEXT,
  name TEXT,
  company_pid TEXT,
  backfill_done INTEGER NOT NULL DEFAULT 0,
  last_synced_at REAL,
  last_error TEXT,
  qa_count INTEGER NOT NULL DEFAULT 0,
  updated_at REAL
);

CREATE INDEX IF NOT EXISTS idx_irm_qa_stock_backfill
  ON irm_qa_stock_state(backfill_done, updated_at);
"""


def _ensure_columns(conn: sqlite3.Connection) -> None:
    """兼容旧库：补 ask_time / answer_time，并尽量从 pub_time 回填。"""
    cols = {
        str(r[1])
        for r in conn.execute("PRAGMA table_info(irm_qa_item)").fetchall()
    }
    altered = False
    if "ask_time" not in cols:
        conn.execute("ALTER TABLE irm_qa_item ADD COLUMN ask_time TEXT")
        altered = True
    if "answer_time" not in cols:
        conn.execute("ALTER TABLE irm_qa_item ADD COLUMN answer_time TEXT")
        altered = True
    # 旧数据：有答复时 pub_time 多半是答复时间；提问日用 trade_date
    conn.execute(
        """
        UPDATE irm_qa_item
        SET answer_time = COALESCE(answer_time, pub_time)
        WHERE a IS NOT NULL AND TRIM(a) != ''
          AND (answer_time IS NULL OR TRIM(answer_time) = '')
          AND pub_time IS NOT NULL AND TRIM(pub_time) != ''
        """
    )
    conn.execute(
        """
        UPDATE irm_qa_item
        SET ask_time = COALESCE(
          ask_time,
          CASE
            WHEN length(trade_date) = 8 THEN
              substr(trade_date,1,4)||'-'||substr(trade_date,5,2)||'-'||substr(trade_date,7,2)
            ELSE trade_date
          END
        )
        WHERE ask_time IS NULL OR TRIM(ask_time) = ''
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_irm_qa_answer_time ON irm_qa_item(answer_time)"
    )


def db_path() -> Path:
    raw = os.environ.get("IRM_QA_DB_PATH", "").strip()
    return Path(raw) if raw else _DEFAULT_DB


def get_conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is not None:
            return _conn
        path = db_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path), check_same_thread=False, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA busy_timeout=5000")
        _conn = conn
        return conn


def init_db() -> Path:
    path = db_path()
    conn = get_conn()
    with _lock:
        conn.executescript(SCHEMA_SQL)
        _ensure_columns(conn)
        conn.commit()
    return path
