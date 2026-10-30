from pathlib import Path
import os
import threading
import time
import requests
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("FERIXDI_DATA_DIR") or ROOT)
ENV_FILE = DATA_DIR / ".env"
load_dotenv(ENV_FILE)

TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "").strip()
API = f"https://api.telegram.org/bot{TOKEN}" if TOKEN else ""

ACTIONS = {}
ACTIONS_LOCK = threading.Lock()
NEXT_ID = 1
POLLING_STARTED = False


def send_draft(post, result):
    global NEXT_ID

    if not TOKEN or not CHAT_ID:
        print("Telegram: token/chat ID missing")
        return False

    text = (
        f"🧵 Новый ответ для Threads\n\n"
        f"Автор: @{post.get('author', 'unknown')}\n"
        f"Лайки: {post.get('likes', '?')}\n\n"
        f"Публикация:\n{post.get('text', '')[:1800]}\n\n"
        f"Готовый комментарий:\n{result.get('comment', '')}"
    )

    with ACTIONS_LOCK:
        action_id = str(NEXT_ID)
        NEXT_ID += 1
        ACTIONS[action_id] = {
            "post": post,
            "result": result,
            "created": time.time(),
            "busy": False,
        }

    keyboard = {
        "inline_keyboard": [
            [
                {"text": "Опубликовать", "callback_data": f"publish:{action_id}"},
                {"text": "Пропустить", "callback_data": f"skip:{action_id}"},
            ],
            [
                {
                    "text": "Открыть публикацию",
                    "url": post.get("url", "https://www.threads.com/")
                }
            ],
        ]
    }

    try:
        response = requests.post(
            f"{API}/sendMessage",
            json={
                "chat_id": CHAT_ID,
                "text": text[:4000],
                "reply_markup": keyboard,
                "disable_web_page_preview": True,
            },
            timeout=15,
        )
        data = response.json()
        if not data.get("ok"):
            print("Telegram send failed:", data.get("description", "unknown error"))
            with ACTIONS_LOCK:
                ACTIONS.pop(action_id, None)
            return False
        return True
    except (requests.RequestException, ValueError) as exc:
        print("Telegram send error:", type(exc).__name__)
        with ACTIONS_LOCK:
            ACTIONS.pop(action_id, None)
        return False


def start_polling(action_queue):
    global POLLING_STARTED

    if not TOKEN or not CHAT_ID:
        print("Telegram polling disabled: configuration missing")
        return

    with ACTIONS_LOCK:
        if POLLING_STARTED:
            return
        POLLING_STARTED = True

    def poll():
        offset = 0
        while True:
            try:
                response = requests.get(
                    f"{API}/getUpdates",
                    params={"offset": offset, "timeout": 20},
                    timeout=25,
                )
                data = response.json()
                if not data.get("ok"):
                    time.sleep(3)
                    continue

                for update in data.get("result", []):
                    offset = update["update_id"] + 1
                    callback = update.get("callback_query")
                    if not callback:
                        continue

                    callback_id = callback.get("id", "")
                    payload = callback.get("data", "")
                    parts = payload.split(":", 1)

                    if len(parts) != 2 or parts[0] not in ("publish", "skip"):
                        continue

                    action, action_id = parts
                    with ACTIONS_LOCK:
                        item = ACTIONS.get(action_id)
                        if item and item.get("busy"):
                            item = None
                        elif item:
                            item["busy"] = True

                    if not item:
                        requests.post(
                            f"{API}/answerCallbackQuery",
                            json={
                                "callback_query_id": callback_id,
                                "text": "Эта карточка уже обрабатывается или устарела.",
                            },
                            timeout=10,
                        )
                        continue

                    if action == "publish":
                        action_queue.put(("publish", item))
                        answer = "Передаю публикацию в приложение"
                    else:
                        action_queue.put(("skip", item))
                        with ACTIONS_LOCK:
                            ACTIONS.pop(action_id, None)
                        answer = "Ответ пропущен"

                    requests.post(
                        f"{API}/answerCallbackQuery",
                        json={
                            "callback_query_id": callback_id,
                            "text": answer,
                        },
                        timeout=10,
                    )
            except (requests.RequestException, ValueError):
                time.sleep(3)

    threading.Thread(target=poll, daemon=True, name="TelegramPolling").start()


def finish_action(item):
    """Освобождает карточку после завершения обработки."""
    with ACTIONS_LOCK:
        for action_id, stored in list(ACTIONS.items()):
            if stored is item:
                ACTIONS.pop(action_id, None)
                break


def release_action(item):
    """Разрешает повторную попытку, если публикация не состоялась."""
    with ACTIONS_LOCK:
        for stored in ACTIONS.values():
            if stored is item:
                stored["busy"] = False
                break


def finish_actions_for_post(post):
    """Remove pending Telegram actions for a post to prevent duplicate publishing."""
    url = (post.get("url") or "").strip().split("?")[0].rstrip("/")
    with ACTIONS_LOCK:
        remove_ids = []
        for action_id, item in ACTIONS.items():
            item_url = (item.get("post", {}).get("url") or "").strip()
            item_url = item_url.split("?")[0].rstrip("/")
            if url and item_url == url:
                remove_ids.append(action_id)
        for action_id in remove_ids:
            ACTIONS.pop(action_id, None)
