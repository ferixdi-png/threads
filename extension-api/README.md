# FERIXDI Threads Extension API

Node.js API used by the FERIXDI Threads Chrome extension.

## Render deployment

The API is deployed from `extension-api/` on Render and uses PostgreSQL for license state. The current deployment may remain on Render Free during initial rollout. The current free PostgreSQL instance has a scheduled expiry on 2026-12-08, so upgrade it or migrate the data before that date. Free services may sleep and have lower availability; this is acceptable for initial testing, not a long-term production guarantee.

Required environment variables:
- `DATABASE_URL` — PostgreSQL connection string.
- `JWT_SECRET` — signing key for API sessions and short-lived device challenges.
- `KIE_API_KEY` — KIE API key.
- `TELEGRAM_BOT_TOKEN` — Telegram login widget bot token.
- `LICENSE_ADMIN_KEY` — long random secret used only for license administration.

Never commit secrets to GitHub or expose them in client code.

## License model

- `ferixditest` is a perpetual test code. It does not use the native device host or physical-device binding. Existing test limits remain enforced by the API: 20 generated replies per Moscow calendar day and a 3-minute minimum interval.
- Commercial codes are perpetual and single-device. A code is permanently associated with the first successfully verified device public key.
- All Chrome profiles for the same Windows user share the same native host and DPAPI-protected private key. Each profile can therefore use the same commercial license on that computer.
- The native host creates an ECDSA P-256 key pair. The private key is protected with Windows DPAPI for the current Windows user. The server stores only the public key and its hash.
- Every authenticated commercial API request is signed by the native host and checked by the API. Replayed request nonces are rejected.
- Revoking a license or promo code is permanent. A revoked license cannot be reactivated with the same code.

The client-side component is not tamper-proof against a determined local administrator. This design protects against ordinary code sharing, copied extension folders, copied browser profiles, and use of a commercial code on a second computer; it is not a hardware security module.

## Windows native host installation

The Windows release archive contains:
- the Chrome extension files;
- `native-host/Ferixdi.DeviceHost.exe`;
- `native-host/Install-FerixdiNativeHost.ps1`.

Install the extension in Chrome first. Open `chrome://extensions`, enable Developer mode if using an unpacked build, and copy the extension ID(s). If profile IDs differ, separate them with commas. Run PowerShell as the current Windows user (administrator rights are not required):

```powershell
powershell -ExecutionPolicy Bypass -File .\\native-host\\Install-FerixdiNativeHost.ps1 -ExtensionId YOUR_32_CHARACTER_EXTENSION_ID
```

The installer copies the host to `%LOCALAPPDATA%\\FERIXDI\\NativeHost`, registers it for the current Windows user, and permits the specified extension ID. Restart Chrome after installation. The host registration is shared by all Chrome profiles under that Windows user; install the extension in each profile using the the corresponding extension ID in each profile.

## License administration API

All admin endpoints require the `X-Ferixdi-Admin-Key` header matching `LICENSE_ADMIN_KEY`.

Generate 50 perpetual commercial codes (each code is returned only once):
```http
POST /api/admin/promo-codes/generate
Content-Type: application/json
X-Ferixdi-Admin-Key: YOUR_ADMIN_KEY

{"count":50}
```

List licenses:
```http
GET /api/admin/licenses
X-Ferixdi-Admin-Key: YOUR_ADMIN_KEY
```

Revoke one license by its `licenseKey` from the admin list:
```http
POST /api/admin/licenses/revoke
Content-Type: application/json
X-Ferixdi-Admin-Key: YOUR_ADMIN_KEY

{"licenseKey":"64-character-license-hash"}
```

Revoke a promo code and all licenses issued from it:
```http
POST /api/admin/promo-codes/revoke
Content-Type: application/json
X-Ferixdi-Admin-Key: YOUR_ADMIN_KEY

{"code":"PROMO_CODE"}
```

The API stores only SHA-256 hashes of promo codes. Generated plaintext codes are returned once and are not written to server logs.

## Local run

Requires Node.js 20+ and PostgreSQL.

```bash
npm install
DATABASE_URL=postgresql://... JWT_SECRET=... KIE_API_KEY=... TELEGRAM_BOT_TOKEN=... LICENSE_ADMIN_KEY=... npm start
```

Health check: `GET /health`.

Endpoints:
- `POST /api/telegram/start` — create a short-lived Telegram login session.
- `GET /telegram/login?state=...` — Telegram Login Widget page.
- `POST /api/telegram/auth` — validate Telegram signature server-side.
- `GET /api/telegram/status?state=...` — retrieve the short-lived activation ticket.
- `POST /api/device/challenge` — issue a short-lived device activation challenge.
- `POST /api/activate` — activate a perpetual test or commercial license.
- `POST /api/license/refresh` — refresh an existing test license without device binding.
- `GET /api/license/status` — inspect the current plan and test limits.
- `POST /api/generate` — generate a Threads reply (requires a valid license).

## Important

The database migration runs in one PostgreSQL transaction: it makes `ferixditest` perpetual, disables `ferixdiuse30`, and revokes all licenses issued from `ferixdiuse30`. The initial rollout may use Render Free as requested. Secure a database export/backup before applying the migration, and upgrade or migrate the Free database before 2026-12-08. Test activation, cross-profile device sharing, second-device rejection, revocation, test limits, KIE responses, CORS, and real Chrome-extension communication end to end before customer release.
