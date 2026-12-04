import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";

const BASE = "https://api.kie.ai";
export const MODELS = Object.freeze({
  "deepseek-v4-1-flash": {
    "name": "DeepSeek V4.1 Flash",
    "path": "/openai/v1/responses",
    "protocol": "responses",
    "effort": "none",
    "plain": true
  },
  "gpt-6-1-terra": {
    "name": "GPT 6.1 Terra",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "none"
  },
  "gpt-6-1-sol": {
    "name": "GPT 6.1 Sol",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-6-2-sol": {
    "name": "GPT 6.2 Sol",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-6-2-astra": {
    "name": "GPT 6.2 Astra",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-6-sol": {
    "name": "GPT 6 Sol",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-6-astra": {
    "name": "GPT 6 Astra",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-5-6-terra": {
    "name": "GPT 5.6 Terra",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-5-6-sol": {
    "name": "GPT 5.6 Sol",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-5-6-luna": {
    "name": "GPT 5.6 Luna",
    "path": "/codex/v1/responses",
    "protocol": "responses",
    "effort": "low"
  },
  "gpt-5-2": {
    "name": "GPT 5.2",
    "path": "/gpt-5-2/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": false
  },
  "claude-haiku-5-5": {
    "name": "Claude Haiku 5.5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-sonnet-5-5": {
    "name": "Claude Sonnet 5.5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-opus-5-5": {
    "name": "Claude Opus 5.5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-fable-5": {
    "name": "Claude Fable 5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-sonnet-5": {
    "name": "Claude Sonnet 5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-opus-5": {
    "name": "Claude Opus 5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-opus-4-8": {
    "name": "Claude Opus 4.8",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-opus-4-7": {
    "name": "Claude Opus 4.7",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-opus-4-6": {
    "name": "Claude Opus 4.6",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-opus-4-5": {
    "name": "Claude Opus 4.5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-sonnet-4-6": {
    "name": "Claude Sonnet 4.6",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-sonnet-4-5": {
    "name": "Claude Sonnet 4.5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "claude-haiku-4-5": {
    "name": "Claude Haiku 4.5",
    "path": "/claude/v1/messages",
    "protocol": "messages"
  },
  "gemini-4-hydrogen": {
    "name": "Gemini 4 Hydrogen",
    "path": "/gemini-4-hydrogen-openai/v1/chat/completions",
    "protocol": "completions",
    "effort": "low",
    "includeThoughts": true
  },
  "gemini-4-neon": {
    "name": "Gemini 4 Neon",
    "path": "/gemini-4-neon-openai/v1/chat/completions",
    "protocol": "completions",
    "effort": "low",
    "includeThoughts": true
  },
  "gemini-4-carbon": {
    "name": "Gemini 4 Carbon",
    "path": "/gemini-4-carbon-openai/v1/chat/completions",
    "protocol": "completions",
    "effort": "low",
    "includeThoughts": true
  },
  "gemini-4-argon": {
    "name": "Gemini 4 Argon",
    "path": "/gemini-4-argon-openai/v1/chat/completions",
    "protocol": "completions",
    "effort": "low",
    "includeThoughts": true
  },
  "gemini-3-8-flash": {
    "name": "Gemini 3.8 Flash",
    "path": "/gemini-3-8-flash-openai/v1/chat/completions",
    "protocol": "completions",
    "effort": "low",
    "includeThoughts": true
  },
  "gemini-3-7-flash": {
    "name": "Gemini 3.7 Flash",
    "path": "/gemini-3-7-flash-openai/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": true
  },
  "gemini-3-6-flash": {
    "name": "Gemini 3.6 Flash",
    "path": "/gemini-3-6-flash-openai/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": true
  },
  "gemini-3-5-flash": {
    "name": "Gemini 3.5 Flash",
    "path": "/gemini-3-5-flash-openai/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": true
  },
  "gemini-3-1-pro": {
    "name": "Gemini 3.1 Pro",
    "path": "/gemini-3.1-pro/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": true
  },
  "gemini-3-pro": {
    "name": "Gemini 3 Pro",
    "path": "/gemini-3-pro/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": true
  },
  "gemini-2-5-pro": {
    "name": "Gemini 2.5 Pro",
    "path": "/gemini-2.5-pro/v1/chat/completions",
    "protocol": "completions",
    "includeThoughts": true
  },
  "grok-4-7": {
    "name": "Grok 4.7",
    "path": "/grok/v1/responses",
    "protocol": "responses",
    "effort": "low",
    "structured": true
  },
  "grok-4-6": {
    "name": "Grok 4.6",
    "path": "/grok/v1/responses",
    "protocol": "responses",
    "effort": "low",
    "structured": true
  },
  "grok-4-5": {
    "name": "Grok 4.5",
    "path": "/grok/v1/responses",
    "protocol": "responses",
    "effort": "low",
    "structured": true
  },
  "grok-4-3": {
    "name": "Grok 4.3",
    "path": "/grok/v1/responses",
    "protocol": "responses",
    "effort": "low",
    "structured": true
  },
  "kimi-k3-1-pro": {
    "name": "Kimi K3.1 Pro",
    "path": "/openai/v1/responses",
    "protocol": "responses",
    "effort": "low",
    "plain": true
  },
  "kimi-k3": {
    "name": "Kimi K3",
    "path": "/openai/v1/responses",
    "protocol": "responses",
    "effort": "low",
    "plain": true
  }
});
class SafeError extends Error {}
const modelFor = id => {
  if (!Object.hasOwn(MODELS, id)) throw new SafeError("Модель недоступна.");
  return MODELS[id];
};
const hash = value => crypto.createHash("sha256").update(String(value)).digest("hex");
const random = () => crypto.randomBytes(32).toString("hex");
const validateKey = key => {
  if (typeof key !== "string" || !/^[\x21-\x7e]{8,512}$/.test(key)) throw new SafeError("Введите корректный API-ключ Kie AI.");
  return key;
};
export function seal(key, secret, owner) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret, iv);
  cipher.setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}
export function unseal(value, secret, owner) {
  try {
    const [version, iv, tag, body] = value.split(".");
    if (version !== "v1") throw new Error("version");
    const cipher = crypto.createDecipheriv("aes-256-gcm", secret, Buffer.from(iv, "base64url"));
    cipher.setAAD(Buffer.from(owner));
    cipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([cipher.update(Buffer.from(body, "base64url")), cipher.final()]).toString("utf8");
  } catch { throw new SafeError("Не удалось прочитать личный ключ. Сохраните новый ключ в настройках."); }
}
export function buildRequest(id, instructions, input) {
  const model = modelFor(id);
  if (model.protocol === "responses") return {
    url: BASE + model.path,
    body: model.plain
      ? { model: id, stream: false, reasoning: { effort: model.effort }, instructions, input }
      : { model: id, stream: false, reasoning: { effort: model.effort }, ...(model.structured ? {text:{format:{type:"json_schema",name:"threads_comment",strict:true,schema:{type:"object",properties:{category:{type:"string",enum:["expert","humor","advice","skip"]},comment:{type:"string"},reason:{type:"string"}},required:["category","comment","reason"],additionalProperties:false}}}} : {}), input: [
        { role: "developer", content: [{ type: "input_text", text: instructions }] },
        { role: "user", content: [{ type: "input_text", text: input }] }
      ] }
  };
  if (model.protocol === "completions") return {
    url: BASE + model.path,
    body: { stream: false, ...(model.effort ? {reasoning_effort:model.effort}:{}), ...(model.includeThoughts ? {include_thoughts:false}:{}), messages: [
      { role: "system", content: [{ type: "text", text: instructions }] },
      { role: "user", content: [{ type: "text", text: input }] }
    ] }
  };
  return { url: BASE + model.path, body: { model: id, stream: false, thinkingFlag: false, max_tokens: 1024, system: instructions, messages: [{ role: "user", content: input }] } };
}
export function extractText(id, data) {
  const { protocol } = modelFor(id);
  let raw;
  if (protocol === "responses") {
    if (data.status && data.status !== "completed") throw new SafeError("Модель не завершила генерацию.");
    raw = (Array.isArray(data.output) ? data.output : []).filter(x => x.type === "message" && x.role === "assistant").flatMap(x => Array.isArray(x.content) ? x.content : []).filter(x => x.type === "output_text").map(x => x.text || "").join("");
  } else if (protocol === "completions") {
    const choice = data.choices?.[0];
    if (choice?.finish_reason && choice.finish_reason !== "stop") throw new SafeError("Модель не завершила генерацию.");
    raw = choice?.message?.content;
  } else {
    if (data.stop_reason && !["end_turn","stop_sequence"].includes(data.stop_reason)) throw new SafeError("Модель не завершила генерацию.");
    raw = (Array.isArray(data.content) ? data.content : []).filter(x => x.type === "text").map(x => x.text || "").join("");
  }
  if (typeof raw !== "string" || !raw.trim()) throw new SafeError("Модель вернула пустой или несовместимый ответ.");
  return raw.trim();
}
function upstreamError(status, data) {
  const code = Number(data?.code) || status;
  if (code === 401 || code === 403) return new SafeError("Kie AI отклонил личный API-ключ или доступ к модели.");
  if (code === 402) return new SafeError("На личном балансе Kie AI недостаточно кредитов.");
  if (code === 410 || code === 404) return new SafeError("Эта модель сейчас недоступна на Kie AI. Выберите другую модель.");
  if (code === 429) return new SafeError("Достигнут лимит личного API Kie AI. Повторите позже.");
  return new SafeError("Kie AI не смог выполнить запрос. Проверьте модель и баланс.");
}
export async function kieRequest(url, key, body, fetcher = fetch) {
  if (url !== BASE + "/api/v1/chat/credit" && !Object.values(MODELS).some(m => url === BASE + m.path)) throw new SafeError("Недопустимый адрес API.");
  let response, data;
  try {
    response = await fetcher(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error", signal: AbortSignal.timeout(body === undefined ? 15000 : 90000)
    });
    data = await response.json();
  } catch { throw new SafeError("Kie AI недоступен или превышено время ожидания. Автоматический повтор отключён."); }
  if (!response.ok || !data || typeof data !== "object" || data.error || (data.code != null && Number(data.code) !== 200)) throw upstreamError(response.status, data);
  return data;
}
async function credits(key) {
  const data = await kieRequest(BASE + "/api/v1/chat/credit", key);
  if (typeof data.data !== "number" || !Number.isFinite(data.data) || data.data < 0) throw new SafeError("Не удалось проверить баланс Kie AI.");
  return data.data;
}
async function generate(id, key, instructions, input) {
  const { url, body } = buildRequest(id, instructions, input);
  const result = await kieRequest(url, key, body);
  return extractText(id, result);
}
const ACTIVE = "l.revoked = FALSE AND l.revoked_at IS NULL AND p.enabled = TRUE AND p.revoked_at IS NULL AND p.plan = 'commercial' AND (l.expires_at IS NULL OR l.expires_at > NOW())";
const cookieValue = (req, name) => (req.headers.cookie || "").split(";").map(x => x.trim()).find(x => x.startsWith(name + "="))?.slice(name.length + 1) || "";
const cookieOpts = { httpOnly: true, secure: true, sameSite: "strict", path: "/settings" };
const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function page(res, title, html, script, telegram = false) {
  const nonce = random();
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  res.set("Cross-Origin-Opener-Policy", telegram ? "same-origin-allow-popups" : "same-origin");
  res.set("Content-Security-Policy", "default-src 'none'; script-src 'nonce-" + nonce + "'" + (telegram ? " https://telegram.org https://oauth.telegram.org 'unsafe-eval'" : "") + "; style-src 'unsafe-inline'; connect-src 'self'" + (telegram ? " https://oauth.telegram.org" : "") + "; frame-src " + (telegram ? "https://oauth.telegram.org https://telegram.org" : "'none'") + "; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.type("html").send("<!doctype html><html lang='ru'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>" + esc(title) + "</title><style>body{background:#080a0b;color:#fff;font:16px system-ui;margin:0}main{max-width:530px;margin:6vh auto;padding:24px}h1{font-size:26px}p{color:#b9c2cc;line-height:1.55}label{display:block;margin-top:18px;color:#b9c2cc}input,select,button{box-sizing:border-box;width:100%;padding:12px;border:1px solid #34404a;border-radius:9px;background:#141a20;color:white;font:inherit;margin:6px 0}button{background:#c41f48;border:none;cursor:pointer}button.secondary{background:#252d36}button:disabled{opacity:.5;cursor:wait}a{color:#6ca9d4}#status{white-space:pre-wrap;overflow-wrap:anywhere;color:#6ca9d4}small{color:#b9c2cc}</style></head><body><main>" + html.replaceAll("__NONCE__", nonce) + "</main><script nonce='" + nonce + "'>" + script + "</script></body></html>");
}
export function installByok({ app, pool, validTelegramLogin, telegramBotUsername, publicUrl }) {
  const keyHex = process.env.BYOK_ENCRYPTION_KEY || "";
  const secret = /^[0-9a-f]{64}$/i.test(keyHex) ? Buffer.from(keyHex, "hex") : null;
  const enabled = process.env.BYOK_ENABLED === "true" && !!secret;
  const signingKey = secret && crypto.createHmac("sha256", secret).update("ferixdi-byok-session-v1").digest();
  const ownerOf = (installation, telegram) => installation + ":" + telegram;
  const activeLicense = async (installation, telegram) => {
    const result = await pool.query("SELECT l.installation_hash FROM licenses l JOIN promo_codes p ON p.code_hash=l.promo_code_hash WHERE l.installation_hash=$1 AND l.telegram_user_hash=$2 AND " + ACTIVE, [installation, telegram]);
    if (!result.rowCount) throw new SafeError("Активная коммерческая лицензия не найдена.");
  };
  const session = req => {
    try {
      if (!enabled) return null;
      const claims = jwt.verify(cookieValue(req, "ferixdi_byok"), signingKey, { algorithms: ["HS256"], audience: "ferixdi-byok" });
      return /^[a-f0-9]{64}$/.test(claims.sub) ? claims.sub : null;
    } catch { return null; }
  };
  const guard = (req, res, next) => {
    if (!enabled) return res.status(503).json({error:"Личный API пока отключён."});
    if (req.method !== "GET" && (req.get("Origin") !== publicUrl || !req.is("application/json"))) return res.status(403).json({error:"Недопустимый запрос."});
    return next();
  };
  const signed = (req,res,next) => {
    req.byokUser = session(req);
    if (!req.byokUser) return res.status(401).json({error:"Войдите через Telegram заново."});
    next();
  };
  const safe = fn => async (req,res) => {
    try { await fn(req,res); }
    catch (e) {
      if (!(e instanceof SafeError)) console.error("BYOK operation failed");
      res.status(e instanceof SafeError ? 400 : 500).json({error:e instanceof SafeError ? e.message : "Не удалось выполнить операцию."});
    }
  };
  app.use("/settings", rateLimit({windowMs:60000,limit:60,standardHeaders:"draft-7",legacyHeaders:false}), (req,res,next)=>{res.set("Cache-Control","no-store");next();});
  app.get("/settings", (req,res) => {
    if (!enabled) return res.status(503).type("text").send("Персональный API пока отключён.");
    if (!session(req)) {
      const state = random();
      res.cookie("ferixdi_byok_state", state, {...cookieOpts,maxAge:600000});
      return page(res,"FERIXDI — вход","<h1>Персональный API Kie AI</h1><p>Войдите через тот же Telegram-аккаунт, которым активировали коммерческую лицензию.</p><script nonce='__NONCE__' async src='https://telegram.org/js/telegram-widget.js?22' data-telegram-login='"+esc(telegramBotUsername)+"' data-size='large' data-userpic='false' data-onauth='onTelegramAuth(user)'></script><p id='status'></p>",
      "window.onTelegramAuth=async user=>{try{const r=await fetch('/settings/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:"+JSON.stringify(state)+",user})});const d=await r.json();if(!r.ok)throw Error(d.error);location.reload()}catch(e){document.getElementById('status').textContent=e.message||'Ошибка входа'}};",true);
    }
    return page(res,"FERIXDI — настройки AI","<h1>Персональный API Kie AI</h1><p>Настройки применяются к выбранной лицензии без переустановки расширения. Запросы комментариев отправляются в Kie AI, кредиты списываются с вашего баланса.</p><label>Устройство / лицензия</label><select id='device'></select><label>Модель</label><select id='model'></select><label>API-ключ Kie AI</label><input id='key' type='password' autocomplete='off' maxlength='512' placeholder='Новый ключ или оставьте пустым для сохранённого'><small id='saved'></small><p><a href='https://kie.ai/api-key' target='_blank' rel='noopener noreferrer'>Получить ключ Kie AI</a></p><button id='balance' class='secondary'>Проверить баланс</button><button id='test' class='secondary'>Тест модели (списываются кредиты)</button><button id='save'>Сохранить и включить личный API</button><button id='reset' class='secondary'>Удалить ключ и вернуть стандартный API</button><button id='logout' class='secondary'>Выйти</button><p id='status' role='status'></p>",
      "const $=id=>document.getElementById(id);let records=[];const status=t=>$('status').textContent=t;async function api(path,body){const r=await fetch('/settings/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(r.status===401){location.reload();throw Error('Войдите заново')}if(!r.ok)throw Error(d.error||'Ошибка');return d}function selected(){return records.find(x=>x.id===$('device').value)}function show(){const d=selected();$('key').value='';$('saved').textContent=d?.model?'Личный API включён, ключ сохранён':'Используется стандартный API';if(d?.model)$('model').value=d.model;else $('model').selectedIndex=0;status('')}async function load(){const d=await api('data');records=d.licenses;$('device').replaceChildren(...records.map(x=>new Option(x.label,x.id)));$('model').replaceChildren(...d.models.map(x=>new Option(x.name,x.id)));show();if(!records.length){for(const id of ['balance','test','save','reset'])$(id).disabled=true;status('Нет активных коммерческих лицензий.')}}$('device').onchange=show;async function action(id,path){const d=selected();if(!d)return;const buttons=['balance','test','save','reset','logout'];for(const b of buttons)$(b).disabled=true;$('device').disabled=true;try{status('Выполняется запрос…');const r=await api(path,{installation:d.id,model:$('model').value,key:$('key').value});if(id==='save'||id==='reset'){await load();status(id==='save'?'Личный API включён':'Стандартный API восстановлен')}else status(id==='balance'?'Баланс: '+r.balance+' кредитов':'Тестовый ответ ('+(r.elapsedMs/1000).toFixed(1)+' сек): '+r.comment)}catch(e){status(e.message)}finally{for(const b of buttons)$(b).disabled=!records.length&&b!=='logout';$('device').disabled=false}}for(const id of ['balance','test','save','reset'])$(id).onclick=()=>action(id,id);$('logout').onclick=async()=>{try{await api('logout',{});location.reload()}catch(e){status(e.message)}};load().catch(e=>status(e.message));");
  });
  app.post("/settings/login", guard, safe(async (req,res) => {
    const state = req.body?.state;
    const user = req.body?.user;
    if (typeof state !== "string" || !/^[a-f0-9]{64}$/.test(state) || state !== cookieValue(req,"ferixdi_byok_state") || !validTelegramLogin(user)) throw new SafeError("Подтверждение Telegram не прошло. Обновите страницу.");
    const telegram = hash(user.id);
    const allowed = await pool.query("SELECT 1 FROM licenses l JOIN promo_codes p ON p.code_hash=l.promo_code_hash WHERE l.telegram_user_hash=$1 AND " + ACTIVE + " LIMIT 1",[telegram]);
    if (!allowed.rowCount) throw new SafeError("В этом Telegram нет активной коммерческой лицензии.");
    await pool.query("DELETE FROM byok_login_replay WHERE expires_at < NOW()");
    const used = await pool.query("INSERT INTO byok_login_replay(auth_hash,expires_at) VALUES($1,NOW()+INTERVAL '11 minutes') ON CONFLICT DO NOTHING RETURNING auth_hash",[hash(String(user.hash).toLowerCase())]);
    if (!used.rowCount) throw new SafeError("Подтверждение уже использовано. Повторите вход.");
    res.clearCookie("ferixdi_byok_state",cookieOpts);
    res.cookie("ferixdi_byok",jwt.sign({sub:telegram},signingKey,{algorithm:"HS256",audience:"ferixdi-byok",expiresIn:"30m"}),{...cookieOpts,maxAge:1800000});
    res.json({ok:true});
  }));
  app.get("/settings/data", guard, signed, safe(async(req,res)=>{
    const rows = await pool.query("SELECT l.installation_hash,l.activated_at,s.model_id FROM licenses l JOIN promo_codes p ON p.code_hash=l.promo_code_hash LEFT JOIN byok_settings s ON s.installation_hash=l.installation_hash AND s.telegram_user_hash=l.telegram_user_hash WHERE l.telegram_user_hash=$1 AND "+ACTIVE+" ORDER BY l.activated_at DESC",[req.byokUser]);
    res.json({licenses:rows.rows.map(x=>({id:x.installation_hash,label:"Лицензия …"+x.installation_hash.slice(-8)+" ("+new Date(x.activated_at).toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"})+")",model:x.model_id||null})),models:Object.entries(MODELS).map(([id,m])=>({id,name:m.name}))});
  }));
  app.post("/settings/logout", guard, signed, (req,res)=>{res.clearCookie("ferixdi_byok",cookieOpts);res.json({ok:true});});
  const credentials = async req => {
    const id = req.body?.installation;
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new SafeError("Выберите лицензию.");
    await activeLicense(id,req.byokUser);
    const model = req.body?.model;
    if (typeof model !== "string") throw new SafeError("Выберите модель.");
    modelFor(model);
    let key = req.body?.key;
    if (key === "") {
      const row = (await pool.query("SELECT encrypted_key FROM byok_settings WHERE installation_hash=$1 AND telegram_user_hash=$2",[id,req.byokUser])).rows[0];
      if (!row) throw new SafeError("Введите API-ключ.");
      key = unseal(row.encrypted_key,secret,ownerOf(id,req.byokUser));
    }
    return {id,model,key:validateKey(key)};
  };
  app.post("/settings/balance",guard,signed,safe(async(req,res)=>{const {key}=await credentials(req);res.json({balance:await credits(key)});}));
  app.post("/settings/test",guard,signed,safe(async(req,res)=>{
    const {key,model}=await credentials(req);
    const started=Date.now();
    const raw=await generate(model,key,'Верни только JSON {"category":"advice","comment":"текст"} на русском, максимум 150 символов. Без ссылок.','Публикация: Как организовать рабочий день фрилансера?');
    let parsed;
    try {parsed=JSON.parse(raw.replace(/^\x60{3}(?:json)?\s*/i,"").replace(/\s*\x60{3}$/,""));} catch {throw new SafeError("Модель не вернула корректный JSON.");}
    if (!["expert","humor","advice"].includes(parsed?.category)||typeof parsed.comment!=="string"||!parsed.comment.trim()||parsed.comment.length>150||/https?:|www\.|@/i.test(parsed.comment)) throw new SafeError("Ответ не соответствует тестовому формату.");
    res.json({comment:parsed.comment,elapsedMs:Date.now()-started});
  }));
  app.post("/settings/save",guard,signed,safe(async(req,res)=>{
    const {id,model,key}=await credentials(req);
    const balance=await credits(key);
    if (balance<=0) throw new SafeError("Пополните баланс Kie AI перед включением личного API.");
    const encrypted=seal(key,secret,ownerOf(id,req.byokUser));
    const saved=await pool.query("INSERT INTO byok_settings(installation_hash,telegram_user_hash,model_id,encrypted_key) SELECT l.installation_hash,l.telegram_user_hash,$3,$4 FROM licenses l JOIN promo_codes p ON p.code_hash=l.promo_code_hash WHERE l.installation_hash=$1 AND l.telegram_user_hash=$2 AND "+ACTIVE+" ON CONFLICT(installation_hash) DO UPDATE SET telegram_user_hash=EXCLUDED.telegram_user_hash,model_id=EXCLUDED.model_id,encrypted_key=EXCLUDED.encrypted_key,updated_at=NOW() RETURNING installation_hash",[id,req.byokUser,model,encrypted]);
    if (!saved.rowCount) throw new SafeError("Лицензия больше не активна.");
    res.json({ok:true,balance});
  }));
  app.post("/settings/reset",guard,signed,safe(async(req,res)=>{
    const id=req.body?.installation;
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new SafeError("Выберите лицензию.");
    await activeLicense(id,req.byokUser);
    await pool.query("DELETE FROM byok_settings WHERE installation_hash=$1 AND telegram_user_hash=$2",[id,req.byokUser]);
    res.json({ok:true});
  }));
  return {
    async init(client) {
      await client.query("CREATE TABLE IF NOT EXISTS byok_settings (installation_hash TEXT PRIMARY KEY REFERENCES licenses(installation_hash) ON DELETE CASCADE, telegram_user_hash TEXT NOT NULL, model_id TEXT NOT NULL, encrypted_key TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
      await client.query("CREATE TABLE IF NOT EXISTS byok_login_replay (auth_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL)");
    },
    async generate(installation, payload) {
      const row=(await pool.query("SELECT s.encrypted_key,s.model_id,s.telegram_user_hash FROM byok_settings s JOIN licenses l ON l.installation_hash=s.installation_hash AND l.telegram_user_hash=s.telegram_user_hash WHERE s.installation_hash=$1",[installation])).rows[0];
      if (!row) return null;
      if (!enabled) throw new SafeError("Личный API временно отключён. Стандартный API автоматически не используется.");
      const key=unseal(row.encrypted_key,secret,ownerOf(installation,row.telegram_user_hash));
      const raw=await generate(row.model_id,key,payload.instructions,payload.input);
      return new Response(JSON.stringify({output:[{type:"message",content:[{type:"output_text",text:raw}]}]}),{status:200,headers:{"Content-Type":"application/json"}});
    }
  };
}
