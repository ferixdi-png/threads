"""FERIXDI: extension installation probe and optional interactive login session."""
import json, os, threading, tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

state = {"stage": "starting", "authenticated": False, "publishing": False,
         "interactive": False}
lock = threading.Lock()

def update(**fields):
    with lock:
        state.update(fields)
        print(json.dumps(state), flush=True)

def run_browser(interactive=False):
    try:
        with tempfile.TemporaryDirectory(prefix="ferixdi-profile-") as profile:
            with sync_playwright() as pw:
                context = pw.chromium.launch_persistent_context(
                    profile, channel="chromium", headless=not interactive,
                    args=["--disable-extensions-except=/app/extension",
                          "--load-extension=/app/extension",
                          "--disable-dev-shm-usage", "--window-size=800,600",
                          "--window-position=0,0", "--force-device-scale-factor=1",
                          "--renderer-process-limit=2", "--disable-gpu",
                          "--disable-background-networking", "--disable-component-update"],
                    viewport=None if interactive else {"width": 800, "height": 600},
                    accept_downloads=False, timeout=35000)
                try:
                    worker = (context.service_workers[0] if context.service_workers
                              else context.wait_for_event("serviceworker", timeout=20000))
                    info = worker.evaluate("""async () => {
                      const d = await chrome.storage.local.get({enabled:false,automationRunning:false});
                      return {version:chrome.runtime.getManifest().version,
                              stopped:!d.enabled && !d.automationRunning};
                    }""")
                    if not info["stopped"]:
                        update(stage="unexpected_extension_state")
                        return
                    update(stage="extension_loaded", extension_version=info["version"],
                           automation_stopped=True, interactive=interactive)
                    page = context.pages[0] if context.pages else context.new_page()
                    response = page.goto("https://www.threads.com/login",
                                         wait_until="domcontentloaded", timeout=45000)
                    host = urlsplit(page.url).hostname or ""
                    update(stage="navigation_complete",
                           http_status=response.status if response else None,
                           threads_host=host in ("threads.com","www.threads.com",
                                                 "threads.net","www.threads.net"))
                    if interactive:
                        # No credentials, screenshots, page contents, or session state are read.
                        while context.pages:
                            context.pages[0].wait_for_timeout(1000)
                finally:
                    context.close()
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
    if os.getenv("INTERACTIVE_BROWSER") == "1":
        run_browser(True)
    else:
        server = ThreadingHTTPServer(("0.0.0.0", int(os.getenv("PORT","10000"))), Handler)
        threading.Thread(target=run_browser, daemon=True).start()
        server.serve_forever()
