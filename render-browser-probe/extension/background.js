const API_BASE_URL = "https://ferixdi-threads-api-7ar1.onrender.com";

const DEFAULTS = {
  enabled: false,
  automationRunning: false,
  automationState: "stopped",
  publishedHistory: [],
  skippedHistory: [],
  uncertainHistory: [],
  cycleInProgress: false,
  cycleStartedAt: 0,
  cycleHeartbeatAt: 0,
  commentsPerCycle: 2,
  intervalMin: 30,
  minimumTextLength: 35,
  minimumInteractions: 5,
  skipRepliesInsideThreads: true,
  skipPostsWithMedia: true,
  stopWords: "",
  seoWords: "",
  accountNiche: "",
  accountActivity: "",
  accountAudience: "",
  accountOffer: "",
  accountTopics: "",
  selfPromoRules: "",
  accountVoice: "",
  accountAvoid: "",
  prompt: ""
};

async function getInstallationId() {
  const saved = await chrome.storage.local.get("installationId");
  if (saved.installationId) return saved.installationId;
  const installationId = crypto.randomUUID();
  await chrome.storage.local.set({ installationId });
  return installationId;
}

const NATIVE_DEVICE_HOST = "com.ferixdi.device";

function nativeDeviceMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_DEVICE_HOST, message, response => {
      const nativeError = chrome.runtime.lastError;
      if (nativeError) return reject(new Error("Компонент проверки устройства не установлен. Установите FERIXDI Device Host."));
      if (!response?.success) return reject(new Error(response?.error || "Не удалось проверить устройство."));
      resolve(response);
    });
  });
}

async function getNativeDevicePublicKey() {
  const result = await nativeDeviceMessage({ action: "getPublicKey" });
  return result.publicKey;
}

async function signWithNativeDevice(payload) {
  const result = await nativeDeviceMessage({ action: "sign", payload });
  return result.signature;
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function buildApiHeaders(method, path, bodyText, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const saved = await chrome.storage.local.get("licensePlan");
  if (token && saved.licensePlan === "full") {
    const timestamp = String(Date.now());
    const nonce = randomNonce();
    const bodyHash = await sha256Hex(bodyText || "");
    const payload = [method.toUpperCase(), path, bodyHash, timestamp, nonce].join("\n");
    const signature = await signWithNativeDevice(payload);
    headers["X-Ferixdi-Device-Timestamp"] = timestamp;
    headers["X-Ferixdi-Device-Nonce"] = nonce;
    headers["X-Ferixdi-Device-Signature"] = signature;
  }
  return headers;
}

async function getJson(path, token) {
  const headers = await buildApiHeaders("GET", path, "", token);
  const response = await fetch(API_BASE_URL + path, { headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || ("Ошибка сервера: " + response.status));
  return data;
}

async function postJson(path, body, token) {
  const bodyText = JSON.stringify(body);
  const headers = await buildApiHeaders("POST", path, bodyText, token);
  headers["Content-Type"] = "application/json";
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: bodyText
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      await chrome.storage.local.remove(["licenseToken", "licenseExpiresAt"]);
    }
    throw new Error(data.error || `Ошибка сервера: ${response.status}`);
  }
  return data;
}

async function getDeviceActivationProof() {
  const response = await fetch(API_BASE_URL + "/api/device/challenge", { method: "POST" });
  const challenge = await response.json().catch(() => ({}));
  if (!response.ok || !challenge.nonce || !challenge.challengeToken) {
    throw new Error(challenge.error || "Не удалось получить проверочный запрос устройства.");
  }
  const publicKey = await getNativeDevicePublicKey();
  const signature = await signWithNativeDevice(challenge.nonce);
  return { devicePublicKey: publicKey, challengeToken: challenge.challengeToken, deviceSignature: signature };
}

async function refreshTestLicense() {
  const installationId = await getInstallationId();
  const data = await postJson("/api/license/refresh", { installationId });
  await chrome.storage.local.set({
    licenseToken: data.token,
    licenseExpiresAt: data.expiresAt,
    licensePlan: "test",
    intervalMin: 180
  });
  return data;
}


function escapeTelegramHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function telegramApi(token, method, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      throw new Error(data.description || ("Telegram API error " + response.status));
    }
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

async function sendTelegramText(token, chatId, html) {
  return telegramApi(token, "sendMessage", {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    disable_web_page_preview: true
  });
}

async function sendReplyReport(post, replyText) {
  const saved = await chrome.storage.local.get(["telegramBotToken", "telegramChatId"]);
  const token = String(saved.telegramBotToken || "").trim();
  const chatId = String(saved.telegramChatId || "").trim();
  if (!token || !chatId) return { success: false, skipped: true };

  const author = String(post?.author || "Автор не определён").replace(/^@/, "");
  const authorUrlRaw = String(post?.authorUrl || "").trim();
  const authorUrl = /^https:\/\/(www\.)?threads\.com\/@[A-Za-z0-9._-]+\/?$/.test(authorUrlRaw)
    ? authorUrlRaw : "https://www.threads.com/";
  const lines = String(post?.text || "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const cleanLines = lines.filter((line, index) => {
    if (index === 0 && line.replace(/^@/, "").toLowerCase() === author.toLowerCase()) return false;
    return !/^\d+\s*(сек|секунд|мин|минут|ч|час|д|дн|s|m|h|d)\.?$/i.test(line);
  });
  const publication = cleanLines.join("\n").slice(0, 1800) || "Текст публикации не удалось получить";
  const age = String(post?.time || "").trim();
  const html =
    "🧵 <b>FERIXDI THREADS</b>\n" +
    "Автор: <a href=\"" + escapeTelegramHtml(authorUrl) + "\">@" + escapeTelegramHtml(author) + "</a>\n\n" +
    "📝 <b>Публикация</b>\n" + (age ? escapeTelegramHtml(age) + "\n" : "") +
    escapeTelegramHtml(publication) + "\n\n" +
    "💬 <b>Готовый ответ</b>\n" + escapeTelegramHtml(String(replyText || "").slice(0, 1000));
  await sendTelegramText(token, chatId, html);
  return { success: true };
}

const AUTOMATION_ALARM = "ferixdi-threads-automation";
const CYCLE_STALE_MS = 90 * 1000;

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " — превышено время ожидания")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

async function writeAutomationLog(message, level = "info") {
  const entry = { at: new Date().toISOString(), message: String(message || ""), level };
  const saved = await chrome.storage.local.get({ automationLogs: [] });
  const logs = [...(saved.automationLogs || []), entry].slice(-150);
  await chrome.storage.local.set({ automationLogs: logs });
  try { await chrome.runtime.sendMessage({ type: "FERIXDI_LOG_UPDATE", entry }); } catch {}
}

function formatPause(seconds) {
  const total = Math.max(30, Math.round(Number(seconds) || 30));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (hours) parts.push(hours + " ч");
  if (minutes) parts.push(minutes + " мин");
  if (secs || !parts.length) parts.push(secs + " сек");
  return parts.join(" ");
}

async function armAutomationAlarm() {
  const settings = await chrome.storage.local.get({
    intervalMin: 30,
    automationRunning: false,
    licensePlan: "full"
  });
  if (!settings.automationRunning) {
    await chrome.alarms.clear(AUTOMATION_ALARM);
    return 0;
  }
  const seconds = Math.max(
    settings.licensePlan === "test" ? 180 : 30,
    Number(settings.intervalMin) || 30
  );
  await chrome.alarms.clear(AUTOMATION_ALARM);
  await chrome.alarms.create(AUTOMATION_ALARM, {
    delayInMinutes: seconds / 60
  });
  return seconds;
}

async function scheduleAutomation() {
  const seconds = await armAutomationAlarm();
  if (seconds) {
    await writeAutomationLog("Пауза перед следующей проверкой: " + formatPause(seconds) + ". Продолжим автоматически.");
  }
}

async function reloadThreadsTab(tabId) {
  await writeAutomationLog("Обновляем ленту Threads перед проверкой…");
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timeoutId);
      if (error) reject(error);
      else resolve();
    };
    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish();
    };
    const timeoutId = setTimeout(() => finish(new Error("Истекло время ожидания обновления вкладки Threads.")), 45000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.reload(tabId, {}, () => {
      const error = chrome.runtime.lastError;
      if (error) finish(new Error("Не удалось обновить вкладку Threads: " + error.message));
    });
  });
  await new Promise(resolve => setTimeout(resolve, 1200));
}

async function runCycleInActiveThreadsTab() {
  await writeAutomationLog("Проверяем, открыта ли вкладка Threads…");
  const state = await withTimeout(chrome.storage.local.get([
    "automationRunning", "cycleInProgress", "cycleStartedAt", "cycleHeartbeatAt"
  ]), 15000, "Чтение состояния автоматизации");
  if (!state.automationRunning) return { success: false, stopped: true };

  if (state.cycleInProgress) {
    const lastActivity = Number(state.cycleHeartbeatAt || state.cycleStartedAt || 0);
    const age = Date.now() - lastActivity;
    if (age < CYCLE_STALE_MS) {
      await writeAutomationLog("Предыдущая проверка ещё выполняется. Следующая контрольная проверка уже запланирована.");
      return { success: true, busy: true };
    }
    await writeAutomationLog("Нет сигнала активности рабочего цикла более 90 секунд. Сбрасываем зависшее состояние и восстанавливаем автоматизацию.", "error");
    await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0, cycleHeartbeatAt: 0 });
  }

  // Ставим блокировку до любых операций с вкладками: если Chrome оборвёт
  // service worker, заранее установленный alarm сможет восстановить цикл.
  const cycleStartedAt = Date.now();
  await chrome.storage.local.set({
    cycleInProgress: true,
    cycleStartedAt,
    cycleHeartbeatAt: cycleStartedAt
  });

  let handedOffToContent = false;
  try {
    const tabs = await withTimeout(chrome.tabs.query({
      url: [
        "https://www.threads.com/*",
        "https://threads.com/*",
        "https://www.threads.net/*",
        "https://threads.net/*"
      ]
    }), 15000, "Поиск вкладки Threads");
    tabs.sort((a, b) =>
      Number(Boolean(b.active)) - Number(Boolean(a.active)) ||
      Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0)
    );
    const tab = tabs[0];
    if (!tab?.id) {
      throw new Error("Не найдена открытая вкладка Threads. Откройте Threads — автоматизация продолжит работу при следующей проверке.");
    }
    await writeAutomationLog("Вкладка Threads найдена. Обновляем ленту…");

    await reloadThreadsTab(tab.id);
    const afterReload = await chrome.storage.local.get("automationRunning");
    if (!afterReload.automationRunning) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0, cycleHeartbeatAt: 0 });
      return { success: false, stopped: true };
    }
    await writeAutomationLog("Страница Threads загружена. Ждём 5 секунд восстановления ленты");
    await new Promise(resolve => setTimeout(resolve, 5000));
    const afterWarmup = await chrome.storage.local.get("automationRunning");
    if (!afterWarmup.automationRunning) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0, cycleHeartbeatAt: 0 });
      return { success: false, stopped: true };
    }
    await writeAutomationLog("Пауза после обновления завершена. Подключаем скрипт автоматизации");
    await withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }), 20000, "Подключение скрипта автоматизации");
    await writeAutomationLog("Скрипт подключён. Передаём команду рабочего цикла");
    const result = await withTimeout(chrome.tabs.sendMessage(tab.id, { type: "FERIXDI_AUTOMATION_CYCLE" }), 15000, "Передача команды рабочему циклу");
    await writeAutomationLog("Вкладка подтвердила запуск рабочего цикла: " + JSON.stringify(result));
    if (!result?.success && !result?.busy && !result?.stopped) {
      throw new Error(result?.error || "Не удалось выполнить цикл автоматизации.");
    }
    handedOffToContent = Boolean(result?.started || result?.busy);
    if (result?.stopped) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0, cycleHeartbeatAt: 0 });
    }
    console.info("FERIXDI: цикл запущен", result);
    return result;
  } catch (error) {
    if (!handedOffToContent) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0, cycleHeartbeatAt: 0 });
    }
    await writeAutomationLog("ОШИБКА запуска цикла: " + String(error?.message || error), "error");
    console.warn("FERIXDI: не удалось выполнить цикл в Threads", error);
    throw error;
  }
}

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name !== AUTOMATION_ALARM) return;
  try {
    // Сначала ставим следующий alarm. Если service worker зависнет или будет
    // выгружен во время цикла, контрольный запуск всё равно произойдёт.
    const seconds = await armAutomationAlarm();
    if (!seconds) return;
    await runCycleInActiveThreadsTab();
  } catch (error) {
    console.warn("FERIXDI scheduled cycle:", error);
    await writeAutomationLog("Ошибка запланированного цикла: " + String(error?.message || error) + ". Повторим автоматически.", "error");
    await scheduleAutomation();
  }
});

chrome.runtime.onStartup.addListener(() => {
  scheduleAutomation().catch(error => console.warn("FERIXDI schedule:", error));
});

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const missing = {};
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (current[key] === undefined) missing[key] = value;
  }
  if (Object.keys(missing).length) await chrome.storage.local.set(missing);
  await getInstallationId();
  const state = await chrome.storage.local.get({ automationRunning: false });
  if (state.automationRunning) await scheduleAutomation();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {

    if (message?.type === "FERIXDI_TELEGRAM_BIND") {
      const token = String(message.botToken || "").trim();
      if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("Некорректный токен Telegram-бота.");
      const me = await telegramApi(token, "getMe");
      const webhook = await telegramApi(token, "getWebhookInfo");
      if (webhook?.url) throw new Error("У этого бота включён webhook. Отключите его перед привязкой или используйте отдельного бота.");
      const updates = await telegramApi(token, "getUpdates");
      const startUpdate = [...(updates || [])].reverse().find(update => {
        const msg = update.message;
        return msg?.chat?.type === "private" && msg?.from?.is_bot !== true &&
          /^\/start(?:\s|$)/i.test(String(msg.text || ""));
      });
      if (!startUpdate?.message?.chat?.id) {
        throw new Error("Не найдено сообщение /start. Откройте бота @" + me.username + " в Telegram, нажмите Start или отправьте /start, затем повторите привязку.");
      }
      const chatId = String(startUpdate.message.chat.id);
      await chrome.storage.local.set({ telegramBotToken: token, telegramChatId: chatId });
      return { success: true, chatId, username: me.username };
    }

    if (message?.type === "FERIXDI_TELEGRAM_TEST") {
      const saved = await chrome.storage.local.get(["telegramBotToken", "telegramChatId"]);
      if (!saved.telegramBotToken || !saved.telegramChatId) throw new Error("Сначала привяжите Telegram-бота.");
      await sendTelegramText(saved.telegramBotToken, saved.telegramChatId,
        "🧵 <b>FERIXDI THREADS</b>\n\nТестовое сообщение успешно отправлено. Отчёты о подтверждённых ответах будут приходить сюда.");
      return { success: true };
    }

    if (message?.type === "FERIXDI_SEND_REPLY_REPORT") {
      try {
        const result = await sendReplyReport(message.post || {}, message.replyText || "");
        if (result.skipped) return { success: true, skipped: true };
        await writeAutomationLog("Отчёт о публикации отправлен в Telegram.", "success");
        return { success: true };
      } catch (error) {
        await writeAutomationLog("Не удалось отправить отчёт в Telegram: " + String(error?.message || error), "error");
        return { success: false, error: String(error?.message || error) };
      }
    }

    if (message?.type === "FERIXDI_AUTOMATION_HEARTBEAT") {
      const cycleState = await chrome.storage.local.get(["automationRunning", "cycleInProgress"]);
      if (cycleState.automationRunning && cycleState.cycleInProgress) {
        await chrome.storage.local.set({ cycleHeartbeatAt: Date.now() });
      }
      return { success: true };
    }

    if (message?.type === "FERIXDI_AUTOMATION_LOG") {
      const cycleState = await chrome.storage.local.get("cycleInProgress");
      if (cycleState.cycleInProgress) {
        await chrome.storage.local.set({ cycleHeartbeatAt: Date.now() });
      }
      await writeAutomationLog(message.message, message.level || "info");
      return { success: true };
    }

    if (message?.type === "FERIXDI_OPEN_THREADS") {
      const tab = await chrome.tabs.create({ url: "https://www.threads.com/" });
      return { success: true, tabId: tab.id };
    }

    if (message?.type === "FERIXDI_CYCLE_FINISHED") {
      await scheduleAutomation();
      return { success: true };
    }

    if (message?.type === "FERIXDI_GET_LICENSE") {
      let data = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt", "licensePlan"]);
      if (data.licensePlan === "test" && (!data.licenseToken || (data.licenseExpiresAt && new Date(data.licenseExpiresAt).getTime() <= Date.now()))) {
        try {
          await refreshTestLicense();
          data = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt", "licensePlan"]);
        } catch {}
      }
      const active = Boolean(
        data.licenseToken &&
        (!data.licenseExpiresAt || new Date(data.licenseExpiresAt).getTime() > Date.now())
      );
      if (!active) return { success: true, active: false, expiresAt: data.licenseExpiresAt || null };
      const status = await getJson("/api/license/status", data.licenseToken);
      await chrome.storage.local.set({
        licensePlan: status.plan || "full",
        licenseExpiresAt: status.expiresAt ?? null
      });
      return { success: true, active: true, expiresAt: status.expiresAt ?? null, ...status };
    }

    if (message?.type === "FERIXDI_TELEGRAM_START") {
      const data = await postJson("/api/telegram/start", {});
      await chrome.storage.local.set({ telegramAuthState: data.state });
      await chrome.tabs.create({ url: data.loginUrl });
      return { success: true };
    }

    if (message?.type === "FERIXDI_ACTIVATE") {
      const code = String(message.code || "").trim();
      if (!code) throw new Error("Введите промокод");
      const savedAuth = await chrome.storage.local.get("telegramAuthState");
      if (!savedAuth.telegramAuthState) throw new Error("Сначала нажмите «Войти через Telegram».");
      const authStatus = await getJson("/api/telegram/status?state=" + encodeURIComponent(savedAuth.telegramAuthState));
      if (!authStatus.authenticated || !authStatus.ticket) throw new Error("Сначала подтвердите Telegram на открывшейся странице, затем вернитесь сюда.");
      const installationId = await getInstallationId();
      let deviceProof = {};
      try {
        deviceProof = await getDeviceActivationProof();
      } catch {}
      const data = await postJson("/api/activate", {
        code,
        installationId,
        telegramTicket: authStatus.ticket,
        ...deviceProof
      });
      await chrome.storage.local.remove("telegramAuthState");
      await chrome.storage.local.set({
        licenseToken: data.token,
        licenseExpiresAt: data.expiresAt,
        licensePlan: data.plan || "full",
        ...(data.plan === "test" ? { intervalMin: 180 } : {})
      });
      return { success: true, plan: data.plan, expiresAt: data.expiresAt };
    }

    if (message?.type === "FERIXDI_AUTOMATION_START") {
      const saved = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt", "intervalMin", "licensePlan"]);
      if (saved.licensePlan === "test" && saved.licenseToken &&
          saved.licenseExpiresAt && new Date(saved.licenseExpiresAt).getTime() <= Date.now()) {
        await refreshTestLicense();
      }
      const refreshed = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt"]);
      if (!refreshed.licenseToken || (refreshed.licenseExpiresAt &&
          new Date(refreshed.licenseExpiresAt).getTime() <= Date.now())) {
        throw new Error("Для запуска автоматизации сначала активируйте доступ.");
      }
      const licenseStatus = await getJson("/api/license/status", refreshed.licenseToken);
      await chrome.storage.local.set({ licensePlan: licenseStatus.plan || "full" });
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !/^https:\/\/(www\.)?threads\.(com|net)\//.test(tab.url || "")) {
        throw new Error("Откройте Threads в активной вкладке браузера.");
      }
      await writeAutomationLog("Запуск. Проверяем доступ и подключение к Threads…");
      await chrome.storage.local.set({
        automationRunning: true,
        automationState: "running"
      });
      // Сразу ставим страховочный запуск, чтобы потеря первого цикла
      // не оставила автоматизацию без следующего alarm.
      await armAutomationAlarm();
      try {
        const cycle = await runCycleInActiveThreadsTab();
        await writeAutomationLog("Первая проверка началась.");
        return { success: true, state: "running", cycle };
      } catch (error) {
        // Ошибка первого подключения/цикла не должна выключать автоматизацию.
        // Периодический alarm уже создан и повторит подключение/сканирование.
        const messageText = String(error?.message || error);
        await writeAutomationLog("Ошибка первого запуска цикла: " + messageText + ". Автоматизация остаётся активной, повторим на следующем интервале.", "error");
        await scheduleAutomation();
        return {
          success: true,
          state: "running",
          cycle: { started: false, retryScheduled: true, error: messageText }
        };
      }
    }

    if (message?.type === "FERIXDI_AUTOMATION_PAUSE") {
      await chrome.storage.local.set({ automationRunning: false, automationState: "paused" });
      await chrome.alarms.clear(AUTOMATION_ALARM);
      return { success: true, state: "paused" };
    }

    if (message?.type === "FERIXDI_AUTOMATION_STOP") {
      await chrome.storage.local.set({ automationRunning: false, automationState: "stopped" });
      await chrome.alarms.clear(AUTOMATION_ALARM);
      return { success: true, state: "stopped" };
    }

    if (message?.type === "FERIXDI_AUTOMATION_STATUS") {
      const state = await chrome.storage.local.get(["automationRunning", "automationState"]);
      return { success: true, state: state.automationState || "stopped", running: Boolean(state.automationRunning) };
    }

    if (message?.type === "FERIXDI_EXPAND_SEO") {
      const saved = await chrome.storage.local.get(["licenseToken"]);
      if (!saved.licenseToken) throw new Error("Сначала активируйте доступ");
      const seed = String(message.seed || "").trim().slice(0, 1500);
      if (!seed) throw new Error("Введите хотя бы одно основное SEO-слово");
      const data = await postJson("/api/seo-expand", { seed }, saved.licenseToken);
      return { success: true, words: data.words || [] };
    }

    if (message?.type === "FERIXDI_GENERATE") {
      const profileKeys = [
        "accountNiche", "accountActivity", "accountAudience", "accountOffer",
        "accountTopics", "selfPromoRules", "accountVoice", "accountAvoid",
        "profileType", "accountMainGoal", "responseTone", "responseLength",
        "useCapsWord", "useEmoji", "useExclamation", "useQuestionEnding",
        "useFirstPerson", "useInformalAddress", "useShortSentences", "useLineBreaks",
        "useLightHumor", "useProfessionalTerms", "useSoftCTA", "allowSelfPromotion",
        "avoidComplimentOpeners", "avoidCliches", "varyOpenings", "avoidHashtags"
      ];
      const saved = await chrome.storage.local.get(["licenseToken", "prompt", "accountLinks", ...profileKeys]);
      if (!saved.licenseToken) throw new Error("Сначала активируйте доступ");

      const profileLabels = {
        accountNiche: "Сфера и ниша",
        accountActivity: "Чем занимается владелец аккаунта",
        accountAudience: "Целевая аудитория",
        accountOffer: "Продукт или услуга",
        accountTopics: "Темы реальной компетенции",
        selfPromoRules: "Когда и как уместно рассказывать о владельце аккаунта",
        accountVoice: "Голос и манера аккаунта",
        accountAvoid: "Что запрещено говорить от имени владельца",
        profileType: "Тип продукта или деятельности",
        accountMainGoal: "Главная цель аккаунта",
        responseTone: "Выбранный стиль ответа",
        responseLength: "Максимальная длина — "
      };
      const profileLines = profileKeys
        .map(key => {
          const raw = String(saved[key] || "").trim().slice(0, 700);
          if (!raw) return "";
          if (key === "responseLength") return "Максимальная длина — " + Math.max(180, Math.min(450, Number(raw) || 300)) + " символов";
          const valueMap = {
            profileType: {
              service: "услуги или работа специалиста",
              expert: "экспертность, консультации или обучение",
              product: "физический товар или бренд",
              digital: "цифровой продукт, сервис или приложение",
              local: "локальный бизнес или точка продаж",
              creator: "блог, медиа или личный бренд",
              agency: "агентство или команда",
              other: "другая деятельность"
            },
            accountMainGoal: {
              clients: "находить потенциальных клиентов",
              consultations: "получать заявки на консультации",
              sales: "продавать продукт или услугу",
              community: "развивать сообщество и узнаваемость",
              traffic: "переводить людей на сайт или площадку",
              reputation: "показывать экспертность и укреплять доверие",
              none: "участвовать в обсуждениях без прямой цели продвижения"
            },
            responseTone: {
              natural: "естественный разговорный",
              expert: "экспертный, уверенный и по делу",
              friendly: "дружелюбный и тёплый",
              bold: "смелый, уверенный, с лёгкой дерзостью",
              humor: "с юмором и иронией, когда уместно"
            },
          };
          const value = valueMap[key]?.[raw] || raw;
          return profileLabels[key] + ": " + value;
        })
        .filter(Boolean);

      const checkboxRules = [
        ["useCapsWord", "Выделяй максимум одно смысловое слово ЗАГЛАВНЫМИ буквами, если это естественно."],
        ["useEmoji", "Можно использовать не больше одного уместного эмодзи; не вставляй его механически."],
        ["useExclamation", "Допускается один восклицательный знак, если эмоция действительно этого требует; никогда не используй несколько подряд."],
        ["useQuestionEnding", "Иногда заверши ответ коротким вопросом, только если он естественно продолжает разговор и не выглядит способом искусственно получить реакцию."],
        ["useFirstPerson", "Можно использовать первое лицо для мнения или позиции, но никогда не выдумывай личный опыт, действия, клиентов или результаты."],
        ["useInformalAddress", "Обращайся к автору на «ты», если это уместно в контексте и не звучит фамильярно."],
        ["useShortSentences", "Предпочитай короткие, ясные предложения и избегай перегруженных конструкций."],
        ["useLineBreaks", "В длинном комментарии можно разделить разные мысли переносом строки; короткий комментарий оставляй одним абзацем."],
        ["useLightHumor", "Добавляй лёгкий доброжелательный юмор только если он подходит теме; не шути о боли, кризисе или серьёзных проблемах автора."],
        ["useProfessionalTerms", "Используй точные профессиональные термины из ниши владельца, если аудитория их поймёт; не перегружай ответ жаргоном."],
        ["useSoftCTA", "Можно предложить один ненавязчивый следующий шаг только при прямой связи с вопросом автора; не добавляй шаблонные призывы написать или подписаться."],
        ["allowSelfPromotion", "Самопрезентация разрешена только при точном совпадении с условиями владельца из поля правил самопрезентации. Если поле пустое или ситуация не подходит — не рекламируй владельца."],
        ["avoidComplimentOpeners", "Не начинай комментарий с комплимента, похвалы или пустого согласия; сразу переходи к содержательной мысли."],
        ["avoidCliches", "Исключай шаблонные фразы и канцелярские обороты; формулируй конкретно и естественно."],
        ["varyOpenings", "Меняй структуру и первые слова комментариев; не повторяй один и тот же шаблон в соседних ответах."],
        ["avoidHashtags", "Не добавляй хештеги."]
      ];
      const checkboxDefaults = {
        useCapsWord: "Не выделяй слова капсом.",
        useEmoji: "Не используй эмодзи.",
        useExclamation: "Не используй восклицательные знаки без необходимости.",
        useQuestionEnding: "Не заканчивай комментарий вопросом ради вовлечения.",
        useFirstPerson: "Не используй первое лицо без необходимости; никогда не изображай личный опыт.",
        useInformalAddress: "Не обращайся на «ты»; используй нейтральную или вежливую форму.",
        useShortSentences: "Не требуется специально укорачивать предложения; сохраняй естественный ритм.",
        useLineBreaks: "Оставляй комментарий одним абзацем.",
        useLightHumor: "Не добавляй шутки специально; учитывай только выбранный стиль ответа.",
        useProfessionalTerms: "Предпочитай понятный язык без профессионального жаргона.",
        useSoftCTA: "Не добавляй призывы к действию или предложения написать.",
        allowSelfPromotion: "Самопрезентация ЗАПРЕЩЕНА, даже если ниже заполнены правила самопрезентации. Не упоминай продукт, услугу или владельца ради рекламы.",
        avoidComplimentOpeners: "Можно использовать уместную похвалу, но не пустые комплименты.",
        avoidCliches: "Не вводи дополнительный запрет на привычные разговорные обороты; всё равно избегай искусственных и неуместных штампов.",
        varyOpenings: "Не нужно специально варьировать первые слова; выбирай начало по смыслу публикации.",
        avoidHashtags: "Хештеги допустимы, только если действительно полезны для смысла; не добавляй их автоматически."
      };
      const checkboxContext = "НАСТРОЙКИ СТИЛЯ (каждый пункт отражает текущее состояние переключателя):\n" +
        checkboxRules.map(([key, rule]) => "- " + (saved[key] ? rule : checkboxDefaults[key])).join("\n") +
        "\nЭти параметры управляют оформлением. Они не отменяют точность, релевантность, запрет на выдуманный опыт и правила безопасности.";

      const profileContext = profileLines.length
        ? [
            "ПЕРСОНАЛЬНЫЙ ПРОФИЛЬ И НАСТРОЙКИ ВЛАДЕЛЬЦА",
            "Заполненные сведения описывают именно владельца этого аккаунта. Используй их как факты, не додумывай отсутствующее.",
            "Тип деятельности и главная цель помогают выбрать уместный контекст, но не превращают каждый комментарий в рекламу.",
            "Если профиль заполнен, адаптируй выбор тем, примеры, тон и самопрезентацию к нему, а не к абстрактному среднему пользователю.",
            "Конкретные настройки профиля и параметры конструктора имеют приоритет над общими примерами и пожеланиями стандартного промпта. Не нарушай точность, не выдумывай факты и не игнорируй запреты владельца.",
            "Самопрезентация разрешена только при соответствии указанным владельцем условиям. Сначала полезный ответ, затем короткое упоминание по делу.",
            ...profileLines
          ].join("\n").slice(0, 4200)
        : "Персональный профиль не заполнен. Не придумывай профессию, услуги, аудиторию, опыт или результаты владельца.";

      const socialLinks = String(saved.accountLinks || "")
        .split(/\r?\n/)
        .map(line => {
          const parts = line.split("|").map(part => part.trim());
          if (parts.length < 3) return null;
          const [name, rawUrl] = parts;
          const condition = parts.slice(2).join(" | ");
          try {
            const parsed = new URL(rawUrl);
            if (parsed.protocol !== "https:" || !name || !condition || rawUrl.length > 300) return null;
            return { name: name.slice(0, 60), url: rawUrl, condition: condition.slice(0, 300) };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .slice(0, 10);

      const linkInstructions = socialLinks.length
        ? "ССЫЛКИ, КОТОРЫЕ ВЛАДЕЛЕЦ РАЗРЕШИЛ ИСПОЛЬЗОВАТЬ:\n" +
          socialLinks.map(link => "- " + link.name + ": " + link.url + " | добавлять только если: " + link.condition).join("\n") +
          "\nИспользуй только точный URL из этого списка. Условие каждой ссылки проверяй отдельно по смыслу публикации. Если условие не подходит или ссылка выглядит рекламой не к месту — не добавляй её. Не сокращай URL и не заменяй его другим."
        : "Владелец не указал разрешённые ссылки. Не добавляй URL, ссылки или адреса соцсетей.";

      const customPrompt = [
        String(saved.prompt || ""),
        profileContext,
        checkboxContext,
        linkInstructions
      ].join("\n\n").slice(0, 10000);

      const data = await postJson("/api/generate", {
        postText: String(message.postText || ""),
        customPrompt,
        socialLinks
      }, saved.licenseToken);
      return { success: true, ...data };
    }

    throw new Error("Неизвестная команда расширения");
  })()
    .then(sendResponse)
    .catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});