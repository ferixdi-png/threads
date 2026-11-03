from __future__ import annotations

import logging
import queue
import random
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from app import generate_draft
from server import config, scan_utils, store

logger = logging.getLogger("ferixdi.worker")
PUBLISH_LABEL = "".join(map(chr, [1054, 1087, 1091, 1073, 1083, 1080, 1082, 1086, 1074, 1072, 1090, 1100]))
EXPAND_LABEL = "".join(map(chr, [1056, 1072, 1079, 1074, 1077, 1088, 1085, 1091, 1090, 1100, 32, 1082, 1086, 1085, 1089, 1090, 1088, 1091, 1082, 1090, 1086, 1088]))
FIELDS_SELECTOR = '[contenteditable="true"][role="textbox"]'


class AccountWorker(threading.Thread):
    """One persistent Playwright context per account; all page operations stay on this thread."""

    def __init__(self, account: dict, bot):
        super().__init__(name=f"threads-account-{account['id']}", daemon=True)
        self.account = account
        self.account_id = int(account["id"])
        self.bot = bot
        self.jobs: queue.Queue = queue.Queue()
        self.shutdown_event = threading.Event()
        self.scan_active = False
        self.paused = False
        self.next_generation_at = 0.0
        self.candidates: list[dict] = []
        self.no_progress_cycles = 0
        self.page = None
        self.context = None
        self.browser = None
        self.last_login_notice = 0.0
        self.settings = config.load_feed_settings(self.account_id)
        self.profile_dir = config.ACCOUNTS_DIR / f"account_{self.account_id}" / "browser_profile"
        self.profile_dir.mkdir(parents=True, exist_ok=True)

    def enqueue(self, kind: str, payload: Any = None) -> None:
        self.jobs.put((kind, payload))

    def stop(self) -> None:
        self.shutdown_event.set()
        self.jobs.put(("shutdown", None))

    def status(self) -> str:
        state = "сканирует" if self.scan_active else "остановлен"
        if self.paused:
            state = "пауза"
        return f"Аккаунт {self.account_id} ({self.account.get('name')}): {state}; ожидают действий: {store.pending_count(self.account_id)}"

    def run(self) -> None:
        logger.info("Starting account worker %s", self.account_id)
        while not self.shutdown_event.is_set():
            try:
                with sync_playwright() as p:
                    self._open_browser(p)
                    self._loop()
            except Exception as exc:
                if self.shutdown_event.is_set():
                    break
                logger.exception("Account %s browser worker failed", self.account_id)
                self.bot.send_message(
                    f"Аккаунт {self.account_id}: ошибка браузера, переподключаюсь через 5 секунд\n{str(exc)[:250]}"
                )
                self._close_browser()
                self.shutdown_event.wait(5)
        self._close_browser()
        logger.info("Account worker %s stopped", self.account_id)

    def _open_browser(self, playwright) -> None:
        self.context = playwright.chromium.launch_persistent_context(
            user_data_dir=str(self.profile_dir),
            headless=config.BROWSER_HEADLESS,
            viewport={"width": 800, "height": 600},
            args=[
                "--no-sandbox",
                "--disable-dev-shm-usage",
                "--disable-blink-features=AutomationControlled",
                # Keep the visible browser lean enough for the 512 MiB Render Free tier.
                "--disable-gpu",
                "--disable-extensions",
                "--disable-background-networking",
                "--disable-default-apps",
                "--disable-sync",
                "--no-first-run",
                "--no-default-browser-check",
                "--renderer-process-limit=1",
                "--js-flags=--max-old-space-size=96",
                "--disable-notifications",
                "--disable-speech-api",
                "--disable-features=MediaRouter,Translate,OptimizationHints,AutofillServerCommunication,CertificateTransparencyComponentUpdater,BackForwardCache",
                "--disable-component-update",
                "--disable-breakpad",
            ],
        )
        self.browser = self.context.browser
        pages = [p for p in self.context.pages if not p.is_closed()]
        self.page = next((p for p in pages if "threads.com" in p.url.lower()), None)
        if self.page is None:
            self.page = pages[0] if pages else self.context.new_page()
        if "threads.com" not in self.page.url.lower():
            self.page.goto("https://www.threads.com/", wait_until="domcontentloaded", timeout=45000)
            self.page.wait_for_timeout(3500)
        logger.info("Account %s browser ready at %s", self.account_id, self.page.url)
        self.bot.send_message(f"Браузер аккаунта {self.account_id} запущен. Для первой авторизации открой noVNC по инструкции в README.")

    def _close_browser(self) -> None:
        try:
            if self.context:
                self.context.close()
        except Exception:
            pass
        self.context = None
        self.browser = None
        self.page = None

    def _loop(self) -> None:
        while not self.shutdown_event.is_set():
            self._drain_one_job()
            if self.shutdown_event.is_set():
                break

            # User-triggered actions and 5-second scheduled publications are processed
            # by this same account thread. The scanner cannot navigate the tab mid-publish.
            due = store.due_actions(self.account_id, time.time())
            if due:
                for action in due:
                    if self.shutdown_event.is_set():
                        break
                    self._publish_action(action["action_id"])
                continue

            if self.scan_active and not self.paused and time.time() >= self.next_generation_at:
                self._scan_step()
                continue

            timeout = 0.5
            if self.scan_active and not self.paused:
                timeout = min(timeout, max(0.05, self.next_generation_at - time.time()))
            queued = store.due_actions(self.account_id, time.time() + timeout)
            if queued:
                timeout = 0.05
            try:
                kind, payload = self.jobs.get(timeout=timeout)
            except queue.Empty:
                continue
            self._handle_job(kind, payload)

    def _drain_one_job(self) -> None:
        try:
            kind, payload = self.jobs.get_nowait()
        except queue.Empty:
            return
        self._handle_job(kind, payload)

    def _handle_job(self, kind: str, payload: Any) -> None:
        if kind == "shutdown":
            self.shutdown_event.set()
        elif kind == "start":
            self.scan_active = True
            self.paused = False
            self.candidates = []
            self.next_generation_at = time.time()
            self.bot.send_message(f"Сканирование аккаунта {self.account_id} запущено, режим: только текст")
        elif kind == "stop":
            self.scan_active = False
            self.paused = False
            self.candidates = []
            self.bot.send_message(f"Сканирование аккаунта {self.account_id} остановлено. Уже поставленные публикации продолжают обрабатываться.")
        elif kind == "pause":
            self.paused = True
            self.bot.send_message(f"Аккаунт {self.account_id}: пауза включена")
        elif kind == "resume":
            self.paused = False
            self.next_generation_at = min(self.next_generation_at or time.time(), time.time())
            self.bot.send_message(f"Аккаунт {self.account_id}: работа продолжена")
        elif kind == "publish":
            action_id = str(payload)
            if store.queue_action(action_id):
                self.bot.send_message(f"Аккаунт {self.account_id}: публикация поставлена в очередь")
        elif kind == "skip":
            action_id = str(payload)
            if store.skip_action(action_id):
                self.bot.send_message(f"Аккаунт {self.account_id}: ответ пропущен")
        elif kind == "wake":
            return
        elif kind == "screenshot":
            self._send_screenshot()
        elif kind == "open_login":
            self.page.goto("https://www.threads.com/", wait_until="domcontentloaded", timeout=45000)
            self.page.wait_for_timeout(3000)
            self._send_screenshot()

    def _scan_step(self) -> None:
        try:
            if not self.page or self.page.is_closed():
                raise RuntimeError("Вкладка Threads закрыта")
            # Stop scanning while the browser shows a login screen. Login itself is
            # performed manually through the private SSH/noVNC tunnel.
            current_url = (self.page.url or "").lower()
            body_text = ""
            try:
                body_text = self.page.locator("body").inner_text(timeout=2500).casefold()
            except Exception:
                pass
            login_required = (
                any(marker in current_url for marker in ("/login", "accounts/login", "challenge"))
                or "log in with instagram" in body_text
                or "log in to threads" in body_text
                or "войти в threads" in body_text
            )
            if login_required:
                if time.time() - self.last_login_notice > 900:
                    self.bot.send_message(
                        f"Аккаунт {self.account_id}: требуется авторизация Threads. "
                        "Открой noVNC по SSH-туннелю, войди в аккаунт и снова отправь /scan."
                    )
                    self.last_login_notice = time.time()
                self.next_generation_at = time.time() + 15
                return
            if "/post/" in self.page.url.lower():
                self.page.goto("https://www.threads.com/", wait_until="domcontentloaded", timeout=45000)
                self.page.wait_for_timeout(2500)

            if not self.candidates:
                self.settings = config.load_feed_settings(self.account_id)
                posts = scan_utils.extract_posts(
                    self.page,
                    self.settings,
                    self.shutdown_event,
                    lambda message: logger.info("Account %s: %s", self.account_id, message),
                )
                self.candidates = posts
                if not self.candidates:
                    self.no_progress_cycles += 1
                    self.page.mouse.wheel(0, 1000)
                    self.page.wait_for_timeout(1200)
                    if self.no_progress_cycles >= 10:
                        self.page.goto("https://www.threads.com/", wait_until="domcontentloaded", timeout=45000)
                        self.page.wait_for_timeout(3500)
                        self.no_progress_cycles = 0
                    self.next_generation_at = time.time() + 3
                    return

            while self.candidates:
                post = self.candidates.pop(0)
                post["account_id"] = self.account_id
                post["key"] = f"account{self.account_id}:" + post["key"]
                if store.already_seen(post["key"]):
                    continue
                self._generate_one(post)
                return

            self.page.mouse.wheel(0, 1000)
            self.page.wait_for_timeout(1200)
            self.next_generation_at = time.time() + 2

        except Exception as exc:
            if scan_utils.is_playwright_connection_error(exc):
                raise
            logger.exception("Account %s scan step failed", self.account_id)
            store.increment_daily("errors")
            self.bot.send_message(f"Аккаунт {self.account_id}: ошибка чтения ленты: {str(exc)[:250]}")
            self.next_generation_at = time.time() + 5

    def _generate_one(self, post: dict) -> None:
        logger.info("Account %s: generating for @%s", self.account_id, post.get("author"))
        try:
            result = generate_draft(post["text"], account_id=self.account_id, content_mode="text")
            if result.get("category") == "skip" or not result.get("comment"):
                store.save_post(post, "skip", "", "skipped")
                store.increment_daily("skipped")
                logger.info("Account %s: AI skipped @%s", self.account_id, post.get("author"))
                self.next_generation_at = time.time()
                return

            result["flow_image_src"] = ""
            result["image_path"] = ""
            inserted = store.save_post(post, result.get("label", ""), result["comment"], "draft")
            if not inserted:
                self.next_generation_at = time.time()
                return
            store.increment_daily("generated")
            store.increment_daily("saved")
            # Optional text-only monitoring channel; failure here must not block
            # the owner's private Telegram approval card or scheduled publication.
            self.bot.send_channel_result(post, result)

            action_id = uuid.uuid4().hex[:16]
            # Keep the durable action disarmed while Telegram is delivering the
            # approval card. The 5-second countdown starts after a successful send.
            store.create_action(
                action_id,
                post,
                result,
                scheduled_at=time.time() + 86400,
            )
            sent = self.bot.send_draft(action_id, post, result, config.AUTOPUBLISH_DELAY)
            if not sent:
                store.set_action_status(action_id, "failed", "Telegram notification could not be sent")
                logger.error("Account %s: Telegram notification failed for %s", self.account_id, action_id)
            else:
                store.schedule_action(
                    action_id,
                    scheduled_at=time.time() + config.AUTOPUBLISH_DELAY,
                )
                logger.info("Account %s: draft sent to Telegram for @%s", self.account_id, post.get("author"))
            self.next_generation_at = time.time() + random.choice(config.INTERVALS)

        except Exception as exc:
            logger.exception("Account %s generation failed for @%s", self.account_id, post.get("author"))
            store.save_post(post, "error", "", "error")
            store.increment_daily("errors")
            self.bot.send_message(f"AI: не удалось подготовить ответ для @{post.get('author','unknown')}: {str(exc)[:220]}")
            self.next_generation_at = time.time() + 1

    def _publish_action(self, action_id: str) -> None:
        action = store.claim_action(action_id)
        if not action:
            return
        attempted = False
        try:
            already = self._publish_comment(action, before_click=lambda: self._mark_attempt(action_id))
            attempted = True
            if already == "already_visible":
                store.mark_sent(action)
                self.bot.send_message(f"Уже опубликовано: @{action.get('author','unknown')} — дубликат не отправлял")
                return
            store.mark_sent(action)
            self.bot.send_message(f"Публикация успешно прошла для @{action.get('author','unknown')} ✅")
            logger.info("Account %s: confirmed publish for @%s", self.account_id, action.get("author"))
        except Exception as exc:
            current = store.get_action(action_id) or action
            if attempted or current.get("publish_attempted"):
                store.set_action_status(action_id, "uncertain", str(exc)[:300])
                self.bot.send_message(
                    f"⚠️ Не удалось подтвердить публикацию @{action.get('author','unknown')} после нажатия кнопки.\n"
                    "Проверь пост вручную. Автоповтор отключён, чтобы не создать дубль."
                )
            else:
                store.set_action_status(action_id, "failed", str(exc)[:300])
                self.bot.send_retry(action_id, action.get("author", "unknown"), str(exc)[:220])
            logger.exception("Account %s publish failed", self.account_id)

    def _mark_attempt(self, action_id: str) -> None:
        store.mark_publish_attempted(action_id)

    def _publish_comment(self, action: dict, before_click) -> str:
        post_url = str(action.get("post_url") or "").strip()
        reply_text = str(action.get("comment") or "").strip()
        if not post_url or not reply_text:
            raise RuntimeError("Не удалось определить ссылку на публикацию или текст ответа")

        page = self.page
        page.goto(post_url, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1800)
        post_lines = [line.strip() for line in str(action.get("post_text") or "").splitlines() if line.strip()]
        author = str(action.get("author") or "").strip().lstrip("@")
        if post_lines and post_lines[0].lstrip("@").casefold() == author.casefold():
            post_lines = post_lines[2:] if len(post_lines) > 2 else post_lines[1:]
        target_text = " ".join(" ".join(post_lines).split())
        snippet = target_text[:55]
        post_id = post_url.split("/post/")[-1].split("?")[0]
        if len(snippet) < 15 or not post_id:
            raise RuntimeError("Не удалось точно определить исходную публикацию")

        def inspect_editors():
            fields = page.locator(FIELDS_SELECTOR)
            found = []
            for index in range(fields.count()):
                candidate = fields.nth(index)
                if not candidate.is_visible():
                    continue
                info = candidate.evaluate(
                    """(el, args) => {
                        const normalize = value => (value || "").replace(/\\s+/g, " ").trim();
                        let node = el.parentElement;
                        let depth = 1;
                        let postMatch = false;
                        let postLinkDepth = -1;
                        let publishDepth = -1;
                        while (node && depth <= 12) {
                            const text = normalize(node.innerText);
                            if (text.includes(args.snippet)) postMatch = true;
                            if (postLinkDepth < 0) {
                                const links = Array.from(node.querySelectorAll('a[href*="/post/"]'));
                                if (links.some(a => (a.getAttribute("href") || "").includes(args.postId))) {
                                    postLinkDepth = depth;
                                    postMatch = true;
                                }
                            }
                            if (publishDepth < 0) {
                                const buttons = Array.from(node.querySelectorAll('[role="button"]'));
                                if (buttons.some(b => normalize(b.innerText) === args.publishLabel)) publishDepth = depth;
                            }
                            node = node.parentElement;
                            depth++;
                        }
                        return {text: normalize(el.innerText), postMatch, postLinkDepth, publishDepth};
                    }""",
                    {"snippet": snippet, "postId": post_id, "publishLabel": PUBLISH_LABEL},
                )
                info["index"] = index
                found.append(info)
            return found

        editor_info = inspect_editors()
        inline = [x for x in editor_info if x["postMatch"] and x["postLinkDepth"] > 0]
        if len(inline) != 1:
            raise RuntimeError(f"Не удалось однозначно определить карточку поста (кандидатов: {len(inline)})")
        inline_info = inline[0]
        inline_field = page.locator(FIELDS_SELECTOR).nth(inline_info["index"])
        post_card = inline_field.locator(f"xpath=ancestor::*[{inline_info['postLinkDepth']}]")
        card_text = post_card.inner_text().strip()
        if reply_text in card_text:
            return "already_visible"

        modal = [x for x in editor_info if x["publishDepth"] > 0]
        exact = [x for x in modal if x["text"] == reply_text]
        if len(exact) == 1:
            selected = exact[0]
        elif len(modal) == 1:
            selected = modal[0]
        elif len(modal) > 1:
            raise RuntimeError("Найдено несколько раскрытых редакторов ответа")
        else:
            expand = post_card.locator(f'[role="button"][aria-label="{EXPAND_LABEL}"]')
            if expand.count() != 1 or not expand.first.is_visible():
                raise RuntimeError("Кнопка раскрытия редактора не найдена однозначно")
            try:
                expand.first.click(timeout=1800)
            except Exception:
                expand.first.evaluate("el => el.click()")
            page.wait_for_timeout(1200)
            editor_info = inspect_editors()
            modal = [x for x in editor_info if x["publishDepth"] > 0]
            exact = [x for x in modal if x["text"] == reply_text]
            if len(exact) == 1:
                selected = exact[0]
            elif len(modal) == 1:
                selected = modal[0]
            else:
                raise RuntimeError("Раскрытый редактор не удалось определить однозначно")

        field = page.locator(FIELDS_SELECTOR).nth(selected["index"])
        composer = field.locator(f"xpath=ancestor::div[{selected['publishDepth']}]")
        current = field.inner_text().strip()
        if current and current != reply_text:
            raise RuntimeError("В редакторе уже находится другой текст, публикация отменена")
        if not current:
            field.fill(reply_text)
        if field.inner_text().strip() != reply_text:
            raise RuntimeError("Проверка текста ответа не пройдена")

        buttons = composer.locator('[role="button"]')
        candidates = []
        for index in range(buttons.count()):
            button = buttons.nth(index)
            if not button.is_visible():
                continue
            if button.inner_text().strip() != PUBLISH_LABEL:
                continue
            if button.get_attribute("aria-disabled") == "true":
                continue
            candidates.append(button)
        if len(candidates) != 1:
            raise RuntimeError("Кнопка публикации не определена однозначно")

        before_click()
        candidates[0].click(timeout=10000)

        confirmed = False
        for _ in range(30):
            page.wait_for_timeout(500)
            try:
                updated_text = post_card.inner_text().strip()
            except Exception:
                updated_text = ""
            current_info = inspect_editors()
            modal_open = any(
                item["postMatch"] and item["publishDepth"] > 0 and item["text"] == reply_text
                for item in current_info
            )
            if reply_text in updated_text and not modal_open:
                confirmed = True
                break
        if not confirmed:
            raise RuntimeError("Threads не подтвердил появление ответа за 15 секунд")

        page.goto("https://www.threads.com/", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1800)
        return "published"

    def _send_screenshot(self) -> None:
        if not self.page or self.page.is_closed():
            self.bot.send_message("Вкладка браузера пока не готова")
            return

        path = config.DATA_DIR / f"browser-account-{self.account_id}.png"
        try:
            # A screenshot timeout must not terminate the account worker and close
            # the persistent Chromium context. On constrained Render instances,
            # waiting for all web fonts can exceed Playwright's default 30 seconds.
            self.page.screenshot(
                path=str(path),
                full_page=False,
                animations="disabled",
                timeout=10000,
            )
        except Exception as exc:
            logger.warning(
                "Account %s: browser screenshot timed out/failed: %s",
                self.account_id,
                str(exc)[:240],
            )
            self.bot.send_message(
                f"Браузер аккаунта {self.account_id} работает, но скриншот не удалось получить "
                "за 10 секунд. Сам браузер оставлен запущенным. Открой noVNC и обнови страницу."
            )
            return

        if not self.bot.send_photo(
            path,
            caption=f"Текущий экран Threads · аккаунт {self.account_id}",
        ):
            self.bot.send_message(
                f"Браузер аккаунта {self.account_id} запущен, но Telegram не принял скриншот."
            )

