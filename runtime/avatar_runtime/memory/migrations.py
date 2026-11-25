"""Ordered SQLite schema migrations driven by ``PRAGMA user_version`` (Req 29.19, 29.20)."""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass

_MIGRATION_1: tuple[str, ...] = (
    """CREATE TABLE mastery_nodes (
  concept_id      TEXT PRIMARY KEY CHECK (length(concept_id) BETWEEN 1 AND 128),
  stability       REAL NOT NULL CHECK (stability > 0),
  difficulty      REAL NOT NULL CHECK (difficulty BETWEEN 1 AND 10),
  last_review_ms  INTEGER NOT NULL CHECK (last_review_ms >= 0),
  next_review_ms  INTEGER NOT NULL CHECK (next_review_ms > last_review_ms),
  repetitions     INTEGER NOT NULL CHECK (repetitions >= 1),
  lapses          INTEGER NOT NULL CHECK (lapses >= 0),
  error_patterns  TEXT NOT NULL DEFAULT '{}'
)""",
    "CREATE INDEX idx_mastery_due ON mastery_nodes (next_review_ms, concept_id)",
    """CREATE TABLE review_history (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  concept_id      TEXT NOT NULL REFERENCES mastery_nodes(concept_id) ON DELETE CASCADE,
  reviewed_at_ms  INTEGER NOT NULL,
  rating          TEXT NOT NULL CHECK (rating IN ('again','hard','good','easy')),
  stability       REAL NOT NULL,
  difficulty      REAL NOT NULL,
  scheduled_interval_ms INTEGER NOT NULL,
  error_patterns  TEXT NOT NULL DEFAULT '[]'
)""",
    "CREATE INDEX idx_history_concept ON review_history (concept_id, id)",
    """CREATE TABLE episodic_memories (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      TEXT NOT NULL,
  takeaway        TEXT NOT NULL CHECK (length(takeaway) BETWEEN 1 AND 280),
  embedding       BLOB NOT NULL,
  created_at_ms   INTEGER NOT NULL
)""",
    "CREATE INDEX idx_episodic_session ON episodic_memories (session_id)",
)

# (target_version, statements). Versions must be consecutive starting at 1.
MIGRATIONS: list[tuple[int, tuple[str, ...]]] = [(1, _MIGRATION_1)]
SUPPORTED_VERSION = MIGRATIONS[-1][0]


@dataclass(frozen=True)
class MigrationResult:
    ok: bool
    schema_version: int  # version found at open when not ok, final version when ok
    supported: int
    error: str | None = None


def get_version(conn: sqlite3.Connection) -> int:
    return int(conn.execute("PRAGMA user_version").fetchone()[0])


def migrate(
    conn: sqlite3.Connection,
    migrations: list[tuple[int, tuple[str, ...]]] | None = None,
) -> MigrationResult:
    """Apply pending migrations in version order inside one transaction.

    ``conn`` must be in autocommit mode (``isolation_level=None``). A single transaction
    guarantees Req 29.20: on a failed migration, or a database newer than supported, the
    database stays at the schema version found at open.
    """
    migs = sorted(MIGRATIONS if migrations is None else migrations, key=lambda m: m[0])
    supported = migs[-1][0] if migs else 0
    found = get_version(conn)
    if found > supported:
        return MigrationResult(False, found, supported, "NEWER_SCHEMA")
    pending = [m for m in migs if m[0] > found]
    if not pending:
        return MigrationResult(True, found, supported)
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            for version, statements in pending:
                for stmt in statements:
                    conn.execute(stmt)
                conn.execute(f"PRAGMA user_version = {int(version)}")
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    except sqlite3.Error as exc:
        return MigrationResult(False, get_version(conn), supported, str(exc))
    return MigrationResult(True, get_version(conn), supported)
