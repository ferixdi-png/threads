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

async function getJson(path) {
  const response = await fetch(API_BASE_URL + path);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || ("Ошибка сервера: " + response.status));
  return data;
}

async function postJson(path, body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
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

const AUTOMATION_ALARM = "ferixdi-threads-automation";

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

async function scheduleAutomation() {
  const settings = await chrome.storage.local.get({ intervalMin: 30, automationRunning: false });
  if (!settings.automationRunning) {
    await chrome.alarms.clear(AUTOMATION_ALARM);
    return;
  }
  const seconds = Math.max(30, Number(settings.intervalMin) || 30);
  await chrome.alarms.clear(AUTOMATION_ALARM);
  await chrome.alarms.create(AUTOMATION_ALARM, {
    delayInMinutes: seconds / 60
  });
  await writeAutomationLog("Пауза: " + formatPause(seconds) + ". Сейчас действует интервал из настроек, следующий цикл начнётся автоматически.");
}

async function reloadThreadsTab(tabId) {
  await writeAutomationLog("Обновляем вкладку Threads перед началом цикла");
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
  await writeAutomationLog("Проверяем активную вкладку Threads");
  const state = await chrome.storage.local.get(["automationRunning", "cycleInProgress", "cycleStartedAt"]);
  if (!state.automationRunning) return { success: false, stopped: true };
  if (state.cycleInProgress) {
    const age = Date.now() - Number(state.cycleStartedAt || 0);
    if (age < 30 * 60 * 1000) {
      await writeAutomationLog("Предыдущий цикл ещё выполняется — не перезагружаем Threads и пропускаем этот интервал");
      return { success: true, busy: true };
    }
    await writeAutomationLog("Обнаружен зависший статус цикла старше 30 минут. Сбрасываем его и восстанавливаем работу.", "error");
    await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0 });
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !/^https:\/\/(www\.)?threads\.(com|net)\//.test(tab.url || "")) {
    throw new Error("Откройте Threads в активной вкладке браузера и нажмите «Запустить» ещё раз.");
  }
  await chrome.storage.local.set({ cycleInProgress: true, cycleStartedAt: Date.now() });
  let handedOffToContent = false;
  try {
    await reloadThreadsTab(tab.id);
    const afterReload = await chrome.storage.local.get("automationRunning");
    if (!afterReload.automationRunning) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0 });
      return { success: false, stopped: true };
    }
    // После status=complete Threads ещё гидратирует React-ленту.
    // Выдерживаем паузу как в локальном приложении до подключения сканера.
    await writeAutomationLog("Страница Threads загружена. Ждём 5 секунд восстановления ленты");
    await new Promise(resolve => setTimeout(resolve, 5000));
    const afterWarmup = await chrome.storage.local.get("automationRunning");
    if (!afterWarmup.automationRunning) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0 });
      return { success: false, stopped: true };
    }
    await writeAutomationLog("Пауза после обновления завершена. Подключаем скрипт автоматизации");
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    await writeAutomationLog("Скрипт подключён. Передаём команду рабочего цикла");
    const result = await chrome.tabs.sendMessage(tab.id, { type: "FERIXDI_AUTOMATION_CYCLE" });
    await writeAutomationLog("Вкладка подтвердила запуск рабочего цикла: " + JSON.stringify(result));
    if (!result?.success && !result?.busy && !result?.stopped) {
      throw new Error(result?.error || "Не удалось выполнить цикл автоматизации.");
    }
    handedOffToContent = Boolean(result?.started || result?.busy);
    if (result?.stopped) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0 });
    }
    console.info("FERIXDI: цикл запущен", result);
    return result;
  } catch (error) {
    if (!handedOffToContent) {
      await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0 });
    }
    await writeAutomationLog("ОШИБКА запуска цикла: " + String(error?.message || error), "error");
    console.warn("FERIXDI: не удалось выполнить цикл в Threads", error);
    throw error;
  }
}

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name !== AUTOMATION_ALARM) return;
  try {
    await runCycleInActiveThreadsTab();
  } catch (error) {
    console.warn("FERIXDI scheduled cycle:", error);
    await writeAutomationLog("Ошибка запланированного цикла: " + String(error?.message || error) + ". Повторим через интервал из настроек.", "error");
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
    if (message?.type === "FERIXDI_AUTOMATION_LOG") {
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
      const data = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt"]);
      const active = Boolean(
        data.licenseToken &&
        data.licenseExpiresAt &&
        new Date(data.licenseExpiresAt).getTime() > Date.now()
      );
      return { success: true, active, expiresAt: data.licenseExpiresAt || null };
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
      const data = await postJson("/api/activate", { code, installationId, telegramTicket: authStatus.ticket });
      await chrome.storage.local.remove("telegramAuthState");
      await chrome.storage.local.set({
        licenseToken: data.token,
        licenseExpiresAt: data.expiresAt
      });
      return { success: true, expiresAt: data.expiresAt };
    }

    if (message?.type === "FERIXDI_AUTOMATION_START") {
      const saved = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt", "intervalMin"]);
      if (!saved.licenseToken || !saved.licenseExpiresAt ||
          new Date(saved.licenseExpiresAt).getTime() <= Date.now()) {
        throw new Error("Для запуска автоматизации сначала активируйте доступ.");
      }
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !/^https:\/\/(www\.)?threads\.(com|net)\//.test(tab.url || "")) {
        throw new Error("Откройте Threads в активной вкладке браузера.");
      }
      await writeAutomationLog("Нажата кнопка «ЗАПУСТИТЬ». Проверяем доступ и начинаем первый цикл");
      await chrome.storage.local.set({
        automationRunning: true,
        automationState: "running"
      });
      try {
        const cycle = await runCycleInActiveThreadsTab();
        await writeAutomationLog("Первый цикл запущен: " + JSON.stringify(cycle));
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
        "accountTopics", "selfPromoRules", "accountVoice", "accountAvoid"
      ];
      const saved = await chrome.storage.local.get(["licenseToken", "prompt", ...profileKeys]);
      if (!saved.licenseToken) throw new Error("Сначала активируйте доступ");

      const profileLabels = {
        accountNiche: "Сфера и ниша",
        accountActivity: "Чем занимается владелец аккаунта",
        accountAudience: "Целевая аудитория",
        accountOffer: "Продукт или услуга",
        accountTopics: "Темы реальной компетенции",
        selfPromoRules: "Правила уместной самопрезентации",
        accountVoice: "Голос и манера аккаунта",
        accountAvoid: "Запреты и ограничения"
      };
      const profileLines = profileKeys
        .map(key => {
          const value = String(saved[key] || "").trim().slice(0, 700);
          return value ? profileLabels[key] + ": " + value : "";
        })
        .filter(Boolean);
      const profileContext = profileLines.length
        ? [
            "ПЕРСОНАЛЬНЫЙ КОНТЕКСТ ВЛАДЕЛЬЦА АККАУНТА",
            "Используй эти сведения как факты о владельце аккаунта. Не додумывай отсутствующие сведения и не выдавай предположения за личный опыт.",
            "Учитывай сферу и компетенции при выборе релевантных публикаций и формулировке комментариев.",
            "САМОПРЕЗЕНТАЦИЯ: упоминай деятельность, продукт или услугу только при прямой уместной связи с темой публикации или когда автор просит рассказать о себе, порекомендовать специалиста или поделиться решением. Сначала дай самостоятельную пользу по теме, затем при необходимости упомяни предложение естественно и без навязчивой рекламы. Не вставляй рекламу в каждый комментарий и не перехватывай чужую дискуссию.",
            ...profileLines
          ].join("\n").slice(0, 3000)
        : "";
      const customPrompt = [
        String(saved.prompt || ""),
        profileContext ? "\n\n" + profileContext : ""
      ].join("").slice(0, 8000);

      const data = await postJson("/api/generate", {
        postText: String(message.postText || ""),
        customPrompt
      }, saved.licenseToken);
      return { success: true, ...data };
    }

    throw new Error("Неизвестная команда расширения");
  })()
    .then(sendResponse)
    .catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});