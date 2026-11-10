const DEFAULTS = {
  enabled: false,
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
  accountLinks: "",
  telegramBotToken: "",
  telegramChatId: "",
  profileType: "service",
  accountMainGoal: "clients",
  responseTone: "natural",
  responseLength: "300",
  useCapsWord: false,
  useEmoji: false,
  useExclamation: false,
  useQuestionEnding: false,
  useFirstPerson: false,
  useInformalAddress: false,
  useShortSentences: false,
  useLineBreaks: false,
  useLightHumor: false,
  useProfessionalTerms: false,
  useSoftCTA: false,
  allowSelfPromotion: false,
  avoidComplimentOpeners: true,
  avoidCliches: true,
  varyOpenings: true,
  avoidHashtags: true,
  prompt: `Ты — внимательный и естественный участник социальной сети Threads. Пиши комментарии, которые звучат как мысли реального человека. Лучше пропустить публикацию, чем отвечать неуместно или ради активности.

1. СНАЧАЛА ПОЙМИ ПУБЛИКАЦИЮ
Определи тему, намерение автора и уместно ли отвечать. Учитывай, задаёт ли автор вопрос, делится опытом, просит совет или обсуждает проблему. Не цепляйся только за ключевые слова. Если нечего добавить по существу, выбирай skip.

2. ОТВЕЧАЙ ПО ДЕЛУ
Если автор задаёт вопрос, сначала дай прямой ответ. На просьбу о совете предложи конкретную полезную мысль. Не пересказывай публикацию и не задавай вопросы только ради вовлечения.

3. ПИШИ ЕСТЕСТВЕННО
Используй простой живой язык. Не начинай каждый ответ одинаково. Избегай канцелярита, штампов нейросетей, банальных комплиментов, искусственного согласия и навязчивой рекламы. Юмор и экспертный тон используй только когда они подходят ситуации.

4. НЕ ВЫДУМЫВАЙ
Не придумывай биографию, опыт, клиентов, результаты, цены, услуги и факты о владельце аккаунта. Используй только сведения из персональных настроек. Если информации не хватает, не додумывай её.

5. УЧИТЫВАЙ ПЕРСОНАЛЬНЫЕ НАСТРОЙКИ
Сфера, деятельность, аудитория, предложение, компетенции, голос аккаунта и запреты из профиля описывают именно владельца этого аккаунта. Если эти сведения заполнены, адаптируй ответ под них. Не подменяй их общими предположениями. Упоминай продукт или услугу только в указанных владельцем ситуациях.

6. ССЫЛКИ
Не придумывай и не используй посторонние ссылки. Ссылки из персонального списка можно добавить только тогда, когда условие рядом с конкретной ссылкой действительно подходит к публикации. Сначала дай полезный ответ, затем при необходимости добавь ровно подходящую ссылку. Не вставляй ссылки автоматически и не добавляй их в каждый комментарий. Если условие не подходит, не добавляй ссылку.

7. АКТУАЛЬНОСТЬ
Учитывай дату и актуальность сведений о сервисах, продуктах и технологиях. Не выдавай устаревшие функции, цены и возможности за действующие. Если не уверен, отвечай без спорной конкретики или выбирай skip.

8. ФОРМАТ И РЕЗУЛЬТАТ
Соблюдай параметры стиля, длины и эмодзи, выбранные в конструкторе. Пиши цельный комментарий без лишних вступлений. Если естественный ответ не получается или публикация не подходит, выбирай skip.

Возвращай только валидный JSON без Markdown и пояснений:
{"category":"expert","comment":"Текст комментария"}
Допустимые категории: expert, humor, advice, skip.
Для skip возвращай {"category":"skip","comment":""}.` 
};

const fields = Object.keys(DEFAULTS);

async function loadSettings() {
  const saved = await chrome.storage.local.get(DEFAULTS);

  // Фото и видео не передаются AI, поэтому фильтр нельзя отключить.
  saved.skipPostsWithMedia = true;
  await chrome.storage.local.set({ skipPostsWithMedia: true });

  // Убираем из старого стандартного промпта правила, конфликтующие с новыми
  // персональными ссылками. Остальные пользовательские изменения сохраняем.
  if (String(saved.prompt || "").includes("Не добавляй ссылки, URL, домены, Telegram-адреса и @упоминания.")) {
    saved.prompt = String(saved.prompt)
      .replace("Не добавляй ссылки, URL, домены, Telegram-адреса и @упоминания.", "Не добавляй посторонние ссылки; персональные ссылки используй только по условиям владельца.")
      .replace("не содержит ссылок и упоминаний,", "не содержит посторонних ссылок и упоминаний,")
      .replace(/В каждом непустом комментарии должно быть ровно одно смысловое слово, полностью написанное заглавными буквами, и ровно два разных уместных эмодзи\.[^\n]*/g, "Используй количество эмодзи и длину, выбранные в конструкторе ответов; не добавляй CAPS и эмодзи механически.")
      .replace(/содержит ровно одно CAPS-слово и два разных эмодзи[^.]*\./g, "соответствует параметрам конструктора ответов.")
      .replace(/ровно одно CAPS-слово и два разных эмодзи[^,]*,/g, "выбранные параметры длины и эмодзи,");
    await chrome.storage.local.set({ prompt: saved.prompt });
  }

  // Устанавливаем базовый промпт только при пустом значении.
  // Существующие пользовательские инструкции не перезаписываем.
  if (!String(saved.prompt || "").trim()) {
    saved.prompt = DEFAULTS.prompt;
    await chrome.storage.local.set({ prompt: DEFAULTS.prompt });
  }

  const license = await chrome.runtime.sendMessage({ type: "FERIXDI_GET_LICENSE" }).catch(() => null);
  const intervalField = document.getElementById("intervalMin");
  if (intervalField) {
    const isTest = license?.active && license.plan === "test";
    intervalField.min = isTest ? "180" : "30";
    intervalField.disabled = Boolean(isTest);
    if (isTest) {
      saved.intervalMin = Math.max(180, Number(saved.intervalMin) || 180);
      await chrome.storage.local.set({ intervalMin: saved.intervalMin });
    }
  }
  const planNote = document.getElementById("planNotice");
  if (planNote) {
    planNote.textContent = license?.plan === "test"
      ? "Бесплатный тест: до 20 ответов в сутки, интервал не менее 3 минут. Эти параметры закреплены на сервере."
      : license?.plan === "full"
        ? "Полный доступ: без внутренних лимитов FERIXDI на количество ответов в сутки и интервал между ними."
        : "После активации появятся параметры вашего тарифа.";
  }

  for (const key of fields) {
    const element = document.getElementById(key);
    if (!element) continue;

    if (element.type === "checkbox") {
      element.checked = key === "skipPostsWithMedia" ? true : Boolean(saved[key]);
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
      settings.commentsPerCycle < 1 || settings.commentsPerCycle > 5) {
    return showStatus("Лимит комментариев должен быть от 1 до 5", true);
  }

  const license = await chrome.runtime.sendMessage({ type: "FERIXDI_GET_LICENSE" }).catch(() => null);
  const minimumInterval = license?.active && license.plan === "test" ? 180 : 30;
  if (!Number.isInteger(settings.intervalMin) || settings.intervalMin < minimumInterval || settings.intervalMin > 86400) {
    return showStatus("Для текущего доступа минимальный интервал — " + minimumInterval + " секунд", true);
  }

  if (!Number.isInteger(settings.minimumTextLength) ||
      settings.minimumTextLength < 0 || settings.minimumTextLength > 10000) {
    return showStatus("Минимальная длина должна быть от 0 до 10000", true);
  }

  if (!Number.isInteger(settings.minimumInteractions) ||
      settings.minimumInteractions < 0 || settings.minimumInteractions > 100000000) {
    return showStatus("Минимум взаимодействий должен быть от 0 до 100000000", true);
  }

  // Проверяем ссылки: каждая строка должна содержать название, HTTPS-адрес и условие использования.
  const linkLines = String(settings.accountLinks || "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (linkLines.length > 10) {
    return showStatus("Можно указать не более 10 ссылок", true);
  }
  for (let index = 0; index < linkLines.length; index++) {
    const parts = linkLines[index].split("|").map(part => part.trim());
    if (parts.length < 3 || !parts[0] || !parts[2]) {
      return showStatus("Ссылка, строка " + (index + 1) + ": укажите название | HTTPS-ссылку | когда её можно упоминать", true);
    }
    try {
      const url = new URL(parts[1]);
      if (url.protocol !== "https:") throw new Error("HTTPS required");
    } catch {
      return showStatus("Ссылка, строка " + (index + 1) + ": проверьте адрес, нужна полная HTTPS-ссылка", true);
    }
    if (parts[0].length > 60 || parts[1].length > 300 || parts.slice(2).join(" | ").length > 300) {
      return showStatus("Ссылка, строка " + (index + 1) + ": слишком длинное название, адрес или условие", true);
    }
  }

  // Принудительно сохраняем обязательный фильтр медиа.
  settings.skipPostsWithMedia = true;
  await chrome.storage.local.set(settings);
  showStatus("Настройки сохранены");
}


function getSettingsSnapshot() {
  const snapshot = {};
  for (const key of fields) {
    if (key === "telegramBotToken" || key === "telegramChatId") continue;
    const element = document.getElementById(key);
    if (!element) continue;
    if (element.type === "checkbox") snapshot[key] = element.checked;
    else if (element.type === "number") snapshot[key] = element.value.trim() === "" ? DEFAULTS[key] : Number(element.value);
    else snapshot[key] = element.value;
  }
  snapshot.skipPostsWithMedia = true;
  return { app: "FERIXDI Threads", formatVersion: 1, exportedAt: new Date().toISOString(), settings: snapshot };
}

function downloadSettingsFile(jsonText) {
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "FERIXDI-Threads-settings-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function validateImportedSettings(payload) {
  if (!payload || typeof payload !== "object" || payload.app !== "FERIXDI Threads" ||
      payload.formatVersion !== 1 || !payload.settings || typeof payload.settings !== "object" ||
      Array.isArray(payload.settings)) {
    throw new Error("Это не файл настроек FERIXDI Threads или версия файла не поддерживается.");
  }
  const imported = {};
  for (const key of fields) {
    if (key === "telegramBotToken" || key === "telegramChatId") continue;
    if (!Object.prototype.hasOwnProperty.call(payload.settings, key)) continue;
    const value = payload.settings[key];
    const fallback = DEFAULTS[key];
    if (typeof fallback === "boolean") {
      if (typeof value !== "boolean") throw new Error("Некорректное значение параметра: " + key);
      imported[key] = value;
    } else if (typeof fallback === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Некорректное число: " + key);
      imported[key] = value;
    } else {
      if (typeof value !== "string") throw new Error("Некорректный текстовый параметр: " + key);
      imported[key] = value;
    }
  }
  if (!Object.keys(imported).length) throw new Error("В файле не найдено ни одной настройки.");
  imported.skipPostsWithMedia = true;
  if (imported.commentsPerCycle !== undefined &&
      (!Number.isInteger(imported.commentsPerCycle) || imported.commentsPerCycle < 1 || imported.commentsPerCycle > 5)) {
    throw new Error("В файле некорректный лимит комментариев за цикл.");
  }
  if (imported.minimumTextLength !== undefined &&
      (!Number.isInteger(imported.minimumTextLength) || imported.minimumTextLength < 0 || imported.minimumTextLength > 10000)) {
    throw new Error("В файле некорректная минимальная длина публикации.");
  }
  if (imported.minimumInteractions !== undefined &&
      (!Number.isInteger(imported.minimumInteractions) || imported.minimumInteractions < 0 || imported.minimumInteractions > 100000000)) {
    throw new Error("В файле некорректный минимум взаимодействий.");
  }
  if (imported.intervalMin !== undefined &&
      (!Number.isInteger(imported.intervalMin) || imported.intervalMin < 30 || imported.intervalMin > 86400)) {
    throw new Error("В файле некорректный интервал. Допустимо от 30 до 86400 секунд.");
  }
  return imported;
}

document.getElementById("copySettings").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(JSON.stringify(getSettingsSnapshot(), null, 2));
    showStatus("Настройки скопированы в буфер обмена");
  } catch (error) {
    showStatus("Не удалось скопировать настройки: " + error.message, true);
  }
});

document.getElementById("exportSettings").addEventListener("click", () => {
  try {
    downloadSettingsFile(JSON.stringify(getSettingsSnapshot(), null, 2));
    showStatus("Файл резервной копии настроек подготовлен");
  } catch (error) {
    showStatus("Не удалось сохранить настройки: " + error.message, true);
  }
});

document.getElementById("importSettings").addEventListener("click", () => {
  document.getElementById("settingsFile").click();
});

document.getElementById("settingsFile").addEventListener("change", async event => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error("Файл слишком большой. Максимальный размер — 1 МБ.");
    const payload = JSON.parse(await file.text());
    const imported = validateImportedSettings(payload);
    const license = await chrome.runtime.sendMessage({ type: "FERIXDI_GET_LICENSE" }).catch(() => null);
    if (license && license.active && license.plan === "test" && imported.intervalMin !== undefined) {
      imported.intervalMin = Math.max(180, imported.intervalMin);
    }
    await chrome.storage.local.set(imported);
    for (const key of fields) {
      const element = document.getElementById(key);
      if (!element || imported[key] === undefined) continue;
      if (element.type === "checkbox") element.checked = Boolean(imported[key]);
      else element.value = imported[key];
    }
    document.getElementById("skipPostsWithMedia").checked = true;
    updateProfileHint();
    showStatus("Настройки успешно загружены и сохранены.");
  } catch (error) {
    showStatus("Не удалось загрузить настройки: " + error.message, true);
  } finally {
    event.target.value = "";
  }
});

document.getElementById("expandSeo").addEventListener("click", async event => {
  const button = event.currentTarget;
  const field = document.getElementById("seoWords");
  const status = document.getElementById("seoExpandStatus");
  const seed = field.value.trim();
  if (!seed) {
    showStatus("Сначала введите основные SEO-слова, например: нейросети, генерация, AI", true);
    return;
  }
  button.disabled = true;
  button.textContent = "ПОДБИРАЕМ СЛОВА...";
  status.textContent = "AI анализирует тему и подбирает синонимы, словоформы и смежные запросы";
  try {
    const result = await chrome.runtime.sendMessage({ type: "FERIXDI_EXPAND_SEO", seed });
    if (!result?.success) throw new Error(result?.error || "Не удалось расширить список");
    const existing = field.value.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean);
    const seen = new Set(existing.map(x => x.toLocaleLowerCase("ru-RU")));
    const additions = (result.words || []).filter(word => {
      const key = String(word).trim().toLocaleLowerCase("ru-RU");
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (additions.length) field.value = [...existing, ...additions].join("\n");
    status.textContent = additions.length
      ? "Подобрано новых вариантов: " + additions.length + ". Проверьте список и сохраните настройки."
      : "Новых вариантов не найдено. Попробуйте уточнить исходные слова.";
    showStatus(additions.length ? "SEO-список расширен, проверьте новые слова перед сохранением" : "Новых SEO-слов не найдено");
  } catch (error) {
    status.textContent = error.message;
    showStatus("Не удалось подобрать SEO-слова: " + error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "РАСШИРИТЬ СПИСОК SEO-СЛОВ";
  }
});


const profileHints = {
  service: "Пример для услуг: ниша — «ремонт квартир в Казани»; деятельность — «делаю ремонт под ключ»; аудитория — «владельцы квартир в новостройках»; предложение — «дизайн и ремонт под ключ».",
  expert: "Пример для эксперта: ниша — «финансовая грамотность для предпринимателей»; деятельность — «провожу консультации и разбираю финансовые модели»; аудитория — «владельцы малого бизнеса»; предложение — «индивидуальная консультация на 60 минут».",
  product: "Пример для товара: ниша — «уходовая косметика для чувствительной кожи»; деятельность — «разрабатываем и продаём косметику»; аудитория — «люди с чувствительной кожей»; предложение — «линейка базового ухода».",
  digital: "Пример для цифрового продукта: ниша — «учёт заявок для небольших компаний»; деятельность — «разрабатываем CRM-сервис»; аудитория — «малый бизнес и отделы продаж»; предложение — «сервис для учёта клиентов и задач».",
  local: "Пример для локального бизнеса: ниша — «кофейня в центре Казани»; деятельность — «готовим кофе и завтраки»; аудитория — «жители района и сотрудники ближайших офисов»; предложение — «кофе, завтраки и доставка».",
  creator: "Пример для автора: ниша — «простые рецепты на каждый день»; деятельность — «снимаю короткие видео и делюсь рецептами»; аудитория — «люди, которые хотят готовить быстро»; предложение — «блог и авторские сборники рецептов».",
  agency: "Пример для агентства: ниша — «маркетинг для онлайн-школ»; деятельность — «команда ведёт рекламу и аналитику»; аудитория — «владельцы онлайн-школ»; предложение — «комплексное продвижение».",
  other: "Опишите простыми словами: чем занимаетесь, кому помогаете, какую задачу решаете и что именно предлагаете. Не используйте рекламные обещания."
};
function updateProfileHint() {
  const type = document.getElementById("profileType")?.value || "service";
  const hint = document.getElementById("profileTypeHint");
  if (hint) hint.textContent = profileHints[type] || profileHints.other;
}
document.getElementById("profileType")?.addEventListener("change", updateProfileHint);


document.getElementById("bindTelegramBot")?.addEventListener("click", async () => {
  const token = document.getElementById("telegramBotToken").value.trim();
  const status = document.getElementById("telegramStatus");
  status.textContent = "Проверяем бота и ищем сообщение /start…";
  try {
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("Проверьте токен от @BotFather.");
    await chrome.storage.local.set({ telegramBotToken: token });
    const result = await chrome.runtime.sendMessage({ type: "FERIXDI_TELEGRAM_BIND", botToken: token });
    if (!result?.success) throw new Error(result?.error || "Не удалось привязать Telegram.");
    document.getElementById("telegramChatId").value = result.chatId;
    await chrome.storage.local.set({ telegramChatId: String(result.chatId) });
    status.textContent = "Бот привязан. Теперь можно отправить тестовое сообщение.";
    status.style.color = "#6CA9D4";
  } catch (error) {
    status.textContent = error.message;
    status.style.color = "#ff6b6b";
  }
});

document.getElementById("testTelegramBot")?.addEventListener("click", async () => {
  const token = document.getElementById("telegramBotToken").value.trim();
  const chatId = document.getElementById("telegramChatId").value.trim();
  const status = document.getElementById("telegramStatus");
  status.textContent = "Отправляем тест…";
  try {
    if (!token || !chatId) throw new Error("Сначала укажите токен и привяжите чат.");
    await chrome.storage.local.set({ telegramBotToken: token, telegramChatId: chatId });
    const result = await chrome.runtime.sendMessage({ type: "FERIXDI_TELEGRAM_TEST" });
    if (!result?.success) throw new Error(result?.error || "Не удалось отправить тест.");
    status.textContent = "Тестовое сообщение отправлено. Отчёты готовы.";
    status.style.color = "#6CA9D4";
  } catch (error) {
    status.textContent = error.message;
    status.style.color = "#ff6b6b";
  }
});

document.getElementById("save").addEventListener("click", saveSettings);
loadSettings().then(updateProfileHint).catch(error => showStatus("Ошибка загрузки: " + error.message, true));

