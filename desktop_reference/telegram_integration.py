import re
from pathlib import Path
import os
import threading
import queue
import time
import json
import requests
from dotenv import load_dotenv
import html
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "").strip()
API = f"https://api.telegram.org/bot{TOKEN}" if TOKEN else ""

ACTIONS = {}
ACTIONS_LOCK = threading.Lock()
NEXT_ID = 1
POLLING_STARTED = False
CHANNEL_ID = os.getenv("TELEGRAM_CHANNEL_ID", "").strip()
CHANNEL_JOBS = queue.Queue()
CHANNEL_STATUS_IDS = {}
CHANNEL_WORKER_STARTED = False
CHANNEL_WORKER_LOCK = threading.Lock()


def _channel_status(account_id, message):
    key = str(account_id or "main")
    mid = CHANNEL_STATUS_IDS.get(key)
    payload = {"chat_id": CHANNEL_ID, "text": str(message)[:300]}

    if mid:
        response = requests.post(
            f"{API}/editMessageText",
            json={**payload, "message_id": mid},
            timeout=15,
        )
        data = response.json()
        if data.get("ok") or "message is not modified" in str(data.get("description", "")).lower():
            return

    response = requests.post(f"{API}/sendMessage", json=payload, timeout=15)
    data = response.json()
    if not data.get("ok"):
        raise RuntimeError(data.get("description", "Status send failed"))
    CHANNEL_STATUS_IDS[key] = data["result"]["message_id"]




def _channel_photo(post, result):
    image_path = Path(str(result.get("image_path") or ""))
    if not image_path.is_file():
        raise FileNotFoundError("Generated image is missing")

    author = str(post.get("author", "unknown")).strip().lstrip("@")
    if author and author != "unknown":
        profile_url = "https://www.threads.com/@" + quote(author, safe="._-")
        author_html = (
            f'<a href="{html.escape(profile_url, quote=True)}">'
            f'@{html.escape(author)}</a>'
        )
    else:
        author_html = "\u0410\u0432\u0442\u043e\u0440 \u043d\u0435 \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u0451\u043d"

    lines = [
        line.strip()
        for line in str(post.get("text", "")).splitlines()
        if line.strip()
    ]

    if lines and lines[0].lstrip("@").casefold() == author.casefold():
        lines.pop(0)

    metadata = []
    time_pattern = re.compile(
        r"^\d+\s+[A-Za-z\u0400-\u04FF.]+$",
        re.IGNORECASE
    )

    if len(lines) >= 2 and time_pattern.fullmatch(lines[1]):
        metadata = [lines.pop(0), lines.pop(0)]
    elif lines and time_pattern.fullmatch(lines[0]):
        metadata = [lines.pop(0)]

    # Remove trailing standalone numeric counters from the Threads UI.
    while lines and re.fullmatch(r"\d{1,5}", lines[-1]):
        lines.pop()

    source_text = "\n".join(lines).strip()[:220]
    comment = str(result.get("comment", "")).strip()[:400]

    blocks = [
        "<b>\U0001F9F5 FERIXDI THREADS</b>",
        author_html,
    ]

    if metadata:
        blocks.append(
            f"<i>{html.escape(' ? '.join(metadata))}</i>"
        )

    blocks.extend([
        "",
        "<b>\U0001F4CC \u041e\u0440\u0438\u0433\u0438\u043d\u0430\u043b\u044c\u043d\u0430\u044f \u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044f</b>",
        html.escape(source_text or "\u0422\u0435\u043a\u0441\u0442 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d"),
        "",
        "<b>\U0001F4AC \u0413\u043e\u0442\u043e\u0432\u044b\u0439 \u043e\u0442\u0432\u0435\u0442</b>",
        html.escape(comment),
    ])

    caption = "\n".join(blocks)

    keyboard = {
        "inline_keyboard": [[
            {
                "text": "\U0001F4AC \u0417\u0430\u043a\u0430\u0437\u0430\u0442\u044c \u0430\u0432\u0442\u043e\u043a\u043e\u043c\u043c\u0435\u043d\u0442\u0438\u043d\u0433",
                "url": "https://t.me/ferixdiii"
            }
        ]]
    }

    data = {
        "chat_id": CHANNEL_ID,
        "caption": caption[:1024],
        "parse_mode": "HTML",
        "reply_markup": json.dumps(keyboard, ensure_ascii=False),
    }

    mime = (
        "image/png" if image_path.suffix.lower() == ".png"
        else "image/webp" if image_path.suffix.lower() == ".webp"
        else "image/jpeg"
    )

    key = str(post.get("account_id") or "main")
    message_id = CHANNEL_STATUS_IDS.pop(key, None)
    if message_id:
        try:
            requests.post(
                f"{API}/deleteMessage",
                json={"chat_id": CHANNEL_ID, "message_id": message_id},
                timeout=10,
            )
        except requests.RequestException as exc:
            print("Channel status cleanup warning:", type(exc).__name__)

    with image_path.open("rb") as photo:
        response = requests.post(
            f"{API}/sendPhoto",
            data=data,
            files={"photo": (image_path.name, photo, mime)},
            timeout=60,
        )

    response.raise_for_status()
    result_data = response.json()
    if not result_data.get("ok"):
        raise RuntimeError(result_data.get("description", "Channel photo failed"))

    print("Telegram channel photo sent:", author)

def _channel_text(post, result):
    author = str(post.get("author", "unknown")).strip().lstrip("@")

    if author and author != "unknown":
        profile_url = "https://www.threads.com/@" + quote(author, safe="._-")
        author_html = (
            f'<a href="{html.escape(profile_url, quote=True)}">'
            f'@{html.escape(author)}</a>'
        )
    else:
        author_html = html.escape(
            "\u0410\u0432\u0442\u043e\u0440 \u043d\u0435 \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u0451\u043d"
        )

    lines = [
        line.strip()
        for line in str(post.get("text", "")).splitlines()
        if line.strip()
    ]

    if lines and lines[0].lstrip("@").casefold() == author.casefold():
        lines.pop(0)

    if lines and re.fullmatch(
        r"^\d+\s*[A-Za-z\u0400-\u04FF.]+$",
        lines[0],
        re.IGNORECASE
    ):
        lines.pop(0)

    while lines and re.fullmatch(r"\d{1,5}", lines[-1]):
        lines.pop()

    source_text = "\n".join(lines).strip()[:2200]
    comment = str(result.get("comment", "")).strip()[:700]
    source_display = source_text or "\u0422\u0435\u043a\u0441\u0442 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d"

    message = (
        f"\U0001F9F5 <b>FERIXDI THREADS</b>\n"
        f"{author_html}\n\n"
        f"<b>\U0001F4CC \u041e\u0440\u0438\u0433\u0438\u043d\u0430\u043b\u044c\u043d\u0430\u044f "
        f"\u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044f</b>\n"
        f"{html.escape(source_display)}\n\n"
        f"<b>\U0001F4AC \u0413\u043e\u0442\u043e\u0432\u044b\u0439 \u043e\u0442\u0432\u0435\u0442</b>\n"
        f"{html.escape(comment)}"
    )

    keyboard = {
        "inline_keyboard": [[
            {
                "text": "\U0001F4AC \u0417\u0430\u043a\u0430\u0437\u0430\u0442\u044c \u0430\u0432\u0442\u043e\u043a\u043e\u043c\u043c\u0435\u043d\u0442\u0438\u043d\u0433",
                "url": "https://t.me/ferixdiii"
            }
        ]]
    }

    key = str(post.get("account_id") or "main")
    message_id = CHANNEL_STATUS_IDS.pop(key, None)

    if message_id:
        try:
            requests.post(
                f"{API}/deleteMessage",
                json={"chat_id": CHANNEL_ID, "message_id": message_id},
                timeout=10,
            )
        except requests.RequestException as exc:
            print("Channel status cleanup warning:", type(exc).__name__)

    response = requests.post(
        f"{API}/sendMessage",
        json={
            "chat_id": CHANNEL_ID,
            "text": message,
            "parse_mode": "HTML",
            "reply_markup": keyboard,
        },
        timeout=45,
    )

    response.raise_for_status()
    data = response.json()

    if not data.get("ok"):
        raise RuntimeError(data.get("description", "Channel text send failed"))

    print("Telegram channel text sent:", author)

def _channel_worker():
    while True:
        job = CHANNEL_JOBS.get()
        try:
            account_id = job.get("account_id")
            if job["kind"] == "status":
                _channel_status(account_id, job["text"])
            elif job["kind"] in ("photo", "text"):
                try:
                    if job["kind"] == "photo":
                        _channel_photo(job["post"], job["result"])
                    else:
                        _channel_text(job["post"], job["result"])
                except Exception as exc:
                    print(
                        "Telegram channel result error:",
                        type(exc).__name__,
                        str(exc)[:160]
                    )
                finally:
                    try:
                        _channel_status(
                            account_id,
                            "\U0001F50E \u0418\u0449\u0443 "
                            "\u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0443\u044e "
                            "\u043f\u043e\u0434\u0445\u043e\u0434\u044f\u0449\u0443\u044e "
                            "\u043f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044e..."
                        )
                    except Exception as exc:
                        print("Telegram channel status error:", type(exc).__name__)
        except Exception as exc:
            print("Telegram channel worker error:", type(exc).__name__, str(exc)[:160])
        finally:
            CHANNEL_JOBS.task_done()

def _start_channel_worker():
    global CHANNEL_WORKER_STARTED
    if not TOKEN or not CHANNEL_ID:
        return False
    with CHANNEL_WORKER_LOCK:
        if not CHANNEL_WORKER_STARTED:
            threading.Thread(
                target=_channel_worker,
                daemon=True,
                name="TelegramChannelWorker",
            ).start()
            CHANNEL_WORKER_STARTED = True
    return True


def update_channel_status(account_id, message):
    if _start_channel_worker() and message:
        CHANNEL_JOBS.put({
            "kind": "status",
            "account_id": account_id,
            "text": message,
        })


def publish_channel_result(post, result):
    if not _start_channel_worker():
        return

    kind = "photo" if result.get("image_path") else "text"

    CHANNEL_JOBS.put({
        "kind": kind,
        "account_id": post.get("account_id"),
        "post": dict(post),
        "result": dict(result),
    })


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

    # FERIXDI_DUAL_CONTENT_MODE_TELEGRAM_V1
    try:
        image_path = Path(str(result.get("image_path") or ""))

        if image_path.is_file():
            caption = (
                f"\U0001F9F5 \u041d\u043e\u0432\u044b\u0439 \u043e\u0442\u0432\u0435\u0442 \u0434\u043b\u044f Threads\n"
                f"\u0410\u0432\u0442\u043e\u0440: @{post.get('author', 'unknown')}\n"
                f"\u041f\u0443\u0431\u043b\u0438\u043a\u0430\u0446\u0438\u044f: {str(post.get('text', ''))[:220]}\n\n"
                f"\u0422\u0432\u043e\u0439 \u043a\u043e\u043c\u043c\u0435\u043d\u0442\u0430\u0440\u0438\u0439: {result.get('comment', '')}"
            )[:1024]

            mime_type = (
                "image/png" if image_path.suffix.lower() == ".png"
                else "image/webp" if image_path.suffix.lower() == ".webp"
                else "image/jpeg"
            )

            with image_path.open("rb") as photo:
                response = requests.post(
                    f"{API}/sendPhoto",
                    data={
                        "chat_id": CHAT_ID,
                        "caption": caption,
                        "reply_markup": json.dumps(keyboard, ensure_ascii=False),
                    },
                    files={"photo": (image_path.name, photo, mime_type)},
                    timeout=45,
                )
        else:
            response = requests.post(
                f"{API}/sendMessage",
                data={
                    "chat_id": CHAT_ID,
                    "text": text,
                    "reply_markup": json.dumps(keyboard, ensure_ascii=False),
                },
                timeout=45,
            )

        data = response.json()
        if not data.get("ok"):
            print("Telegram draft send failed:", data.get("description", "unknown error"))
            with ACTIONS_LOCK:
                ACTIONS.pop(action_id, None)
            return False

        return True

    except (requests.RequestException, ValueError, OSError) as exc:
        print("Telegram draft send error:", type(exc).__name__, str(exc)[:180])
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
