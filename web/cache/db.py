"""SQLite 连接与 schema 初始化。"""

from __future__ import annotations

import os
import sqlite3
import threading
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_DB = _ROOT / "data" / "quote_cache.db"
_SCHEMA = Path(__file__).resolve().parent / "schema.sql"

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None


def db_path() -> Path:
    raw = os.environ.get("QUOTE_CACHE_PATH", "").strip()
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
        conn.execute("PRAGMA foreign_keys=ON")
        _conn = conn
        return conn


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, decl: str) -> None:
    """旧库增量加列（IF NOT EXISTS 风格）。"""
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    names = {str(r[1] if not isinstance(r, sqlite3.Row) else r["name"]) for r in rows}
    if column not in names:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")


def init_db() -> Path:
    """创建表并写入默认配置。返回 db 路径。"""
    conn = get_conn()
    sql = _SCHEMA.read_text(encoding="utf-8")
    with _lock:
        conn.executescript(sql)
        # 旧库升级：K 线历史是否已耗尽（避免重复打空网）
        try:
            _ensure_column(
                conn, "kline_meta", "history_exhausted", "INTEGER NOT NULL DEFAULT 0"
            )
        except sqlite3.Error:
            pass
        # 财经日历：重要性（旧库增量加列后再建索引）
        try:
            _ensure_column(conn, "finance_calendar_event", "importance", "INTEGER")
            _ensure_column(conn, "finance_calendar_event", "importance_reason", "TEXT")
            _ensure_column(conn, "finance_calendar_event", "importance_rated_at", "REAL")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_cal_event_importance "
                "ON finance_calendar_event (importance)"
            )
        except sqlite3.Error:
            pass
        # AI 模型档案：归属平台（一个平台挂多个模型，共用 base_url + key）
        try:
            _ensure_column(conn, "ai_provider_profile", "platform_id", "TEXT")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_ai_profile_platform "
                "ON ai_provider_profile (platform_id)"
            )
            # 旧库的 base_url 曾是 NOT NULL；平台化后允许留空（从平台继承）
        except sqlite3.Error:
            pass
        # 腾讯/东财阶段涨幅 + 腾讯扩展字段
        try:
            for col, decl in (
                ("change_percent_5d", "REAL"),
                ("change_percent_10d", "REAL"),
                ("change_percent_20d", "REAL"),
                ("change_percent_60d", "REAL"),
                ("change_percent_ytd", "REAL"),
                ("outer_volume", "REAL"),
                ("inner_volume", "REAL"),
                ("limit_up", "REAL"),
                ("limit_down", "REAL"),
                ("order_diff", "REAL"),
                ("avg_price", "REAL"),
                ("pe_dynamic", "REAL"),
                ("pe_static", "REAL"),
                ("rise_speed", "REAL"),
                ("high_52w", "REAL"),
                ("low_52w", "REAL"),
                ("float_shares", "REAL"),
                ("total_shares", "REAL"),
                ("quote_time", "TEXT"),
                ("stock_type", "TEXT"),
                ("currency", "TEXT"),
                ("suspended", "INTEGER"),
            ):
                _ensure_column(conn, "quote_snapshot", col, decl)
        except sqlite3.Error:
            pass
        cur = conn.execute("SELECT value FROM cache_config WHERE key = ?", ("mode",))
        if cur.fetchone() is None:
            import time

            now = time.time()
            conn.execute(
                "INSERT INTO cache_config(key, value, updated_at) VALUES (?, ?, ?)",
                ("mode", os.environ.get("QUOTE_CACHE_MODE", "balanced").strip() or "balanced", now),
            )
            conn.execute(
                "INSERT INTO cache_config(key, value, updated_at) VALUES (?, ?, ?)",
                ("prefetch", "symbols+last_market", now),
            )
        conn.commit()
    return db_path()


def close_db() -> None:
    global _conn
    with _lock:
        if _conn is not None:
            _conn.close()
            _conn = None
