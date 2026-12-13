#!/usr/bin/env python3
"""
SQLite WAL Persistence Backend (ADR-008)
========================================
Zero-dependency built-in sqlite3 store using Write-Ahead Logging (WAL)
for crash-proof multi-process ACID transactions.
"""

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

_SQLITE_LOCK = threading.RLock()


def _connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=5.0, isolation_level=None)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS kv_stores (
            store_name TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at REAL NOT NULL
        );
        """
    )
    return conn


def get_journal_mode(db_path: Path) -> str:
    with _SQLITE_LOCK:
        conn = _connect(db_path)
        try:
            row = conn.execute("PRAGMA journal_mode;").fetchone()
            return str(row[0]).lower() if row else ""
        finally:
            conn.close()


def sqlite_save_store(db_path: Path, store_name: str, data: Dict[str, Any]) -> None:
    payload = json.dumps(data)
    now = time.time()
    with _SQLITE_LOCK:
        conn = _connect(db_path)
        try:
            conn.execute("BEGIN IMMEDIATE;")
            conn.execute(
                """
                INSERT INTO kv_stores (store_name, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(store_name) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at;
                """,
                (store_name, payload, now),
            )
            conn.execute("COMMIT;")
        except Exception:
            try:
                conn.execute("ROLLBACK;")
            except Exception:
                pass
            raise
        finally:
            conn.close()


def sqlite_load_store(db_path: Path, store_name: str) -> Optional[Dict[str, Any]]:
    if not db_path.exists():
        return None
    with _SQLITE_LOCK:
        conn = _connect(db_path)
        try:
            row = conn.execute(
                "SELECT payload_json FROM kv_stores WHERE store_name = ?;",
                (store_name,),
            ).fetchone()
            if not row:
                return None
            parsed = json.loads(row[0])
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            return None
        finally:
            conn.close()
