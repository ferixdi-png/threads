from __future__ import annotations

import html
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests

from server import store

logger = logging.getLogger("ferixdi.telegram")


class TelegramBot:
    def __init__(self, controller):
        self.controller = controller
        self.token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        self.chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()
        self.channel_id = os.getenv("TELEGRAM_CHANNEL_ID", "").strip()
        self.api = f"https://api.telegram.org/bot{self.token}" if self.token else ""
        try:
            self.offset = int(store.get_runtime_state("telegram_update_offset", "0"))
        except ValueError:
            self.offset = 0
        self.thread: threading.Thread | None = None
        self.stop_event = threading.Event()
        # requests.Session is not shared across server worker threads.
        self.http_local = threading.local()

    def _session(self) -> requests.Session:
        session = getattr(self.http_local, "session", None)
        if session is None:
            session = requests.Session()
            self.http_local.session = session
        return session

    @property
    def configured(self) -> bool:
        return bool(self.token and self.chat_id)

    def start(self) -> None:
        if not self.configured:
            raise RuntimeError("В .env должны быть заданы TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID")
        if self.thread and self.thread.is_alive():
            return
        if self.offset == 0:
            self._prime_offset()
        self.thread = threading.Thread(target=self._poll_loop, name="TelegramLongPolling", daemon=True)
        self.thread.start()
        self.send_message("FERIXDI Threads Server запущен. Напиши /help для списка команд. Сканирование пока выключено.")

    def stop(self) -> None:
        self.stop_event.set()

    def _post(self, method: str, payload: dict[str, Any], timeout: int = 20) -> dict:
        response = self._session().post(f"{self.api}/{method}", json=payload, timeout=timeout)
        response.raise_for_status()
        data = response.json()
        if not data.get("ok"):
            raise RuntimeError(data.get("description", "Telegram API error"))
        return data.get("result", {})

    def send_message(self, text: str, reply_markup: dict | None = None) -> bool:
        if not self.configured:
            return False
        try:
            payload = {
                "chat_id": self.chat_id,
                "text": str(text)[:4000],
                "disable_web_page_preview": True,
            }
            if reply_markup:
                payload["reply_markup"] = reply_markup
            self._post("sendMessage", payload)
            return True
        except Exception as exc:
            logger.warning("Telegram sendMessage failed: %s", str(exc)[:180])
            return False

    def send_photo(self, path: Path, caption: str = "") -> bool:
        if not self.configured or not path.is_file():
            return False
        try:
            with path.open("rb") as photo:
                response = self._session().post(
                    f"{self.api}/sendPhoto",
                    data={"chat_id": self.chat_id, "caption": caption[:900]},
                    files={"photo": (path.name, photo, "image/png")},
                    timeout=45,
                )
            response.raise_for_status()
            return bool(response.json().get("ok"))
        except Exception as exc:
            logger.warning("Telegram sendPhoto failed: %s", str(exc)[:180])
            return False

    def send_draft(self, action_id: str, post: dict, result: dict, auto_delay: int) -> bool:
        author = str(post.get("author") or "unknown").lstrip("@")
        text = (
            f"🧵 Новый ответ для Threads\n\n"
            f"Аккаунт: {post.get('account_id')}\n"
            f"Автор: @{author}\n\n"
            f"📌 Оригинальная публикация\n{str(post.get('text') or '')[:1400]}\n\n"
            f"💬 Готовый ответ\n{result.get('comment', '')}\n\n"
            f"Автопубликация через {auto_delay} сек. Можно опубликовать сейчас или пропустить."
        )
        keyboard = {
            "inline_keyboard": [[
                {"text": "Опубликовать сейчас", "callback_data": f"p|{action_id}"},
                {"text": "Пропустить", "callback_data": f"s|{action_id}"},
            ]]
        }
        return self.send_message(text, keyboard)

    def send_channel_result(self, post: dict, result: dict) -> bool:
        """Send the same text-only result card to the optional monitoring channel."""
        if not self.configured or not self.channel_id:
            return False
        author = str(post.get("author", "unknown")).strip().lstrip("@")
        if author and author != "unknown":
            profile_url = "https://www.threads.com/@" + quote(author, safe="._-")
            author_html = f'<a href="{html.escape(profile_url, quote=True)}">@{html.escape(author)}</a>'
        else:
            author_html = "Автор не определён"

        lines = [line.strip() for line in str(post.get("text", "")).splitlines() if line.strip()]
        if lines and lines[0].lstrip("@").casefold() == author.casefold():
            lines.pop(0)
        if lines and re.fullmatch(r"^\d+\s*[A-Za-zА-Яа-яЁё.]+$", lines[0], re.IGNORECASE):
            lines.pop(0)
        while lines and re.fullmatch(r"\d{1,5}", lines[-1]):
            lines.pop()
        source = "\n".join(lines).strip()[:2200] or "Текст не найден"
        comment = str(result.get("comment", "")).strip()[:700]
        message = (
            f"🧵 <b>FERIXDI THREADS</b>\n"
            f"{author_html}\n\n"
            f"<b>📌 Оригинальная публикация</b>\n{html.escape(source)}\n\n"
            f"<b>💬 Готовый ответ</b>\n{html.escape(comment)}"
        )
        keyboard = {"inline_keyboard": [[{
            "text": "💬 Заказать автокомментинг",
            "url": "https://t.me/ferixdiii",
        }]]}
        try:
            self._post("sendMessage", {
                "chat_id": self.channel_id,
                "text": message[:4000],
                "parse_mode": "HTML",
                "reply_markup": keyboard,
                "disable_web_page_preview": True,
            }, timeout=45)
            logger.info("Telegram channel text sent: %s", author)
            return True
        except Exception as exc:
            logger.warning("Telegram channel result failed: %s", str(exc)[:180])
            return False

    def send_retry(self, action_id: str, author: str, error: str) -> None:
        keyboard = {"inline_keyboard": [[
            {"text": "Повторить публикацию", "callback_data": f"r|{action_id}"},
            {"text": "Пропустить", "callback_data": f"s|{action_id}"},
        ]]}
        self.send_message(
            f"Не удалось опубликовать ответ для @{author}.\nПричина: {error}\nПовтор доступен, потому что кнопка публикации ещё не нажималась.",
            keyboard,
        )

    def _prime_offset(self) -> None:
        """Acknowledge stale updates on first deployment so old /scan commands do not replay."""
        try:
            response = self._session().get(
                f"{self.api}/getUpdates",
                params={"offset": 0, "timeout": 0, "allowed_updates": '["message","callback_query"]'},
                timeout=10,
            )
            response.raise_for_status()
            data = response.json()
            if data.get("ok") and data.get("result"):
                self.offset = max(int(item.get("update_id", 0)) for item in data["result"]) + 1
                store.set_runtime_state("telegram_update_offset", str(self.offset))
                logger.info("Skipped %s stale Telegram updates on first startup", len(data["result"]))
        except Exception as exc:
            logger.warning("Could not prime Telegram update offset: %s", type(exc).__name__)

    def _poll_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                response = self._session().get(
                    f"{self.api}/getUpdates",
                    params={"offset": self.offset, "timeout": 20, "allowed_updates": '["message","callback_query"]'},
                    timeout=25,
                )
                response.raise_for_status()
                data = response.json()
                if not data.get("ok"):
                    time.sleep(2)
                    continue
                for update in data.get("result", []):
                    update_id = int(update.get("update_id", 0))
                    # Persist the Telegram offset only after the command/callback
                    # has changed durable application state. This avoids losing a
                    # Skip/Publish click if the process stops during its handler.
                    if "callback_query" in update:
                        self._handle_callback(update["callback_query"])
                    elif "message" in update:
                        self._handle_message(update["message"])
                    self.offset = update_id + 1
                    store.set_runtime_state("telegram_update_offset", str(self.offset))
            except requests.HTTPError as exc:
                response = getattr(exc, "response", None)
                status_code = getattr(response, "status_code", None)
                description = ""
                if response is not None:
                    try:
                        payload = response.json()
                        description = str(payload.get("description") or "")[:240]
                    except Exception:
                        description = "Telegram returned a non-JSON HTTP error response"
                logger.warning(
                    "Telegram polling HTTP error: status=%s description=%s",
                    status_code,
                    description or "no description provided",
                )
                # A 409 commonly means another getUpdates poller is active, or a
                # webhook is configured. Keep the bot alive but back off slightly.
                self.stop_event.wait(8 if status_code == 409 else 3)
            except requests.RequestException as exc:
                logger.warning("Telegram polling network error: %s", type(exc).__name__)
                self.stop_event.wait(3)
            except Exception:
                logger.exception("Telegram polling error")
                self.stop_event.wait(3)

    def _is_owner_chat(self, chat_id: Any) -> bool:
        return str(chat_id) == str(self.chat_id)

    def _handle_message(self, message: dict) -> None:
        chat = message.get("chat", {})
        if not self._is_owner_chat(chat.get("id")):
            return
        text = str(message.get("text") or "").strip()
        if not text.startswith("/"):
            return
        parts = text.split()
        command = parts[0].split("@", 1)[0].lower()
        arg = parts[1] if len(parts) > 1 else ""

        if command in ("/start", "/help"):
            self.send_message(self.help_text())
        elif command == "/scan":
            self.controller.scan(arg or "1")
        elif command == "/stop":
            self.controller.stop_scan(arg or "all")
        elif command == "/closebrowser":
            self.controller.close_browser(arg or "1")
        elif command == "/pause":
            self.controller.pause(arg or "all")
        elif command == "/resume":
            self.controller.resume(arg or "all")
        elif command == "/status":
            self.send_message(self.controller.status_text())
        elif command == "/accounts":
            self.send_message(self.controller.accounts_text())
        elif command == "/stats":
            self.send_message(self.controller.stats_text())
        elif command == "/browser":
            self.controller.browser_screenshot(arg or "1")
        elif command == "/login":
            self.send_message(
                "Открой браузер сервера через защищённый noVNC-туннель, войди в Threads вручную и вернись сюда. "
                "Подробная инструкция находится в README проекта. Команда /browser 1 пришлёт скриншот вкладки."
            )
            self.controller.browser_screenshot(arg or "1")
        else:
            self.send_message("Неизвестная команда. Напиши /help.")

    def _handle_callback(self, callback: dict) -> None:
        callback_id = callback.get("id", "")
        message = callback.get("message", {})
        if not self._is_owner_chat(message.get("chat", {}).get("id")):
            self._answer_callback(callback_id, "Нет доступа")
            return
        payload = str(callback.get("data") or "")
        parts = payload.split("|", 1)
        if len(parts) != 2:
            self._answer_callback(callback_id, "Некорректная команда")
            return
        action, action_id = parts
        item = store.get_action(action_id)
        if not item:
            self._answer_callback(callback_id, "Эта карточка уже обработана")
            return
        account_id = int(item["account_id"])
        if action in ("p", "r"):
            if action == "r" and (item.get("publish_attempted") or item.get("status") == "uncertain"):
                self._answer_callback(callback_id, "Повтор запрещён: сначала проверь публикацию вручную")
                return
            if store.queue_action(action_id):
                # Wake/start the account worker; the durable SQLite row is the source of truth.
                self.controller.enqueue(account_id, "wake")
                self._answer_callback(callback_id, "Публикация добавлена в очередь")
            else:
                self._answer_callback(callback_id, "Карточка уже обрабатывается или не может быть повторена")
        elif action == "s":
            if store.skip_action(action_id):
                self._answer_callback(callback_id, "Ответ пропущен")
            else:
                self._answer_callback(callback_id, "Карточка уже обработана")
        else:
            self._answer_callback(callback_id, "Неизвестное действие")

    def _answer_callback(self, callback_id: str, text: str) -> None:
        try:
            self._post("answerCallbackQuery", {"callback_query_id": callback_id, "text": text[:180]}, timeout=10)
        except Exception as exc:
            logger.debug("answerCallbackQuery failed: %s", type(exc).__name__)

    @staticmethod
    def help_text() -> str:
        return (
            "FERIXDI Threads · текстовый сервер\n\n"
            "/scan 1 — запустить сканирование аккаунта\n"
            "/scan all — запустить все включённые аккаунты\n"
            "/stop 1 — остановить сканирование\n"
            "/stop all — остановить все аккаунты\n"
            "/closebrowser 1 — закрыть браузер и освободить память\n"
            "/pause 1 — пауза\n"
            "/resume 1 — продолжить\n"
            "/status — текущий статус\n"
            "/accounts — список аккаунтов\n"
            "/stats — статистика\n"
            "/browser 1 — скриншот браузера\n"
            "/login 1 — подсказка по авторизации\n\n"
            "По умолчанию ответ автоматически публикуется через 5 секунд. Кнопка «Пропустить» отменяет публикацию."
        )
