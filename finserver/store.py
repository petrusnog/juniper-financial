"""SQLite storage. Each record keeps the JSON shape of the backup format (schema 1)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

TX, BUDGET, RECURRING, CATEGORY, PLAN = "tx", "budget", "recurring", "category", "plan"


class Unit:
    """Reads and writes inside one transaction."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def get(self, kind: str, key: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT data FROM docs WHERE kind = ? AND id = ?", (kind, key)
        ).fetchone()
        return json.loads(row[0]) if row else None

    def all(self, kind: str) -> list[dict[str, Any]]:
        rows = self._conn.execute("SELECT data FROM docs WHERE kind = ? ORDER BY rowid", (kind,))
        return [json.loads(r[0]) for r in rows]

    def put(self, kind: str, key: str, data: dict[str, Any]) -> None:
        self._conn.execute(
            "INSERT INTO docs (kind, id, data) VALUES (?, ?, ?) "
            "ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data",
            (kind, key, json.dumps(data, ensure_ascii=False)),
        )

    def delete(self, kind: str, key: str) -> bool:
        cursor = self._conn.execute("DELETE FROM docs WHERE kind = ? AND id = ?", (kind, key))
        return cursor.rowcount > 0


class Store:
    def __init__(self, path: Path) -> None:
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(path)
        try:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute(
                "CREATE TABLE IF NOT EXISTS docs "
                "(kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id))"
            )
            conn.commit()
        finally:
            conn.close()

    @contextmanager
    def unit(self, *, write: bool = False) -> Iterator[Unit]:
        conn = sqlite3.connect(self.path, isolation_level=None, timeout=10)
        try:
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield Unit(conn)
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")
        finally:
            conn.close()
