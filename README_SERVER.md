# FERIXDI Threads — text-only server

Server edition based on the uploaded working Windows test-copy sources. It removes Tkinter and Google Flow from the runtime. The current `app.py` is included unchanged and is called with `content_mode="text"`, so the local KIE prompt, two-emoji rule, uppercase emphasis rule, and text validator remain in the generation path.

## Included behavior

- Threads feed scanning with the same extraction and relevance filtering copied from `desktop_app_local.py`.
- KIE text-only generation through the current `app.py`.
- Telegram draft cards with **Publish now** and **Skip** buttons.
- Optional text-only result cards in `TELEGRAM_CHANNEL_ID`, matching the desktop channel format.
- Existing 5-second auto-publish delay (configurable with `AUTOPUBLISH_DELAY_SECONDS`, default `5`); the countdown starts only after the private Telegram approval card is delivered.
- Original generation interval cycle: `30 / 35 / 25 / 34` seconds.
- Persistent SQLite queue and daily statistics under `/data`.
- A dedicated Playwright browser profile per account.
- One account worker owns its browser page for scanning and publishing. This prevents the scanner from navigating the same tab during publication.
- Ambiguous post-click failures become `uncertain` and are never auto-retried, preventing accidental duplicate comments.
- Telegram-only start/stop/pause/status/statistics controls.

No Tkinter, Google Flow, generated images, clipboard operations, or desktop CDP port is used.

## Important first-time setup

The server runs its own Chromium browser. It does **not** reuse the Windows/Yandex profile. Each Threads account must be logged into the server browser once.

The browser is visible through noVNC. The host port is bound to `127.0.0.1` only; do not expose port 6080 publicly. Connect through an SSH tunnel from your computer:

```bash
ssh -L 6080:127.0.0.1:6080 USER@YOUR_SERVER_IP
```

Then open `http://127.0.0.1:6080/vnc.html` and enter the first 8 characters of `VNC_PASSWORD` (x11vnc legacy authentication uses an 8-character password). Log into Threads in the Chromium window. The browser profile is stored under `./data/threads_accounts/account_N/browser_profile` and survives container restarts.

## Deploy on an Ubuntu VPS

1. Install Docker Engine and the Docker Compose plugin.
2. Copy this project to the VPS.
3. Create `.env` from the example and enter the KIE key, Telegram bot token, your private Telegram chat ID, and a strong VNC password:

```bash
cp server.env.example .env
nano .env
```

4. Start the service:

```bash
docker compose -f docker-compose.server.yml up -d --build
```

5. Check startup logs:

```bash
docker compose -f docker-compose.server.yml logs -f --tail=100
```

6. Open the SSH tunnel and log into each account through noVNC.
7. In the private Telegram chat, send `/status`, then `/scan 1`.

## Telegram commands

- `/help`
- `/scan 1` or `/scan all`
- `/stop 1` or `/stop all`
- `/pause 1`, `/resume 1`
- `/status`
- `/accounts`
- `/stats`
- `/browser 1` — sends a screenshot of the current account browser

Account definitions live in `data/accounts.json`. If the file does not exist, account 1 is created automatically. Add more accounts by editing that file, for example:

```json
{
  "accounts": [
    {"id": 1, "name": "Аккаунт 1", "enabled": true},
    {"id": 2, "name": "Аккаунт 2", "enabled": true}
  ]
}
```

Each account gets an isolated browser profile and feed settings file. Feed settings use the same keys as the desktop version: `skip_replies_inside_threads`, `skip_posts_with_media`, `minimum_text_length`, `seo_keywords`, and `stop_words`.

## Safety and operational notes

- Start with one account and verify login, scanning, and one publication before enabling more accounts.
- The server stores an action state before clicking Publish. If the click may have happened but confirmation fails, the action is marked `uncertain`; it must be checked manually before any retry.
- Telegram polling is restricted to `TELEGRAM_CHAT_ID`.
- Browser profiles, database, settings, `.env`, and VNC password are persisted locally in `./data` or kept in `.env`; they are not included in this source package.
- Use the service in compliance with Threads' rules and applicable limits. Avoid excessive or repetitive activity.

## Validation status

The source package is statically syntax-checked. A live Threads login and publication test must be completed on the VPS because it requires the user's authenticated Threads session and VPS network/browser environment.


## Update the GitHub server branch from Windows

The archive contains `UPDATE_GITHUB.ps1`. It updates the separate `server-text-v1` branch and does not rewrite `main`.

In PowerShell, open the extracted project folder and run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\UPDATE_GITHUB.ps1
```

Git for Windows and GitHub authentication are required. The script copies the current text-only server source, preserves the existing root `.gitignore`, excludes `data/`, and pushes the branch. It never copies `.env` or account browser profiles.
