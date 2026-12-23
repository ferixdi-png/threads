const state = document.getElementById("state");
const results = document.getElementById("results");
const licenseStatus = document.getElementById("licenseStatus");
const licenseForm = document.getElementById("licenseForm");
const activateButton = document.getElementById("activate");
const activationFeedback = document.getElementById("activationFeedback");
function showActivationFeedback(message, error = false) {
  activationFeedback.textContent = message;
  activationFeedback.classList.toggle("error", error);
  activationFeedback.hidden = !message;
}
const logList = document.getElementById("logList");

function renderLog(entry) {
  if (!logList || !entry) return;
  const item = document.createElement("div");
  item.className = "log-entry " + (entry.level || "info");
  const time = new Date(entry.at || Date.now()).toLocaleTimeString("ru-RU");
  item.textContent = time + " · " + entry.message;
  logList.prepend(item);
  while (logList.children.length > 100) logList.lastElementChild.remove();
}

async function loadAutomationLogs() {
  const saved = await chrome.storage.local.get({ automationLogs: [] });
  logList.replaceChildren();
  for (const entry of (saved.automationLogs || []).slice(-100)) renderLog(entry);
}

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "FERIXDI_LOG_UPDATE") renderLog(message.entry);
});

document.getElementById("clearLogs").addEventListener("click", async () => {
  await chrome.storage.local.set({ automationLogs: [] });
  logList.replaceChildren();
});

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ru-RU");
}

async function refreshLicense() {
  const upgradeNotice = document.getElementById("upgradeNotice");
  try {
    const result = await send({ type: "FERIXDI_GET_LICENSE" });
    if (!result?.success) throw new Error(result?.error || "Не удалось проверить лицензию.");
    if (upgradeNotice) upgradeNotice.hidden = Boolean(result?.active && result.plan === "full");
    if (result?.active && result.plan === "test") {
      licenseStatus.textContent =
        "БЕСПЛАТНЫЙ ТЕСТОВЫЙ ДОСТУП\n" +
        "Подготовлено ответов сегодня: " + result.used + " из 20\n" +
        "Осталось сегодня: " + result.remaining + "\n" +
        "Интервал между ответами: 3 минуты\n" +
        (result.expiresAt ? "Доступ до: " + formatDate(result.expiresAt) : "Доступ: бессрочно");
      licenseForm.hidden = true;
      document.getElementById("telegramLogin").hidden = true;
    } else if (result?.active && result.plan === "full") {
      licenseStatus.textContent =
        "ПОЛНЫЙ ДОСТУП FERIXDI\n" +
        "Без внутренних лимитов на количество ответов в сутки и интервал\n" +
        (result.expiresAt ? "Действует до: " + formatDate(result.expiresAt) : "Действует бессрочно");
      licenseForm.hidden = true;
      document.getElementById("telegramLogin").hidden = true;
    } else {
      licenseStatus.textContent =
        "БЕСПЛАТНЫЙ ТЕСТОВЫЙ ДОСТУП\n" +
        "20 ответов в сутки · интервал 3 минуты\n" +
        "Войдите через Telegram и активируйте тестовый или бессрочный промокод";
      licenseForm.hidden = false;
      document.getElementById("telegramLogin").hidden = false;
    }
  } catch (error) {
    if (upgradeNotice) upgradeNotice.hidden = false;
    licenseStatus.textContent = error?.message || "Не удалось проверить доступ. Проверьте подключение к серверу.";
  }
}

document.getElementById("telegramLogin").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = "ОТКРЫВАЕМ TELEGRAM...";
  try {
    const result = await send({ type: "FERIXDI_TELEGRAM_START" });
    if (!result?.success) throw new Error(result?.error || "Не удалось открыть Telegram");
    showActivationFeedback("Войдите в Telegram на открывшейся странице, затем вернитесь в расширение и активируйте промокод.");
  } catch (error) {
    showActivationFeedback(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "ВОЙТИ ЧЕРЕЗ TELEGRAM";
  }
});

licenseForm.addEventListener("submit", async event => {
  event.preventDefault();
  activateButton.disabled = true;
  activateButton.textContent = "ПРОВЕРКА...";
  showActivationFeedback("Проверяем промокод и авторизацию...");
  try {
    const code = document.getElementById("licenseCode").value.trim();
    const result = await send({ type: "FERIXDI_ACTIVATE", code });
    if (!result?.success) throw new Error(result?.error || "Активация не удалась");
    showActivationFeedback(result.plan === "full"
      ? "Полный доступ FERIXDI успешно активирован."
      : result.plan === "test" ? "Тестовый доступ FERIXDI успешно активирован." : "Лицензия успешно активирована.");
    document.getElementById("licenseCode").value = "";
    await refreshLicense();
  } catch (error) {
    showActivationFeedback(error.message, true);
  } finally {
    activateButton.disabled = false;
    activateButton.textContent = "АКТИВИРОВАТЬ";
  }
});

document.getElementById("openThreads").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = "ОТКРЫВАЕМ THREADS...";
  try {
    const result = await send({ type: "FERIXDI_OPEN_THREADS" });
    if (!result?.success) throw new Error(result?.error || "Не удалось открыть Threads");
    state.textContent = "Войдите в свой аккаунт Threads, затем выберите вкладку «Для вас» и вернитесь сюда.";
  } catch (error) {
    state.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "ПЕРЕЙТИ В THREADS";
  }
});

document.getElementById("settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

async function refreshAutomationStatus() {
  const node = document.getElementById("automationState");
  try {
    const result = await send({ type: "FERIXDI_AUTOMATION_STATUS" });
    node.textContent = result.state === "running"
      ? "Автоматизация работает · проверяем вашу ленту Threads"
      : result.state === "paused" ? "Пауза · следующий запуск начнётся автоматически" : "Автоматизация остановлена";
  } catch {
    node.textContent = "Не удалось получить статус автоматизации";
  }
}

async function automationAction(type, button, label) {
  const buttons = ["startAutomation", "stopAutomation"]
    .map(id => document.getElementById(id));
  buttons.forEach(item => item.disabled = true);
  state.textContent = label;
  try {
    const result = await send({ type });
    if (!result?.success) throw new Error(result?.error || "Не удалось изменить состояние");
    if (type === "FERIXDI_AUTOMATION_START" && result.cycle?.started) {
      state.textContent = "Автоматизация запущена · первый цикл выполняется";
    } else if (type === "FERIXDI_AUTOMATION_START" && result.cycle?.retryScheduled) {
      state.textContent = "Автоматизация активна · произошла ошибка, повторим подключение и поиск автоматически";
    } else if (type === "FERIXDI_AUTOMATION_START" && result.cycle?.busy) {
      state.textContent = "Рабочий цикл уже выполняется";
    } else {
      state.textContent = label;
    }
    await refreshAutomationStatus();
  } catch (error) {
    state.textContent = error.message;
  } finally {
    buttons.forEach(item => item.disabled = false);
  }
}

document.getElementById("startAutomation").addEventListener("click", event =>
  automationAction("FERIXDI_AUTOMATION_START", event.currentTarget, "Запускаем автоматизацию..."));
document.getElementById("stopAutomation").addEventListener("click", event =>
  automationAction("FERIXDI_AUTOMATION_STOP", event.currentTarget, "Останавливаем..."));

loadAutomationLogs();
refreshLicense();
refreshAutomationStatus();