const state = document.getElementById("state");
const results = document.getElementById("results");
const scanButton = document.getElementById("scan");
const licenseStatus = document.getElementById("licenseStatus");
const licenseForm = document.getElementById("licenseForm");
const activateButton = document.getElementById("activate");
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
  try {
    const result = await send({ type: "FERIXDI_GET_LICENSE" });
    if (result?.active) {
      licenseStatus.textContent = `Доступ активен до: ${formatDate(result.expiresAt)}`;
      licenseForm.hidden = true;
      document.getElementById("telegramLogin").hidden = true;
    } else {
      licenseStatus.textContent = "Для генерации комментариев активируйте доступ";
      licenseForm.hidden = false;
      document.getElementById("telegramLogin").hidden = false;
    }
  } catch {
    licenseStatus.textContent = "Не удалось проверить лицензию";
  }
}

document.getElementById("telegramLogin").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = "ОТКРЫВАЕМ TELEGRAM...";
  try {
    const result = await send({ type: "FERIXDI_TELEGRAM_START" });
    if (!result?.success) throw new Error(result?.error || "Не удалось открыть Telegram");
    state.textContent = "Войдите в Telegram на открывшейся странице, затем вернитесь в расширение и активируйте промокод.";
  } catch (error) {
    state.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "ВОЙТИ ЧЕРЕЗ TELEGRAM";
  }
});

licenseForm.addEventListener("submit", async event => {
  event.preventDefault();
  activateButton.disabled = true;
  activateButton.textContent = "ПРОВЕРКА...";
  try {
    const code = document.getElementById("licenseCode").value.trim();
    const result = await send({ type: "FERIXDI_ACTIVATE", code });
    if (!result?.success) throw new Error(result?.error || "Активация не удалась");
    state.textContent = "Доступ успешно активирован";
    document.getElementById("licenseCode").value = "";
    await refreshLicense();
  } catch (error) {
    state.textContent = error.message;
  } finally {
    activateButton.disabled = false;
    activateButton.textContent = "АКТИВИРОВАТЬ";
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
      ? "Автоматизация активна · работа идёт в открытой вкладке Threads"
      : result.state === "paused" ? "Автоматизация на паузе" : "Автоматизация остановлена";
  } catch {
    node.textContent = "Не удалось получить статус автоматизации";
  }
}

async function automationAction(type, button, label) {
  const buttons = ["startAutomation", "pauseAutomation", "stopAutomation"]
    .map(id => document.getElementById(id));
  buttons.forEach(item => item.disabled = true);
  state.textContent = label;
  try {
    const result = await send({ type });
    if (!result?.success) throw new Error(result?.error || "Не удалось изменить состояние");
    if (type === "FERIXDI_AUTOMATION_START" && result.cycle) {
      const cycle = result.cycle;
      state.textContent = `Запуск выполнен · найдено: ${cycle.found ?? 0} · опубликовано: ${cycle.sent ?? 0} · пропущено: ${cycle.skipped ?? 0} · ошибок: ${cycle.errors ?? 0}`;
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
document.getElementById("pauseAutomation").addEventListener("click", event =>
  automationAction("FERIXDI_AUTOMATION_PAUSE", event.currentTarget, "Ставим на паузу..."));
document.getElementById("stopAutomation").addEventListener("click", event =>
  automationAction("FERIXDI_AUTOMATION_STOP", event.currentTarget, "Останавливаем..."));

scanButton.addEventListener("click", async () => {
  scanButton.disabled = true;
  state.textContent = "Подключаемся к Threads...";
  results.replaceChildren();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https:\/\/(www\.)?threads\.(com|net)\//.test(tab.url || "")) {
      throw new Error("Откройте Threads в активной вкладке");
    }

    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    const response = await chrome.tabs.sendMessage(tab.id, { type: "FERIXDI_SCAN_FEED" });
    if (!response?.success) throw new Error(response?.error || "Не удалось прочитать ленту");

    state.textContent = `Карточек: ${response.totalCards} · Найдено: ${response.found} · Пропущено: ${response.skipped}`;

    for (const post of response.posts.slice(0, 20)) {
      const card = document.createElement("div");
      card.className = "post";

      const author = document.createElement("div");
      author.className = "author";
      author.textContent = post.author;

      const text = document.createElement("div");
      text.className = "post-text";
      text.textContent = post.text;

      const link = document.createElement("a");
      link.href = post.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Открыть публикацию";

      const generate = document.createElement("button");
      generate.textContent = "СГЕНЕРИРОВАТЬ КОММЕНТАРИЙ";
      generate.style.marginTop = "9px";
      generate.addEventListener("click", async () => {
        generate.disabled = true;
        generate.textContent = "ГЕНЕРАЦИЯ...";
        output.textContent = "";
        try {
          const result = await send({ type: "FERIXDI_GENERATE", postText: post.text });
          if (!result?.success) throw new Error(result?.error || "Не удалось создать комментарий");
          if (result.category === "skip" || !result.comment) {
            output.textContent = "Эту публикацию AI рекомендует пропустить.";
            output.hidden = false;
            return;
          }
          output.textContent = result.comment;
          output.hidden = false;
          actions.replaceChildren();
          const copy = document.createElement("button");
          copy.className = "secondary";
          copy.textContent = "КОПИРОВАТЬ";
          copy.addEventListener("click", async () => {
            await navigator.clipboard.writeText(result.comment);
            copy.textContent = "СКОПИРОВАНО";
          });
          const publish = document.createElement("button");
          publish.className = "secondary";
          publish.textContent = "ОПУБЛИКОВАТЬ";
          publish.addEventListener("click", async () => {
            publish.disabled = true;
            publish.textContent = "ОТПРАВКА...";
            try {
              const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
              const sent = await chrome.tabs.sendMessage(activeTab.id, {
                type: "FERIXDI_PUBLISH_REPLY",
                post,
                comment: result.comment
              });
              if (!sent?.success) throw new Error(sent?.error || "Не удалось подтвердить публикацию");
              publish.textContent = "ОПУБЛИКОВАНО";
            } catch (error) {
              publish.disabled = false;
              publish.textContent = "ОПУБЛИКОВАТЬ";
              output.textContent = error.message;
            }
          });
          actions.append(copy, publish);
        } catch (error) {
          output.textContent = error.message;
          output.hidden = false;
        } finally {
          generate.disabled = false;
          generate.textContent = "СГЕНЕРИРОВАТЬ КОММЕНТАРИЙ";
        }
      });

      const output = document.createElement("div");
      output.className = "generated";
      output.hidden = true;
      const actions = document.createElement("div");
      actions.className = "actions";
      card.append(author, text, link, generate, output, actions);
      results.append(card);
    }

    if (!response.found) state.textContent += ". Подходящие публикации не найдены.";
  } catch (error) {
    state.textContent = error.message;
    console.error("FERIXDI:", error);
  } finally {
    scanButton.disabled = false;
  }
});

loadAutomationLogs();
refreshLicense();
refreshAutomationStatus();