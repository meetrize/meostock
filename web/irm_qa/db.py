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
        conn.commit()
    return path
