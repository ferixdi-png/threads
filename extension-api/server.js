import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import pg from "pg";
import crypto from "node:crypto";
import { installLicenseBot } from "./license-bot.js";
import { installTelegramAI } from "./telegram-ai.js";
import { installByok } from "./byok.js";

const { Pool } = pg;
const app = express();

// Render работает за reverse proxy; доверяем одному прокси перед rate limiter.
app.set("trust proxy", 1);
const port = Number(process.env.PORT || 3000);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("render.com")
    ? { rejectUnauthorized: false }
    : undefined
});

const JWT_SECRET = process.env.JWT_SECRET;
const KIE_API_KEY = process.env.KIE_API_KEY;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_BOT_USERNAME = "Ferixdi_app_Bot";
const PUBLIC_API_URL = "https://ferixdi-threads-api-7ar1.onrender.com";
const KIE_URL = "https://api.kie.ai/openai/v1/responses";
const MODEL = "deepseek-v4-1-flash";

// Повторяем временно неудачные обращения к KIE, не прерывая API из-за кратких сбоев.
async function fetchKieWithRetry(url, options) {
  const { timeoutMs = 90000, ...fetchOptions } = options;
  const retryableStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
  let lastError;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        ...fetchOptions,
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!retryableStatuses.has(response.status)) {
        // Иногда шлюз возвращает HTTP 200 с пустым/повреждённым JSON.
        // Проверяем копию ответа, чтобы основной обработчик мог прочитать тело повторно.
        if (response.ok) {
          try {
            const payload = await response.clone().json();
            if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
              throw new Error("KIE returned an invalid JSON object");
            }
          } catch (error) {
            if (attempt === 3) return response;
            console.warn(`KIE returned invalid JSON; retry ${attempt}/2:`, error?.message || error);
            await new Promise(resolve => setTimeout(resolve, 800 * attempt));
            continue;
          }
        }
        return response;
      }

      if (attempt === 3) return response;
      console.warn(`KIE temporary HTTP ${response.status}; retry ${attempt}/2`);
    } catch (error) {
      lastError = error;
      if (attempt === 3) throw error;
      console.warn(`KIE request failed; retry ${attempt}/2:`, error?.message || error);
    }

    await new Promise(resolve => setTimeout(resolve, 800 * attempt));
  }

  throw lastError || new Error("KIE request failed after retries");
}


if (!process.env.DATABASE_URL || !JWT_SECRET || !KIE_API_KEY || !TELEGRAM_BOT_TOKEN) {
  console.error("Required env vars: DATABASE_URL, JWT_SECRET, KIE_API_KEY, TELEGRAM_BOT_TOKEN");
  process.exit(1);
}

app.use(helmet());
app.use((req, res, next) => {
  // The Telegram widget callback runs on our own login page, so its
  // fetch is same-origin (PUBLIC_API_URL), not oauth.telegram.org.
  const isTelegramAuthCallback =
    req.path === "/api/telegram/auth" &&
    (req.headers.origin === PUBLIC_API_URL ||
      req.headers.origin === "https://oauth.telegram.org");

  cors({
    origin: (origin, callback) => {
      if (
        !origin ||
        origin.startsWith("chrome-extension://") ||
        origin === "https://www.threads.com" ||
        origin === "https://threads.com" ||
        isTelegramAuthCallback ||
        (origin === PUBLIC_API_URL && req.path.startsWith("/settings/"))
      ) return callback(null, true);
      return callback(new Error("Origin not allowed"));
    }
  })(req, res, next);
});
app.use(express.json({
  limit: "256kb",
  verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));
app.use("/api/", rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

const sha = value =>
  crypto.createHash("sha256").update(String(value)).digest("hex");

const LICENSE_ADMIN_KEY = process.env.LICENSE_ADMIN_KEY || "";
const THREADSLAB_CODE_HASH = sha("threadslab");
const DEFAULT_TEST_DAILY_LIMIT = 20;
const THREADSLAB_DAILY_LIMIT = 30;

const testDailyLimitFor = (promoCodeHash) =>
  promoCodeHash === THREADSLAB_CODE_HASH ? THREADSLAB_DAILY_LIMIT : DEFAULT_TEST_DAILY_LIMIT;

async function initDb() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ferixdi-license-schema-v1'))");
    await client.query(`CREATE TABLE IF NOT EXISTS promo_codes (
      code_hash TEXT PRIMARY KEY,
      duration_hours INTEGER,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      plan TEXT NOT NULL DEFAULT 'commercial',
      revoked_at TIMESTAMPTZ
    )`);
    await client.query("ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'commercial'");
    await client.query("ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ");
    await client.query("ALTER TABLE promo_codes DROP CONSTRAINT IF EXISTS promo_codes_duration_hours_check");
    await client.query("ALTER TABLE promo_codes ALTER COLUMN duration_hours DROP NOT NULL");
    await client.query("ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_duration_hours_check CHECK (duration_hours IS NULL OR duration_hours > 0)");

    await client.query(`CREATE TABLE IF NOT EXISTS licenses (
      installation_hash TEXT PRIMARY KEY,
      promo_code_hash TEXT NOT NULL REFERENCES promo_codes(code_hash),
      activated_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ,
      revoked BOOLEAN NOT NULL DEFAULT FALSE,
      device_public_key TEXT,
      telegram_user_hash TEXT,
      revoked_at TIMESTAMPTZ
    )`);
    await client.query("ALTER TABLE licenses ALTER COLUMN expires_at DROP NOT NULL");
    await client.query("ALTER TABLE licenses ADD COLUMN IF NOT EXISTS device_public_key TEXT");
    await client.query("ALTER TABLE licenses ADD COLUMN IF NOT EXISTS telegram_user_hash TEXT");
    await client.query("ALTER TABLE licenses ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ");

    await client.query(`CREATE TABLE IF NOT EXISTS daily_usage (
      installation_hash TEXT PRIMARY KEY REFERENCES licenses(installation_hash) ON DELETE CASCADE,
      usage_date DATE NOT NULL,
      replies_count INTEGER NOT NULL DEFAULT 0 CHECK (replies_count >= 0),
      last_reply_at TIMESTAMPTZ
    )`);

    await client.query(`CREATE TABLE IF NOT EXISTS telegram_auth_sessions (
      state_hash TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      telegram_user_hash TEXT,
      ticket TEXT UNIQUE,
      ticket_expires_at TIMESTAMPTZ,
      consumed_at TIMESTAMPTZ
    )`);

    await client.query(`CREATE TABLE IF NOT EXISTS promo_redemptions (
      promo_code_hash TEXT NOT NULL REFERENCES promo_codes(code_hash),
      telegram_user_hash TEXT NOT NULL,
      redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (promo_code_hash, telegram_user_hash)
    )`);

    await client.query(`CREATE TABLE IF NOT EXISTS commercial_redemptions (
      promo_code_hash TEXT PRIMARY KEY REFERENCES promo_codes(code_hash),
      device_hash TEXT NOT NULL,
      activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);

    await client.query(`CREATE TABLE IF NOT EXISTS device_request_nonces (
      device_hash TEXT NOT NULL,
      nonce TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (device_hash, nonce)
    )`);

    await client.query("CREATE INDEX IF NOT EXISTS telegram_auth_sessions_expiry_idx ON telegram_auth_sessions(expires_at)");
    await client.query("CREATE INDEX IF NOT EXISTS device_request_nonces_expiry_idx ON device_request_nonces(expires_at)");

    const testCodeHash = sha("ferixditest");
    const secondTestCodeHash = sha("ferixditest2");
    const oldCommercialCodeHash = sha("ferixdiuse30");

    // Тестовый код остаётся многоразовым для разных пользователей, срок 24 часа.
    // Он намеренно не получает device_public_key и не проходит аппаратную проверку.
    await client.query(
      `INSERT INTO promo_codes(code_hash, duration_hours, enabled, plan, revoked_at)
       VALUES($1, 24, TRUE, 'test', NULL), ($2, 24, TRUE, 'test', NULL)
       ON CONFLICT(code_hash) DO UPDATE
       SET plan = 'test'`,
      [testCodeHash, secondTestCodeHash]
    );
    // Partner trial: same 24-hour test plan, with a separate daily quota.
    // Do not reactivate this code automatically if it is later revoked.
    await client.query(
      `INSERT INTO promo_codes(code_hash, duration_hours, enabled, plan, revoked_at)
       VALUES($1, 24, TRUE, 'test', NULL)
       ON CONFLICT(code_hash) DO NOTHING`,
      [THREADSLAB_CODE_HASH]
    );
    // Existing test expiration dates are preserved.

    // Старый коммерческий код и все выданные по нему лицензии отзываются.
    // Повторный запуск не включает его обратно.
    await client.query(
      "UPDATE promo_codes SET enabled = FALSE, revoked_at = COALESCE(revoked_at, NOW()) WHERE code_hash = $1",
      [oldCommercialCodeHash]
    );
    await client.query(
      "DELETE FROM licenses WHERE promo_code_hash = $1",
      [oldCommercialCodeHash]
    );

    await byok.init(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const auth = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const claims = jwt.verify(token, JWT_SECRET);
    const result = await pool.query(
      `SELECT l.expires_at, l.revoked, l.revoked_at, l.device_public_key, l.promo_code_hash, p.plan, p.enabled
       FROM licenses l
       JOIN promo_codes p ON p.code_hash = l.promo_code_hash
       WHERE l.installation_hash = $1`,
      [claims.sub]
    );
    const license = result.rows[0];

    if (
      !license ||
      !license.enabled ||
      license.revoked ||
      license.revoked_at ||
      (license.expires_at && new Date(license.expires_at) <= new Date())
    ) {
      return res.status(403).json({ error: "Лицензия истекла или отключена" });
    }

    const plan = license.plan || "commercial";
    if (plan !== "test") {
      const timestamp = String(req.get("X-Ferixdi-Device-Timestamp") || "");
      const nonce = String(req.get("X-Ferixdi-Device-Nonce") || "");
      const signature = String(req.get("X-Ferixdi-Device-Signature") || "");
      const timestampNumber = Number(timestamp);

      if (
        !license.device_public_key ||
        !/^\d{13}$/.test(timestamp) ||
        !/^[A-Za-z0-9_-]{24,80}$/.test(nonce) ||
        !/^[A-Za-z0-9_-]{40,180}$/.test(signature) ||
        !Number.isFinite(timestampNumber) ||
        Math.abs(Date.now() - timestampNumber) > 120000
      ) {
        return res.status(403).json({ error: "Требуется проверка устройства. Проверьте установку FERIXDI Device Host." });
      }

      const bodyHash = crypto.createHash("sha256").update(req.rawBody || Buffer.alloc(0)).digest("hex");
      const payload = [req.method.toUpperCase(), req.originalUrl, bodyHash, timestamp, nonce].join("\n");
      const publicKey = crypto.createPublicKey({
        key: Buffer.from(license.device_public_key, "base64"),
        format: "der",
        type: "spki"
      });
      const validSignature = crypto.verify(
        "sha256",
        Buffer.from(payload, "utf8"),
        publicKey,
        Buffer.from(signature, "base64url")
      );

      if (!validSignature) {
        return res.status(403).json({ error: "Проверка устройства не пройдена." });
      }

      await pool.query("DELETE FROM device_request_nonces WHERE expires_at < NOW()");
      const nonceInsert = await pool.query(
        `INSERT INTO device_request_nonces(device_hash, nonce, expires_at)
         VALUES($1, $2, NOW() + INTERVAL '10 minutes')
         ON CONFLICT DO NOTHING
         RETURNING nonce`,
        [claims.sub, nonce]
      );
      if (!nonceInsert.rowCount) {
        return res.status(403).json({ error: "Повторный запрос устройства отклонён." });
      }
    }

    req.licenseExpiresAt = license.expires_at;
    req.installationHash = claims.sub;
    req.plan = plan === "test" ? "test" : "full";
    if (req.plan === "test") req.testDailyLimit = testDailyLimitFor(license.promo_code_hash);
    return next();
  } catch {
    return res.status(401).json({ error: "Требуется действующая лицензия" });
  }
};

const byok = installByok({ app, pool, validTelegramLogin, telegramBotUsername: TELEGRAM_BOT_USERNAME, publicUrl: PUBLIC_API_URL });

app.get("/", (_req, res) => {
  res.json({ ok: true, service: "FERIXDI Threads API" });
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "FERIXDI Threads API" });
});

async function ensureDailyUsage(installationHash) {
  await pool.query(
    `INSERT INTO daily_usage(installation_hash, usage_date, replies_count, last_reply_at)
     VALUES($1, (NOW() AT TIME ZONE 'Europe/Moscow')::date, 0, NULL)
     ON CONFLICT(installation_hash) DO UPDATE
     SET usage_date = (NOW() AT TIME ZONE 'Europe/Moscow')::date, replies_count = 0, last_reply_at = NULL
     WHERE daily_usage.usage_date < (NOW() AT TIME ZONE 'Europe/Moscow')::date`,
    [installationHash]
  );
}

app.get("/api/license/status", auth, async (req, res) => {
  try {
    if (req.plan !== "test") {
      return res.json({
        plan: "full",
        expiresAt: null,
        dailyLimit: null,
        used: null,
        remaining: null,
        minIntervalSeconds: 0
      });
    }

    await ensureDailyUsage(req.installationHash);
    const result = await pool.query(
      "SELECT replies_count, last_reply_at FROM daily_usage WHERE installation_hash = $1",
      [req.installationHash]
    );
    const row = result.rows[0] || { replies_count: 0, last_reply_at: null };
    const used = Number(row.replies_count) || 0;
    const nextReplyAt = row.last_reply_at
      ? new Date(row.last_reply_at).getTime() + 180000
      : null;
    const waitSeconds = nextReplyAt
      ? Math.max(0, Math.ceil((nextReplyAt - Date.now()) / 1000))
      : 0;

    return res.json({
      plan: "test",
      expiresAt: req.licenseExpiresAt,
      dailyLimit: req.testDailyLimit,
      used,
      remaining: Math.max(0, req.testDailyLimit - used),
      minIntervalSeconds: 180,
      waitSeconds
    });
  } catch (error) {
    console.error("license status error", error);
    return res.status(500).json({ error: "Не удалось проверить лимиты доступа" });
  }
});


function validTelegramLogin(user) {
  if (!user || !/^\d{1,20}$/.test(String(user.id || ""))) return false;
  const authDate = Number(user.auth_date);
  if (!Number.isInteger(authDate) || Math.abs(Date.now() / 1000 - authDate) > 300) return false;
  if (typeof user.hash !== "string" || !/^[a-f0-9]{64}$/i.test(user.hash)) return false;
  const checkString = Object.keys(user)
    .filter(key => key !== "hash" && user[key] !== undefined && user[key] !== null)
    .sort()
    .map(key => key + "=" + String(user[key]))
    .join("\n");
  const secret = crypto.createHash("sha256").update(TELEGRAM_BOT_TOKEN).digest();
  const expected = crypto.createHmac("sha256", secret).update(checkString).digest("hex");
  const actualBuffer = Buffer.from(user.hash, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

app.post("/api/telegram/start", async (_req, res) => {
  try {
    const state = crypto.randomBytes(32).toString("hex");
    await pool.query("INSERT INTO telegram_auth_sessions(state_hash, expires_at) VALUES($1, NOW() + INTERVAL '10 minutes')", [sha(state)]);
    return res.json({ state, loginUrl: PUBLIC_API_URL + "/telegram/login?state=" + state });
  } catch (error) {
    console.error("telegram start error", error);
    return res.status(500).json({ error: "Не удалось начать проверку Telegram" });
  }
});

app.get("/telegram/login", async (req, res) => {
  const state = String(req.query.state || "");
  if (!/^[a-f0-9]{64}$/.test(state)) return res.status(400).send("Некорректный запрос авторизации");
  const session = await pool.query("SELECT state_hash FROM telegram_auth_sessions WHERE state_hash = $1 AND expires_at > NOW() AND ticket IS NULL", [sha(state)]);
  if (!session.rowCount) return res.status(410).send("Ссылка авторизации истекла. Вернитесь в расширение и начните заново.");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' https://telegram.org https://oauth.telegram.org 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self' https://oauth.telegram.org; frame-src https://oauth.telegram.org https://telegram.org; child-src https://oauth.telegram.org; img-src data: https:; base-uri 'none'; form-action 'none'");
  res.type("html").send(`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FERIXDI Threads — Telegram</title>
<style>body{margin:0;background:#080A0B;color:#fff;font:16px Arial;display:grid;min-height:100vh;place-items:center}.box{max-width:420px;padding:28px;text-align:center}p{color:#aaa;line-height:1.5}#status{margin-top:22px;color:#6CA9D4}</style></head>
<body><main class="box"><h2>Подтверждение Telegram</h2><p>Войдите через Telegram, чтобы привязать доступ к вашему аккаунту. Пароль и код входа Telegram не передаются расширению.</p>
<div id="widget"><script async src="https://telegram.org/js/telegram-widget.js?22" data-telegram-login="${TELEGRAM_BOT_USERNAME}" data-size="large" data-userpic="false" data-onauth="onTelegramAuth(user)" data-request-access="write" onerror="document.getElementById('status').textContent='Не удалось загрузить кнопку Telegram. Обновите страницу или попробуйте другой браузер.'"></script></div><div id="status">Ожидаем подтверждение...</div></main>
<script>const state=${JSON.stringify(state)};function onTelegramAuth(user){document.getElementById("status").textContent="Проверяем аккаунт...";fetch("/api/telegram/auth",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({state,user})}).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error||"Ошибка проверки");return d;}).then(()=>{document.getElementById("status").textContent="Telegram подтверждён. Вернитесь в расширение и нажмите «Активировать».";}).catch(e=>{document.getElementById("status").textContent=e.message;});}window.onTelegramAuth=onTelegramAuth;</script>
</body></html>`);
});

app.post("/api/telegram/auth", async (req, res) => {
  const state = String(req.body?.state || "");
  const user = req.body?.user;
  if (!/^[a-f0-9]{64}$/.test(state) || !validTelegramLogin(user)) return res.status(401).json({ error: "Не удалось подтвердить Telegram. Попробуйте войти ещё раз." });
  const ticket = crypto.randomBytes(32).toString("hex");
  try {
    const result = await pool.query(`UPDATE telegram_auth_sessions SET telegram_user_hash=$2,ticket=$3,ticket_expires_at=NOW()+INTERVAL '5 minutes' WHERE state_hash=$1 AND expires_at>NOW() AND ticket IS NULL RETURNING state_hash`, [sha(state), sha(user.id), ticket]);
    if (!result.rowCount) return res.status(410).json({ error: "Сессия авторизации истекла. Начните проверку заново." });
    return res.json({ ok: true });
  } catch (error) {
    console.error("telegram auth error", error);
    return res.status(500).json({ error: "Не удалось сохранить подтверждение Telegram" });
  }
});

app.get("/api/telegram/status", async (req, res) => {
  const state = String(req.query.state || "");
  if (!/^[a-f0-9]{64}$/.test(state)) return res.status(400).json({ error: "Некорректная сессия" });
  try {
    const result = await pool.query("SELECT ticket,ticket_expires_at FROM telegram_auth_sessions WHERE state_hash=$1 AND expires_at>NOW() AND consumed_at IS NULL", [sha(state)]);
    if (!result.rowCount || !result.rows[0].ticket || new Date(result.rows[0].ticket_expires_at) <= new Date()) return res.json({ authenticated: false });
    return res.json({ authenticated: true, ticket: result.rows[0].ticket });
  } catch (error) {
    console.error("telegram status error", error);
    return res.status(500).json({ error: "Не удалось проверить Telegram" });
  }
});


app.post("/api/device/challenge", (_req, res) => {
  const nonce = crypto.randomBytes(32).toString("base64url");
  const challengeToken = jwt.sign(
    { purpose: "device-activation", nonce },
    JWT_SECRET,
    { expiresIn: "2m" }
  );
  return res.json({ nonce, challengeToken });
});

app.post("/api/activate", async (req, res) => {
  const code = String(req.body?.code || "").trim().toLowerCase();
  if (code === "ferixdiuse30") {
    return res.status(400).json({ error: "Общий промокод ferixdiuse30 больше не действует. Инструкция по получению индивидуального промокода и обновлению расширения: https://t.me/+N95tG912uswyMzFi" });
  }
  const installationId = String(req.body?.installationId || "").trim();
  const ticket = String(req.body?.telegramTicket || "").trim();
  const devicePublicKey = String(req.body?.devicePublicKey || "").trim();
  const challengeToken = String(req.body?.challengeToken || "").trim();
  const deviceSignature = String(req.body?.deviceSignature || "").trim();

  if (!/^[a-z0-9_-]{4,80}$/.test(code) || !/^[a-f0-9]{64}$/.test(ticket)) {
    return res.status(400).json({ error: "Подтвердите Telegram и проверьте промокод" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ticketResult = await client.query(
      "SELECT telegram_user_hash FROM telegram_auth_sessions WHERE ticket=$1 AND ticket_expires_at>NOW() AND consumed_at IS NULL FOR UPDATE",
      [ticket]
    );
    if (!ticketResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(401).json({ error: "Подтверждение Telegram истекло. Войдите через Telegram ещё раз." });
    }
    const telegramUserHash = ticketResult.rows[0].telegram_user_hash;

    const promo = await client.query(
      "SELECT plan, enabled, revoked_at, duration_hours FROM promo_codes WHERE code_hash=$1 FOR UPDATE",
      [sha(code)]
    );
    if (!promo.rowCount || !promo.rows[0].enabled || promo.rows[0].revoked_at) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Промокод не найден или отключён" });
    }

    const plan = promo.rows[0].plan || "commercial";
    if (plan === "commercial") {
      const reserved = await client.query("SELECT assigned_user_hash FROM license_bot_pool WHERE code_hash=$1 FOR UPDATE", [sha(code)]);
      if (reserved.rowCount && reserved.rows[0].assigned_user_hash !== telegramUserHash) {
        await client.query("ROLLBACK");
        return res.status(403).json({error:"Этот промокод выдаётся через Telegram-бота и доступен только его получателю."});
      }
    }
    let licenseKey;
    let storedPublicKey = null;

    if (plan === "test") {
      if (!/^[0-9a-f-]{20,80}$/i.test(installationId)) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Не удалось определить установку расширения." });
      }
      licenseKey = sha(installationId);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [licenseKey]);

      const existing = await client.query(
        "SELECT promo_code_hash, expires_at, revoked, revoked_at, telegram_user_hash FROM licenses WHERE installation_hash=$1 FOR UPDATE",
        [licenseKey]
      );
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (row.revoked || row.revoked_at) {
          await client.query("ROLLBACK");
          return res.status(403).json({ error: "Доступ для этой установки отключён. Обратитесь в поддержку." });
        }
        if (row.promo_code_hash === sha(code) && (!row.telegram_user_hash || row.telegram_user_hash === telegramUserHash) && row.expires_at && new Date(row.expires_at) > new Date()) {
          await client.query("UPDATE telegram_auth_sessions SET consumed_at=NOW() WHERE ticket=$1", [ticket]);
          await client.query("COMMIT");
          return res.json({ token: jwt.sign({ sub: licenseKey }, JWT_SECRET), expiresAt: row.expires_at, plan: "test" });
        }
        // A second trial may replace only an expired original trial belonging to the same Telegram user.
        const canRetryExpiredTest = code === "ferixditest2" &&
          row.promo_code_hash === sha("ferixditest") &&
          row.telegram_user_hash === telegramUserHash &&
          row.expires_at && new Date(row.expires_at) <= new Date();
        if (!canRetryExpiredTest) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "Для этой установки уже активирован другой доступ." });
        }
      }

      const priorRedemption = await client.query(
        "SELECT 1 FROM promo_redemptions WHERE promo_code_hash=$1 AND telegram_user_hash=$2",
        [sha(code), telegramUserHash]
      );
      if (priorRedemption.rowCount) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Этот тестовый промокод уже использован вашим Telegram-аккаунтом." });
      }

      await client.query(
        "INSERT INTO promo_redemptions(promo_code_hash,telegram_user_hash) VALUES($1,$2)",
        [sha(code), telegramUserHash]
      );
    } else {
      if (
        !/^[A-Za-z0-9+/]{80,200}={0,2}$/.test(devicePublicKey) ||
        !challengeToken ||
        !/^[A-Za-z0-9_-]{40,180}$/.test(deviceSignature)
      ) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "⚠️ Для активации бессрочной лицензии установите компонент защиты.\n\nОткройте распакованную папку FERIXDI Threads и запустите:\n• Windows — INSTALL-WINDOWS.cmd\n• macOS — INSTALL-MAC.command\n\nПосле установки перезапустите Chrome и повторите активацию промокода. Повторно устанавливать расширение не требуется." });
      }

      let challenge;
      try {
        challenge = jwt.verify(challengeToken, JWT_SECRET);
      } catch {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Проверка устройства истекла. Повторите активацию." });
      }
      if (challenge.purpose !== "device-activation" || typeof challenge.nonce !== "string") {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Некорректная проверка устройства." });
      }

      let publicKey;
      try {
        publicKey = crypto.createPublicKey({
          key: Buffer.from(devicePublicKey, "base64"),
          format: "der",
          type: "spki"
        });
      } catch {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Некорректный ключ устройства." });
      }

      if (publicKey.asymmetricKeyType !== "ec" || publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Требуется ключ P-256." });
      }
      const proofValid = crypto.verify(
        "sha256",
        Buffer.from(challenge.nonce, "utf8"),
        publicKey,
        Buffer.from(deviceSignature, "base64url")
      );
      if (!proofValid) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "Не удалось подтвердить владение ключом устройства." });
      }

      licenseKey = sha(devicePublicKey);
      storedPublicKey = devicePublicKey;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [licenseKey]);

      const redemption = await client.query(
        "SELECT device_hash FROM commercial_redemptions WHERE promo_code_hash=$1 FOR UPDATE",
        [sha(code)]
      );
      if (redemption.rowCount && redemption.rows[0].device_hash !== licenseKey) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Этот коммерческий промокод уже привязан к другому компьютеру." });
      }

      const existing = await client.query(
        "SELECT promo_code_hash, revoked, revoked_at, telegram_user_hash FROM licenses WHERE installation_hash=$1 FOR UPDATE",
        [licenseKey]
      );
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (row.promo_code_hash === sha(code)) {
          if (row.revoked || row.revoked_at) {
            await client.query("ROLLBACK");
            return res.status(403).json({ error: "Эта лицензия отозвана и не может быть активирована повторно." });
          }
          await client.query("UPDATE telegram_auth_sessions SET consumed_at=NOW() WHERE ticket=$1", [ticket]);
          await client.query("COMMIT");
          return res.json({ token: jwt.sign({ sub: licenseKey }, JWT_SECRET), expiresAt: null, plan: "full" });
        }
        if (!row.revoked && !row.revoked_at) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "На этом компьютере уже активирована коммерческая лицензия." });
        }

        // Отозванную лицензию можно заменить новым промокодом, но прежний код остаётся отозванным.
        await client.query(
          `UPDATE licenses
           SET promo_code_hash=$2, activated_at=NOW(), expires_at=NULL,
               revoked=FALSE, device_public_key=$3, telegram_user_hash=$4, revoked_at=NULL
           WHERE installation_hash=$1`,
          [licenseKey, sha(code), storedPublicKey, telegramUserHash]
        );
      }

      if (!redemption.rowCount) {
        await client.query(
          "INSERT INTO commercial_redemptions(promo_code_hash,device_hash) VALUES($1,$2)",
          [sha(code), licenseKey]
        );
      }
    }

    const expiresAt = plan === "test" ? new Date(Date.now() + Number(promo.rows[0].duration_hours) * 3600000) : null;
    await client.query(
      `INSERT INTO licenses(
        installation_hash,promo_code_hash,activated_at,expires_at,revoked,device_public_key,telegram_user_hash
      ) VALUES($1,$2,NOW(),$5,FALSE,$3,$4)
       ON CONFLICT(installation_hash) DO UPDATE
       SET promo_code_hash=EXCLUDED.promo_code_hash,
           activated_at=EXCLUDED.activated_at,
           expires_at=EXCLUDED.expires_at,
           revoked=FALSE,
           device_public_key=EXCLUDED.device_public_key,
           telegram_user_hash=EXCLUDED.telegram_user_hash,
           revoked_at=NULL`,
      [licenseKey, sha(code), storedPublicKey, telegramUserHash, expiresAt]
    );
    await client.query("UPDATE telegram_auth_sessions SET consumed_at=NOW() WHERE ticket=$1", [ticket]);
    await client.query("COMMIT");

    return res.json({
      token: jwt.sign({ sub: licenseKey }, JWT_SECRET),
      expiresAt,
      plan: plan === "test" ? "test" : "full"
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("activation error", error);
    return res.status(500).json({ error: "Не удалось активировать лицензию" });
  } finally {
    client.release();
  }
});

app.post("/api/license/refresh", async (req, res) => {
  const installationId = String(req.body?.installationId || "").trim();
  if (!/^[0-9a-f-]{20,80}$/i.test(installationId)) {
    return res.status(400).json({ error: "Некорректный идентификатор тестовой установки." });
  }
  try {
    const licenseKey = sha(installationId);
    const result = await pool.query(
      `SELECT l.revoked,l.revoked_at,l.expires_at,p.plan
       FROM licenses l JOIN promo_codes p ON p.code_hash=l.promo_code_hash
       WHERE l.installation_hash=$1`,
      [licenseKey]
    );
    const license = result.rows[0];
    if (!license || license.revoked || license.revoked_at || license.plan !== "test" ||
        (license.expires_at && new Date(license.expires_at) <= new Date())) {
      return res.status(403).json({ error: "Тестовая лицензия недоступна." });
    }
    return res.json({ token: jwt.sign({ sub: licenseKey }, JWT_SECRET), expiresAt: license.expires_at, plan: "test" });
  } catch (error) {
    console.error("test license refresh error", error);
    return res.status(500).json({ error: "Не удалось восстановить тестовый доступ." });
  }
});

function requireLicenseAdmin(req, res, next) {
  if (!LICENSE_ADMIN_KEY) return res.status(503).json({ error: "Администрирование лицензий ещё не настроено." });
  const supplied = String(req.get("X-Ferixdi-Admin-Key") || "");
  const expected = Buffer.from(LICENSE_ADMIN_KEY);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return res.status(401).json({ error: "Недостаточно прав." });
  }
  return next();
}

app.post("/api/admin/promo-codes/generate", requireLicenseAdmin, async (req, res) => {
  const count = Number(req.body?.count ?? 50);
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    return res.status(400).json({ error: "Количество кодов должно быть от 1 до 100." });
  }
  const client = await pool.connect();
  const codes = [];
  try {
    await client.query("BEGIN");
    while (codes.length < count) {
      const code = crypto.randomBytes(32).toString("hex");
      const inserted = await client.query(
        "INSERT INTO promo_codes(code_hash,duration_hours,enabled,plan) VALUES($1,NULL,TRUE,'commercial') ON CONFLICT DO NOTHING RETURNING code_hash",
        [sha(code)]
      );
      if (inserted.rowCount) codes.push(code);
    }
    await client.query("COMMIT");
    return res.json({ count: codes.length, plan: "full", expiresAt: null, codes });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("promo code generation error", error);
    return res.status(500).json({ error: "Не удалось создать промокоды." });
  } finally {
    client.release();
  }
});

app.get("/api/admin/licenses", requireLicenseAdmin, async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT l.installation_hash AS "licenseKey", p.plan,
              l.activated_at AS "activatedAt", l.expires_at AS "expiresAt",
              l.revoked, l.revoked_at AS "revokedAt",
              l.telegram_user_hash AS "telegramUserHash"
       FROM licenses l JOIN promo_codes p ON p.code_hash=l.promo_code_hash
       ORDER BY l.activated_at DESC LIMIT 500`
    );
    return res.json({ licenses: result.rows });
  } catch (error) {
    console.error("license admin list error", error);
    return res.status(500).json({ error: "Не удалось получить список лицензий." });
  }
});

app.post("/api/admin/licenses/revoke", requireLicenseAdmin, async (req, res) => {
  const licenseKey = String(req.body?.licenseKey || "").trim();
  if (!/^[a-f0-9]{64}$/.test(licenseKey)) {
    return res.status(400).json({ error: "Некорректный идентификатор лицензии." });
  }
  try {
    const result = await pool.query(
      "UPDATE licenses SET revoked=TRUE, revoked_at=COALESCE(revoked_at,NOW()) WHERE installation_hash=$1 RETURNING installation_hash",
      [licenseKey]
    );
    return res.json({ success: true, revoked: result.rowCount === 1 });
  } catch (error) {
    console.error("license revoke error", error);
    return res.status(500).json({ error: "Не удалось отозвать лицензию." });
  }
});

app.post("/api/admin/promo-codes/revoke", requireLicenseAdmin, async (req, res) => {
  const code = String(req.body?.code || "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{4,80}$/.test(code)) {
    return res.status(400).json({ error: "Некорректный промокод." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const promo = await client.query(
      "UPDATE promo_codes SET enabled=FALSE, revoked_at=COALESCE(revoked_at,NOW()) WHERE code_hash=$1 RETURNING code_hash",
      [sha(code)]
    );
    if (!promo.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Промокод не найден." });
    }
    const licenses = await client.query(
      "UPDATE licenses SET revoked=TRUE, revoked_at=COALESCE(revoked_at,NOW()) WHERE promo_code_hash=$1 RETURNING installation_hash",
      [sha(code)]
    );
    await client.query("COMMIT");
    return res.json({ success: true, revokedLicenses: licenses.rowCount });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("promo revoke error", error);
    return res.status(500).json({ error: "Не удалось отозвать промокод." });
  } finally {
    client.release();
  }
});

const BASE_INSTRUCTIONS = `Ты — внимательный и естественный участник Threads.
Подготовь один содержательный комментарий на русском языке, который относится именно к этой публикации.
Старайся отвечать на каждую публикацию, где можно написать хотя бы одну уместную мысль. Не выбирай skip только потому, что тема бытовая, личная, эмоциональная, развлекательная, рекламная или не относится напрямую к нише владельца.
Если автор задаёт вопрос — дай конкретный ответ по доступному контексту. Если делится опытом или мнением — добавь релевантное наблюдение, уточнение или доброжелательную реакцию. Если просит совет — предложи практичный шаг.
Выбирай skip ТОЛЬКО если публикация фактически не содержит понятного смысла для ответа: один набор эмодзи/символов, бессвязный текст, чистый спам/розыгрыш без предмета обсуждения, одни ссылки либо настолько мало контекста, что любой ответ потребует выдумать факты.
Не пересказывай текст и не используй универсальные заготовки.
Не рекламируй себя без прямой уместной связи.
Не выдумывай факты, личный опыт, услуги, клиентов или результаты.
Не придумывай ссылки. Разрешено использовать только точные ссылки, отдельно переданные владельцем аккаунта, и только при выполнении указанного для каждой ссылки условия.
Не добавляй @упоминания и призывы подписаться.
Соблюдай персональные настройки владельца и выбранные параметры ответа, если они не противоречат точности и уместности.
Один комментарий, без повторов. Строго не более 500 символов; перед возвратом проверь длину.
Если выбираешь skip, укажи в reason короткую конкретную причину. Для остальных категорий reason оставь пустым.
Верни только JSON: {"category":"expert|humor|advice|skip","comment":"...","reason":"..."}.`;

app.post("/api/seo-expand", auth, async (req, res) => {
  const seed = String(req.body?.seed || "").trim().slice(0, 1500);
  if (!seed) return res.status(400).json({ error: "Введите исходные SEO-слова" });

  try {
    const response = await fetchKieWithRetry(KIE_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + KIE_API_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: MODEL,
        stream: false,
        reasoning: { effort: "none" },
        instructions: [
          "Ты — специалист по семантическому поиску и расширению ключевых слов для поиска релевантных публикаций в Threads.",
          "По исходным словам пользователя предложи дополнительные русские и английские синонимы, словоформы, устойчивые выражения и близкие формулировки, которые реально встречаются в пользовательских публикациях.",
          "Не повторяй исходные слова. Не добавляй слишком общие слова, случайные темы, названия брендов, хэштеги, имена пользователей и рекламные фразы.",
          "Сохраняй узкую тематическую релевантность. Лучше 15 точных вариантов, чем 80 широких и случайных.",
          "Верни только валидный JSON-объект формата {\"words\":[\"слово 1\",\"слово 2\"]}. Максимум 50 элементов. Без Markdown и пояснений."
        ].join("\n"),
        input: "Исходные SEO-слова:\n" + seed
      }),
      timeoutMs: 60000
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) {
      const message = data?.error?.message || data?.msg || "KIE AI не смог расширить SEO-список";
      return res.status(502).json({ error: message });
    }

    let raw = (data.output || [])
      .flatMap(item => item.type === "message"
        ? (item.content || []).filter(part => part.type === "output_text").map(part => part.text || "")
        : [])
      .join("")
      .trim()
      .replace(/^\`\`\`(?:json)?\s*/i, "")
      .replace(/\s*\`\`\`$/, "");

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const first = raw.indexOf("{");
      const last = raw.lastIndexOf("}");
      if (first < 0 || last <= first) throw new Error("AI вернул список в неверном формате");
      parsed = JSON.parse(raw.slice(first, last + 1));
    }

    const words = [...new Set((Array.isArray(parsed.words) ? parsed.words : [])
      .map(value => String(value || "").replace(/\s+/g, " ").trim())
      .filter(value => value.length >= 2 && value.length <= 80)
      .filter(value => !/https?:|www\.|@|#/.test(value))
      .map(value => value.toLocaleLowerCase("ru-RU")))]
      .slice(0, 50);

    if (!words.length) return res.status(502).json({ error: "AI не предложил подходящих дополнительных слов. Попробуйте уточнить тему." });
    return res.json({ words });
  } catch (error) {
    console.error("SEO expansion error", error);
    return res.status(502).json({ error: error.message || "Не удалось расширить SEO-список" });
  }
});

app.post("/api/generate", auth, async (req, res) => {
  const postText = String(req.body?.postText || "").trim().slice(0, 5000);
  const protectedClient = req.body?.clientMode === "protected";
  const customerSettings = protectedClient && req.body?.customerSettings && typeof req.body.customerSettings === "object"
    ? req.body.customerSettings : {};
  const cleanSetting = (key, limit = 500) => String(customerSettings[key] || "").trim().slice(0, limit);
  const profileFields = [
    ["Ниша", "accountNiche"], ["Деятельность", "accountActivity"],
    ["Целевая аудитория", "accountAudience"], ["Предложение", "accountOffer"],
    ["Темы и компетенции", "accountTopics"], ["Правила самопрезентации", "selfPromoRules"],
    ["Голос аккаунта", "accountVoice"], ["Чего избегать", "accountAvoid"]
  ];
  const profilePrompt = protectedClient
    ? profileFields.map(([label, key]) => {
        const value = cleanSetting(key, 700);
        return value ? label + ": " + value : "";
      }).filter(Boolean).join("\n")
    : "";
  const customerPrompt = protectedClient ? cleanSetting("prompt", 4000) : "";
  const customPrompt = protectedClient ? "" : String(req.body?.customPrompt || "").trim().slice(0, 10000);
  const linksText = protectedClient ? cleanSetting("accountLinks", 3000) : "";
  const rawLinks = protectedClient
    ? linksText.split(/\r?\n/).map(line => {
        const parts = line.split("|").map(part => part.trim());
        return { name: parts[0], url: parts[1], condition: parts.slice(2).join(" | ") };
      })
    : (Array.isArray(req.body?.socialLinks) ? req.body.socialLinks : []);
  const socialLinks = rawLinks.slice(0, 10).map(item => {
    const name = String(item?.name || "").trim().slice(0, 60);
    const url = String(item?.url || "").trim().slice(0, 300);
    const condition = String(item?.condition || "").trim().slice(0, 300);
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || !name || !condition) return null;
      return { name, url, condition };
    } catch { return null; }
  }).filter(Boolean);
  const allowedUrls = new Set(socialLinks.map(item => item.url));
  const tone = protectedClient
    ? (["natural", "expert", "friendly", "humor", "formal"].includes(customerSettings.responseTone) ? customerSettings.responseTone : "natural")
    : "natural";
  const requestedLength = protectedClient
    ? Number(customerSettings.responseLength || 300)
    : 300;
  const maxCommentLength = Number.isFinite(requestedLength)
    ? Math.max(50, Math.min(500, requestedLength))
    : 300;
  const styleSettings = protectedClient ? [
    "Тон ответа: " + tone,
    "Эмодзи: " + (customerSettings.useEmoji ? "можно, только если уместно" : "не использовать"),
    "CAPS-слово: " + (customerSettings.useCapsWord ? "допускается редко и уместно" : "не использовать"),
    "Восклицания: " + (customerSettings.useExclamation ? "допускаются умеренно" : "не использовать"),
    "Вопрос в конце: " + (customerSettings.useQuestionEnding ? "допускается, если естественно" : "не задавать вопрос ради вовлечения"),
    "Первое лицо: " + (customerSettings.useFirstPerson ? "можно" : "не использовать без необходимости"),
    "Неформальное обращение: " + (customerSettings.useInformalAddress ? "можно" : "нейтральное обращение"),
    "Короткие предложения: " + (customerSettings.useShortSentences ? "предпочтительны" : "естественная длина"),
    "Лёгкий юмор: " + (customerSettings.useLightHumor ? "можно по ситуации" : "не использовать"),
    "Профессиональные термины: " + (customerSettings.useProfessionalTerms ? "можно по теме" : "простая лексика"),
    "Мягкий CTA: " + (customerSettings.useSoftCTA ? "разрешён только при явной уместности" : "не добавлять"),
    "Самопрезентация: " + (customerSettings.allowSelfPromotion ? "разрешена только при соответствии правилам владельца и контексту" : "запрещена")
  ].join("\n") : "";


  if (postText.length < 10) {
    return res.status(400).json({
      error: "В публикации недостаточно текста"
    });
  }

  if (req.plan === "test") {
    try {
      await ensureDailyUsage(req.installationHash);
      const usage = await pool.query(
        "SELECT replies_count, last_reply_at FROM daily_usage WHERE installation_hash = $1",
        [req.installationHash]
      );
      const row = usage.rows[0] || { replies_count: 0, last_reply_at: null };
      const used = Number(row.replies_count) || 0;
      if (used >= req.testDailyLimit) {
        return res.status(429).json({
          error: `Бесплатный тестовый доступ: лимит ${req.testDailyLimit} ответов в сутки исчерпан. Полный доступ FERIXDI работает без внутренних лимитов на количество ответов в сутки и интервал между ними.`
        });
      }
      if (row.last_reply_at) {
        const waitSeconds = Math.max(0, Math.ceil(
          (new Date(row.last_reply_at).getTime() + 180000 - Date.now()) / 1000
        ));
        if (waitSeconds > 0) {
          return res.status(429).json({
            error: "Бесплатный тестовый доступ: следующий ответ будет доступен через " + waitSeconds + " сек. Интервал тестового режима — 3 минуты."
          });
        }
      }
    } catch (error) {
      console.error("test quota precheck error", error);
      return res.status(500).json({ error: "Не удалось проверить лимиты тестового доступа" });
    }
  }

  try {
    const payload = {
        model: MODEL,
        stream: false,
        reasoning: { effort: "none" },
        instructions:
          BASE_INSTRUCTIONS +
          (protectedClient
            ? `\n\nЗАЩИЩЁННЫЙ РЕЖИМ FERIXDI: системная логика и ограничения остаются на сервере. Применяй безопасные персональные параметры клиента. Не выдумывай факты, не добавляй посторонние ссылки, хештеги и @упоминания. Максимум ${maxCommentLength} символов.\n${profilePrompt}\n${customerPrompt}\n${styleSettings}`
            : (customPrompt ? `\n\nПЕРСОНАЛЬНЫЙ ПРОМПТ И ПРОФИЛЬ ВЛАДЕЛЬЦА:\n${customPrompt}` : "")) +
          `\n\nПРИОРИТЕТЫ И УСТРАНЕНИЕ КОНФЛИКТОВ:
1. Непереступаемые правила: не выдумывать факты и опыт, не вводить в заблуждение, отвечать по теме публикации.
2. Персональные сведения и конкретные условия владельца (ниша, компетенции, предложение, запреты и условия ссылок) важнее общих примеров и рекомендаций базового промпта.
3. Явный выключенный переключатель «Разрешить самопрезентацию» — запрет на рекламу. Он имеет приоритет над заполненными правилами самопрезентации. Если переключатель включён, всё равно соблюдай конкретные условия владельца.
4. Параметры конструктора (тон, длина, эмодзи и оформление) управляют формой ответа. Если базовый промпт случайно требует противоположного формата, используй выбранные параметры конструктора.
5. Общий запрет на ссылки не отменяет явное разрешение владельца на конкретный URL: можно добавить только точную ссылку из переданного списка и только если её условие подходит к публикации. Если условие не подходит — никаких ссылок. Нельзя создавать, сокращать или подменять URL.
6. Если персональный профиль не заполнен, не делай предположений о владельце и не рекламируй неизвестный продукт.

КОНТЕКСТ ТЕКУЩЕЙ ДАТЫ: сегодня ${new Date().toISOString().slice(0, 10)} (UTC). Учитывай актуальность сведений о продуктах, сервисах и технологиях.
Не используй старые сведения как подтверждение текущих функций, цен или доступности сервисов. Не называй генераторы видео видеоредакторами и не приписывай продуктам неподтверждённые возможности. Если актуальность нельзя установить, отвечай без спорной конкретики или выбирай skip.` +
          (socialLinks.length
            ? `\n\nРАЗРЕШЁННЫЕ ССЫЛКИ ВЛАДЕЛЬЦА:\n${socialLinks.map(link => "- " + link.name + ": " + link.url + " | условие: " + link.condition).join("\n")}\nИспользуй URL только при полном смысловом совпадении с условием. Не добавляй больше одной ссылки в комментарий.`
            : "\n\nРАЗРЕШЁННЫХ ССЫЛОК НЕТ. Не добавляй URL."),
        input: `Оцени публикацию Threads и подготовь комментарий:\n\n${postText}`
    };
    const personalResponse = req.plan === "full" ? await byok.generate(req.installationHash, payload) : null;
    const response = personalResponse || await fetchKieWithRetry(KIE_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KIE_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      timeoutMs: 90_000
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return res.status(502).json({
        error:
          data?.error?.message ||
          data?.msg ||
          `KIE AI вернул ошибку ${response.status}`
      });
    }

    if (data.error) {
      return res.status(502).json({
        error: data.error.message || "Ошибка KIE AI"
      });
    }

    let raw = (data.output || [])
      .flatMap(item =>
        item.type === "message"
          ? (item.content || [])
              .filter(part => part.type === "output_text")
              .map(part => part.text || "")
          : []
      )
      .join("")
      .trim();

    raw = raw
      .replace(/^\`\`\`(?:json)?\s*/i, "")
      .replace(/\s*\`\`\`$/, "");

    let parsed;

    try {
      parsed = JSON.parse(raw);
    } catch {
      const first = raw.indexOf("{");
      const last = raw.lastIndexOf("}");
      if (first < 0 || last <= first) {
        throw new Error("Модель вернула ответ в неверном формате");
      }
      parsed = JSON.parse(raw.slice(first, last + 1));
    }

    const parsedComment = String(parsed.comment || "").trim();
    // Если модель вернула осмысленный комментарий, но забыла category,
    // не теряем его из-за неуказанного поля.
    const category = String(parsed.category || (parsedComment ? "advice" : "skip")).toLowerCase();
    const skipReason = String(parsed.reason || "").replace(/\s+/g, " ").trim().slice(0, 180);
    // Диагностика частоты пропусков без записи текста публикаций или комментариев.
    console.log("Generation decision", JSON.stringify({ category, reason: category === "skip" ? skipReason : "", postLength: postText.length, plan: req.plan }));
    let comment = String(parsed.comment || "")
      .replace(/\s+/g, " ")
      .trim();

    // Убираем повтор всего комментария, даже если копии склеены точкой без пробела.
    const normalizeDuplicate = value =>
      value.toLocaleLowerCase("ru-RU").replace(/[\s\p{P}\p{S}]+/gu, "");
    const normalizedComment = normalizeDuplicate(comment);
    if (normalizedComment.length >= 2 && normalizedComment.length % 2 === 0) {
      const halfNormalized = normalizedComment.length / 2;
      if (normalizedComment.slice(0, halfNormalized) === normalizedComment.slice(halfNormalized)) {
        let boundary = 0;
        for (let i = 1; i <= comment.length; i++) {
          if (normalizeDuplicate(comment.slice(0, i)).length === halfNormalized) {
            boundary = i;
            break;
          }
        }
        if (boundary > 0) {
          comment = comment.slice(0, boundary).trim();
          console.log("Duplicate generated comment removed");
        }
      }
    }

    // Лимит зависит от явно заданного стиля: короткие промпты ограничиваем 180 символами.
    if (comment.length > maxCommentLength) {
      const shortened = comment.slice(0, maxCommentLength);
      const sentenceEnd = Math.max(
        shortened.lastIndexOf("."),
        shortened.lastIndexOf("!"),
        shortened.lastIndexOf("?")
      );
      const lastSpace = shortened.lastIndexOf(" ");
      const cutAt = sentenceEnd >= Math.floor(maxCommentLength * 0.55)
        ? sentenceEnd + 1
        : lastSpace >= Math.floor(maxCommentLength * 0.55)
          ? lastSpace
          : maxCommentLength;
      comment = shortened.slice(0, cutAt).trim();
      console.log("Comment shortened to style limit", maxCommentLength);
    }

    if (!["expert", "humor", "advice", "skip"].includes(category)) {
      throw new Error("Неизвестная категория ответа");
    }

    if (category !== "skip" && !comment) {
      throw new Error("Комментарий пустой");
    }

    const foundUrls = comment.match(/https?:\/\/[^\s<>()]+/gi) || [];
    const cleanedUrls = foundUrls.map(value => value.replace(/[.,!?;:]+$/g, ""));
    if (cleanedUrls.some(url => !allowedUrls.has(url))) {
      throw new Error("AI добавил ссылку, которой нет в настройках аккаунта. Ответ отклонён.");
    }
    const textWithoutUrls = comment.replace(/https?:\/\/[^\s<>()]+/gi, "");
    if (/@[\w.]+/i.test(comment) || /www\./i.test(textWithoutUrls)) {
      throw new Error("AI добавил постороннее упоминание или адрес сайта. Ответ отклонён.");
    }

    let usage = null;
    if (req.plan === "test" && category !== "skip") {
      await ensureDailyUsage(req.installationHash);
      const updated = await pool.query(
        `UPDATE daily_usage
         SET replies_count = replies_count + 1, last_reply_at = NOW()
         WHERE installation_hash = $1
           AND usage_date = (NOW() AT TIME ZONE 'Europe/Moscow')::date
           AND replies_count < $2
           AND (last_reply_at IS NULL OR last_reply_at <= NOW() - INTERVAL '3 minutes')
         RETURNING replies_count`,
        [req.installationHash, req.testDailyLimit]
      );

      if (!updated.rowCount) {
        const current = await pool.query(
          "SELECT replies_count, last_reply_at FROM daily_usage WHERE installation_hash = $1",
          [req.installationHash]
        );
        const row = current.rows[0] || { replies_count: 0, last_reply_at: null };
        const used = Number(row.replies_count) || 0;
        const waitSeconds = row.last_reply_at
          ? Math.max(0, Math.ceil((new Date(row.last_reply_at).getTime() + 180000 - Date.now()) / 1000))
          : 0;
        return res.status(429).json({
          error: used >= req.testDailyLimit
            ? `Бесплатный тестовый доступ: лимит ${req.testDailyLimit} ответов в сутки исчерпан. Полный доступ FERIXDI работает без внутренних лимитов на количество ответов в сутки и интервал между ними.`
            : "Бесплатный тестовый доступ: соблюдайте интервал 3 минуты между ответами. Повторите через " + waitSeconds + " сек."
        });
      }
      usage = {
        plan: "test",
        dailyLimit: req.testDailyLimit,
        used: Number(updated.rows[0].replies_count),
        remaining: Math.max(0, req.testDailyLimit - Number(updated.rows[0].replies_count)),
        minIntervalSeconds: 180
      };
    } else if (req.plan === "full") {
      usage = { plan: "full", dailyLimit: null, used: null, remaining: null, minIntervalSeconds: 0 };
    }

    return res.json({
      category,
      comment: category === "skip" ? "" : comment,
      reason: category === "skip" ? skipReason : "",
      usage
    });
  } catch (error) {
    console.error("generation error", error);
    return res.status(502).json({
      error: error.message || "Не удалось создать комментарий"
    });
  }
});

const licenseBot = installLicenseBot({app,pool,requireLicenseAdmin,sha,publicUrl:PUBLIC_API_URL});
const telegramAI = installTelegramAI({app,pool,publicUrl:PUBLIC_API_URL});
initDb()
  .then(() => licenseBot.init())
  .then(() => {
    app.listen(port, () => {
      console.log(`FERIXDI API listening on ${port}`);
      licenseBot.register().catch(() => console.error("License bot webhook registration failed"));
      telegramAI.init().then(() => telegramAI.register()).catch(() => console.error("Telegram AI initialization failed"));
    });
  })
  .catch(error => {
    console.error("Database init failed", error);
    process.exit(1);
  });
