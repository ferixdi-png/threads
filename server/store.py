from __future__ import annotations

import json
import os
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DATA_DIR = Path(os.getenv("FERIXDI_DATA_DIR", "/data"))
DB_PATH = Path(os.getenv("FERIXDI_DB_PATH", str(DATA_DIR / "threads_queue.db")))


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout=30000")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA foreign_keys=ON")
    return db


def init_db() -> None:
    with connect() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS posts (
                post_key TEXT PRIMARY KEY,
                author TEXT,
                post_text TEXT,
                url TEXT,
                likes INTEGER,
                category TEXT,
                draft TEXT,
                status TEXT,
                created_at TEXT,
                image_path TEXT
            )
        """)
        columns = {row[1] for row in db.execute("PRAGMA table_info(posts)")}
        if "image_path" not in columns:
            db.execute("ALTER TABLE posts ADD COLUMN image_path TEXT")
        db.execute("""
            CREATE TABLE IF NOT EXISTS app_daily_stats (
                day TEXT PRIMARY KEY,
                generated INTEGER DEFAULT 0,
                saved INTEGER DEFAULT 0,
                skipped INTEGER DEFAULT 0,
                errors INTEGER DEFAULT 0,
                sent INTEGER DEFAULT 0
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS pending_actions (
                action_id TEXT PRIMARY KEY,
                account_id INTEGER NOT NULL,
                post_key TEXT NOT NULL,
                post_url TEXT NOT NULL,
                author TEXT,
                post_text TEXT,
                likes INTEGER,
                category TEXT,
                comment TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                scheduled_at REAL NOT NULL,
                created_at TEXT NOT NULL,
                publish_attempted INTEGER NOT NULL DEFAULT 0,
                error TEXT
            )
        """)
        db.execute("CREATE INDEX IF NOT EXISTS idx_pending_due ON pending_actions(account_id, status, scheduled_at)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_pending_post ON pending_actions(post_key, status)")
        db.execute("""
            CREATE TABLE IF NOT EXISTS runtime_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        """)


def already_seen(post_key: str) -> bool:
    with connect() as db:
        return db.execute("SELECT 1 FROM posts WHERE post_key=?", (post_key,)).fetchone() is not None


def save_post(post: dict[str, Any], category: str, draft: str, status: str) -> bool:
    with connect() as db:
        cur = db.execute("""
            INSERT OR IGNORE INTO posts
            (post_key, author, post_text, url, likes, category, draft, status, created_at, image_path)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        """, (
            post["key"], post.get("author"), post.get("text"), post.get("url"),
            post.get("likes"), category, draft, status,
            datetime.now().astimezone().isoformat(timespec="seconds"),
        ))
        return cur.rowcount > 0


def create_action(action_id: str, post: dict[str, Any], result: dict[str, Any], scheduled_at: float) -> None:
    with connect() as db:
        db.execute("""
            INSERT INTO pending_actions
            (action_id, account_id, post_key, post_url, author, post_text, likes,
             category, comment, status, scheduled_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        """, (
            action_id, int(post["account_id"]), post["key"], post["url"],
            post.get("author", "unknown"), post.get("text", ""), post.get("likes"),
            result.get("label", ""), result.get("comment", ""), scheduled_at, utc_now(),
        ))


def get_action(action_id: str) -> dict[str, Any] | None:
    with connect() as db:
        row = db.execute("SELECT * FROM pending_actions WHERE action_id=?", (action_id,)).fetchone()
        return dict(row) if row else None


def queue_action(action_id: str) -> bool:
    with connect() as db:
        cur = db.execute(
            "UPDATE pending_actions SET status='queued', scheduled_at=0, error=NULL "
            "WHERE action_id=? AND status IN ('pending','failed') AND publish_attempted=0",
            (action_id,),
        )
        return cur.rowcount == 1



def schedule_action(action_id: str, scheduled_at: float) -> bool:
    """Arm auto-publish only after Telegram successfully delivered the approval card.

    A manual Publish/Skip callback may race with this call. Updating only a
    still-pending row guarantees that a queued or skipped action is not reset.
    """
    with connect() as db:
        cur = db.execute(
            "UPDATE pending_actions SET scheduled_at=? "
            "WHERE action_id=? AND status='pending' AND publish_attempted=0",
            (float(scheduled_at), action_id),
        )
        return cur.rowcount == 1


def skip_action(action_id: str) -> bool:
    with connect() as db:
        row = db.execute("SELECT post_key,status FROM pending_actions WHERE action_id=?", (action_id,)).fetchone()
        if not row or row["status"] not in ("pending", "queued", "failed"):
            return False
        db.execute("UPDATE pending_actions SET status='skipped' WHERE action_id=?", (action_id,))
        db.execute("UPDATE posts SET status='skip' WHERE post_key=? AND status='draft'", (row["post_key"],))
        return True


def due_actions(account_id: int, now: float) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute(
            "SELECT * FROM pending_actions WHERE account_id=? AND status IN ('pending','queued') "
            "AND scheduled_at<=? ORDER BY scheduled_at, created_at LIMIT 20",
            (int(account_id), now),
        ).fetchall()
        return [dict(row) for row in rows]


def claim_action(action_id: str) -> dict[str, Any] | None:
    with connect() as db:
        cur = db.execute(
            "UPDATE pending_actions SET status='publishing' "
            "WHERE action_id=? AND status IN ('pending','queued') AND publish_attempted=0",
            (action_id,),
        )
        if cur.rowcount != 1:
            return None
        row = db.execute("SELECT * FROM pending_actions WHERE action_id=?", (action_id,)).fetchone()
        return dict(row) if row else None


def mark_publish_attempted(action_id: str) -> None:
    with connect() as db:
        db.execute(
            "UPDATE pending_actions SET publish_attempted=1,status='attempted' WHERE action_id=? AND status='publishing'",
            (action_id,),
        )


def set_action_status(action_id: str, status: str, error: str | None = None) -> None:
    allowed = {"pending", "queued", "publishing", "attempted", "sent", "skipped", "failed", "uncertain"}
    if status not in allowed:
        raise ValueError(f"Unsupported action status: {status}")
    with connect() as db:
        db.execute("UPDATE pending_actions SET status=?, error=? WHERE action_id=?", (status, error, action_id))


def mark_sent(action: dict[str, Any]) -> bool:
    today = datetime.now().astimezone().strftime("%Y-%m-%d")
    with connect() as db:
        db.execute("INSERT OR IGNORE INTO app_daily_stats(day) VALUES (?)", (today,))
        cur = db.execute(
            "UPDATE posts SET status='sent' WHERE post_key=? AND status!='sent'",
            (action["post_key"],),
        )
        if cur.rowcount:
            db.execute("UPDATE app_daily_stats SET sent=sent+1 WHERE day=?", (today,))
        db.execute("UPDATE pending_actions SET status='sent',error=NULL WHERE action_id=?", (action["action_id"],))
        db.execute(
            "UPDATE pending_actions SET status='sent' WHERE post_key=? AND action_id!=? AND status IN ('pending','queued','failed')",
            (action["post_key"], action["action_id"]),
        )
        return cur.rowcount > 0


def increment_daily(field: str, amount: int = 1) -> None:
    allowed = {"generated", "saved", "skipped", "errors", "sent"}
    if field not in allowed:
        raise ValueError("Invalid statistics field")
    today = datetime.now().astimezone().strftime("%Y-%m-%d")
    with connect() as db:
        db.execute("INSERT OR IGNORE INTO app_daily_stats(day) VALUES (?)", (today,))
        db.execute(f"UPDATE app_daily_stats SET {field}={field}+? WHERE day=?", (int(amount), today))


def get_stats(days: int = 7) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute(
            "SELECT * FROM app_daily_stats ORDER BY day DESC LIMIT ?", (max(1, min(30, int(days))),)
        ).fetchall()
        return [dict(row) for row in rows]


def pending_count(account_id: int | None = None) -> int:
    with connect() as db:
        if account_id is None:
            row = db.execute("SELECT COUNT(*) FROM pending_actions WHERE status IN ('pending','queued','publishing','attempted')").fetchone()
        else:
            row = db.execute("SELECT COUNT(*) FROM pending_actions WHERE account_id=? AND status IN ('pending','queued','publishing','attempted')", (int(account_id),)).fetchone()
        return int(row[0])


def get_runtime_state(key: str, default: str = "") -> str:
    with connect() as db:
        row = db.execute("SELECT value FROM runtime_state WHERE key=?", (key,)).fetchone()
        return str(row[0]) if row else default


def set_runtime_state(key: str, value: str) -> None:
    with connect() as db:
        db.execute(
            "INSERT INTO runtime_state(key,value) VALUES (?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, str(value)),
        )


def recover_inflight_actions() -> dict[str, int]:
    """Recover interrupted jobs conservatively after a process restart."""
    with connect() as db:
        uncertain = db.execute(
            "UPDATE pending_actions SET status='uncertain', "
            "error='Server restarted after the publish click; check Threads manually before retrying' "
            "WHERE status='attempted' OR (status='publishing' AND publish_attempted=1)"
        ).rowcount
        failed = db.execute(
            "UPDATE pending_actions SET status='failed', "
            "error='Server restarted before the publish click; safe to retry' "
            "WHERE status='publishing' AND publish_attempted=0"
        ).rowcount
        deferred = db.execute(
            "UPDATE pending_actions SET status='failed', "
            "error='Server restarted before the Telegram-delivery timer was armed; use the Telegram card to retry' "
            "WHERE status='pending' AND scheduled_at>?",
            (time.time() + 300,),
        ).rowcount
        return {
            "uncertain": int(uncertain),
            "failed": int(failed),
            "deferred": int(deferred),
        }
