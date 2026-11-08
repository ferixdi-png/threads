import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import pg from "pg";
import crypto from "node:crypto";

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
const KIE_URL = "https://api.kie.ai/openai/v1/responses";
const MODEL = "deepseek-v4-1-flash";

if (!process.env.DATABASE_URL || !JWT_SECRET || !KIE_API_KEY) {
  console.error("Required env vars: DATABASE_URL, JWT_SECRET, KIE_API_KEY");
  process.exit(1);
}

app.use(helmet());
app.use(cors({
  origin: (origin, callback) => {
    if (
      !origin ||
      origin.startsWith("chrome-extension://") ||
      origin === "https://www.threads.com" ||
      origin === "https://threads.com"
    ) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  }
}));
app.use(express.json({ limit: "32kb" }));
app.use("/api/", rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

const sha = value =>
  crypto.createHash("sha256").update(String(value)).digest("hex");

const promoConfig = JSON.parse(
  process.env.PROMO_CODES_JSON ||
  JSON.stringify({ ferixditest: 1, ferixdiuse30: 30 })
);

async function initDb() {
  await pool.query(`CREATE TABLE IF NOT EXISTS promo_codes (
    code_hash TEXT PRIMARY KEY,
    duration_hours INTEGER NOT NULL CHECK(duration_hours > 0),
    enabled BOOLEAN NOT NULL DEFAULT TRUE
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS licenses (
    installation_hash TEXT PRIMARY KEY,
    promo_code_hash TEXT NOT NULL REFERENCES promo_codes(code_hash),
    activated_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked BOOLEAN NOT NULL DEFAULT FALSE
  )`);

  for (const [code, duration] of Object.entries(promoConfig)) {
    const hours = Number(duration) * 24;
    if (Number.isInteger(hours) && hours > 0) {
      await pool.query(
        `INSERT INTO promo_codes(code_hash, duration_hours)
         VALUES($1, $2)
         ON CONFLICT(code_hash) DO UPDATE
         SET duration_hours = EXCLUDED.duration_hours, enabled = TRUE`,
        [sha(code.toLowerCase()), hours]
      );
    }
  }
}

const auth = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const claims = jwt.verify(token, JWT_SECRET);
    const result = await pool.query(
      "SELECT expires_at, revoked FROM licenses WHERE installation_hash = $1",
      [claims.sub]
    );
    const license = result.rows[0];

    if (
      !license ||
      license.revoked ||
      new Date(license.expires_at) <= new Date()
    ) {
      return res.status(403).json({ error: "Лицензия истекла или отключена" });
    }

    req.installationHash = claims.sub;
    return next();
  } catch {
    return res.status(401).json({ error: "Требуется действующая лицензия" });
  }
};

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "FERIXDI Threads API" });
});

app.post("/api/activate", async (req, res) => {
  const code = String(req.body?.code || "").trim().toLowerCase();
  const installationId = String(req.body?.installationId || "").trim();

  if (
    !/^[a-z0-9_-]{4,80}$/.test(code) ||
    !/^[0-9a-f-]{20,80}$/i.test(installationId)
  ) {
    return res.status(400).json({
      error: "Проверьте промокод и идентификатор установки"
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const installationHash = sha(installationId);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [installationHash]
    );

    const existing = await client.query(
      "SELECT expires_at, revoked FROM licenses WHERE installation_hash = $1 FOR UPDATE",
      [installationHash]
    );

    if (existing.rowCount) {
      const row = existing.rows[0];

      if (row.revoked || new Date(row.expires_at) <= new Date()) {
        await client.query("ROLLBACK");
        return res.status(403).json({
          error: "Срок доступа истёк. Обратитесь в поддержку"
        });
      }

      await client.query("COMMIT");
      const remainingSeconds = Math.max(
        60,
        Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000)
      );

      return res.json({
        token: jwt.sign(
          { sub: installationHash },
          JWT_SECRET,
          { expiresIn: remainingSeconds }
        ),
        expiresAt: row.expires_at
      });
    }

    const promo = await client.query(
      "SELECT duration_hours FROM promo_codes WHERE code_hash = $1 AND enabled = TRUE FOR SHARE",
      [sha(code)]
    );

    if (!promo.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: "Промокод не найден или отключён"
      });
    }

    const activatedAt = new Date();
    const expiresAt = new Date(
      activatedAt.getTime() + Number(promo.rows[0].duration_hours) * 3_600_000
    );

    await client.query(
      `INSERT INTO licenses
       (installation_hash, promo_code_hash, activated_at, expires_at)
       VALUES($1, $2, $3, $4)`,
      [installationHash, sha(code), activatedAt, expiresAt]
    );

    await client.query("COMMIT");

    const token = jwt.sign(
      { sub: installationHash },
      JWT_SECRET,
      { expiresIn: Math.max(60, Math.floor((expiresAt - activatedAt) / 1000)) }
    );

    return res.json({ token, expiresAt: expiresAt.toISOString() });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("activation error", error);
    return res.status(500).json({
      error: "Не удалось активировать лицензию"
    });
  } finally {
    client.release();
  }
});

const BASE_INSTRUCTIONS = `Ты — внимательный и харизматичный участник Threads.
Напиши один естественный комментарий на русском языке, который добавляет новую мысль к конкретной публикации.
Не пересказывай текст и не используй универсальную заготовку.
Не рекламируй себя без прямой уместной связи.
Не выдумывай факты и личный опыт.
Не добавляй ссылки, @упоминания и призывы подписаться.
Максимум 500 символов.
Если публикация не подходит для содержательного ответа, верни category="skip" и пустой comment.
Верни только JSON: {"category":"expert|humor|advice|skip","comment":"..."}.`;

app.post("/api/generate", auth, async (req, res) => {
  const postText = String(req.body?.postText || "").trim().slice(0, 5000);
  const customPrompt = String(req.body?.customPrompt || "").trim().slice(0, 8000);

  if (postText.length < 10) {
    return res.status(400).json({
      error: "В публикации недостаточно текста"
    });
  }

  try {
    const response = await fetch(KIE_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KIE_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: MODEL,
        stream: false,
        reasoning: { effort: "none" },
        instructions:
          BASE_INSTRUCTIONS +
          (customPrompt
            ? `\n\nДополнительные требования пользователя:\n${customPrompt}`
            : ""),
        input: `Оцени публикацию Threads и подготовь комментарий:\n\n${postText}`
      }),
      signal: AbortSignal.timeout(90_000)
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

    const category = String(parsed.category || "skip").toLowerCase();
    const comment = String(parsed.comment || "")
      .replace(/\s+/g, " ")
      .trim();

    if (!["expert", "humor", "advice", "skip"].includes(category)) {
      throw new Error("Неизвестная категория ответа");
    }

    if (category !== "skip" && (!comment || comment.length > 500)) {
      throw new Error("Комментарий пустой или превышает 500 символов");
    }

    if (/(https?:\/\/|www\.|@[\w.]+)/i.test(comment)) {
      throw new Error("AI вернул ссылку или упоминание, ответ отклонён");
    }

    return res.json({
      category,
      comment: category === "skip" ? "" : comment
    });
  } catch (error) {
    console.error("generation error", error);
    return res.status(502).json({
      error: error.message || "Не удалось создать комментарий"
    });
  }
});

initDb()
  .then(() => {
    app.listen(port, () => {
      console.log(`FERIXDI API listening on ${port}`);
    });
  })
  .catch(error => {
    console.error("Database init failed", error);
    process.exit(1);
  });
