import crypto from "node:crypto";

export function installLicenseBot({app,pool,requireLicenseAdmin,sha,publicUrl}) {
  const token = process.env.LICENSE_BOT_TOKEN;
  const channel = process.env.LICENSE_CHANNEL_ID;
  const secret = process.env.LICENSE_BOT_STORAGE_KEY || process.env.JWT_SECRET;
  const enabled = Boolean(token && channel && secret);
  const key = crypto.createHash("sha256").update("ferixdi-license-bot-storage-v1:" + (secret || "")).digest();
  const webhookSecret = crypto.createHmac("sha256",key).update("telegram-webhook:" + (token || "")).digest("hex");
  function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([c.update(value,"utf8"),c.final()]);
    return Buffer.concat([iv,c.getAuthTag(),data]).toString("base64");
  }
  function decrypt(value) {
    const b = Buffer.from(value,"base64");
    const d = crypto.createDecipheriv("aes-256-gcm",key,b.subarray(0,12));
    d.setAuthTag(b.subarray(12,28));
    return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8");
  }
  async function tg(method,body) {
    const response = await fetch("https://api.telegram.org/bot"+token+"/"+method,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(12000)
    });
    const json = await response.json();
    if(!response.ok || !json.ok) throw new Error("Telegram "+method+" failed: "+response.status);
    return json.result;
  }
  async function init() {
    await pool.query(`CREATE TABLE IF NOT EXISTS license_bot_pool (
      code_hash TEXT PRIMARY KEY REFERENCES promo_codes(code_hash),
      encrypted_code TEXT NOT NULL,
      assigned_user_hash TEXT UNIQUE,
      assigned_at TIMESTAMPTZ,
      imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  }
  async function initArchive() {
    await pool.query("CREATE TABLE IF NOT EXISTS license_bot_archive (id INTEGER PRIMARY KEY CHECK (id=1), file_id TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  }
  async function register() {
    if (!enabled) return;
    await initArchive();
    const me = await tg("getMe",{});
    const member = await tg("getChatMember",{chat_id:channel,user_id:me.id});
    if (!["administrator","creator"].includes(member.status)) throw new Error("License bot must be channel administrator");
    await tg("setWebhook",{url:publicUrl+"/license-bot/webhook",secret_token:webhookSecret,allowed_updates:["message","callback_query"]});
    console.log("License bot webhook registered");
  }
  app.post("/api/admin/license-bot/import",requireLicenseAdmin,async(req,res)=>{
    if(!enabled) return res.status(503).json({error:"License bot configuration missing"});
    const codes=Array.isArray(req.body?.codes)?[...new Set(req.body.codes.map(x=>String(x).trim().toLowerCase()))]:[];
    if(!codes.length||codes.length>50||codes.some(x=>!/^[a-f0-9]{64}$/.test(x))) return res.status(400).json({error:"Expected 1–50 existing codes"});
    const c=await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtext('ferixdi-license-bot-import-v1'))");
      const hashes=codes.map(sha);
      const valid=await c.query(`SELECT p.code_hash FROM promo_codes p WHERE p.code_hash=ANY($1::text[]) AND p.enabled AND p.revoked_at IS NULL AND p.plan='commercial' AND p.duration_hours IS NULL AND NOT EXISTS(SELECT 1 FROM commercial_redemptions r WHERE r.promo_code_hash=p.code_hash) AND NOT EXISTS(SELECT 1 FROM licenses l WHERE l.promo_code_hash=p.code_hash)`,[hashes]);
      if(valid.rowCount!==codes.length) { await c.query("ROLLBACK"); return res.status(409).json({error:"At least one code is invalid or already activated"}); }
      const count=await c.query("SELECT count(*)::int AS n FROM license_bot_pool WHERE NOT(code_hash=ANY($1::text[]))",[hashes]);
      if(count.rows[0].n+codes.length>50){await c.query("ROLLBACK");return res.status(409).json({error:"Bot pool maximum is 50"});}
      let inserted=0;
      for(const code of codes){
        const q=await c.query("INSERT INTO license_bot_pool(code_hash,encrypted_code) VALUES($1,$2) ON CONFLICT DO NOTHING",[sha(code),encrypt(code)]);
        inserted+=q.rowCount;
      }
      await c.query("COMMIT");
      return res.json({imported:inserted,total:count.rows[0].n+codes.length});
    }catch(e){await c.query("ROLLBACK").catch(()=>{});console.error("License pool import failed",e.code||"unknown");return res.status(500).json({error:"Import failed"});}
    finally{c.release();}
  });
  app.get("/api/admin/license-bot/stats",requireLicenseAdmin,async(_req,res)=>{
    try {
      const q=await pool.query("SELECT count(*)::int AS total,count(assigned_user_hash)::int AS assigned,count(*) FILTER(WHERE assigned_user_hash IS NULL)::int AS available FROM license_bot_pool");
      res.json(q.rows[0]);
    }catch{res.status(500).json({error:"Stats unavailable"});}
  });
  const menu={inline_keyboard:[[{text:"🔑 Получить лицензию",callback_data:"license"}],[{text:"📋 Мой промокод",callback_data:"license"}],[{text:"📦 Скачать актуальное расширение",callback_data:"download"}],[{text:"📖 Инструкция",callback_data:"help"}],[{text:"🤝 Партнёрская программа",callback_data:"partner"}],[{text:"💡 Предложить улучшение / обновление",callback_data:"feedback"}]]};
  async function send(chat_id,text,reply_markup=menu){return tg("sendMessage",{chat_id,text,reply_markup});}
  async function isMember(userId) {
    const member=await tg("getChatMember",{chat_id:channel,user_id:userId});
    return ["creator","administrator","member"].includes(member.status)||(member.status==="restricted"&&member.is_member);
  }
  async function issue(userId) {
    const member=await tg("getChatMember",{chat_id:channel,user_id:userId});
    if(!(["creator","administrator","member"].includes(member.status)||(member.status==="restricted"&&member.is_member))) return "Доступ к лицензии доступен подписчикам закрытого канала. После получения доступа повторите запрос.";
    const userHash=sha(userId);
    const c=await pool.connect();
    try{
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["license-bot-user:"+userHash]);
      let q=await c.query("SELECT encrypted_code FROM license_bot_pool WHERE assigned_user_hash=$1",[userHash]);
      if(!q.rowCount){
        q=await c.query(`WITH candidate AS (
          SELECT b.code_hash FROM license_bot_pool b JOIN promo_codes p USING(code_hash)
          WHERE b.assigned_user_hash IS NULL AND p.enabled AND p.revoked_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM commercial_redemptions r WHERE r.promo_code_hash=b.code_hash)
          ORDER BY b.imported_at,b.code_hash LIMIT 1 FOR UPDATE OF b SKIP LOCKED
        ) UPDATE license_bot_pool b SET assigned_user_hash=$1,assigned_at=NOW()
          FROM candidate WHERE b.code_hash=candidate.code_hash RETURNING b.encrypted_code`,[userHash]);
      }
      const result=q.rowCount?decrypt(q.rows[0].encrypted_code):null;
      await c.query("COMMIT");
      return result?"Ваш бессрочный промокод FERIXDI Threads:\n\n"+result+"\n\nАктивируйте его в актуальном расширении через тот же Telegram-аккаунт. Сохраните ключ и не передавайте его другим.":"Свободные промокоды закончились. Обратитесь в поддержку.";
    }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
  }
  app.post("/license-bot/webhook",async(req,res)=>{
    if(!enabled) return res.sendStatus(503);
    const actual=Buffer.from(String(req.get("X-Telegram-Bot-Api-Secret-Token")||""));
    const expected=Buffer.from(webhookSecret);
    if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return res.sendStatus(403);
    const callback=req.body?.callback_query;
    const msg=callback?.message||req.body?.message;
    const user=callback?.from||msg?.from;
    if(!user||msg?.chat?.type!=="private"||msg.chat.id!==user.id)return res.sendStatus(200);
    try{
      if(callback) await tg("answerCallbackQuery",{callback_query_id:callback.id}).catch(()=>{});
      const command=callback?.data||String(msg.text||"").split(" ")[0].split("@")[0];
      if(msg.document && String(msg.caption||"").trim()==="/publish") {
        const member=await tg("getChatMember",{chat_id:channel,user_id:user.id});
        const authorized=member.status==="creator" || (process.env.LICENSE_BOT_ADMIN_ID && String(user.id)===process.env.LICENSE_BOT_ADMIN_ID);
        if(!authorized) {await send(msg.chat.id,"Публикация доступна только владельцу.");return res.sendStatus(200);}
        if(msg.document.file_name!=="FERIXDI-Threads.zip" || !msg.document.file_size || msg.document.file_size>50000000) {
          await send(msg.chat.id,"Отправьте именно внутренний FERIXDI-Threads.zip размером до 50 МБ с подписью /publish.");
          return res.sendStatus(200);
        }
        await pool.query("INSERT INTO license_bot_archive(id,file_id) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET file_id=EXCLUDED.file_id,updated_at=NOW()",[msg.document.file_id]);
        await send(msg.chat.id,"Архив опубликован. Подписчики могут скачать его через меню.");
      }
      else if(["feedback","/feedback"].includes(command))await send(msg.chat.id,"💡 ОБРАТНАЯ СВЯЗЬ И ОБНОВЛЕНИЯ\n\nFERIXDI Threads развивается с учётом опыта участников.\n\nЕсли у вас есть пожелания по функционалу, идеи для обновлений, рекомендации или наблюдения за работой расширения либо бота — обязательно напишите мне лично.\n\nЕсли заметили ошибку, приложите скриншот, укажите версию расширения и операционную систему. Не отправляйте пароли и промокоды.\n\nКаждое предложение помогает сделать инструмент удобнее. Актуальные версии доступны в разделе «Скачать актуальное расширение».\n\nСвязаться со мной: @ferixdiii",{inline_keyboard:[[{text:"✉️ Написать разработчику",url:"https://t.me/ferixdiii"}],[{text:"📦 Скачать актуальное расширение",callback_data:"download"}],[{text:"↩️ Вернуться в меню",callback_data:"menu"}]]});
      else if(["partner","/partner"].includes(command)) await tg("sendMessage",{chat_id:msg.chat.id,text:"<b>🤝 ПАРТНЁРСКАЯ ПРОГРАММА FERIXDI THREADS</b>\n\nРекомендуемый чек продажи — 10 000–20 000 ₽. Условия сотрудничества — 50/50. Вы можете самостоятельно принять оплату от клиента.\n\n<b>1. После оплаты</b>\nОтправьте клиенту приглашение в закрытый канал:\nhttps://t.me/+N95tG912uswyMzFi\n\n<b>2. Передача информации о клиенте</b>\nНаправьте мне в личные сообщения @ferixdiii юзернейм клиента, полную стоимость продажи и запросите реквизиты для проведения взаиморасчёта.\n\n<b>Шаблон сообщения:</b>\n<code>Клиент: @username\nСумма продажи: _____ ₽\nОплата получена. Прошу подтвердить доступ клиента в закрытый канал и предоставить реквизиты для взаиморасчёта.</code>\n\n<b>3. Взаиморасчёт</b>\nПосле подтверждения доступа клиента в закрытый канал необходимо перечислить 50% от суммы продажи по предоставленным реквизитам.\n\nНапример, при стоимости продажи 15 000 ₽ ваше партнёрское вознаграждение составляет 7 500 ₽, оставшиеся 7 500 ₽ перечисляются разработчику.\n\n<b>4. Самостоятельное получение доступа клиентом</b>\nПосле вступления в закрытый канал клиент получает доступ ко всем инструкциям, актуальной версии расширения и самостоятельно оформляет индивидуальную бессрочную лицензию через @FerixdiLicense_bot.\n\nДополнительное сопровождение процесса выдачи лицензии со стороны партнёра не требуется.\n\nОдин индивидуальный промокод — одно устройство. Повторный запрос возвращает ранее выданный ключ.\n\nВсе вопросы по сотрудничеству: @ferixdiii",parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"✉️ Передать клиента / запросить реквизиты",url:"https://t.me/ferixdiii"}],[{text:"↩️ Вернуться в меню",callback_data:"menu"}]]}});
      else if(["license","/license"].includes(command))await send(msg.chat.id,await issue(user.id));
      else if(["help","/help"].includes(command))await tg("sendMessage",{chat_id:msg.chat.id,text:"<b>📦 УСТАНОВКА FERIXDI THREADS</b>\n\nЕдиное расширение для Google Chrome на Windows и macOS (версия 1.3.1 и новее).\n\n<b>1. Скачайте расширение</b>\nНажмите «Скачать актуальное расширение» в боте и полностью распакуйте архив в удобную постоянную папку.\n\n<b>2. Запустите установщик</b>\nВ версии 1.3.2 запустите файл прямо из распакованной папки:\n\n• Windows — INSTALL-WINDOWS.cmd.\n• macOS — INSTALL-MAC.command.\n\nВ версии 1.3.1 установщики находятся в папке native-host.\n\nДостаточно сделать это один раз. Вводить ID и команды вручную не нужно.\n\n<b>3. Добавьте расширение в Chrome</b>\nОткройте chrome://extensions/, включите «Режим разработчика», нажмите «Загрузить распакованное расширение» и выберите папку с manifest.json.\n\n<b>4. Активируйте доступ</b>\nПерезапустите Chrome, откройте расширение, войдите через Telegram и введите индивидуальный промокод, полученный в боте. Используйте тот же Telegram-аккаунт.\n\n<b>5. Всё готово!</b>\nПереходите в настройки FERIXDI Threads и настраивайте расширение под свои задачи.\n\n<b>🔄 Если обновляете старую версию</b>\nПредварительно сохраните настройки. Chrome может определить новую версию как отдельное расширение. Используйте ранее полученный индивидуальный промокод на том же устройстве. После проверки новой версии отключите старую.\n\n<b>🎁 Бесплатный тест</b>\nПромокод: <code>ferixditest</code>\n24 часа доступа, 20 ответов в сутки, интервал 3 минуты. Системный компонент для теста не требуется. Тест доступен однократно для каждого Telegram-аккаунта.\n\nВажно: упрощённый установщик Windows и активация на macOS пока требуют практической проверки. На Mac может потребоваться подтверждение запуска; установщик не нотарифицирован Apple.\n\nПоддержка: @ferixdiii",parse_mode:"HTML",reply_markup:menu});
      else if(["download","/download"].includes(command)) {
        if(!await isMember(user.id)) await send(msg.chat.id,"Скачивание доступно подписчикам закрытого канала.");
        else {
          const archive=await pool.query("SELECT file_id FROM license_bot_archive WHERE id=1");
          const fileId=archive.rows[0]?.file_id || process.env.LICENSE_ARCHIVE_FILE_ID;
          if(!fileId) await send(msg.chat.id,"Актуальная сборка пока не опубликована.");
          else await tg("sendDocument",{chat_id:msg.chat.id,document:fileId,caption:"FERIXDI Threads — единый архив Windows/macOS. Перед установкой прочитайте инструкцию."});
        }
      }
      else await send(msg.chat.id,"FERIXDI Threads | Лицензии\n\nПолучите бессрочный промокод после автоматической проверки подписки на закрытый канал.");
      return res.sendStatus(200);
    }catch(e){console.error("License bot operation failed",e.code||"unknown");await send(msg.chat.id,"Временная ошибка. Повторите запрос позже.").catch(()=>{});return res.sendStatus(200);}
  });
  return {init,register};
}
