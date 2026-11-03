from __future__ import annotations

import logging
import os
import signal
import threading
import time
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env", override=False)
os.environ.setdefault("FERIXDI_DATA_DIR", "/data")

from server import config, store
from server.telegram_bot import TelegramBot
from server.worker import AccountWorker

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("ferixdi.server")


class ServerController:
    def __init__(self, bot: TelegramBot):
        self.bot = bot
        self.accounts = {item["id"]: item for item in config.get_accounts() if item.get("enabled", True)}
        self.workers: dict[int, AccountWorker] = {}
        self.lock = threading.Lock()

    def get_worker(self, account_id: int, start: bool = True) -> AccountWorker | None:
        account_id = int(account_id)
        if account_id not in self.accounts:
            return None
        with self.lock:
            worker = self.workers.get(account_id)
            if worker is None or (worker.ident is not None and not worker.is_alive()):
                if start:
                    active = sum(1 for item in self.workers.values() if item.is_alive())
                    if active >= config.MAX_BROWSER_WORKERS:
                        self.bot.send_message(
                            f"На текущем тарифе Render разрешён только один активный браузер "
                            f"({config.MAX_BROWSER_WORKERS}). Останови другой аккаунт командой /stop, "
                            "дождись пустой очереди, выполни /closebrowser для него и запусти нужный."
                        )
                        return None
                worker = AccountWorker(self.accounts[account_id], self.bot)
                self.workers[account_id] = worker
            if start and worker.ident is None:
                worker.start()
            return worker

    def scan(self, arg: str) -> None:
        ids = list(self.accounts) if arg.lower() == "all" else [self._parse_id(arg)]
        started = []
        for account_id in ids:
            if account_id is None:
                continue
            worker = self.get_worker(account_id, start=True)
            if worker:
                worker.enqueue("start")
                started.append(account_id)
        self.bot.send_message("Запущено сканирование: " + (", ".join(map(str, started)) if started else "нет доступных аккаунтов"))

    def stop_scan(self, arg: str) -> None:
        for account_id in self._ids(arg):
            worker = self.get_worker(account_id, start=False)
            if worker and worker.is_alive():
                worker.enqueue("stop")
        self.bot.send_message("Команда остановки отправлена")

    def close_browser(self, arg: str) -> None:
        for account_id in self._ids(arg):
            worker = self.workers.get(account_id)
            if not worker or not worker.is_alive():
                self.bot.send_message(f"Аккаунт {account_id}: браузер уже закрыт")
                continue
            worker.enqueue("stop")
            pending = store.pending_count(account_id)
            if pending:
                self.bot.send_message(
                    f"Аккаунт {account_id}: осталось действий в очереди ({pending}). "
                    "Сканирование остановлено; дождись обработки очереди и повтори /closebrowser."
                )
                continue
            worker.stop()
            worker.join(timeout=8)
            if worker.is_alive():
                self.bot.send_message(f"Аккаунт {account_id}: браузер завершает работу, проверь /status через несколько секунд")
            else:
                self.bot.send_message(f"Аккаунт {account_id}: браузер закрыт, память освобождена")

    def pause(self, arg: str) -> None:
        for account_id in self._ids(arg):
            worker = self.get_worker(account_id, start=False)
            if worker and worker.is_alive():
                worker.enqueue("pause")
        self.bot.send_message("Пауза запрошена")

    def resume(self, arg: str) -> None:
        for account_id in self._ids(arg):
            worker = self.get_worker(account_id, start=False)
            if worker and worker.is_alive():
                worker.enqueue("resume")
        self.bot.send_message("Продолжение запрошено")

    def enqueue(self, account_id: int, kind: str, payload=None) -> None:
        worker = self.get_worker(account_id, start=True)
        if worker:
            worker.enqueue(kind, payload)

    def browser_screenshot(self, arg: str) -> None:
        account_id = self._parse_id(arg) or 1
        worker = self.get_worker(account_id, start=True)
        if worker:
            worker.enqueue("screenshot")
        else:
            self.bot.send_message("Аккаунт не найден или отключён")

    def status_text(self) -> str:
        lines = []
        for account_id, account in self.accounts.items():
            worker = self.workers.get(account_id)
            lines.append(worker.status() if worker and worker.is_alive() else f"Аккаунт {account_id} ({account['name']}): браузер не запущен")
        return "\n".join(lines) or "Нет включённых аккаунтов"

    def accounts_text(self) -> str:
        return "\n".join(
            f"{account_id}. {account['name']} · {'включён' if account.get('enabled') else 'выключен'}"
            for account_id, account in self.accounts.items()
        ) or "Нет аккаунтов"

    def stats_text(self) -> str:
        rows = store.get_stats(7)
        if not rows:
            return "Статистика пока пустая"
        lines = ["Статистика за последние дни:"]
        for row in rows:
            lines.append(
                f"{row['day']}: создано {row['generated']}, сохранено {row['saved']}, "
                f"пропущено {row['skipped']}, ошибки {row['errors']}, опубликовано {row['sent']}"
            )
        lines.append(f"Ожидают действия: {store.pending_count()}")
        return "\n".join(lines)

    def _parse_id(self, value: str) -> int | None:
        try:
            account_id = int(value)
        except (TypeError, ValueError):
            return None
        return account_id if account_id in self.accounts else None

    def _ids(self, value: str) -> list[int]:
        if value.lower() == "all":
            return list(self.accounts)
        account_id = self._parse_id(value)
        return [account_id] if account_id is not None else []

    def shutdown(self) -> None:
        for worker in self.workers.values():
            worker.stop()
        for worker in self.workers.values():
            if worker.is_alive():
                worker.join(timeout=10)


def main() -> None:
    config.ensure_data_dirs()
    store.init_db()
    recovery = store.recover_inflight_actions()
    logger.info("Recovered interrupted actions: %s", recovery)
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()
    if not token or not chat_id:
        raise SystemExit("Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env")

    bot = TelegramBot(controller=None)
    controller = ServerController(bot)
    bot.controller = controller
    bot.start()
    logger.info("FERIXDI Threads text server is running")

    stop_event = threading.Event()
    def stop(*_args):
        stop_event.set()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    try:
        while not stop_event.is_set():
            time.sleep(1)
    finally:
        bot.stop()
        controller.shutdown()
        logger.info("Server stopped")


if __name__ == "__main__":
    main()
