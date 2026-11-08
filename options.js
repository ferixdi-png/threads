const DEFAULTS = {
  enabled: false,
  commentsPerCycle: 2,
  intervalMin: 30,
  minimumTextLength: 35,
  minimumInteractions: 3,
  skipRepliesInsideThreads: true,
  skipPostsWithMedia: true,
  stopWords: "",
  seoWords: "",
  prompt: ""
};

const fields = Object.keys(DEFAULTS);

async function loadSettings() {
  const saved = await chrome.storage.local.get(DEFAULTS);

  for (const key of fields) {
    const element = document.getElementById(key);
    if (!element) continue;

    if (element.type === "checkbox") {
      element.checked = Boolean(saved[key]);
    } else {
      element.value = saved[key] ?? DEFAULTS[key];
    }
  }
}

function showStatus(message, error = false) {
  const status = document.getElementById("status");
  status.textContent = message;
  status.style.color = error ? "#ff6b6b" : "#6CA9D4";
}

async function saveSettings() {
  const settings = {};

  for (const key of fields) {
    const element = document.getElementById(key);
    if (!element) continue;

    if (element.type === "checkbox") {
      settings[key] = element.checked;
    } else if (element.type === "number") {
      if (element.value.trim() === "") {
        return showStatus("Заполните все числовые настройки", true);
      }
      settings[key] = Number(element.value);
    } else {
      settings[key] = element.value;
    }
  }

  if (!Number.isInteger(settings.commentsPerCycle) ||
      settings.commentsPerCycle < 1 || settings.commentsPerCycle > 100) {
    return showStatus("Лимит комментариев должен быть от 1 до 100", true);
  }

  if (!Number.isInteger(settings.intervalMin) || settings.intervalMin < 5 || settings.intervalMin > 86400) {
    return showStatus("Интервал должен быть от 5 до 86400 секунд", true);
  }

  if (!Number.isInteger(settings.minimumTextLength) ||
      settings.minimumTextLength < 0 || settings.minimumTextLength > 10000) {
    return showStatus("Минимальная длина должна быть от 0 до 10000", true);
  }

  if (!Number.isInteger(settings.minimumInteractions) ||
      settings.minimumInteractions < 0 || settings.minimumInteractions > 100000000) {
    return showStatus("Минимум взаимодействий должен быть от 0 до 100000000", true);
  }

  await chrome.storage.local.set(settings);
  showStatus("Настройки сохранены");
}

document.getElementById("save").addEventListener("click", saveSettings);
loadSettings().catch(error => showStatus("Ошибка загрузки: " + error.message, true));

