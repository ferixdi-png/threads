# FERIXDI Threads Extension API

Node.js API used by the FERIXDI Threads Chrome extension.

## Render deployment

This folder contains a Render Blueprint at `render.yaml`. It defines:

- `ferixdi-threads-api` — public Node.js Web Service.
- `ferixdi-threads-db` — PostgreSQL database used for promo-code activation and license expiry.

The service is configured for the Frankfurt region and the free plans for initial testing. Render's free Postgres plan is temporary; review its current expiration and pricing in the Render Dashboard before relying on it for production.

## Required environment variables

Render Blueprint generates `JWT_SECRET` and connects `DATABASE_URL` automatically. Set `KIE_API_KEY` and `TELEGRAM_BOT_TOKEN` in the service's Environment page. Do not commit these secrets to GitHub or send them in chat. In BotFather, configure the Telegram Login Widget domain as `ferixdi-threads-api-7ar1.onrender.com`.

`PROMO_CODES_JSON` defaults to:
```json
{"ferixditest":1,"ferixdiuse30":30}
```

Durations are in days. Each installation is granted its own license period from its first successful activation. License state and expiry are stored in PostgreSQL; the extension only stores its installation ID and signed token.

The 24-hour `ferixditest` code activates the free test tier: up to 20 generated replies per Moscow calendar day, with a minimum 3-minute interval between generated replies. These limits are enforced by the API. Codes longer than 24 hours, including `ferixdiuse30`, activate the full tier with no FERIXDI-imposed daily reply quota or mandatory reply interval. Threads' own platform rules and limits still apply.

## Local run

Requires Node.js 20+ and a PostgreSQL database.

```bash
npm install
DATABASE_URL=postgresql://... JWT_SECRET=... KIE_API_KEY=... TELEGRAM_BOT_TOKEN=... npm start
``

Health check: `GET /health`

Endpoints:
- `POST /api/telegram/start` — create a short-lived Telegram login session.
- `GET /telegram/login?state=...` — Telegram Login Widget page.
- `POST /api/telegram/auth` — validate Telegram signature server-side.
- `GET /api/telegram/status?state=...` — retrieve the short-lived activation ticket.
- `POST /api/activate` — activate a promo code using a verified Telegram ticket. The 24-hour code is redeemable once per Telegram account; 30-day codes remain available to different users.
- `POST /api/generate` — generate a text-only Threads reply (requires a valid license token).

## Important

This API is an initial integration component. Before customer release, test activation, expiry, KIE responses, CORS, rate limits, and real Chrome-extension communication end to end.
