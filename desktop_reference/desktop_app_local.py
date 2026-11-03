import tkinter as tk
from tkinter import ttk, messagebox
import threading
import queue
import sqlite3
import hashlib
import re
import time
import random
import webbrowser
import os
import sys
import subprocess
import json
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright
from app import generate_draft
from flow_integration import (
    IMAGE_PIPELINE_LOCK,
    generate_flow_image,
    copy_flow_image_to_clipboard,
    save_flow_image,
)
from telegram_integration import send_draft, start_polling, finish_action, release_action, finish_actions_for_post, update_channel_status, publish_channel_result
from live_monitor import LiveMonitor

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "threads_queue.db"
CDP_URL = "http://127.0.0.1:9222"
INTERVALS = [30, 35, 25, 34]
SETTINGS_PATH = ROOT / "feed_settings.json"
CONTENT_MODE_PATH = ROOT / "content_mode.json"

def load_content_mode():
    try:
        data = json.loads(CONTENT_MODE_PATH.read_text(encoding="utf-8"))
        mode = data.get("mode") if isinstance(data, dict) else None
        return mode if mode in ("text", "image") else "text"
    except (OSError, ValueError, TypeError):
        return "text"

def save_content_mode(mode):
    if mode not in ("text", "image"):
        raise ValueError("Unknown content mode")
    CONTENT_MODE_PATH.write_text(
        json.dumps({"mode": mode}, ensure_ascii=True, indent=2) + "\\n",
        encoding="utf-8"
    )
PROMPT_PATH = ROOT / "kie_prompt.txt"
ENV_PATH = ROOT / ".env"
BROWSER_PROFILE = ROOT / "threads_browser_profile"
DEFAULT_FEED_SETTINGS = {
    "skip_replies_inside_threads": True,
    "skip_posts_with_media": True,
    "minimum_text_length": 35,
    "seo_keywords": [],
    "stop_words": [],
}

ACCOUNTS_DIR = ROOT / "threads_accounts"
ACCOUNTS_FILE = ROOT / "threads_accounts.json"
MAX_ACCOUNTS = 5

def _account_defaults():
    return {"accounts": [{"id": i, "name": f"Аккаунт {i}", "port": 9230 + i} for i in range(1, MAX_ACCOUNTS + 1)], "active_id": 1}

def load_accounts_config():
    ACCOUNTS_DIR.mkdir(parents=True, exist_ok=True)
    if not ACCOUNTS_FILE.exists():
        data = _account_defaults()
        ACCOUNTS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        data = json.loads(ACCOUNTS_FILE.read_text(encoding="utf-8-sig"))
        defaults = _account_defaults()
        items = data.get("accounts", []) if isinstance(data, dict) else []
        by_id = {int(x.get("id", 0)): x for x in items if isinstance(x, dict) and str(x.get("id", "")).isdigit()}
        accounts = []
        for d in defaults["accounts"]:
            x = by_id.get(d["id"], d)
            accounts.append({"id": d["id"], "name": str(x.get("name") or d["name"])[:40], "port": d["port"]})
        active = int(data.get("active_id", 1)) if isinstance(data, dict) else 1
        if active not in range(1, MAX_ACCOUNTS + 1): active = 1
        return {"accounts": accounts, "active_id": active}
    except Exception:
        return _account_defaults()

def save_accounts_config(data):
    ACCOUNTS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

def account_folder(account_id):
    folder = ACCOUNTS_DIR / f"account_{int(account_id)}"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def account_browser_profile(account_id):
    if int(account_id) == 1:
        return Path(os.environ["LOCALAPPDATA"]) / "Ferixdi-Threads" / "threads_accounts" / "account_1" / "browser_profile"
    return account_folder(account_id) / "browser_profile"


def account_settings_path(account_id):
    return account_folder(account_id) / "feed_settings.json"

def account_prompt_path(account_id):
    return account_folder(account_id) / "kie_prompt.txt"


def ensure_account_prompt(account_id):
    """Create an account prompt from the existing primary prompt, preserving later edits."""
    path = account_prompt_path(account_id)
    if path.exists():
        return path
    source_candidates = [account_prompt_path(1), PROMPT_PATH]
    source = None
    for candidate in source_candidates:
        if not candidate.exists() or candidate.resolve() == path.resolve():
            continue
        try:
            candidate_text = candidate.read_text(encoding="utf-8-sig")
        except OSError:
            continue
        # Ignore the placeholder left by an earlier build; the built-in app prompt is the baseline.
        if candidate_text.strip() and "Добавь сюда индивидуальные инструкции" not in candidate_text:
            source = candidate
            break
    path.parent.mkdir(parents=True, exist_ok=True)
    if source:
        path.write_text(source.read_text(encoding="utf-8-sig"), encoding="utf-8")
    else:
        # Empty per-account additions mean all profiles use the exact same built-in base prompt.
        path.write_text("", encoding="utf-8")
    return path

def find_browser_executable():
    candidates = []
    if sys.platform.startswith("win"):
        for base in (os.environ.get("PROGRAMFILES", "C:\\Program Files"), os.environ.get("PROGRAMFILES(X86)", "C:\\Program Files (x86)"), os.environ.get("LOCALAPPDATA", "")):
            if not base: continue
            candidates += [Path(base)/"Yandex"/"YandexBrowser"/"Application"/"browser.exe", Path(base)/"Google"/"Chrome"/"Application"/"chrome.exe", Path(base)/"Microsoft"/"Edge"/"Application"/"msedge.exe"]
    elif sys.platform == "darwin":
        candidates += [Path("/Applications/Yandex.app/Contents/MacOS/Yandex"), Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")]
    else:
        import shutil
        for name in ("yandex-browser", "google-chrome", "chromium", "microsoft-edge"):
            found = shutil.which(name)
            if found: candidates.append(Path(found))
    for c in candidates:
        if c.exists(): return str(c)
    import shutil
    for name in ("yandex-browser", "chrome", "google-chrome", "chromium", "msedge"):
        found = shutil.which(name)
        if found: return found
    return None

# Restore the selected account on startup. Each account has its own CDP port and settings file.
_initial_accounts = load_accounts_config()
CDP_URL = f"http://127.0.0.1:{38748 if _initial_accounts['active_id'] == 1 else 9230 + _initial_accounts['active_id']}"
SETTINGS_PATH = account_settings_path(_initial_accounts["active_id"])

def _normalize_terms(value, limit=None):
    """Normalize settings into unique, trimmed phrases."""
    if isinstance(value, str):
        values = value.splitlines()
    elif isinstance(value, (list, tuple, set)):
        values = value
    else:
        values = []
    result = []
    seen = set()
    for item in values:
        term = " ".join(str(item).split()).strip()
        folded = term.casefold()
        if term and folded not in seen:
            result.append(term)
            seen.add(folded)
        if limit is not None and len(result) >= limit:
            break
    return result


def ensure_feed_settings():
    """Create a valid settings file if missing; preserve user-edited values."""
    # Keep a legacy global settings file as the initial settings for account 1.
    account_path = account_settings_path(load_accounts_config()["active_id"])
    global SETTINGS_PATH
    SETTINGS_PATH = account_path
    if not SETTINGS_PATH.exists() and (ROOT / "feed_settings.json").exists():
        SETTINGS_PATH.write_text((ROOT / "feed_settings.json").read_text(encoding="utf-8-sig"), encoding="utf-8")
    if not SETTINGS_PATH.exists():
        SETTINGS_PATH.write_text(json.dumps(DEFAULT_FEED_SETTINGS, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return
    try:
        data = json.loads(SETTINGS_PATH.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError("Настройки должны быть JSON-объектом")
        merged = dict(DEFAULT_FEED_SETTINGS)
        merged.update({k: data[k] for k in DEFAULT_FEED_SETTINGS if k in data})
        SETTINGS_PATH.write_text(json.dumps(merged, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except Exception as exc:
        raise RuntimeError(f"Не удалось прочитать feed_settings.json: {exc}")

def load_feed_settings(account_id=None):
    if account_id is None:
        ensure_feed_settings()
        settings_path = SETTINGS_PATH
    else:
        settings_path = account_settings_path(account_id)
        if not settings_path.exists():
            settings_path.write_text(json.dumps(DEFAULT_FEED_SETTINGS, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    data = json.loads(settings_path.read_text(encoding="utf-8-sig"))
    # Clamp and normalize values so malformed settings cannot break scanning.
    return {
        "skip_replies_inside_threads": bool(data.get("skip_replies_inside_threads", True)),
        "skip_posts_with_media": bool(data.get("skip_posts_with_media", True)),
        "minimum_text_length": max(0, min(10000, int(data.get("minimum_text_length", 35)))),
        "seo_keywords": _normalize_terms(data.get("seo_keywords", []), limit=100),
        "stop_words": _normalize_terms(data.get("stop_words", [])),
    }

events = queue.Queue()
BROWSER_ACTION_LOCK = threading.Lock()
LIVE_MONITOR = None
stop_event = threading.Event()
pause_event = threading.Event()
worker = None
started_at = None

stats = {
    "found": 0,
    "checked": 0,
    "eligible": 0,
    "generated": 0,
    "saved": 0,
    "skipped": 0,
    "errors": 0,
    "sent": 0,
}

current_post = None
current_comment = ""
current_url = ""
current_author = ""
current_category = ""

def emit(kind, **data):
    account_id = getattr(threading.current_thread(), "account_id", None)
    if account_id is not None:
        data.setdefault("account_id", account_id)
    if kind == "status":
        try:
            update_channel_status(data.get("account_id"), data.get("text", ""))
        except Exception as exc:
            print("Telegram channel status queue error:", type(exc).__name__)
    try:
        monitor = LIVE_MONITOR
        if monitor is not None:
            monitor.handle_event(kind, data)
    except Exception as monitor_error:
        print("FERIXDI LIVE event error:", type(monitor_error).__name__)
    events.put((kind, data))


def init_db():
    with sqlite3.connect(DB_PATH) as db:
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
                created_at TEXT
            )
        """)
        columns = {
            row[1] for row in db.execute("PRAGMA table_info(posts)")
        }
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

def already_seen(key):
    with sqlite3.connect(DB_PATH) as db:
        return db.execute(
            "SELECT 1 FROM posts WHERE post_key=?", (key,)
        ).fetchone() is not None

def save_post(post, category, draft, status, image_path=None):
    with sqlite3.connect(DB_PATH) as db:
        db.execute("""
            INSERT OR IGNORE INTO posts
            (post_key, author, post_text, url, likes,
             category, draft, status, created_at, image_path)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            post["key"], post["author"], post["text"], post["url"],
            post["likes"], category, draft, status,
            datetime.now().isoformat(timespec="seconds"),
            image_path,
        ))

def parse_count(value):
    if not value:
        return None
    value = value.strip().lower().replace("\xa0", "").replace(" ", "")
    match = re.search(r"(\d+(?:[.,]\d+)?)\s*([кkmм]?)", value)
    if not match:
        return None
    number = float(match.group(1).replace(",", "."))
    suffix = match.group(2)
    if suffix in ("к", "k"):
        number *= 1000
    elif suffix in ("м", "m"):
        number *= 1000000
    return int(number)

def extract_likes(element):
    # Лайки не анализируются и не используются при отборе публикаций.
    return None


def is_playwright_connection_error(exc):
    """Detect a broken Playwright/CDP connection that requires a new session."""
    message = str(exc).casefold()
    markers = (
        "connection closed while reading from the driver",
        "connection closed",
        "econnrefused",
        "econnreset",
        "connection reset",
        "connection refused",
        "target page, context or browser has been closed",
        "target closed",
        "browser has been closed",
        "browser disconnected",
        "websocket is not open",
        "websocket connection is closed",
        "websocket closed",
        "driver has been closed",
        "transport error",
        "broken pipe",
        "pipe closed",
        "socket hang up",
    )
    return any(marker in message for marker in markers)



TOPIC_KEYWORDS = (
    "threads", "instagram", "\u0438\u043d\u0441\u0442\u0430\u0433\u0440\u0430\u043c",
    "smm", "\u0441\u043c\u043c", "seo", "reels", "\u0440\u0438\u043b\u0441",
    "tiktok", "\u0442\u0438\u043a\u0442\u043e\u043a",
    "\u043e\u0445\u0432\u0430\u0442", "\u0442\u0440\u0430\u0444\u0438\u043a",
    "\u043c\u0430\u0440\u043a\u0435\u0442\u0438\u043d\u0433", "\u043c\u0430\u0440\u043a\u0435\u0442\u043e\u043b\u043e\u0433",
    "\u0440\u0435\u043a\u043b\u0430\u043c", "\u0442\u0430\u0440\u0433\u0435\u0442",
    "\u043f\u0440\u043e\u0434\u0432\u0438\u0436", "\u0430\u043b\u0433\u043e\u0440\u0438\u0442\u043c",
    "\u043b\u0438\u0434\u043e\u0433\u0435\u043d", "\u043a\u043e\u043d\u0432\u0435\u0440\u0441",
    "\u0432\u043e\u0440\u043e\u043d\u043a\u0430 \u043f\u0440\u043e\u0434\u0430\u0436",
    "\u0431\u043b\u043e\u0433\u0435\u0440", "\u0431\u043b\u043e\u0433\u0438\u043d\u0433",
    "\u043c\u043e\u043d\u0435\u0442\u0438\u0437\u0430\u0446", "\u043b\u0438\u0447\u043d\u044b\u0439 \u0431\u0440\u0435\u043d\u0434",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442-\u043c\u0435\u043d\u0435\u0434\u0436",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442 \u043c\u0435\u043d\u0435\u0434\u0436",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442\u043c\u0435\u0439\u043a",
    "\u0442\u0430\u0440\u0433\u0435\u0442\u043e\u043b\u043e\u0433",
    "\u043a\u043e\u043f\u0438\u0440\u0430\u0439\u0442\u0435\u0440",
    "\u0440\u0438\u043b\u0441\u043c\u0435\u0439\u043a\u0435\u0440",
    "ugc", "freelance",
    "creator",
    "content creator",
    "\u0438\u043d\u0444\u043b\u044e\u0435\u043d\u0441\u0435\u0440",
    "\u043a\u0440\u0435\u0430\u0442\u043e\u0440",
    "\u0432\u0438\u0434\u0435\u043e\u043c\u043e\u043d\u0442\u0430\u0436",
    "\u043c\u043e\u043d\u0442\u0430\u0436 \u0432\u0438\u0434\u0435\u043e",
    "\u0441\u0442\u043e\u0440\u0438\u0441",
    "\u0441\u0442\u043e\u0440\u0438\u0442\u0435\u043b\u043b\u0438\u043d\u0433",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442-\u043f\u043b\u0430\u043d",
    "\u043a\u043e\u043f\u0438\u0440\u0430\u0439\u0442\u0438\u043d\u0433",
    "\u043b\u0438\u0447\u043d\u044b\u0439 \u0431\u043b\u043e\u0433",
    "\u044d\u043a\u0441\u043f\u0435\u0440\u0442\u043d\u044b\u0439 \u0431\u043b\u043e\u0433",
    "\u0443\u043f\u0430\u043a\u043e\u0432\u043a\u0430 \u043f\u0440\u043e\u0444\u0438\u043b\u044f",
    "\u0432\u0435\u0434\u0435\u043d\u0438\u0435 \u0431\u043b\u043e\u0433\u0430",
    "\u043f\u043e\u0438\u0441\u043a \u043a\u043b\u0438\u0435\u043d\u0442\u043e\u0432",
    "\u043f\u043e\u0438\u0441\u043a \u0437\u0430\u043a\u0430\u0437\u043e\u0432",
)

def is_relevant_topic(text_value, custom_terms=()):
    text = " ".join(
        str(text_value).casefold().replace("\u0451", "\u0435").split()
    )

    def has_any(terms):
        for term in terms:
            term = str(term).casefold().replace("\u0451", "\u0435").strip()
            if not term:
                continue
            if term.isascii():
                if re.search(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", text):
                    return True
            elif term in text:
                return True
        return False

    # Exclude unrelated personal-device and storage support.
    if has_any((
        "icloud", "apple id", "\u0430\u0439\u043a\u043b\u0430\u0443\u0434",
        "\u043f\u0430\u043c\u044f\u0442\u044c \u0442\u0435\u043b\u0435\u0444\u043e\u043d\u0430",
        "\u043f\u0430\u043c\u044f\u0442\u044c iphone",
        "\u043f\u0430\u043c\u044f\u0442\u044c \u0430\u0439\u0444\u043e\u043d\u0430",
        "\u0445\u0440\u0430\u043d\u0438\u043b\u0438\u0449\u0435 icloud",
    )):
        return False

    if has_any(TOPIC_KEYWORDS):
        return True


    # Related business and service promotion discussions.
    if has_any((
        "\u0443\u0441\u043b\u0443\u0433", "\u0431\u0438\u0437\u043d\u0435\u0441",
        "\u043a\u043e\u043c\u043f\u0430\u043d", "\u043c\u0430\u0433\u0430\u0437\u0438\u043d",
        "\u043f\u0440\u043e\u0435\u043a\u0442"
    )) and has_any((
        "\u043f\u0440\u043e\u0434\u0432\u0438\u0433", "\u043f\u0440\u043e\u0434\u0432\u0438\u0436",
        "\u0440\u0435\u043a\u043b\u0430\u043c", "\u043c\u0430\u0440\u043a\u0435\u0442",
        "\u043f\u0440\u0438\u0432\u043b\u0435\u0447", "\u043a\u043b\u0438\u0435\u043d\u0442",
        "\u043f\u0440\u043e\u0434\u0430\u0436", "\u0437\u0430\u043a\u0430\u0437"
    )):
        return True

    # Adjacent creator and professional discussions.
    creator_signals = (
        "\u0431\u043b\u043e\u0433", "\u043a\u043e\u043d\u0442\u0435\u043d\u0442",
        "\u0430\u0443\u0434\u0438\u0442\u043e\u0440", "\u043f\u043e\u0434\u043f\u0438\u0441\u0447\u0438\u043a",
        "\u044d\u043a\u0441\u043f\u0435\u0440\u0442", "\u043a\u0440\u0435\u0430\u0442\u043e\u0440",
        "\u043f\u043e\u0440\u0442\u0444\u043e\u043b\u0438\u043e", "\u0434\u0438\u0437\u0430\u0439\u043d",
        "\u0444\u0440\u0438\u043b\u0430\u043d\u0441", "\u0432\u0438\u0434\u0435\u043e",
        "\u0441\u0442\u043e\u0440\u0438\u0441", "\u0441\u043e\u0446\u0441\u0435\u0442",
        "\u043b\u0438\u0447\u043d\u044b\u0439 \u0431\u0440\u0435\u043d\u0434", "ugc", "creator"
    )
    professional_signals = (
        "\u0440\u0430\u0437\u0432\u0438\u0432", "\u0440\u0430\u0431\u043e\u0442",
        "\u0443\u0441\u043b\u0443\u0433", "\u043a\u043b\u0438\u0435\u043d\u0442",
        "\u0437\u0430\u043a\u0430\u0437", "\u043f\u0440\u043e\u0434\u0430\u0436",
        "\u0431\u0438\u0437\u043d\u0435\u0441", "\u043f\u0440\u043e\u0435\u043a\u0442",
        "\u043f\u0440\u043e\u0434\u0432\u0438\u0436", "\u0440\u0435\u043a\u043b\u0430\u043c",
        "\u0437\u0430\u0440\u0430\u0431\u043e\u0442", "\u0434\u043e\u0445\u043e\u0434",
        "\u043f\u043e\u0438\u0441\u043a", "\u043f\u0440\u043e\u0434\u0443\u043a\u0442",
        "\u043c\u043e\u043d\u0435\u0442\u0438\u0437", "\u043f\u0440\u0435\u0434\u043f\u0440\u0438\u043d\u0438\u043c"
    )
    if has_any(creator_signals) and has_any(professional_signals):
        return True

    business = (
        "\u0431\u0438\u0437\u043d\u0435\u0441", "\u0431\u0440\u0435\u043d\u0434",
        "\u043c\u0430\u0433\u0430\u0437\u0438\u043d", "\u043a\u043e\u043c\u043f\u0430\u043d",
        "\u0443\u0441\u043b\u0443\u0433", "\u043f\u0440\u043e\u0435\u043a\u0442",
        "\u043a\u043b\u0438\u0435\u043d\u0442", "\u0437\u0430\u043a\u0430\u0437\u0447\u0438\u043a",
        "\u043f\u0440\u043e\u0434\u0430\u0436", "\u0440\u0435\u043a\u043b\u0430\u043c",
        "\u043c\u0430\u0440\u043a\u0435\u0442\u0438\u043d\u0433", "\u043f\u0440\u043e\u0434\u0432\u0438\u0436",
        "\u0442\u043e\u0432\u0430\u0440", "\u043a\u0430\u0442\u0430\u043b\u043e\u0433",
        "\u043c\u0430\u0440\u043a\u0435\u0442\u043f\u043b\u0435\u0439\u0441",
    )
    social = (
        "instagram", "threads", "smm", "reels",
        "\u0438\u043d\u0441\u0442\u0430\u0433\u0440\u0430\u043c", "\u0431\u043b\u043e\u0433",
        "\u0431\u043b\u043e\u0433\u0435\u0440", "\u0441\u043e\u0446\u0441\u0435\u0442",
        "\u043f\u043e\u0434\u043f\u0438\u0441\u0447\u0438\u043a", "\u0430\u0443\u0434\u0438\u0442\u043e\u0440\u0438\u044f",
        "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0432\u0438\u0434\u0435\u043e",
    )

    # Find-client and sales discussions.
    if has_any((
        "\u043a\u043b\u0438\u0435\u043d\u0442", "\u043b\u0438\u0434",
        "\u0437\u0430\u044f\u0432\u043a", "\u0437\u0430\u043a\u0430\u0437\u0447\u0438\u043a",
    )) and has_any((
        "\u0438\u0449\u0443", "\u0433\u0434\u0435 \u0438\u0441\u043a\u0430\u0442\u044c",
        "\u043f\u0440\u0438\u0432\u043b\u0435\u0447", "\u043d\u0430\u0439\u0442\u0438",
        "\u043f\u043e\u043b\u0443\u0447\u0430\u0442\u044c", "\u043f\u043e\u0438\u0441\u043a",
        "\u043f\u0440\u043e\u0434\u0430\u0432", "\u043f\u0440\u043e\u0434\u0430\u0436",
        "\u0443\u0441\u043b\u0443\u0433", "\u0431\u0438\u0437\u043d\u0435\u0441",
    )):
        return True

    # Generic content / design / catalogs require professional context.
    if has_any((
        "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0432\u0438\u0437\u0443\u0430\u043b",
        "\u0434\u0438\u0437\u0430\u0439\u043d", "\u0432\u0438\u0434\u0435\u043e",
        "\u043a\u0430\u0442\u0430\u043b\u043e\u0433", "\u043a\u0430\u0440\u0442\u043e\u0447\u043a\u0438 \u0442\u043e\u0432\u0430\u0440\u043e\u0432",
    )) and has_any(business + social):
        return True

    # Blog income and monetization.
    if has_any((
        "\u0437\u0430\u0440\u0430\u0431\u0430\u0442", "\u0434\u043e\u0445\u043e\u0434",
        "\u043c\u043e\u043d\u0435\u0442\u0438\u0437", "\u043f\u0435\u0440\u0432\u044b\u0435 \u0434\u0435\u043d\u044c\u0433\u0438",
    )) and has_any(social):
        return True

    # Relevant digital-role vacancies and recommendations.
    if has_any((
        "\u0438\u0449\u0443", "\u0438\u0449\u0435\u043c", "\u043d\u0443\u0436\u0435\u043d",
        "\u043d\u0443\u0436\u043d\u0430", "\u0432\u0430\u043a\u0430\u043d\u0441\u0438\u044f",
        "\u0440\u0435\u043a\u043e\u043c\u0435\u043d\u0434\u0430\u0446\u0438\u0438", "\u0442\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044f",
    )) and has_any((
        "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0441\u043c\u043c", "smm",
        "\u0434\u0438\u0437\u0430\u0439\u043d\u0435\u0440", "\u043c\u043e\u043d\u0442\u0430\u0436",
        "\u0432\u0438\u0434\u0435\u043e\u0433\u0440\u0430\u0444", "\u0440\u0435\u0434\u0430\u043a\u0442\u043e\u0440",
        "\u043a\u043e\u043f\u0438\u0440\u0430\u0439\u0442\u0435\u0440", "\u043c\u0430\u0440\u043a\u0435\u0442\u043e\u043b\u043e\u0433",
    )):
        return True

    if has_any(custom_terms) and has_any(business + social):
        return True

    return False

def extract_posts(page, account_id=None):
    settings = load_feed_settings(account_id)  # перечитываем настройки выбранного аккаунта
    results = []
    seen_here = set()
    locator = page.locator('[data-pressable-container="true"]')
    count = min(locator.count(), 120)
    emit("log", message=f"Сканирую ленту: найдено элементов {count}")

    for i in range(count):
        if stop_event.is_set():
            break
        try:
            element = locator.nth(i)

            # Настраиваемый фильтр ответов внутри чужих веток.
            if settings["skip_replies_inside_threads"]:
                is_reply = element.evaluate("""
                    e => !!e.parentElement?.parentElement?.hasAttribute('data-threadline-target')
                """, timeout=3500)
                if is_reply:
                    continue

            if settings["skip_posts_with_media"]:
                has_media = element.evaluate("""
                    e => {
                        const imgs = [...e.querySelectorAll('img')];
                        const postImage = imgs.some(img => {
                            const alt = (img.getAttribute('alt') || '').toLowerCase();
                            const isAvatar = /\\u0444\\u043e\\u0442\\u043e\\s+\\u043f\\u0440\\u043e\\u0444\\u0438\\u043b\\u044f|profile picture|profile photo|profile image/i.test(alt) || alt.includes('avatar');
                            return !isAvatar && img.naturalWidth > 0 && img.naturalHeight > 0;
                        });
                        return postImage || !!e.querySelector('video');
                    }
                """, timeout=3500)
                if has_media:
                    continue

            text = element.evaluate("(e) => e.innerText || ''", timeout=3500).strip()
            if len(text) < settings["minimum_text_length"]:
                continue

            text_folded = text.casefold()
            # Stop words take priority over SEO matches.
            if any(term.casefold() in text_folded for term in settings["stop_words"]):
                continue
            if not is_relevant_topic(text, settings["seo_keywords"]):
                continue

            links = element.locator("a[href]")
            url = ""
            author = ""

            for j in range(min(links.count(), 30)):
                link = links.nth(j)
                href = link.get_attribute("href") or ""
                link_text = ""
                try:
                    link_text = link.inner_text(timeout=500).strip()
                except Exception as exc:
                    if is_playwright_connection_error(exc):
                        raise
                    pass

                if not author and link_text and len(link_text) < 60:
                    if "/@" in href or href.startswith("/@"):
                        author = link_text

                if "/post/" in href:
                    url = href if href.startswith("http") else "https://www.threads.com" + href
                    break

            clean_text = text[:3000]
            key = url.split("?")[0] if url else hashlib.sha256(
                clean_text.encode("utf-8", errors="ignore")
            ).hexdigest()

            if key in seen_here:
                continue
            seen_here.add(key)

            results.append({
                "key": key,
                "author": author or "Автор не определён",
                "text": clean_text,
                "url": url,
                "likes": extract_likes(element),
            })
        except Exception as exc:
            if is_playwright_connection_error(exc):
                raise
            emit("log", message=f"Не удалось прочитать элемент: {str(exc)[:140]}")

    return results

def wait_if_paused():
    while pause_event.is_set() and not stop_event.is_set():
        time.sleep(0.25)


def scan_worker(account_id=None, content_mode=None):
    global started_at

    content_mode = content_mode if content_mode in ("text", "image") else load_content_mode()
    account_id = int(account_id or load_accounts_config()["active_id"])
    threading.current_thread().account_id = account_id
    account_cdp_url = f"http://127.0.0.1:{38748 if account_id == 1 else 9230 + account_id}"

    init_db()
    started_at = time.time()
    reconnect_attempt = 0

    def run_browser_session():
        nonlocal reconnect_attempt

        # Create a fresh Playwright session whenever the browser connection drops.
        with sync_playwright() as p:
            with BROWSER_ACTION_LOCK:
                browser = p.chromium.connect_over_cdp(account_cdp_url, timeout=15000)
                contexts = browser.contexts

                if not contexts:
                    raise RuntimeError("\u0411\u0440\u0430\u0443\u0437\u0435\u0440 \u043f\u043e\u0434\u043a\u043b\u044e\u0447\u0451\u043d, \u043d\u043e \u043a\u043e\u043d\u0442\u0435\u043a\u0441\u0442 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d")

                threads_pages = []
                for context in contexts:
                    for candidate in context.pages:
                        if not candidate.is_closed() and "threads.com" in candidate.url.lower():
                            threads_pages.append(candidate)

                if threads_pages:
                    feed_pages = [
                        candidate for candidate in threads_pages
                        if "/post/" not in candidate.url.lower()
                    ]
                    page = feed_pages[0] if feed_pages else threads_pages[0]
                else:
                    # If the Threads tab was closed, create a new one in the same profile.
                    page = contexts[0].new_page()
                    emit("log", message="\u041e\u0442\u043a\u0440\u044b\u0432\u0430\u044e \u0433\u043b\u0430\u0432\u043d\u0443\u044e \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u0443 Threads.")
                    page.goto(
                        "https://www.threads.com/",
                        wait_until="domcontentloaded",
                        timeout=45000
                    )
                    page.wait_for_timeout(4000)

                if "/post/" in page.url.lower():
                    page.goto(
                        "https://www.threads.com/",
                        wait_until="domcontentloaded",
                        timeout=45000
                    )
                    page.wait_for_timeout(4000)

            reconnect_attempt = 0
            emit("status", text="\u041f\u043e\u0434\u043a\u043b\u044e\u0447\u0435\u043d\u043e \u043a Threads")
            emit("log", message=f"\u041e\u0442\u043a\u0440\u044b\u0442\u0430 \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u0430: {page.url}")
            emit("log", message="\u041f\u043e\u0434\u043a\u043b\u044e\u0447\u0435\u043d\u0438\u0435 \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043d\u043e. \u041f\u0440\u043e\u0434\u043e\u043b\u0436\u0430\u044e \u0441\u043a\u0430\u043d\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u0435 \u043b\u0435\u043d\u0442\u044b.")

            no_progress_cycles = 0
            consecutive_read_errors = 0

            while not stop_event.is_set():
                wait_if_paused()
                if stop_event.is_set():
                    break

                try:
                    with BROWSER_ACTION_LOCK:
                        if page.is_closed():
                            raise RuntimeError("Target page has been closed")

                        if "/post/" in page.url.lower():
                            emit("log", message="\u0412\u043e\u0437\u0432\u0440\u0430\u0449\u0430\u044e\u0441\u044c \u043d\u0430 \u0433\u043b\u0430\u0432\u043d\u0443\u044e \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u0443 Threads.")
                            page.goto(
                                "https://www.threads.com/",
                                wait_until="domcontentloaded",
                                timeout=45000
                            )
                            page.wait_for_timeout(4000)
                            continue

                    emit("status", text="\U0001F50E \u0418\u0449\u0443 \u043f\u043e\u0434\u0445\u043e\u0434\u044f\u0449\u0438\u0435 \u043f\u0443\u0431\u043b\u0438\u043a\u0446\u0438\u0438...")
                    with BROWSER_ACTION_LOCK:
                        posts = extract_posts(page, account_id)
                    consecutive_read_errors = 0
                    progress_this_cycle = False
                    emit("found_batch", count=len(posts))

                    if not posts:
                        emit("log", message="\u041d\u043e\u0432\u044b\u0445 \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u0439 \u0434\u043b\u044f \u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0438 \u043d\u0435 \u043e\u0431\u043d\u0430\u0440\u0443\u0436\u0435\u043d\u043e.")

                    for post in posts:
                        if stop_event.is_set():
                            break

                        wait_if_paused()
                        if stop_event.is_set():
                            break

                        post["account_id"] = account_id
                        post["key"] = f"account{account_id}:" + post["key"]

                        if already_seen(post["key"]):
                            continue

                        progress_this_cycle = True
                        emit("checked", post=post)
                        emit("eligible", post=post)
                        emit("status", text=f"\u0410\u043d\u0430\u043b\u0438\u0437 \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u0438 @{post['author']}")

                        generation_stage = "AI"
                        emit("status", text="\u270D\uFE0F \u0413\u0435\u043d\u0435\u0440\u0438\u0440\u0443\u044e \u043e\u0442\u0432\u0435\u0442 \u0434\u043b\u044f @" + str(post.get("author", "")) + "...")

                        try:
                            result = generate_draft(
                                post["text"],
                                account_id=account_id,
                                content_mode=content_mode
                            )

                            if result["category"] == "skip" or not result["comment"]:
                                save_post(post, "skip", "", "skipped")
                                emit(
                                    "skipped",
                                    message=f"\u041c\u043e\u0434\u0435\u043b\u044c \u0440\u0435\u0448\u0438\u043b\u0430 \u043f\u0440\u043e\u043f\u0443\u0441\u0442\u0438\u0442\u044c: {post['author']}"
                                )
                                continue

                            if content_mode == "image":
                                generation_stage = "Google Flow"
                                emit("status", text="\U0001F3A8 \u0421\u043e\u0437\u0434\u0430\u044e \u0438\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u0435 \u0434\u043b\u044f @" + str(post.get("author", "")) + "...")
                                emit(
                                    "log",
                                    message=f"Google Flow: \u0441\u043e\u0437\u0434\u0430\u044e \u043c\u0435\u043c \u0434\u043b\u044f @{post['author']}."
                                )

                                flow_image_src = generate_flow_image(
                                    p,
                                    result.get("image_prompt", ""),
                                    timeout=90
                                )

                                generation_stage = "Saving Flow image"
                                result["flow_image_src"] = flow_image_src
                                result["image_path"] = save_flow_image(
                                    flow_image_src,
                                    post.get("key") or post.get("url"),
                                )

                                emit(
                                    "log",
                                    message=f"Google Flow: \u0438\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u0435 \u0434\u043b\u044f @{post['author']} \u0441\u043e\u0437\u0434\u0430\u043d\u043e \u0438 \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u043e."
                                )
                            else:
                                result["flow_image_src"] = ""
                                result["image_path"] = ""
                                emit(
                                    "log",
                                    message=f"TEXT-ONLY: reply prepared for @{post['author']}; Google Flow skipped."
                                )

                            generation_stage = "Saving draft"
                            save_post(
                                post,
                                result["category"],
                                result["comment"],
                                "draft",
                                result["image_path"],
                            )

                            publish_channel_result(post, result)
                            emit("draft", post=post, result=result)
                            emit(
                                "log",
                                message=f"\u041e\u0442\u0432\u0435\u0442 \u043f\u043e\u0434\u0433\u043e\u0442\u043e\u0432\u043b\u0435\u043d \u0434\u043b\u044f @{post['author']} \u2014 {result['label']}"
                            )

                        except Exception as exc:
                            if stop_event.is_set():
                                break

                            flow_failure = generation_stage in (
                                "Google Flow",
                                "Saving Flow image"
                            )

                            try:
                                if flow_failure:
                                    # Mark as skipped so already_seen() prevents repeated attempts.
                                    save_post(post, "skip", "", "skipped")
                                else:
                                    save_post(post, "error", "", "error")
                            except Exception as db_exc:
                                emit(
                                    "log",
                                    message=f"History write failed for @{post['author']}: {str(db_exc)[:120]}"
                                )

                            if flow_failure:
                                emit(
                                    "log",
                                    message=(
                                        f"Google Flow: \u043d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0441\u043e\u0437\u0434\u0430\u0442\u044c \u0438\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u0435 \u0434\u043b\u044f @{post['author']}. "
                                        f"\u041f\u043e\u0441\u0442 \u043f\u0440\u043e\u043f\u0443\u0449\u0435\u043d, \u043f\u0435\u0440\u0435\u0445\u043e\u0436\u0443 \u043a \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0435\u043c\u0443. "
                                        f"\u041f\u0440\u0438\u0447\u0438\u043d\u0430: {str(exc)[:140]}"
                                    )
                                )
                            else:
                                emit(
                                    "log",
                                    message=(
                                        f"AI: \u043d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043f\u043e\u0434\u0433\u043e\u0442\u043e\u0432\u0438\u0442\u044c \u043e\u0442\u0432\u0435\u0442 \u0434\u043b\u044f @{post['author']}. "
                                        f"\u041f\u043e\u0441\u0442 \u043f\u0440\u043e\u043f\u0443\u0449\u0435\u043d, \u043f\u0435\u0440\u0435\u0445\u043e\u0436\u0443 \u043a \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0435\u043c\u0443. "
                                        f"\u041f\u0440\u0438\u0447\u0438\u043d\u0430: {str(exc)[:140]}"
                                    )
                                )

                            # Do not apply the normal interval after a failed post.
                            continue

                        delay = random.choice(INTERVALS)
                        emit("wait", seconds=delay)

                        for remaining in range(delay, 0, -1):
                            if stop_event.is_set():
                                break
                            wait_if_paused()
                            if stop_event.is_set():
                                break
                            emit("countdown", seconds=remaining)
                            time.sleep(1)

                    if stop_event.is_set():
                        break

                    if progress_this_cycle:
                        no_progress_cycles = 0
                    else:
                        no_progress_cycles += 1

                    if no_progress_cycles >= 10:
                        emit(
                            "log",
                            message="10 \u043f\u0440\u043e\u0445\u043e\u0434\u043e\u0432 \u0431\u0435\u0437 \u043d\u043e\u0432\u044b\u0445 \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u0439. \u041e\u0431\u043d\u043e\u0432\u043b\u044f\u044e \u0433\u043b\u0430\u0432\u043d\u0443\u044e \u043b\u0435\u043d\u0442\u0443 Threads."
                        )
                        try:
                            with BROWSER_ACTION_LOCK:
                                page.goto(
                                    "https://www.threads.com/",
                                    wait_until="domcontentloaded",
                                    timeout=45000
                                )
                                page.wait_for_timeout(5000)
                            no_progress_cycles = 0
                        except Exception as exc:
                            if is_playwright_connection_error(exc):
                                raise
                            emit("error", message=f"\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u043b\u0435\u043d\u0442\u0443: {str(exc)[:180]}")
                            time.sleep(5)

                    try:
                        with BROWSER_ACTION_LOCK:
                            page.mouse.wheel(0, 1100)
                            page.wait_for_timeout(1500)
                    except Exception as exc:
                        if is_playwright_connection_error(exc):
                            raise
                        emit("log", message=f"\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043f\u0440\u043e\u043a\u0440\u0443\u0442\u0438\u0442\u044c \u043b\u0435\u043d\u0442\u0443: {str(exc)[:140]}")

                except Exception as exc:
                    if is_playwright_connection_error(exc):
                        raise

                    consecutive_read_errors += 1
                    emit(
                        "error",
                        message=f"\u041e\u0448\u0438\u0431\u043a\u0430 \u0447\u0442\u0435\u043d\u0438\u044f \u043b\u0435\u043d\u0442\u044b ({consecutive_read_errors}/3): {str(exc)[:220]}"
                    )

                    if consecutive_read_errors >= 3:
                        emit("log", message="\u0422\u0440\u0438 \u043e\u0448\u0438\u0431\u043a\u0438 \u0447\u0442\u0435\u043d\u0438\u044f \u043f\u043e\u0434\u0440\u044f\u0434. \u041e\u0431\u043d\u043e\u0432\u043b\u044f\u044e \u0433\u043b\u0430\u0432\u043d\u0443\u044e Threads.")
                        try:
                            with BROWSER_ACTION_LOCK:
                                page.goto(
                                    "https://www.threads.com/",
                                    wait_until="domcontentloaded",
                                    timeout=45000
                                )
                                page.wait_for_timeout(5000)
                            consecutive_read_errors = 0
                            no_progress_cycles = 0
                        except Exception as recovery_exc:
                            if is_playwright_connection_error(recovery_exc):
                                raise
                            emit(
                                "error",
                                message=f"\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0432\u043e\u0441\u0441\u0442\u0430\u043d\u043e\u0432\u0438\u0442\u044c \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u0443: {str(recovery_exc)[:180]}"
                            )
                            time.sleep(10)
                    else:
                        time.sleep(3)

    try:
        emit("status", text="\u041e\u0441\u0442\u0430\u043d\u043e\u0432\u043b\u0435\u043d\u043e")

        # Keep retrying with a fresh Playwright session until the user stops scanning.
        # Reconnect to the same account and CDP port; do not create a new browser profile.
        while not stop_event.is_set():
            try:
                run_browser_session()
                break

            except Exception as exc:
                if stop_event.is_set():
                    break

                reconnect_attempt += 1
                delay = min(5 * reconnect_attempt, 30)

                emit("error", message=f"\u0421\u0432\u044f\u0437\u044c \u0441 \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u043e\u043c \u043f\u043e\u0442\u0435\u0440\u044f\u043d\u0430: {str(exc)[:220]}")
                emit("status", text="\u0412\u043e\u0441\u0441\u0442\u0430\u043d\u0430\u0432\u043b\u0438\u0432\u0430\u044e \u043f\u043e\u0434\u043a\u043b\u044e\u0447\u0435\u043d\u0438\u0435 \u043a \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0443\u2026")
                emit(
                    "log",
                    message=(
                        f"\u041f\u0435\u0440\u0435\u043f\u043e\u0434\u043a\u043b\u044e\u0447\u0430\u044e \u0430\u043a\u043a\u0430\u0443\u043d\u0442 {account_id}. "
                        f"\u041f\u043e\u043f\u044b\u0442\u043a\u0430 {reconnect_attempt}, \u043d\u043e\u0432\u0430\u044f \u043f\u043e\u043f\u044b\u0442\u043a\u0430 \u0447\u0435\u0440\u0435\u0437 {delay} \u0441\u0435\u043a."
                    )
                )

                for _ in range(delay):
                    if stop_event.is_set():
                        break
                    wait_if_paused()
                    time.sleep(1)

        emit("status", text="\u041e\u0441\u0442\u0430\u043d\u043e\u0432\u043b\u0435\u043d\u043e")

    except Exception as exc:
        emit("fatal", message=f"\u041e\u0448\u0438\u0431\u043a\u0430 \u0441\u043a\u0430\u043d\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u044f: {str(exc)[:300]}")

    finally:
        emit("finished")

class ThreadsApp:
    def __init__(self, root):
        global LIVE_MONITOR
        self.root = root
        self.live_monitor = LiveMonitor(ROOT)
        LIVE_MONITOR = self.live_monitor
        self.live_monitor.start()
        root.title("FERIXDI THREADS AI")
        root.geometry("1120x780")
        root.minsize(900, 650)
        root.configure(bg="#080A0B")
        self.selected_url = ""
        self.selected_comment = ""
        self.selected_author = ""
        self.selected_category = ""
        self.running = False
        self.paused = False
        self.active_account_ids = set()
        self.account_statuses = {}
        self.counters = dict(stats)
        self.telegram_actions = queue.Queue()
        self.browser_action_lock = BROWSER_ACTION_LOCK
        self.browser_jobs = queue.Queue()
        self.browser_worker_thread = threading.Thread(
            target=self._browser_job_loop,
            name="ThreadsBrowserWorker",
            daemon=True,
        )
        self.browser_worker_thread.start()
        self.autopublish_pending = {}
        start_polling(self.telegram_actions)

        style = ttk.Style()
        style.theme_use("clam")
        style.configure("TButton", font=("Segoe UI", 10), padding=8)
        style.configure("TProgressbar", troughcolor="#202326", background="#C41F48")
        style.configure("Treeview", background="#111416", foreground="#FFFFFF",
                        fieldbackground="#111416", rowheight=27)
        style.configure("Treeview.Heading", background="#202326", foreground="#FFFFFF")

        header = tk.Frame(root, bg="#080A0B")
        header.pack(fill="x", padx=22, pady=(18, 12))
        tk.Label(header, text="FERIXDI THREADS AI", bg="#080A0B",
                 fg="#FFFFFF", font=("Segoe UI", 22, "bold")).pack(side="left")
        self.status_label = tk.Label(header, text="● ОСТАНОВЛЕНО",
                 bg="#080A0B", fg="#D0D0D0", font=("Segoe UI", 10, "bold"))
        self.status_label.pack(side="right", padx=5)

        stats_frame = tk.Frame(root, bg="#080A0B")
        stats_frame.pack(fill="x", padx=18)
        self.stat_labels = {}
        cards = [
            ("found", "НАЙДЕНО"),
            ("checked", "ПРОВЕРЕНО"),
            ("eligible", "\u041f\u041e\u0414\u0425\u041e\u0414\u042f\u0429\u0418\u0425"),
            ("generated", "ОТВЕТОВ ГОТОВО"),
            ("saved", "СОХРАНЕНО"),
            ("sent", "ОТПРАВЛЕНО"),
        ]
        for i, (key, label) in enumerate(cards):
            card = tk.Frame(stats_frame, bg="#15181A", padx=13, pady=11)
            card.grid(row=0, column=i, sticky="nsew", padx=4, pady=4)
            stats_frame.grid_columnconfigure(i, weight=1)
            tk.Label(card, text=label, bg="#15181A", fg="#A8ADB2",
                     font=("Segoe UI", 8, "bold")).pack(anchor="w")
            value = tk.Label(card, text="0", bg="#15181A", fg="#FFFFFF",
                             font=("Segoe UI", 22, "bold"))
            value.pack(anchor="w", pady=(4, 0))
            self.stat_labels[key] = value

        progress_frame = tk.Frame(root, bg="#080A0B")
        progress_frame.pack(fill="x", padx=24, pady=(14, 5))
        self.progress_text = tk.Label(progress_frame, text="Цикл сканирования: ожидает запуска",
             bg="#080A0B", fg="#D5D5D5", font=("Segoe UI", 10))
        self.progress_text.pack(anchor="w", pady=(0, 7))
        self.progress = ttk.Progressbar(progress_frame, mode="determinate", maximum=100)
        self.progress.pack(fill="x")

        controls = tk.Frame(root, bg="#080A0B")
        controls.pack(fill="x", padx=22, pady=8)
        run_row = tk.Frame(controls, bg="#080A0B")
        run_row.pack(fill="x", pady=(0, 6))
        self.start_btn = ttk.Button(run_row, text="▶ Запустить сканирование", command=self.start)
        self.start_btn.pack(side="left", padx=(0, 8))
        self.pause_btn = ttk.Button(run_row, text="Ⅱ Пауза", command=self.toggle_pause, state="disabled")
        self.pause_btn.pack(side="left", padx=4)
        self.stop_btn = ttk.Button(run_row, text="■ Стоп", command=self.stop, state="disabled")
        self.stop_btn.pack(side="left", padx=4)
        tools_row = tk.Frame(controls, bg="#080A0B")
        tools_row.pack(fill="x")

        # FERIXDI_DUAL_CONTENT_MODE_V1
        self.content_mode_var = tk.StringVar(value=load_content_mode())
        tk.Label(
            tools_row,
            text="\u0424\u043e\u0440\u043c\u0430\u0442 \u043e\u0442\u0432\u0435\u0442\u0430",
            bg="#080A0B",
            fg="#A8ADB2",
            font=("Segoe UI", 9, "bold")
        ).pack(side="left", padx=(0, 8))

        ttk.Radiobutton(
            tools_row,
            text="\u0422\u043e\u043b\u044c\u043a\u043e \u0442\u0435\u043a\u0441\u0442",
            variable=self.content_mode_var,
            value="text",
            command=self.change_content_mode
        ).pack(side="left", padx=4)

        ttk.Radiobutton(
            tools_row,
            text="\u0422\u0435\u043a\u0441\u0442 + \u0444\u043e\u0442\u043e",
            variable=self.content_mode_var,
            value="image",
            command=self.change_content_mode
        ).pack(side="left", padx=(4, 14))
        for label, command in [
            ("Аккаунты Threads (до 5)", self.open_accounts_manager),
            ("Ключ KIE AI", self.open_kie_key_settings),
        ]:
            ttk.Button(tools_row, text=label, command=command).pack(side="left", padx=(0, 6))

        ttk.Button(
            tools_row,
            text="\u0418\u0441\u0442\u043e\u0440\u0438\u044f",
            command=self.open_history
        ).pack(side="left", padx=(0, 6))

        main = tk.PanedWindow(root, orient="horizontal", bg="#080A0B",
                              sashwidth=6, bd=0, relief="flat")
        main.pack(fill="both", expand=True, padx=22, pady=(4, 12))

        left = tk.Frame(main, bg="#111416")
        right = tk.Frame(main, bg="#111416")
        main.add(left, minsize=440)
        main.add(right, minsize=350)

        log_header = tk.Frame(left, bg="#111416")
        log_header.pack(fill="x", padx=12, pady=(12, 7))

        tk.Label(log_header, text="\u0416\u0423\u0420\u041d\u0410\u041b \u0421\u041e\u0411\u042b\u0422\u0418\u0419", bg="#111416", fg="#FFFFFF",
                 font=("Segoe UI", 11, "bold")).pack(side="left")

        tk.Button(log_header, text="Копировать всё", command=self.copy_log,
                  bg="#C41F48", fg="#FFFFFF", activebackground="#A7193B",
                  activeforeground="#FFFFFF", relief="flat", bd=0,
                  padx=10, pady=5, cursor="hand2",
                  font=("Segoe UI", 9, "bold")).pack(side="right")

        self.log = tk.Text(left, bg="#080A0B", fg="#DDE1E4",
                           insertbackground="white", selectbackground="#C41F48",
                           selectforeground="#FFFFFF", font=("Consolas", 9),
                           wrap="word", bd=0, padx=10, pady=10,
                           undo=False, takefocus=True)
        self.log.pack(fill="both", expand=True, padx=10, pady=(0, 10))
        self.log.configure(state="normal")
        self.log.bind("<Key>", self.protect_log)
        self.log.bind("<Control-a>", self.select_all_log)
        self.log.bind("<Control-A>", self.select_all_log)
        self.log.bind("<Control-c>", self.copy_selected_log)
        self.log.bind("<Control-C>", self.copy_selected_log)
        self.log.bind("<Control-Insert>", self.copy_selected_log)
        self.log.bind("<Button-3>", self.show_log_menu)
        self.log.bind("<Button-2>", self.show_log_menu)

        tk.Label(right, text="\u041f\u041e\u0421\u041b\u0415\u0414\u041d\u0418\u0419 \u041e\u0422\u0412\u0415\u0422", bg="#111416", fg="#FFFFFF",
                 font=("Segoe UI", 11, "bold")).pack(anchor="w", padx=12, pady=(12, 7))
        self.post_label = tk.Label(right, text="Пока нет обработанных публикаций",
                 bg="#111416", fg="#B5BBC0", font=("Segoe UI", 9),
                 wraplength=330, justify="left", anchor="w")
        self.post_label.pack(fill="x", padx=12, pady=4)
        self.comment = tk.Text(right, height=8, bg="#080A0B", fg="#FFFFFF",
                               insertbackground="white", font=("Segoe UI", 11),
                               wrap="word", bd=0, padx=10, pady=10)
        self.comment.pack(fill="x", padx=12, pady=8)
        self.comment.configure(state="disabled")

        actions = tk.Frame(right, bg="#111416")
        actions.pack(fill="x", padx=12, pady=4)
        ttk.Button(actions, text="Копировать ответ", command=self.copy_comment).pack(fill="x", pady=3)
        ttk.Button(actions, text="Открыть публикацию", command=self.open_post).pack(fill="x", pady=3)
        ttk.Button(actions, text="Подготовить ответ в Threads",
                   command=self.prepare_reply).pack(fill="x", pady=3)
        ttk.Button(actions, text="Отметить как отправленный", command=self.mark_sent).pack(fill="x", pady=3)

        self.footer = tk.Label(root, text="Готов к запуску · публикация комментариев выполняется вручную",
             bg="#080A0B", fg="#9DA3A8", font=("Segoe UI", 9))
        self.footer.pack(fill="x", padx=24, pady=(0, 12))

        self.log_event("Приложение готово. Открой Threads в Яндекс Браузере.")
        self.log_event("\u0418\u043d\u0442\u0435\u0440\u0432\u0430\u043b\u044b \u0433\u0435\u043d\u0435\u0440\u0430\u0446\u0438\u0438: 30 / 35 / 25 / 34 \u0441\u0435\u043a\u0443\u043d\u0434\u044b.")
        
        self.load_today_stats()
        self.root.after(150, self.process_events)
        self.root.after(200, self.process_telegram_actions)
        self.root.protocol("WM_DELETE_WINDOW", self.on_close)



    def open_history(self):
        """Show saved Threads posts, comments and generated meme images."""
        from PIL import Image, ImageTk

        init_db()

        with sqlite3.connect(DB_PATH) as db:
            columns = {
                row[1] for row in db.execute("PRAGMA table_info(posts)")
            }
            if "image_path" not in columns:
                db.execute("ALTER TABLE posts ADD COLUMN image_path TEXT")

            rows = db.execute("""
                SELECT author, post_text, url, category, draft,
                       status, created_at, image_path
                FROM posts
                ORDER BY created_at DESC
                LIMIT 300
            """).fetchall()

        existing = getattr(self, "history_window", None)
        if existing is not None:
            try:
                if existing.winfo_exists():
                    existing.deiconify()
                    existing.lift()
                    return
            except tk.TclError:
                pass

        window = tk.Toplevel(self.root)
        self.history_window = window
        window.title("FERIXDI THREADS AI - \u0418\u0441\u0442\u043e\u0440\u0438\u044f")
        window.geometry("1080x780")
        window.minsize(850, 560)
        window.configure(bg="#080A0B")

        header = tk.Frame(window, bg="#080A0B")
        header.pack(fill="x", padx=20, pady=(16, 12))

        tk.Label(
            header,
            text="\u0418\u0421\u0422\u041e\u0420\u0418\u042f \u041f\u0423\u0411\u041b\u0418\u041a\u0410\u0426\u0418\u0419",
            bg="#080A0B",
            fg="#FFFFFF",
            font=("Segoe UI", 16, "bold")
        ).pack(side="left")

        ttk.Button(
            header,
            text="\u041e\u0431\u043d\u043e\u0432\u0438\u0442\u044c",
            command=lambda: self._refresh_history_window(window)
        ).pack(side="right")

        tk.Label(
            header,
            text=f"\u0417\u0430\u043f\u0438\u0441\u0435\u0439: {len(rows)}",
            bg="#080A0B",
            fg="#A8ADB2",
            font=("Segoe UI", 9)
        ).pack(side="right", padx=14)

        container = tk.Frame(window, bg="#080A0B")
        container.pack(fill="both", expand=True, padx=16, pady=(0, 16))

        canvas = tk.Canvas(
            container,
            bg="#080A0B",
            highlightthickness=0,
            bd=0
        )
        scrollbar = ttk.Scrollbar(
            container,
            orient="vertical",
            command=canvas.yview
        )
        canvas.configure(yscrollcommand=scrollbar.set)

        scrollbar.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)

        inner = tk.Frame(canvas, bg="#080A0B")
        canvas_window = canvas.create_window(
            (0, 0),
            window=inner,
            anchor="nw"
        )

        inner.bind(
            "<Configure>",
            lambda event: canvas.configure(
                scrollregion=canvas.bbox("all")
            )
        )
        canvas.bind(
            "<Configure>",
            lambda event: canvas.itemconfigure(
                canvas_window,
                width=event.width
            )
        )

        canvas.bind_all(
            "<MouseWheel>",
            lambda event: canvas.yview_scroll(
                int(-event.delta / 120),
                "units"
            )
        )

        window._history_photos = []

        def show_full_image(image_path):
            image_file = Path(image_path)
            if not image_file.is_file():
                messagebox.showwarning(
                    "\u041d\u0435\u0442 \u0444\u0430\u0439\u043b\u0430",
                    "\u0424\u0430\u0439\u043b \u0438\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u044f \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d."
                )
                return

            try:
                original = Image.open(image_file).convert("RGB")
                original.thumbnail(
                    (1100, 850),
                    Image.Resampling.LANCZOS
                )

                viewer = tk.Toplevel(window)
                viewer.title(
                    "FERIXDI THREADS AI - "
                    "\u041f\u0440\u043e\u0441\u043c\u043e\u0442\u0440 \u043c\u0435\u043c\u0430"
                )
                viewer.configure(bg="#080A0B")

                photo = ImageTk.PhotoImage(original)
                image_label = tk.Label(
                    viewer,
                    image=photo,
                    bg="#080A0B"
                )
                image_label.image = photo
                image_label.pack(padx=12, pady=12)

                viewer.geometry(
                    f"{original.width + 24}x{original.height + 24}"
                )
                viewer.transient(window)

            except Exception as exc:
                messagebox.showerror(
                    "\u041e\u0448\u0438\u0431\u043a\u0430",
                    str(exc)[:300]
                )

        def make_label(parent, text, fg, font, wraplength=700):
            return tk.Label(
                parent,
                text=text,
                bg="#15181A",
                fg=fg,
                font=font,
                wraplength=wraplength,
                justify="left",
                anchor="w"
            )

        def copy_comment(comment):
            self.root.clipboard_clear()
            self.root.clipboard_append(comment)
            self.log_event(
                "\u041a\u043e\u043c\u043c\u0435\u043d\u0442\u0430\u0440\u0438\u0439 \u0438\u0437 \u0438\u0441\u0442\u043e\u0440\u0438\u0438 \u0441\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d."
            )

        if not rows:
            tk.Label(
                inner,
                text="\u0418\u0441\u0442\u043e\u0440\u0438\u044f \u043f\u043e\u043a\u0430 \u043f\u0443\u0441\u0442\u0430",
                bg="#080A0B",
                fg="#A8ADB2",
                font=("Segoe UI", 12)
            ).pack(pady=50)

        for index, row in enumerate(rows, 1):
            author, post_text, url, category, draft, status, created_at, image_path = row

            card = tk.Frame(
                inner,
                bg="#15181A",
                padx=14,
                pady=12
            )
            card.pack(fill="x", pady=6, padx=4)

            main_row = tk.Frame(card, bg="#15181A")
            main_row.pack(fill="x")

            image_frame = tk.Frame(
                main_row,
                bg="#080A0B",
                width=180,
                height=180
            )
            image_frame.pack(side="left", anchor="n", padx=(0, 14))
            image_frame.pack_propagate(False)

            image_file = Path(image_path) if image_path else None

            if image_file and image_file.is_file():
                try:
                    thumbnail = Image.open(image_file).convert("RGB")
                    thumbnail.thumbnail(
                        (172, 172),
                        Image.Resampling.LANCZOS
                    )
                    photo = ImageTk.PhotoImage(thumbnail)
                    window._history_photos.append(photo)

                    image_label = tk.Label(
                        image_frame,
                        image=photo,
                        bg="#080A0B",
                        cursor="hand2"
                    )
                    image_label.image = photo
                    image_label.pack(
                        fill="both",
                        expand=True,
                        padx=4,
                        pady=4
                    )
                    image_label.bind(
                        "<Button-1>",
                        lambda event, p=str(image_file): show_full_image(p)
                    )

                except Exception:
                    tk.Label(
                        image_frame,
                        text="\u041e\u0448\u0438\u0431\u043a\u0430 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0438",
                        bg="#080A0B",
                        fg="#D58A8A"
                    ).pack(expand=True)
            else:
                tk.Label(
                    image_frame,
                    text="\u041d\u0435\u0442 \u0438\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u044f",
                    bg="#080A0B",
                    fg="#777777"
                ).pack(expand=True)

            details = tk.Frame(main_row, bg="#15181A")
            details.pack(side="left", fill="both", expand=True)

            meta = (
                f"#{index}   @{author or 'unknown'}   |   "
                f"{created_at or ''}   |   "
                f"\u0421\u0442\u0430\u0442\u0443\u0441: {status or '-'}   |   "
                f"\u0421\u0442\u0438\u043b\u044c: {category or '-'}"
            )

            make_label(
                details,
                meta,
                "#6CA9D4",
                ("Segoe UI", 9, "bold")
            ).pack(fill="x", pady=(0, 8))

            make_label(
                details,
                "\u041f\u0423\u0411\u041b\u0418\u041a\u0410\u0426\u0418\u042f",
                "#A8ADB2",
                ("Segoe UI", 8, "bold")
            ).pack(fill="x")

            make_label(
                details,
                (post_text or "")[:900],
                "#DDE1E4",
                ("Segoe UI", 9)
            ).pack(fill="x", pady=(2, 8))

            make_label(
                details,
                "\u0413\u041e\u0422\u041e\u0412\u042b\u0419 \u041a\u041e\u041c\u041c\u0415\u041d\u0422\u0410\u0420\u0418\u0419",
                "#A8ADB2",
                ("Segoe UI", 8, "bold")
            ).pack(fill="x")

            make_label(
                details,
                draft or "-",
                "#FFFFFF",
                ("Segoe UI", 10)
            ).pack(fill="x", pady=(2, 8))

            actions = tk.Frame(card, bg="#15181A")
            actions.pack(fill="x", pady=(10, 0))

            if url:
                ttk.Button(
                    actions,
                    text="\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u043f\u043e\u0441\u0442",
                    command=lambda u=url: webbrowser.open(u)
                ).pack(side="left", padx=(0, 6))

            if image_file and image_file.is_file():
                ttk.Button(
                    actions,
                    text="\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u043c\u0435\u043c",
                    command=lambda p=str(image_file): show_full_image(p)
                ).pack(side="left", padx=6)

            if draft:
                ttk.Button(
                    actions,
                    text="\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c \u043e\u0442\u0432\u0435\u0442",
                    command=lambda d=draft: copy_comment(d)
                ).pack(side="left", padx=6)

        self.log_event(
            f"\u0418\u0441\u0442\u043e\u0440\u0438\u044f \u043e\u0442\u043a\u0440\u044b\u0442\u0430. \u0417\u0430\u043f\u0438\u0441\u0435\u0439: {len(rows)}."
        )

    def _refresh_history_window(self, window):
        try:
            if window.winfo_exists():
                window.destroy()
        except tk.TclError:
            pass
        self.history_window = None
        self.open_history()


    def _browser_executable(self):
        candidates = []
        if sys.platform == "win32":
            candidates = [
                Path(os.environ.get("PROGRAMFILES(X86)", r"C:\\Program Files (x86)")) / "Yandex/YandexBrowser/Application/browser.exe",
                Path(os.environ.get("PROGRAMFILES", r"C:\\Program Files")) / "Yandex/YandexBrowser/Application/browser.exe",
            ]
        elif sys.platform == "darwin":
            candidates = [
                Path("/Applications/Yandex.app/Contents/MacOS/Yandex"),
                Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
                Path("/Applications/Chromium.app/Contents/MacOS/Chromium"),
            ]
        else:
            for name in ("yandex-browser", "yandex-browser-stable", "google-chrome", "chromium", "chromium-browser"):
                from shutil import which
                found = which(name)
                if found:
                    candidates.append(Path(found))
        return next((p for p in candidates if p.exists()), None)

    def open_threads_browser(self):
        """Open Threads in the persistent app browser profile with CDP enabled."""
        try:
            with sync_playwright() as p:
                browser = p.chromium.connect_over_cdp(CDP_URL, timeout=1500)
                pages = [pg for ctx in browser.contexts for pg in ctx.pages]
                page = next((pg for pg in pages if "threads.com" in pg.url.lower()), None)
                if page:
                    page.bring_to_front()
                    self.log_event("Браузер с подключением CDP уже открыт; активирована вкладка Threads.")
                    return
                if browser.contexts:
                    page = browser.contexts[0].new_page()
                    page.goto("https://www.threads.com/", wait_until="domcontentloaded", timeout=30000)
                    page.bring_to_front()
                    self.log_event("Открыта вкладка Threads в подключённом браузере.")
                    return
        except Exception:
            pass

        executable = self._browser_executable()
        if not executable:
            messagebox.showerror(
                "Браузер не найден",
                "Не удалось найти Яндекс Браузер или поддерживаемый Chromium. "
                "Открой браузер вручную либо установи Яндекс Браузер."
            )
            return

        BROWSER_PROFILE.mkdir(parents=True, exist_ok=True)
        args = [
            "--remote-debugging-port=9222",
            f"--user-data-dir={BROWSER_PROFILE}",
            "https://www.threads.com/"
        ]
        try:
            subprocess.Popen([str(executable), *args])
            self.log_event(f"Открываю браузер с отдельным постоянным профилем: {BROWSER_PROFILE}")
            self.footer.configure(text="Войди в Threads в открывшемся окне, затем нажми «Проверить авторизацию».")
        except Exception as exc:
            messagebox.showerror("Не удалось открыть браузер", str(exc))

    def check_threads_auth(self):
        def check():
            try:
                with sync_playwright() as p:
                    browser = p.chromium.connect_over_cdp(CDP_URL, timeout=5000)
                    pages = [pg for ctx in browser.contexts for pg in ctx.pages]
                    page = next((pg for pg in pages if "threads.com" in pg.url.lower()), None)
                    if page is None:
                        self.root.after(0, lambda: messagebox.showwarning(
                            "Threads не найден", "Нажми «Открыть браузер / Threads» и открой Threads."
                        ))
                        return
                    page.bring_to_front()
                    url = page.url.lower()
                    body = page.locator("body").inner_text(timeout=8000).lower()
                    login_markers = ("log in", "sign up", "войти", "зарегистрироваться")
                    logged_out = any(x in url for x in ("/login", "/accounts/login")) or (
                        any(x in body for x in login_markers) and "create account" in body
                    )
                    if logged_out:
                        self.root.after(0, lambda: messagebox.showwarning(
                            "Нужна авторизация", "Войди в свой аккаунт Threads в открывшемся браузере и проверь снова."
                        ))
                    else:
                        self.root.after(0, lambda: messagebox.showinfo(
                            "Threads подключён", "Страница Threads открыта. Явных признаков экрана входа не найдено."
                        ))
                        self.root.after(0, lambda: self.log_event("Проверка Threads: страница доступна, явный экран входа не обнаружен."))
            except Exception as exc:
                msg = str(exc)[:350]
                self.root.after(0, lambda msg=msg: messagebox.showerror(
                    "Браузер не подключён",
                    "Не удалось подключиться к браузеру на порту 9222. Нажми «Открыть браузер / Threads».\\n\\n" + msg
                ))
        threading.Thread(target=check, daemon=True).start()

    def _read_kie_key(self):
        """Read KIE_API_KEY from the project's .env without exposing it in logs."""
        if not ENV_PATH.exists():
            return ""
        try:
            for raw in ENV_PATH.read_text(encoding="utf-8-sig").splitlines():
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                name, value = line.split("=", 1)
                if name.strip() == "KIE_API_KEY":
                    return value.strip().strip("\\\"'").strip()
        except Exception:
            return ""
        return ""

    def open_kie_key_settings(self):
        win = tk.Toplevel(self.root)
        win.title("Ключ KIE AI")
        win.configure(bg="#111416")
        win.resizable(False, False)
        win.transient(self.root)
        win.grab_set()
        frame = tk.Frame(win, bg="#111416", padx=20, pady=18)
        frame.pack(fill="both", expand=True)
        tk.Label(frame, text="KIE AI API KEY", bg="#111416", fg="#FFFFFF",
                 font=("Segoe UI", 12, "bold")).pack(anchor="w")
        tk.Label(frame, text="Ключ сохранится в .env рядом с программой и будет использоваться при следующей генерации.",
                 bg="#111416", fg="#A8ADB2", wraplength=440, justify="left").pack(anchor="w", pady=(6, 12))
        value = tk.StringVar(value=self._read_kie_key())
        show = tk.BooleanVar(value=False)
        entry = ttk.Entry(frame, textvariable=value, width=58, show="•")
        entry.pack(fill="x", pady=(0, 8))
        entry.focus_set()
        def toggle_show():
            entry.configure(show="" if show.get() else "•")
        ttk.Checkbutton(frame, text="Показать ключ", variable=show,
                        command=toggle_show).pack(anchor="w", pady=(0, 10))
        def save_key():
            key = value.get().strip()
            if not key:
                if not messagebox.askyesno("Удалить ключ?", "Поле пустое. Удалить сохранённый KIE_API_KEY?", parent=win):
                    return
            try:
                lines = ENV_PATH.read_text(encoding="utf-8-sig").splitlines() if ENV_PATH.exists() else []
                output = []
                replaced = False
                for line in lines:
                    if line.strip() and not line.lstrip().startswith("#") and "=" in line:
                        name = line.split("=", 1)[0].strip()
                        if name == "KIE_API_KEY":
                            if not replaced and key:
                                output.append("KIE_API_KEY=" + key)
                            replaced = True
                            continue
                    output.append(line)
                if key and not replaced:
                    output.append("KIE_API_KEY=" + key)
                ENV_PATH.write_text("\\n".join(output).rstrip() + ("\\n" if output else ""), encoding="utf-8")
                # Refresh process environment for modules that use os.getenv.
                if key:
                    os.environ["KIE_API_KEY"] = key
                else:
                    os.environ.pop("KIE_API_KEY", None)
                self.log_event("Ключ KIE AI сохранён в .env." if key else "Ключ KIE AI удалён из .env.")
                messagebox.showinfo("KIE AI", "Ключ сохранён. Он будет применён при следующей генерации.", parent=win)
                win.destroy()
            except Exception as exc:
                messagebox.showerror("Не удалось сохранить ключ", str(exc), parent=win)
        buttons = tk.Frame(frame, bg="#111416")
        buttons.pack(fill="x", pady=(8, 0))
        ttk.Button(buttons, text="Сохранить", command=save_key).pack(side="left")
        ttk.Button(buttons, text="Отмена", command=win.destroy).pack(side="right")
        win.bind("<Return>", lambda _event: save_key())

    def browser_auth_action(self):
        """Open/check the selected account's isolated browser profile."""
        global CDP_URL, SETTINGS_PATH, BROWSER_PROFILE
        cfg = load_accounts_config()
        active_id = cfg["active_id"]
        CDP_URL = f"http://127.0.0.1:{38748 if active_id == 1 else 9230 + active_id}"
        SETTINGS_PATH = account_settings_path(active_id)
        BROWSER_PROFILE = account_browser_profile(active_id)
        BROWSER_PROFILE.mkdir(parents=True, exist_ok=True)
        try:
            with sync_playwright() as p:
                browser = p.chromium.connect_over_cdp(CDP_URL, timeout=1200)
                pages = [pg for ctx in browser.contexts for pg in ctx.pages]
                page = next((pg for pg in pages if "threads.com" in pg.url.lower()), None)
                if page is not None:
                    page.bring_to_front()
                    self._inspect_threads_auth(page)
                    return
        except Exception:
            pass

        executable = self._browser_executable()
        if not executable:
            messagebox.showerror(
                "Браузер не найден",
                "Не удалось найти Яндекс Браузер или Chromium. Установи браузер или открой его вручную."
            )
            return
        BROWSER_PROFILE.mkdir(parents=True, exist_ok=True)
        try:
            subprocess.Popen([
                str(executable), f"--remote-debugging-port={38748 if active_id == 1 else 9230 + active_id}",
                f"--user-data-dir={BROWSER_PROFILE}", "https://www.threads.com/"
            ])
            self.footer.configure(text="Открываю Threads и проверяю авторизацию…")
            self.log_event("Открываю браузер Threads; после запуска автоматически проверю авторизацию.")
        except Exception as exc:
            messagebox.showerror("Не удалось открыть браузер", str(exc))
            return

        def wait_and_check():
            last_error = None
            for _ in range(20):
                time.sleep(1)
                try:
                    with sync_playwright() as p:
                        browser = p.chromium.connect_over_cdp(CDP_URL, timeout=1500)
                        pages = [pg for ctx in browser.contexts for pg in ctx.pages]
                        page = next((pg for pg in pages if "threads.com" in pg.url.lower()), None)
                        if page is None:
                            continue
                        page.bring_to_front()
                        url = page.url.lower()
                        body = page.locator("body").inner_text(timeout=5000).lower()
                        login_markers = ("log in", "sign up", "войти", "зарегистрироваться")
                        logged_out = any(x in url for x in ("/login", "/accounts/login")) or (
                            any(x in body for x in login_markers) and "create account" in body
                        )
                        if logged_out:
                            self.root.after(0, lambda: messagebox.showwarning(
                                "Нужна авторизация", "Браузер открыт. Войди в Threads — затем нажми эту же кнопку ещё раз."
                            ))
                        else:
                            self.root.after(0, lambda: messagebox.showinfo(
                                "Threads подключён", "Браузер открыт, явных признаков экрана входа не найдено."
                            ))
                            self.root.after(0, lambda: self.log_event("Threads: браузер открыт, явный экран входа не обнаружен."))
                        return
                except Exception as exc:
                    last_error = str(exc)
            msg = last_error or "Не удалось найти вкладку Threads после запуска."
            self.root.after(0, lambda msg=msg: messagebox.showwarning(
                "Браузер открыт", "Не удалось автоматически подтвердить авторизацию. Проверь страницу Threads вручную.\\n\\n" + msg[:250]
            ))
        threading.Thread(target=wait_and_check, daemon=True).start()

    def _inspect_threads_auth(self, page):
        try:
            url = page.url.lower()
            body = page.locator("body").inner_text(timeout=8000).lower()
            login_markers = ("log in", "sign up", "войти", "зарегистрироваться")
            logged_out = any(x in url for x in ("/login", "/accounts/login")) or (
                any(x in body for x in login_markers) and "create account" in body
            )
            if logged_out:
                messagebox.showwarning("Нужна авторизация", "Войди в Threads в открытом браузере и нажми эту же кнопку ещё раз.")
            else:
                messagebox.showinfo("Threads подключён", "Threads открыт. Явных признаков экрана входа не найдено.")
                self.log_event("Проверка Threads: страница доступна, явный экран входа не обнаружен.")
        except Exception as exc:
            messagebox.showerror("Не удалось проверить Threads", str(exc)[:350])

    def open_prompt_file(self):
        if not PROMPT_PATH.exists():
            messagebox.showerror("Файл не найден", f"Не найден файл промпта:\\n{PROMPT_PATH}")
            return
        try:
            if sys.platform == "win32":
                os.startfile(str(PROMPT_PATH))
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(PROMPT_PATH)])
            else:
                subprocess.Popen(["xdg-open", str(PROMPT_PATH)])
            self.log_event("Открыт kie_prompt.txt. После сохранения изменения используются при следующей генерации.")
        except Exception as exc:
            messagebox.showerror("Не удалось открыть промпт", str(exc))

    def open_accounts_manager(self):
        """Scrollable manager for five profiles, per-account settings/prompts and parallel scanning."""
        win = tk.Toplevel(self.root)
        win.title("Аккаунты Threads")
        win.geometry("850x690")
        win.minsize(760, 540)
        win.transient(self.root)
        outer = ttk.Frame(win, padding=14)
        outer.pack(fill="both", expand=True)
        ttk.Label(outer, text="АККАУНТЫ THREADS", font=("Segoe UI", 15, "bold")).pack(anchor="w")
        ttk.Label(outer, text="До 5 профилей. У каждого свои фильтры ленты и собственный промпт KIE AI.", wraplength=800).pack(anchor="w", pady=(4, 10))
        cfg = load_accounts_config()
        # Create all five prompts up front from account 1 / the original prompt, without overwriting edits.
        ensure_account_prompt(1)
        for _account in cfg["accounts"][1:]:
            ensure_account_prompt(_account["id"])
        active_var = tk.IntVar(value=cfg["active_id"])
        selected_vars = {a["id"]: tk.BooleanVar(value=(a["id"] == cfg["active_id"])) for a in cfg["accounts"]}
        canvas_wrap = ttk.Frame(outer)
        canvas_wrap.pack(fill="both", expand=True)
        canvas = tk.Canvas(canvas_wrap, highlightthickness=0, borderwidth=0)
        scrollbar = ttk.Scrollbar(canvas_wrap, orient="vertical", command=canvas.yview)
        content = ttk.Frame(canvas, padding=(2, 2, 12, 8))
        content.bind("<Configure>", lambda _e: canvas.configure(scrollregion=canvas.bbox("all")))
        item = canvas.create_window((0, 0), window=content, anchor="nw")
        canvas.configure(yscrollcommand=scrollbar.set)
        canvas.bind("<Configure>", lambda e: canvas.itemconfigure(item, width=e.width))
        canvas.pack(side="left", fill="both", expand=True)
        scrollbar.pack(side="right", fill="y")
        status_labels = {}

        def activate(account, show_message=False):
            global CDP_URL, SETTINGS_PATH, BROWSER_PROFILE
            cfg["active_id"] = account["id"]
            save_accounts_config(cfg)
            active_var.set(account["id"])
            CDP_URL = f"http://127.0.0.1:{account['port']}"
            SETTINGS_PATH = account_settings_path(account["id"])
            BROWSER_PROFILE = account_browser_profile(account["id"])
            ensure_feed_settings()
            for a in cfg["accounts"]:
                status_labels[a["id"]].configure(foreground="#187A3D" if a["id"] == account["id"] else "#555555")
            if show_message:
                self.log_event(f"Активен {account['name']}; следующие действия в главном окне используют его настройки.")

        def launch_account(account):
            exe = self._browser_executable()
            if not exe:
                messagebox.showerror("Яндекс.Браузер не найден", "Установи Яндекс.Браузер. Программа не будет открывать другой браузер автоматически.", parent=win)
                return
            folder = account_browser_profile(account["id"])
            folder.mkdir(parents=True, exist_ok=True)
            try:
                subprocess.Popen([str(exe), f"--user-data-dir={folder}", f"--remote-debugging-port={account['port']}", "--no-first-run", "--new-window", "https://www.threads.com/"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                status_labels[account["id"]].configure(text=f"Запущен · порт {account['port']}")
                self.log_event(f"Открыт профиль {account['name']}; выполни вход в Threads в этом окне.")
            except Exception as exc:
                messagebox.showerror("Ошибка запуска браузера", str(exc), parent=win)

        def open_account_prompt(account):
            path = ensure_account_prompt(account["id"])
            editor = tk.Toplevel(win)
            editor.title(f"Промпт KIE AI — {account['name']}")
            editor.geometry("760x620")
            editor.minsize(560, 420)
            editor.transient(win)
            body = ttk.Frame(editor, padding=12)
            body.pack(fill="both", expand=True)
            ttk.Label(body, text=f"Промпт для {account['name']}", font=("Segoe UI", 12, "bold")).pack(anchor="w")
            ttk.Label(body, text="Все аккаунты изначально получают один и тот же базовый промпт. Изменения сохраняются только для выбранного аккаунта.", wraplength=700).pack(anchor="w", pady=(4, 8))
            text_wrap = ttk.Frame(body)
            text_wrap.pack(fill="both", expand=True)
            text = tk.Text(text_wrap, wrap="word", undo=True, font=("Consolas", 10))
            yscroll = ttk.Scrollbar(text_wrap, orient="vertical", command=text.yview)
            text.configure(yscrollcommand=yscroll.set)
            text.pack(side="left", fill="both", expand=True)
            yscroll.pack(side="right", fill="y")
            text.insert("1.0", path.read_text(encoding="utf-8-sig"))
            def save_prompt():
                try:
                    path.write_text(text.get("1.0", "end-1c"), encoding="utf-8")
                    self.log_event(f"Промпт KIE AI сохранён для {account['name']}.")
                    messagebox.showinfo("Промпт KIE AI", "Промпт сохранён и будет использован при следующей генерации.", parent=editor)
                    editor.destroy()
                except Exception as exc:
                    messagebox.showerror("Ошибка сохранения", str(exc), parent=editor)
            buttons = ttk.Frame(body)
            buttons.pack(fill="x", pady=(10, 0))
            ttk.Button(buttons, text="Сохранить", command=save_prompt).pack(side="right", padx=(6, 0))
            ttk.Button(buttons, text="Отмена", command=editor.destroy).pack(side="right")
            editor.grab_set()

        for account in cfg["accounts"]:
            row = ttk.LabelFrame(content, text=account["name"], padding=9)
            row.pack(fill="x", pady=5)
            top = ttk.Frame(row)
            top.pack(fill="x")
            ttk.Radiobutton(top, text="Активный профиль", variable=active_var, value=account["id"], command=lambda a=account: activate(a, True)).pack(side="left")
            ttk.Checkbutton(top, text="Запустить сканирование", variable=selected_vars[account["id"]]).pack(side="left", padx=(12, 0))
            status_labels[account["id"]] = ttk.Label(top, text=f"Порт {account['port']}")
            status_labels[account["id"]].pack(side="right", padx=6)
            buttons = ttk.Frame(row)
            buttons.pack(fill="x", pady=(7, 0))
            ttk.Button(buttons, text="Открыть / войти", command=lambda a=account: launch_account(a)).pack(side="left", padx=(0, 6))
            ttk.Button(buttons, text="Настройки ленты", command=lambda a=account: (activate(a), self.open_feed_settings())).pack(side="left", padx=6)
            ttk.Button(buttons, text="Промпт KIE AI", command=lambda a=account: open_account_prompt(a)).pack(side="left", padx=6)

        footer = ttk.Frame(outer)
        footer.pack(fill="x", pady=(10, 0))
        ttk.Label(footer, text="Одновременная работа использует выбранные профили. Каждый должен быть открыт и авторизован.", wraplength=560).pack(side="left", fill="x", expand=True)
        def start_selected():
            ids = [i for i, var in selected_vars.items() if var.get()]
            if not ids:
                messagebox.showwarning("Нет выбранных аккаунтов", "Отметь хотя бы один аккаунт для сканирования.", parent=win)
                return
            missing = []
            for account_id in ids:
                port = 38748 if account_id == 1 else 9230 + account_id
                try:
                    with sync_playwright() as p:
                        b = p.chromium.connect_over_cdp(f"http://127.0.0.1:{port}", timeout=800)
                        b.close()
                except Exception:
                    missing.append(str(account_id))
            if missing:
                messagebox.showwarning("Профили не запущены", "Сначала нажми «Открыть / войти» для аккаунтов: " + ", ".join(missing), parent=win)
                return
            self.start_accounts([int(i) for i in ids])
            win.destroy()
        ttk.Button(footer, text="▶ Запустить выбранные", command=start_selected).pack(side="right", padx=(8, 0))

    def open_feed_settings(self):
        import tkinter as tk
        from tkinter import ttk, messagebox
        import json

        title = "\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438 \u043b\u0435\u043d\u0442\u044b"
        try:
            current = load_feed_settings()
        except Exception as exc:
            messagebox.showerror(title, "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u043d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438:\n" + str(exc))
            return

        window = tk.Toplevel(self.root)
        window.title(title)
        window.geometry("680x760")
        window.minsize(600, 650)
        window.transient(self.root)
        window.grab_set()

        outer = ttk.Frame(window, padding=16)
        outer.pack(fill="both", expand=True)
        canvas = tk.Canvas(outer, highlightthickness=0, borderwidth=0)
        scrollbar = ttk.Scrollbar(outer, orient="vertical", command=canvas.yview)
        frame = ttk.Frame(canvas, padding=(4, 4, 12, 12))
        frame.bind("<Configure>", lambda _e: canvas.configure(scrollregion=canvas.bbox("all")))
        canvas_window = canvas.create_window((0, 0), window=frame, anchor="nw")
        canvas.configure(yscrollcommand=scrollbar.set)
        canvas.bind("<Configure>", lambda e: canvas.itemconfigure(canvas_window, width=e.width))
        canvas.pack(side="left", fill="both", expand=True)
        scrollbar.pack(side="right", fill="y")

        ttk.Label(frame, text=title.upper(), font=("Segoe UI", 14, "bold")).pack(anchor="w", pady=(0, 14))
        replies_var = tk.BooleanVar(value=current.get("skip_replies_inside_threads", True))
        media_var = tk.BooleanVar(value=current.get("skip_posts_with_media", True))
        length_var = tk.StringVar(value=str(current.get("minimum_text_length", 35)))

        ttk.Checkbutton(
            frame,
            text="\u041f\u0440\u043e\u043f\u0443\u0441\u043a\u0430\u0442\u044c \u043e\u0442\u0432\u0435\u0442\u044b \u0432\u043d\u0443\u0442\u0440\u0438 \u0447\u0443\u0436\u0438\u0445 \u0432\u0435\u0442\u043e\u043a",
            variable=replies_var
        ).pack(anchor="w", pady=5)
        ttk.Checkbutton(
            frame,
            text="\u041f\u0440\u043e\u043f\u0443\u0441\u043a\u0430\u0442\u044c \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u0438 \u0441 \u0444\u043e\u0442\u043e \u0438 \u0432\u0438\u0434\u0435\u043e",
            variable=media_var
        ).pack(anchor="w", pady=5)

        ttk.Label(frame, text="\u041c\u0438\u043d\u0438\u043c\u0430\u043b\u044c\u043d\u0430\u044f \u0434\u043b\u0438\u043d\u0430 \u0442\u0435\u043a\u0441\u0442\u0430:").pack(anchor="w", pady=(12, 4))
        ttk.Spinbox(frame, from_=0, to=10000, increment=5, textvariable=length_var, width=10).pack(anchor="w")
        ttk.Label(frame, text="\u041d\u043e\u043b\u044c \u043e\u0442\u043a\u043b\u044e\u0447\u0430\u0435\u0442 \u0444\u0438\u043b\u044c\u0442\u0440 \u0434\u043b\u0438\u043d\u044b.", foreground="gray").pack(anchor="w", pady=(4, 12))

        ttk.Label(frame, text="\u0422\u0435\u043c\u0430\u0442\u0438\u043a\u0430 / SEO-\u0441\u043b\u043e\u0432\u0430 (\u0434\u043e 100):", font=("Segoe UI", 10, "bold")).pack(anchor="w", pady=(4, 4))
        ttk.Label(frame, text="\u041e\u0434\u043d\u043e \u0441\u043b\u043e\u0432\u043e \u0438\u043b\u0438 \u0444\u0440\u0430\u0437\u0430 \u043d\u0430 \u0441\u0442\u0440\u043e\u043a\u0443. \u0415\u0441\u043b\u0438 \u0441\u043f\u0438\u0441\u043e\u043a \u043d\u0435 \u043f\u0443\u0441\u0442\u043e\u0439, \u043f\u0440\u043e\u0439\u0434\u0443\u0442 \u0442\u043e\u043b\u044c\u043a\u043e \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u0438 \u0441 \u0445\u043e\u0442\u044f \u0431\u044b \u043e\u0434\u043d\u0438\u043c \u0441\u043e\u0432\u043f\u0430\u0434\u0435\u043d\u0438\u0435\u043c.").pack(anchor="w", pady=(0, 5))
        seo_text = tk.Text(frame, height=7, width=68, wrap="word", undo=True)
        seo_text.pack(fill="x")
        seo_text.insert("1.0", "\n".join(current.get("seo_keywords", [])))

        ttk.Label(frame, text="\u0421\u0442\u043e\u043f-\u0441\u043b\u043e\u0432\u0430:", font=("Segoe UI", 10, "bold")).pack(anchor="w", pady=(12, 4))
        ttk.Label(frame, text="\u041e\u0434\u043d\u043e \u0441\u043b\u043e\u0432\u043e \u0438\u043b\u0438 \u0444\u0440\u0430\u0437\u0430 \u043d\u0430 \u0441\u0442\u0440\u043e\u043a\u0443. \u0415\u0441\u043b\u0438 \u043e\u043d\u0430 \u0432\u0441\u0442\u0440\u0435\u0447\u0430\u0435\u0442\u0441\u044f \u0432 \u0442\u0435\u043a\u0441\u0442\u0435, \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044f \u043f\u0440\u043e\u043f\u0443\u0441\u043a\u0430\u0435\u0442\u0441\u044f.").pack(anchor="w", pady=(0, 5))
        stop_text = tk.Text(frame, height=6, width=68, wrap="word", undo=True)
        stop_text.pack(fill="x")
        stop_text.insert("1.0", "\n".join(current.get("stop_words", [])))

        def save_settings():
            try:
                length = int(length_var.get())
                if not 0 <= length <= 10000:
                    raise ValueError("\u0414\u043e\u043f\u0443\u0441\u0442\u0438\u043c\u043e \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u0435 \u043e\u0442 0 \u0434\u043e 10000.")
                seo_keywords = _normalize_terms(seo_text.get("1.0", "end-1c"), limit=100)
                stop_words = _normalize_terms(stop_text.get("1.0", "end-1c"))
                data = {
                    "skip_replies_inside_threads": replies_var.get(),
                    "skip_posts_with_media": media_var.get(),
                    "minimum_text_length": length,
                    "seo_keywords": seo_keywords,
                    "stop_words": stop_words,
                }
                SETTINGS_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                self.log_event("\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438 \u043b\u0435\u043d\u0442\u044b \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u044b.")
                self.footer.configure(text="\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438 \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u044b. \u041e\u043d\u0438 \u043f\u0440\u0438\u043c\u0435\u043d\u044f\u0442\u0441\u044f \u043f\u0440\u0438 \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0435\u043c \u0441\u043a\u0430\u043d\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u0438.")
                window.destroy()
                messagebox.showinfo(title, "\u0418\u0437\u043c\u0435\u043d\u0435\u043d\u0438\u044f \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u044b. \u041e\u043d\u0438 \u043f\u0440\u0438\u043c\u0435\u043d\u044f\u0442\u0441\u044f \u043f\u0440\u0438 \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0435\u043c \u0441\u043a\u0430\u043d\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u0438.")
            except Exception as exc:
                messagebox.showerror(title, "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0441\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c \u043d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438:\n" + str(exc))

        buttons = ttk.Frame(frame)
        buttons.pack(fill="x", pady=(12, 4))
        ttk.Button(buttons, text="\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c", command=save_settings).pack(side="left", padx=(0, 8))
        ttk.Button(buttons, text="\u041e\u0442\u043c\u0435\u043d\u0430", command=window.destroy).pack(side="left")

    def protect_log(self, event):
        # Журнал нельзя редактировать, но можно выделять и копировать.
        if event.state & 0x4 and event.keysym.lower() in ("c", "a", "insert"):
            return None
        if event.keysym in ("Left", "Right", "Up", "Down", "Home", "End",
                             "Prior", "Next", "Shift_L", "Shift_R",
                             "Control_L", "Control_R"):
            return None
        return "break"

    def select_all_log(self, event=None):
        self.log.tag_add("sel", "1.0", "end-1c")
        self.log.mark_set("insert", "end-1c")
        self.log.see("insert")
        return "break"

    def copy_selected_log(self, event=None):
        try:
            text = self.log.get("sel.first", "sel.last")
        except Exception:
            text = self.log.get("1.0", "end-1c")
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        self.root.update()
        return "break"

    def copy_log(self):
        text = self.log.get("1.0", "end-1c")
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        self.root.update()
        messagebox.showinfo("Журнал скопирован",
                            "Весь журнал скопирован. Теперь вставь его сюда сочетанием Ctrl+V.")

    def show_log_menu(self, event):
        menu = tk.Menu(self.root, tearoff=0,
                       bg="#111416", fg="#FFFFFF",
                       activebackground="#C41F48",
                       activeforeground="#FFFFFF")
        menu.add_command(label="Выделить всё", command=self.select_all_log)
        menu.add_command(label="Копировать выделенное",
                         command=self.copy_selected_log)
        menu.add_command(label="Копировать весь журнал", command=self.copy_log)
        menu.tk_popup(event.x_root, event.y_root)
        return "break"

    def log_event(self, message):
        try:
            if LIVE_MONITOR is not None:
                LIVE_MONITOR.handle_log(message)
        except Exception as monitor_error:
            print("FERIXDI LIVE log error:", type(monitor_error).__name__)
        stamp = datetime.now().strftime("%H:%M:%S")
        self.log.configure(state="normal")
        self.log.insert("end", f"[{stamp}] {message}\n")
        self.log.see("end")
        self.log.configure(state="disabled")

    def load_today_stats(self):
        today = datetime.now().strftime("%Y-%m-%d")
        try:
            with sqlite3.connect(DB_PATH) as db:
                row = db.execute(
                    "SELECT generated,saved,skipped,errors,sent FROM app_daily_stats WHERE day=?",
                    (today,)
                ).fetchone()
            if row:
                for key, value in zip(("generated", "saved", "skipped", "errors", "sent"), row):
                    self.counters[key] = value
                self.refresh_stats()
        except Exception:
            pass

    def update_daily(self, field):
        today = datetime.now().strftime("%Y-%m-%d")
        allowed = {"generated", "saved", "skipped", "errors", "sent"}
        if field not in allowed:
            return
        with sqlite3.connect(DB_PATH) as db:
            db.execute("INSERT OR IGNORE INTO app_daily_stats(day) VALUES (?)", (today,))
            db.execute(f"UPDATE app_daily_stats SET {field}={field}+1 WHERE day=?", (today,))

    def refresh_stats(self):
        for key, label in self.stat_labels.items():
            label.configure(text=str(self.counters.get(key, 0)))

    def change_content_mode(self):
        mode = self.content_mode_var.get()
        save_content_mode(mode)
        label = "\u0422\u043e\u043b\u044c\u043a\u043e \u0442\u0435\u043a\u0441\u0442" if mode == "text" else "\u0422\u0435\u043a\u0441\u0442 + \u0444\u043e\u0442\u043e"
        self.log_event(f"\u0412\u044b\u0431\u0440\u0430\u043d \u0440\u0435\u0436\u0438\u043c: {label}.")
        if self.running:
            self.log_event(
                "\u041d\u043e\u0432\u044b\u0439 \u0440\u0435\u0436\u0438\u043c \u043f\u0440\u0438\u043c\u0435\u043d\u0438\u0442\u0441\u044f \u043f\u0440\u0438 \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0435\u043c \u0437\u0430\u043f\u0443\u0441\u043a\u0435 \u0441\u043a\u0430\u043d\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u044f."
            )

    def start(self):
        global worker
        if worker and worker.is_alive():
            return
        stop_event.clear()
        pause_event.clear()
        self.running = True
        self.paused = False
        self.active_account_ids = {int(load_accounts_config()["active_id"])}
        self.account_statuses = {}
        self.start_btn.configure(state="disabled")
        self.pause_btn.configure(state="normal", text="Ⅱ Пауза")
        self.stop_btn.configure(state="normal")
        self.status_label.configure(text="● РАБОТАЕТ", fg="#6CA9D4")
        self.progress.configure(value=0)
        self.progress_text.configure(text="Подключение и начало нового цикла…")
        content_mode = self.content_mode_var.get()
        worker = threading.Thread(
            target=scan_worker,
            args=(None, content_mode),
            daemon=True
        )
        worker.start()
        self.log_event("Запуск сканирования.")

    def start_accounts(self, account_ids):
        global worker
        account_ids = sorted(set(int(i) for i in account_ids))
        if not account_ids:
            return
        if worker and worker.is_alive():
            messagebox.showwarning("Сканирование уже запущено", "Сначала останови текущий запуск.")
            return
        stop_event.clear()
        pause_event.clear()
        self.running = True
        self.paused = False
        self.active_account_ids = set(account_ids)
        self.account_statuses = {i: "Запуск…" for i in account_ids}
        self.start_btn.configure(state="disabled")
        self.pause_btn.configure(state="normal", text="Ⅱ Пауза")
        self.stop_btn.configure(state="normal")
        self.status_label.configure(text=f"● РАБОТАЕТ · аккаунтов: {len(account_ids)}", fg="#6CA9D4")
        self.progress.configure(value=0)
        self.progress_text.configure(text="Параллельный запуск профилей…")
        content_mode = self.content_mode_var.get()
        threads = [
            threading.Thread(
                target=scan_worker,
                args=(account_id, content_mode),
                daemon=True,
                name=f"threads-account-{account_id}"
            )
            for account_id in account_ids
        ]
        def run_all():
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        worker = threading.Thread(target=run_all, daemon=True, name="threads-multi-coordinator")
        worker.start()
        self.log_event("Параллельно запущены аккаунты: " + ", ".join(f"Аккаунт {i}" for i in account_ids) + ".")

    def toggle_pause(self):
        if not self.running:
            return
        if self.paused:
            pause_event.clear()
            self.paused = False
            self.pause_btn.configure(text="Ⅱ Пауза")
            self.status_label.configure(text="● РАБОТАЕТ", fg="#6CA9D4")
            self.log_event("Работа продолжена.")
        else:
            pause_event.set()
            self.paused = True
            self.pause_btn.configure(text="▶ Продолжить")
            self.status_label.configure(text="Ⅱ ПАУЗА", fg="#DFFF00")
            self.log_event("Пауза включена.")

    def stop(self):
        stop_event.set()
        pause_event.clear()
        self.status_label.configure(text="■ ОСТАНОВКА…", fg="#C41F48")
        self.log_event("Получена команда остановки.")

    def copy_comment(self):
        if not self.selected_comment:
            messagebox.showinfo("Нет ответа", "Сначала запусти сканирование и дождись ответа.")
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(self.selected_comment)
        self.log_event("Ответ скопирован в буфер обмена.")

    def open_post(self):
        if self.selected_url:
            webbrowser.open(self.selected_url)
        else:
            messagebox.showinfo("Нет ссылки", "У этой публикации не удалось определить ссылку.")

    def _browser_job_loop(self):
        """Process all browser jobs on one persistent FIFO worker."""
        while True:
            job = self.browser_jobs.get()
            kind = None
            payload = None

            try:
                if job is None:
                    return

                kind, payload = job

                if kind == "prepare":
                    self._prepare_reply_worker(*payload)

                elif kind == "publish":
                    self._publish_telegram_reply_worker(*payload)

                else:
                    print("Unknown browser job:", kind)

            except Exception as exc:
                message = f"{type(exc).__name__}: {str(exc)[:220]}"

                if kind == "publish" and payload:
                    post, result, item = payload
                    # Unexpected worker failure: do not risk a duplicate reply.
                    finish_action(item)
                    finish_actions_for_post(post)
                    events.put((
                        "publish_error",
                        {
                            "post": post,
                            "error": message,
                            "ambiguous": True,
                        },
                    ))

                elif kind == "prepare":
                    events.put((
                        "prepare_error",
                        {"message": message},
                    ))

                else:
                    print("Browser worker error:", message)

            finally:
                self.browser_jobs.task_done()

    def prepare_reply(self):
        """Open a Threads post and prepare the saved reply in the background."""
        if not self.selected_comment or not self.selected_url:
            messagebox.showinfo(
                "\u041d\u0435\u0442 \u043e\u0442\u0432\u0435\u0442\u0430",
                "\u0421\u043d\u0430\u0447\u0430\u043b\u0430 \u0434\u043e\u0436\u0434\u0438\u0441\u044c \u0433\u043e\u0442\u043e\u0432\u043e\u0433\u043e \u043e\u0442\u0432\u0435\u0442\u0430 \u0434\u043b\u044f \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u0438."
            )
            return

        post_url = self.selected_url
        reply_text = self.selected_comment
        image_src = getattr(self, "selected_image_src", "")
        account_id = int(
            getattr(self, "selected_account_id", 0)
            or load_accounts_config()["active_id"]
        )

        self.log_event("Threads: preparing the reply in the background.")

        try:
            self.browser_jobs.put((
                "prepare",
                (post_url, reply_text, account_id, image_src),
            ))
        except Exception as exc:
            messagebox.showerror(
                "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u043f\u0443\u0441\u0442\u0438\u0442\u044c \u043f\u043e\u0434\u0433\u043e\u0442\u043e\u0432\u043a\u0443",
                str(exc),
            )

    def _prepare_reply_worker(self, post_url, reply_text, account_id, image_src):
        """Browser-only work. This method must not access Tk widgets."""
        try:
            import asyncio
            from playwright.async_api import async_playwright

            cdp_url = f"http://127.0.0.1:{38748 if account_id == 1 else 9230 + account_id}"

            async def open_and_fill():
                async with async_playwright() as p:
                    browser = await p.chromium.connect_over_cdp(
                        cdp_url,
                        timeout=10000,
                    )

                    page = next(
                        (
                            pg for context in browser.contexts
                            for pg in context.pages
                            if "threads.com" in pg.url
                        ),
                        None,
                    )

                    if page is None:
                        raise RuntimeError(
                            "\u041d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430 \u0432\u043a\u043b\u0430\u0434\u043a\u0430 Threads \u0432 \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435. "
                            "\u041e\u0442\u043a\u0440\u043e\u0439 Threads \u0438 \u0432\u043e\u0439\u0434\u0438 \u0432 \u0430\u043a\u043a\u0430\u0443\u043d\u0442."
                        )

                    await page.goto(
                        post_url,
                        wait_until="domcontentloaded",
                        timeout=30000,
                    )
                    await page.wait_for_timeout(2000)

                    field = page.locator(
                        '[contenteditable="true"][aria-placeholder^="\u041e\u0442\u0432\u0435\u0442\u044c\u0442\u0435"]'
                    )

                    try:
                        await field.wait_for(state="visible", timeout=10000)
                    except Exception:
                        raise RuntimeError(
                            "\u041f\u043e\u043b\u0435 \u043e\u0442\u0432\u0435\u0442\u0430 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u043e. \u041f\u0440\u043e\u0432\u0435\u0440\u044c, \u0447\u0442\u043e \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044f "
                            "\u043e\u0442\u043a\u0440\u044b\u043b\u0430\u0441\u044c \u0438 Threads \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u043b\u0441\u044f."
                        )

                    if await field.count() != 1:
                        raise RuntimeError(
                            "\u041d\u0430\u0439\u0434\u0435\u043d\u043e \u043d\u0435\u0441\u043a\u043e\u043b\u044c\u043a\u043e \u043f\u043e\u043b\u0435\u0439 \u043e\u0442\u0432\u0435\u0442\u0430. \u0422\u0435\u043a\u0441\u0442 \u043d\u0435 \u0432\u0441\u0442\u0430\u0432\u043b\u0435\u043d, "
                            "\u0447\u0442\u043e\u0431\u044b \u0438\u0437\u0431\u0435\u0436\u0430\u0442\u044c \u043e\u0448\u0438\u0431\u043a\u0438."
                        )

                    await field.fill(reply_text)

                    if image_src:
                        await field.click()
                        await page.keyboard.press("Control+V")
                        await page.wait_for_timeout(1800)

                        attached = await page.locator('img[src^="blob:"]').count()
                        if attached < 1:
                            raise RuntimeError("Threads did not attach the copied image.")

                    if (await field.inner_text()).strip() != reply_text:
                        raise RuntimeError("Reply text changed during preparation.")

            with self.browser_action_lock:
                if image_src:
                    with IMAGE_PIPELINE_LOCK:
                        copy_flow_image_to_clipboard(image_src)
                        asyncio.run(open_and_fill())
                else:
                    asyncio.run(open_and_fill())

            events.put(("prepare_done", {}))

        except Exception as exc:
            events.put(("prepare_error", {"message": str(exc)[:500]}))

    def mark_sent(self):
        if not self.selected_comment or not self.selected_url:
            messagebox.showinfo("Нет ответа", "Сначала выбери подготовленный ответ.")
            return
        if not messagebox.askyesno(
            "Подтверждение",
            "Ты действительно опубликовал этот комментарий в Threads?"
        ):
            return
        today = datetime.now().strftime("%Y-%m-%d")
        with sqlite3.connect(DB_PATH) as db:
            db.execute("INSERT OR IGNORE INTO app_daily_stats(day) VALUES (?)", (today,))
            db.execute("UPDATE app_daily_stats SET sent=sent+1 WHERE day=?", (today,))
            db.execute(
                "UPDATE posts SET status='sent' WHERE post_key=?",
                (self.selected_url.split("?")[0],)
            )
        self.counters["sent"] += 1
        self.refresh_stats()
        self.log_event("Отправка отмечена пользователем после подтверждения в Threads.")

    def _send_draft_notification(self, post, result):
        """Send a Telegram draft notification without blocking the GUI."""
        sent = False
        error = ""
        try:
            sent = bool(send_draft(post, result))
        except Exception as exc:
            error = f"{type(exc).__name__}: {str(exc)[:180]}"

        events.put((
            "telegram_draft_sent",
            {"sent": sent, "error": error, "post": post, "result": result},
        ))

    def process_events(self):
        try:
            while True:
                kind, data = events.get_nowait()
                if kind == "log":
                    prefix = f"[Аккаунт {data['account_id']}] " if data.get("account_id") else ""
                    self.log_event(prefix + data["message"])
                elif kind == "status":
                    account_id = data.get("account_id")
                    if account_id:
                        self.account_statuses[int(account_id)] = data["text"]
                    active = sorted(self.active_account_ids)
                    if len(active) > 1:
                        details = " | ".join(f"Аккаунт {i}: {self.account_statuses.get(i, 'Работает')}" for i in active)
                        self.footer.configure(text=details[:500])
                    else:
                        self.footer.configure(text=data["text"])
                elif kind == "found_batch":
                    self.counters["found"] += data["count"]
                    self.progress_text.configure(text=f"Текущий проход: найдено {data['count']} элементов")
                    self.progress.configure(value=0)
                    self.refresh_stats()
                elif kind == "checked":
                    self.counters["checked"] += 1
                    self.refresh_stats()
                elif kind == "eligible":
                    self.counters["eligible"] += 1
                    self.refresh_stats()
                elif kind == "skipped":
                    self.counters["skipped"] += 1
                    self.update_daily("skipped")
                    self.log_event(data["message"])
                    self.refresh_stats()
                elif kind == "error":
                    self.counters["errors"] += 1
                    self.update_daily("errors")
                    self.log_event(data["message"])
                    self.refresh_stats()
                elif kind == "draft":
                    post, result = data["post"], data["result"]
                    self.selected_url = post["url"]
                    self.selected_account_id = int(post.get("account_id") or load_accounts_config()["active_id"])
                    self.selected_author = post["author"]
                    self.selected_comment = result["comment"]
                    self.selected_image_src = result.get("flow_image_src", "")
                    self.selected_image_path = result.get("image_path", "")
                    self.selected_category = result["label"]
                    self.counters["generated"] += 1
                    self.counters["saved"] += 1
                    self.update_daily("generated")
                    self.update_daily("saved")
                    self.post_label.configure(
                        text=f"@{post['author']}\\n{post['url']}\\nСтиль: {result['label']}"
                    )
                    self.comment.configure(state="normal")
                    self.comment.delete("1.0", "end")
                    self.comment.insert("1.0", result["comment"])
                    self.comment.configure(state="disabled")
                    account_prefix = f"[Аккаунт {post.get('account_id')}] " if post.get("account_id") else ""
                    self.log_event(f"{account_prefix}Ответ сохранён. Автор: @{post['author']}.")
                    self.refresh_stats()
                    threading.Thread(
                        target=self._send_draft_notification,
                        args=(post, result),
                        daemon=True,
                    ).start()
                elif kind == "telegram_draft_sent":
                    if data.get("sent"):
                        self.log_event(
                            "\u0423\u0432\u0435\u0434\u043e\u043c\u043b\u0435\u043d\u0438\u0435 \u043e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u043e \u0432 Telegram."
                        )
                    else:
                        detail = data.get("error", "")
                        suffix = f" ({detail})" if detail else ""
                        self.log_event(
                            "Telegram: notification was not sent." + suffix
                        )
                    post = data.get("post")
                    result = data.get("result")
                    if post and result:
                        self.schedule_autopublish(post, result)
                elif kind == "prepare_done":
                    self.log_event(
                        "\u041f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044f Threads \u043e\u0442\u043a\u0440\u044b\u0442\u0430, \u043e\u0442\u0432\u0435\u0442 \u0432\u0441\u0442\u0430\u0432\u043b\u0435\u043d. "
                        "\u041f\u0440\u043e\u0432\u0435\u0440\u044c \u0442\u0435\u043a\u0441\u0442 \u0438 \u043e\u0442\u043f\u0440\u0430\u0432\u044c \u0432\u0440\u0443\u0447\u043d\u0443\u044e."
                    )
                elif kind == "prepare_error":
                    message = data.get("message", "Unknown error")
                    self.log_event("Threads preparation error: " + message[:220])
                    messagebox.showerror(
                        "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043f\u043e\u0434\u0433\u043e\u0442\u043e\u0432\u0438\u0442\u044c \u043e\u0442\u0432\u0435\u0442",
                        message,
                    )
                elif kind == "publish_done":
                    if data.get("sent_increment"):
                        self.counters["sent"] = self.counters.get("sent", 0) + 1
                    self.refresh_stats()
                    post = data.get("post", {})
                    self.log_event(
                        f"Threads: reply confirmed for @{post.get('author', 'unknown')}. "
                        "Counter updated only after confirmation."
                    )
                elif kind == "publish_error":
                    if data.get("ambiguous"):
                        post = data.get("post", {})
                        post_url = (post.get("url") or "").strip()
                        post_key = post_url.split("?")[0].rstrip("/")
                        today = datetime.now().strftime("%Y-%m-%d")
                        sent_increment = False

                        if post_url:
                            with sqlite3.connect(DB_PATH) as db:
                                db.execute(
                                    "INSERT OR IGNORE INTO app_daily_stats(day) VALUES (?)",
                                    (today,),
                                )
                                updated = db.execute(
                                    "UPDATE posts SET status='sent' "
                                    "WHERE (post_key=? OR url=?) AND status!='sent'",
                                    (post_key, post_url),
                                )
                                if updated.rowcount:
                                    db.execute(
                                        "UPDATE app_daily_stats SET sent=sent+1 WHERE day=?",
                                        (today,),
                                    )
                                    sent_increment = True

                        if sent_increment:
                            self.counters["sent"] = self.counters.get("sent", 0) + 1

                        self.refresh_stats()
                        self.log_event(
                            f"Threads: \u043f\u0443\u0431\u043b\u0438\u043a\u0446\u0438\u044f \u0443\u0441\u043f\u0435\u0448\u043d\u043e \u043f\u0440\u043e\u0448\u043b\u0430 \u0434\u043b\u044f @{post.get('author', 'unknown')}."
                        )
                    else:
                        message = (
                            "Threads: publication error: "
                            + str(data.get("error", "unknown error"))[:220]
                        )
                        self.log_event(message)
                elif kind == "wait":
                    self.progress.configure(value=0)
                    self.progress_text.configure(text=f"Следующая генерация через {data['seconds']} сек.")
                elif kind == "countdown":
                    self.progress_text.configure(text=f"Пауза между генерациями: {data['seconds']} сек.")
                    self.progress.configure(value=100 * (1 - data["seconds"] / 90))
                elif kind == "fatal":
                    self.log_event("ОШИБКА: " + data["message"])
                    messagebox.showerror("FERIXDI THREADS AI", data["message"])
                elif kind == "finished":
                    finished_id = data.get("account_id")
                    if finished_id is not None:
                        self.active_account_ids.discard(int(finished_id))
                        self.account_statuses[int(finished_id)] = "Остановлен"
                    # A single worker finishing must not mark the whole multi-account run stopped.
                    if not self.active_account_ids:
                        self.running = False
                        self.paused = False
                        self.start_btn.configure(state="normal")
                        self.pause_btn.configure(state="disabled", text="Ⅱ Пауза")
                        self.stop_btn.configure(state="disabled")
                        self.status_label.configure(text="● ОСТАНОВЛЕНО", fg="#D0D0D0")
                        self.footer.configure(text="Остановлено · результаты сохранены в локальной базе")
                        self.log_event("Все запущенные аккаунты завершили работу.")
                    else:
                        self.status_label.configure(text=f"● РАБОТАЕТ · аккаунтов: {len(self.active_account_ids)}", fg="#6CA9D4")
                        details = " | ".join(f"Аккаунт {i}: {self.account_statuses.get(i, 'Работает')}" for i in sorted(self.active_account_ids))
                        self.footer.configure(text=details[:500])
        except queue.Empty:
            pass
        self.root.after(150, self.process_events)


    def publish_telegram_reply(self, post, result, item):
        """Start browser publishing without blocking Tkinter."""
        post_url = (post.get("url") or "").strip()
        reply_text = (result.get("comment") or "").strip()

        if not post_url or not reply_text:
            release_action(item)
            self.log_event(
                "Telegram: publication cancelled because the post or reply is missing."
            )
            return

        self.log_event(
            f"Threads: background publication started for @{post.get('author', 'unknown')}."
        )

        try:
            self.browser_jobs.put((
                "publish",
                (post, result, item),
            ))
        except Exception as exc:
            release_action(item)
            self.log_event(
                f"Threads: could not start publication worker: {str(exc)[:180]}"
            )

    def _publish_telegram_reply_worker(self, post, result, item):
        """Publish a reply and update counters only after a visible confirmation."""
        import asyncio
        from playwright.async_api import async_playwright

        post_url = (post.get("url") or "").strip()
        reply_text = (result.get("comment") or "").strip()
        image_src = (result.get("flow_image_src") or "").strip()
        account_id = int(post.get("account_id") or load_accounts_config()["active_id"])
        cdp_url = f"http://127.0.0.1:{38748 if account_id == 1 else 9230 + account_id}"

        if not post_url or not reply_text:
            release_action(item)
            events.put((
                "publish_error",
                {
                    "post": post,
                    "error": "Post URL or reply text is missing.",
                    "ambiguous": False,
                },
            ))
            return

        publish_attempted = False

        async def publish():
            nonlocal publish_attempted
            async with async_playwright() as p:
                browser = await p.chromium.connect_over_cdp(
                    cdp_url,
                    timeout=10000
                )

                page = next(
                    (
                        pg for context in browser.contexts
                        for pg in context.pages
                        if "threads.com" in pg.url
                    ),
                    None
                )
                if page is None:
                    raise RuntimeError("Не удалось найти открытую вкладку Threads в подключённом браузере.")

                await page.goto(
                    post_url,
                    wait_until="domcontentloaded",
                    timeout=30000
                )
                await page.wait_for_timeout(1800)

                # Stored post text contains author and timestamp as its first two lines.
                post_lines = [
                    line.strip()
                    for line in (post.get("text") or "").splitlines()
                    if line.strip()
                ]
                author_name = (post.get("author") or "").strip().lstrip("@")

                if post_lines and post_lines[0].lstrip("@") == author_name:
                    post_lines = post_lines[2:] if len(post_lines) > 2 else post_lines[1:]

                target_text = " ".join(" ".join(post_lines).split())
                target_snippet = target_text[:55]
                post_id = post_url.split("/post/")[-1].split("?")[0]

                if len(target_snippet) < 15 or not post_id:
                    raise RuntimeError("Could not identify source post text or ID; cancelled.")

                fields_selector = '[contenteditable="true"][role="textbox"]'
                publish_label = ''.join(map(chr, [1054, 1087, 1091, 1073, 1083, 1080, 1082, 1086, 1074, 1072, 1090, 1100]))

                async def inspect_editors():
                    current_fields = page.locator(fields_selector)
                    found = []

                    for index in range(await current_fields.count()):
                        candidate = current_fields.nth(index)
                        if not await candidate.is_visible():
                            continue

                        info = await candidate.evaluate(
                            """(el, args) => {
                                const normalize = value =>
                                    (value || "").replace(new RegExp(String.fromCharCode(92) + "s+", "g"), " ").trim();

                                let node = el.parentElement;
                                let depth = 1;
                                let postMatch = false;
                                let postLinkDepth = -1;
                                let publishDepth = -1;
                                let imageCount = 0;

                                while (node && depth <= 12) {
                                    const text = normalize(node.innerText);

                                    if (text.includes(args.snippet)) {
                                        postMatch = true;
                                    }

                                    if (postLinkDepth < 0) {
                                        const links = Array.from(
                                            node.querySelectorAll('a[href*="/post/"]')
                                        );
                                        if (links.some(a =>
                                            (a.getAttribute("href") || "").includes(args.postId)
                                        )) {
                                            postLinkDepth = depth;
                                            postMatch = true;
                                        }
                                    }

                                    if (publishDepth < 0) {
                                        const buttons = Array.from(
                                            node.querySelectorAll('[role="button"]')
                                        );
                                        if (buttons.some(b =>
                                            normalize(b.innerText) === args.publishLabel
                                        )) {
                                            publishDepth = depth;
                                            imageCount = Array.from(
                                                node.querySelectorAll('img[src^="blob:"]')
                                            ).filter(img =>
                                                img.naturalWidth >= 512 &&
                                                img.naturalHeight >= 512
                                            ).length;
                                        }
                                    }

                                    node = node.parentElement;
                                    depth++;
                                }

                                return {
                                    text: normalize(el.innerText),
                                    postMatch,
                                    postLinkDepth,
                                    publishDepth,
                                    imageCount
                                };
                            }""",
                            {
                                "snippet": target_snippet,
                                "postId": post_id,
                                "publishLabel": publish_label
                            }
                        )

                        info["index"] = index
                        found.append(info)

                    return found

                editor_info = await inspect_editors()

                # Find the inline editor that belongs to the exact post URL.
                inline_candidates = [
                    item for item in editor_info
                    if item["postMatch"] and item["postLinkDepth"] > 0
                ]

                if len(inline_candidates) != 1:
                    editor_debug = [
                        {
                            "index": item.get("index"),
                            "postMatch": item.get("postMatch"),
                            "postCardDepth": item.get("postCardDepth", -1),
                            "postLinkDepth": item.get("postLinkDepth", -1),
                            "postMatchDepth": item.get("postMatchDepth", -1),
                            "text": (item.get("text") or "")[:35],
                        }
                        for item in editor_info
                    ]
                    raise RuntimeError(
                        "Could not uniquely identify target post card; cancelled. "
                        f"candidate_count={len(inline_candidates)}; "
                        f"snippet={target_snippet[:40]!r}; editors={editor_debug}"
                    )

                inline_info = inline_candidates[0]
                inline_field = page.locator(fields_selector).nth(inline_info["index"])
                post_card = inline_field.locator(
                    f"xpath=ancestor::*[{inline_info['postLinkDepth']}]"
                )

                # Do not duplicate a reply that is already published in the target card.
                post_card_text = (await post_card.inner_text()).strip()
                if reply_text and reply_text in post_card_text:
                    raise RuntimeError(
                        "This reply is already visible in the target post; duplicate cancelled."
                    )

                # Select the expanded composer, not the compact inline editor.
                modal_candidates = [
                    item for item in editor_info
                    if item["publishDepth"] > 0
                ]

                exact_drafts = [
                    item for item in modal_candidates
                    if item["text"] == reply_text
                ]

                if len(exact_drafts) == 1:
                    selected = exact_drafts[0]
                elif len(modal_candidates) == 1:
                    selected = modal_candidates[0]
                elif len(modal_candidates) > 1:
                    raise RuntimeError(
                        "Multiple expanded reply composers found; cancelled."
                    )
                else:
                    # Open the expanded composer from the inline field.
                    expand_label = ''.join(map(chr, [1056, 1072, 1079, 1074, 1077, 1088, 1085, 1091, 1090, 1100, 32, 1082, 1086, 1085, 1089, 1090, 1088, 1091, 1082, 1090, 1086, 1088]))
                    expand_button = post_card.locator(
                        f'[role="button"][aria-label="{expand_label}"]'
                    )
                    if await expand_button.count() != 1:
                        raise RuntimeError("Reply composer expand button not found uniquely.")
                    if not await expand_button.first.is_visible():
                        raise RuntimeError("Reply composer expand button is not visible.")
                    try:
                        await expand_button.first.click(timeout=1800)
                    except Exception:
                        # Threads attachment toolbar can intercept pointer clicks.
                        # DOM click invokes the same control without clicking Publish.
                        await expand_button.first.evaluate('(el) => el.click()')
                    await page.wait_for_timeout(1200)

                    editor_info = await inspect_editors()
                    modal_candidates = [
                        item for item in editor_info
                        if item["publishDepth"] > 0
                    ]
                    exact_drafts = [
                        item for item in modal_candidates
                        if item["text"] == reply_text
                    ]

                    if len(exact_drafts) == 1:
                        selected = exact_drafts[0]
                    elif len(modal_candidates) == 1:
                        selected = modal_candidates[0]
                    else:
                        raise RuntimeError(
                            "Expanded composer was not uniquely identified; cancelled."
                        )

                field = page.locator(fields_selector).nth(selected["index"])
                composer = field.locator(
                    f"xpath=ancestor::div[{selected['publishDepth']}]"
                )

                current_text = (await field.inner_text()).strip()
                if current_text and current_text != reply_text:
                    raise RuntimeError(
                        "The expanded composer contains different text; it was not changed."
                    )

                if not current_text:
                    await field.fill(reply_text)

                if (await field.inner_text()).strip() != reply_text:
                    raise RuntimeError("Reply text verification failed; cancelled.")

                if image_src:
                    async def composer_image_count():
                        return await composer.locator('img[src^="blob:"]').evaluate_all(
                            """imgs => imgs.filter(
                                img => img.naturalWidth >= 512 &&
                                       img.naturalHeight >= 512
                            ).length"""
                        )

                    attached_count = await composer_image_count()

                    if attached_count < 1:
                        await field.click()
                        await page.keyboard.press("Control+V")
                        await page.wait_for_timeout(1800)
                        attached_count = await composer_image_count()

                    if attached_count < 1:
                        raise RuntimeError(
                            "Flow image is not attached to the selected reply composer; cancelled."
                        )

                    if (await field.inner_text()).strip() != reply_text:
                        raise RuntimeError(
                            "Reply text changed after image insertion; cancelled."
                        )

                # Find Publish only inside the selected expanded composer.
                role_buttons = composer.locator('[role="button"]')
                publish_candidates = []

                for index in range(await role_buttons.count()):
                    candidate = role_buttons.nth(index)
                    if not await candidate.is_visible():
                        continue
                    if (await candidate.inner_text()).strip() != publish_label:
                        continue
                    if await candidate.get_attribute("aria-disabled") == "true":
                        continue
                    publish_candidates.append(candidate)

                if len(publish_candidates) != 1:
                    raise RuntimeError(
                        "Publish button was not unique inside the selected composer; cancelled."
                    )

                publish_attempted = True
                await publish_candidates[0].click(timeout=10000)

                # Confirm the reply appeared in the target post and the composer closed.
                confirmed = False
                confirmation_checks = 60 if image_src else 30

                for _ in range(confirmation_checks):
                    await page.wait_for_timeout(500)

                    try:
                        updated_card_text = (await post_card.inner_text()).strip()
                    except Exception:
                        updated_card_text = ""

                    current_info = await inspect_editors()
                    modal_still_open = any(
                        item["postMatch"]
                        and item["publishDepth"] > 0
                        and item["text"] == reply_text
                        for item in current_info
                    )

                    if reply_text in updated_card_text and not modal_still_open:
                        confirmed = True
                        break

                if not confirmed:
                    raise RuntimeError(
                        "Threads did not confirm the reply in the target post. "
                        "Check manually before retrying."
                    )

                await page.goto(
                    "https://www.threads.com/",
                    wait_until="domcontentloaded",
                    timeout=30000
                )
                await page.wait_for_timeout(2500)
                return True

        try:
            if image_src:
                with self.browser_action_lock:
                    with IMAGE_PIPELINE_LOCK:
                        copy_flow_image_to_clipboard(image_src)
                        asyncio.run(publish())
            else:
                with self.browser_action_lock:
                    asyncio.run(publish())

            # Update the database only after Threads visibly confirms the reply.
            today = datetime.now().strftime("%Y-%m-%d")
            post_key = (post_url.split("?")[0]).rstrip("/")
            sent_increment = False

            with sqlite3.connect(DB_PATH) as db:
                db.execute(
                    "INSERT OR IGNORE INTO app_daily_stats(day) VALUES (?)",
                    (today,),
                )
                updated = db.execute(
                    "UPDATE posts SET status='sent' "
                    "WHERE (post_key=? OR url=?) AND status!='sent'",
                    (post_key, post_url),
                )
                if updated.rowcount:
                    db.execute(
                        "UPDATE app_daily_stats SET sent=sent+1 WHERE day=?",
                        (today,),
                    )
                    sent_increment = True

            finish_action(item)
            finish_actions_for_post(post)

            events.put((
                "publish_done",
                {
                    "post": post,
                    "sent_increment": sent_increment,
                },
            ))

        except Exception as exc:
            if publish_attempted:
                # A click may have reached Threads even if confirmation timed out.
                # Remove the Telegram actions to prevent an accidental duplicate.
                finish_action(item)
                finish_actions_for_post(post)
            else:
                release_action(item)

            events.put((
                "publish_error",
                {
                    "post": post,
                    "error": str(exc)[:220],
                    "ambiguous": bool(publish_attempted),
                },
            ))



    def schedule_autopublish(self, post, result):
        key = (post.get("url") or "").strip()
        if not key or key in self.autopublish_pending:
            return

        token = {
            "post": post,
            "result": result,
            "cancelled": False,
            "publishing": False,
        }
        self.autopublish_pending[key] = token
        self.log_event("AUTO: scheduled for 5 seconds.")

        def run_publish():
            pending = self.autopublish_pending.get(key)
            if pending is None:
                return
            if pending.get("cancelled"):
                self.autopublish_pending.pop(key, None)
                self.log_event("AUTO: cancelled before publication.")
                return
            if pending.get("publishing"):
                return
            pending["publishing"] = True
            self.log_event("AUTO: timer elapsed; queueing publication.")
            self.telegram_actions.put(("autopublish", pending))

        self.root.after(5000, run_publish)


    def cancel_autopublish(self, post):
        key = (post.get("url") or "").strip()
        pending = self.autopublish_pending.get(key)
        if pending is not None:
            pending["cancelled"] = True
            self.log_event("AUTO: cancellation requested.")


    def process_telegram_actions(self):
        try:
            while True:
                action, item = self.telegram_actions.get_nowait()
                post = item.get("post", {})
                result = item.get("result", {})

                if action == "autopublish":
                    key = (post.get("url") or "").strip()
                    pending = self.autopublish_pending.get(key)
                    self.log_event("AUTO: publication task received by queue handler.")
                    if item.get("cancelled") or pending is None or pending.get("cancelled"):
                        self.autopublish_pending.pop(key, None)
                        self.log_event("AUTO: publication cancelled before browser action.")
                    else:
                        self.autopublish_pending.pop(key, None)
                        self.publish_telegram_reply(post, result, item)

                elif action in ("prepare", "publish"):
                    self.selected_url = post.get("url", "")
                    self.selected_author = post.get("author", "")
                    self.selected_comment = result.get("comment", "")
                    self.selected_image_src = result.get("flow_image_src", "")
                    self.selected_image_path = result.get("image_path", "")
                    self.selected_category = result.get("label", "")

                    self.post_label.configure(
                        text=f"@{self.selected_author} | "
                             
                             f"{self.selected_url}\\n"
                             f"Style: {self.selected_category}"
                    )
                    self.comment.configure(state="normal")
                    self.comment.delete("1.0", "end")
                    self.comment.insert("1.0", self.selected_comment)
                    self.comment.configure(state="disabled")

                    if action == "prepare":
                        self.prepare_reply()
                    else:
                        self.publish_telegram_reply(post, result, item)

                elif action == "skip":
                    self.cancel_autopublish(post)
                    post_key = post.get("key")
                    if post_key:
                        with sqlite3.connect(DB_PATH) as db:
                            db.execute(
                                "UPDATE posts SET status='skip' "
                                "WHERE post_key=? AND status='draft'",
                                (post_key,)
                            )
                    finish_action(item)
                    self.log_event("Reply skipped via Telegram.")

        except queue.Empty:
            pass
        except Exception as exc:
            self.log_event(
                f"Telegram command processing error: {str(exc)[:180]}"
            )
        finally:
            try:
                self.root.after(200, self.process_telegram_actions)
            except tk.TclError:
                pass

    def on_close(self):
        if self.running:
            if not messagebox.askyesno("Выход", "Остановить сканирование и закрыть приложение?"):
                return
            stop_event.set()
            pause_event.clear()
        self.root.destroy()

def main():
    init_db()
    root = tk.Tk()
    ThreadsApp(root)
    root.mainloop()

if __name__ == "__main__":
    main()
