# Kie AI BYOK (beta)

## Compatibility
Chrome extension 1.3.2 remains unchanged. Existing /api/generate request and response shapes, device proof, quotas and comment post-processing are preserved. /api/seo-expand and Telegram assistant keep their existing provider. Settings are per active commercial installation, authorized using the Telegram account attached to the license. Test licenses retain the existing provider and limits.

## Deployment checklist
- Run node --check server.js, node --check byok.js and node --test byok.test.js in extension-api.
- Validate Telegram widget and login callback on the configured public URL, then verify license isolation and logout, cross-origin rejection, key storage and reset against a staging database. Do not point a staging service at the production database or production bot webhooks.
- Configure BYOK_ENCRYPTION_KEY as a securely generated 32-byte hex secret in Render only (openssl rand -hex 32). Keep a protected backup; loss or rotation without migration requires users to enter their keys again. Never commit secrets.
- Leave BYOK_ENABLED unset until live Kie API tests and browser checks pass. Set BYOK_ENABLED=true only when ready for beta. Restart after environment changes.
- Test the four model endpoints with an authorized personal key, checking actual latency, cost, response formats, JSON validity and real extension behavior. Paid test requests are explicit.
- With the flag disabled, existing personal settings fail closed instead of using the owner's paid key. Resetting from personal to standard intentionally restores the original developer-funded route.
- To onboard a client, share /settings. No new extension archive is required. A user without a linked Telegram account cannot use the cabinet until their commercial license is correctly associated.
- To add a model, verify its official Kie endpoint and request/response schema, extend the fixed MODELS registry and add regression tests. Never accept a client-supplied API URL.

## API references
https://docs.kie.ai/market/deepseek-v4-1-flash
https://docs.kie.ai/market/chat/gpt-6-1-terra
https://docs.kie.ai/market/gemini/gemini-4-hydrogen-openai
https://docs.kie.ai/market/claude/claude-haiku-5-5
https://docs.kie.ai/common-api/get-account-credits

## Known limitations
The beta fixes reasoning at economical defaults; it does not expose arbitrary model parameters. Real API latency may exceed the practical Chrome MV3 service worker fetch limit. No automatic retries are made for personal paid generation. Live Kie and Telegram tests are required before enabling. The cabinet uses the existing bot's Telegram Login configuration.
