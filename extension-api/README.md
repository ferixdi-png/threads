# FERIXDI Threads Extension API

Node.js API used by the FERIXDI Threads Chrome extension.

## Render deployment

This folder contains a Render Blueprint at `render.yaml`. It defines:

- `ferixdi-threads-api` — public Node.js Web Service.
- `ferixdi-threads-db` — PostgreSQL database used for promo-code activation and license expiry.

The service is configured for the Frankfurt region and the free plans for initial testing. Render's free Postgres plan is temporary; review its current expiration and pricing in the Render Dashboard before relying on it for production.

## Required environment variables

Render Blueprint generates `JWT_SECRET` and connects `DATABASE_URL` automatically. Set `KIE_API_KEY` in the service's Environment page. Do not commit this secret to GitHub or send it in chat.

`PROMO_CODES_JSON` defaults to:
```json
{"ferixditest":1,"ferixdiuse30":30}
```

Durations are in days. Each installation is granted its own license period from its first successful activation. License state and expiry are stored in PostgreSQL; the extension only stores its installation ID and signed token.

## Local run

Requires Node.js 20+ and a PostgreSQL database.

```bash
npm install
DATABASE_URL=postgresql://... JWT_SECRET=... KIE_API_KEY=... npm start
``

Health check: `GET /health`

Endpoints:
- `POST /api/activate` — activate a promo code for an installation.
- `POST /api/generate` — generate a text-only Threads reply (requires a valid license token).

## Important

This API is an initial integration component. Before customer release, test activation, expiry, KIE responses, CORS, rate limits, and real Chrome-extension communication end to end.
