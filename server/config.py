from __future__ import annotations

import json
import os
from pathlib import Path

DATA_DIR = Path(os.getenv("FERIXDI_DATA_DIR", "/data"))
ACCOUNTS_FILE = DATA_DIR / "accounts.json"
ACCOUNTS_DIR = DATA_DIR / "threads_accounts"
INTERVALS = (30, 35, 25, 34)
AUTOPUBLISH_DELAY = max(0, int(os.getenv("AUTOPUBLISH_DELAY_SECONDS", "5")))
BROWSER_HEADLESS = os.getenv("BROWSER_HEADLESS", "0").lower() in {"1", "true", "yes"}
# A single Chromium context is the practical safety limit on Render Free (512 MiB).
MAX_BROWSER_WORKERS = max(1, min(5, int(os.getenv("MAX_BROWSER_WORKERS", "1"))))

DEFAULT_SETTINGS = {
    "skip_replies_inside_threads": True,
    "skip_posts_with_media": True,
    "minimum_text_length": 35,
    "seo_keywords": [],
    "stop_words": [],
}


def ensure_data_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ACCOUNTS_DIR.mkdir(parents=True, exist_ok=True)


def get_accounts() -> list[dict]:
    ensure_data_dirs()
    if not ACCOUNTS_FILE.exists():
        default = {"accounts": [{"id": 1, "name": "Аккаунт 1", "enabled": True}]}
        ACCOUNTS_FILE.write_text(json.dumps(default, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        data = json.loads(ACCOUNTS_FILE.read_text(encoding="utf-8-sig"))
        items = data.get("accounts", []) if isinstance(data, dict) else []
        accounts = []
        for item in items:
            if not isinstance(item, dict):
                continue
            account_id = int(item.get("id", 0))
            if account_id < 1 or account_id > 5:
                continue
            accounts.append({
                "id": account_id,
                "name": str(item.get("name") or f"Аккаунт {account_id}")[:40],
                "enabled": bool(item.get("enabled", True)),
            })
        return sorted(accounts, key=lambda x: x["id"])
    except (OSError, ValueError, TypeError):
        return [{"id": 1, "name": "Аккаунт 1", "enabled": True}]


def load_feed_settings(account_id: int) -> dict:
    folder = ACCOUNTS_DIR / f"account_{int(account_id)}"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "feed_settings.json"
    if not path.exists():
        path.write_text(json.dumps(DEFAULT_SETTINGS, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        raw = {}
    raw = raw if isinstance(raw, dict) else {}
    return {
        "skip_replies_inside_threads": bool(raw.get("skip_replies_inside_threads", True)),
        "skip_posts_with_media": bool(raw.get("skip_posts_with_media", True)),
        "minimum_text_length": max(0, min(10000, int(raw.get("minimum_text_length", 35)))),
        "seo_keywords": normalize_terms(raw.get("seo_keywords", []), limit=100),
        "stop_words": normalize_terms(raw.get("stop_words", []), limit=500),
    }


def normalize_terms(value, limit=None):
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
