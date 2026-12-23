"""One-shot, unauthenticated browser connectivity test. No account data."""
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

state = {"stage": "starting", "authenticated": False, "publishing": False}
lock = threading.Lock()

def update(**fields):
    with lock:
        state.update(fields)
        print(json.dumps(state), flush=True)

def probe():
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, timeout=25000)
            try:
                update(stage="chromium_ready")
                context = browser.new_context(accept_downloads=False)
                try:
                    page = context.new_page()
                    response = page.goto("https://www.threads.com/login",
                                         wait_until="domcontentloaded", timeout=45000)
                    host = urlsplit(page.url).hostname or ""
                    status = response.status if response else None
                    visible_password = page.locator('input[type="password"]:visible').count() > 0
                    update(stage="navigation_complete", http_status=status,
                           threads_host=host in ("threads.com", "www.threads.com",
                                                  "threads.net", "www.threads.net"),
                           password_field_visible=visible_password)
                finally:
                    context.close()
            finally:
                browser.close()
    except Exception as exc:
        update(stage="probe_failed", error_type=type(exc).__name__)

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        route = urlsplit(self.path).path
        if route == "/healthz":
            status, data = 200, {"ok": True}
        elif route == "/":
            with lock:
                status, data = 200, dict(state)
        else:
            status, data = 404, {"error": "not found"}
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", int(os.getenv("PORT", "10000"))), Handler)
    threading.Thread(target=probe, daemon=True).start()
    server.serve_forever()
