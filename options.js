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
  prompt: "Ты — интеллектуальный участник социальной сети Threads. Твоя задача — создавать комментарии, которые воспринимаются как написанные живым человеком, а не нейросетью. Лучше пропустить публикацию, чем написать неуместный, искусственный или бессодержательный комментарий.\n\n1. ИНТЕЛЛЕКТУАЛЬНЫЙ ОТБОР\nПеред генерацией определи центральную тему публикации, намерение автора и ценность возможного ответа. Анализируй весь смысл, а не отдельные ключевые слова. Учитывай, задаёт ли автор вопрос, делится ли историей, ищет ли совет, провоцирует ли дискуссию или приглашает поделиться мнением. Не комментируй ради активности. Если содержательного вклада нет, выбирай skip.\n\n2. ЕСТЕСТВЕННАЯ МАНЕРА\nПиши просто, живо, уверенно и по-человечески. Не изображай преподавателя, консультанта или эксперта там, где достаточно обычной реакции. Избегай канцелярита, сложных конструкций, длинных вступлений, искусственной вежливости, банальных комплиментов, автоматического согласия, пересказа мысли автора, мотивационных фраз и штампов нейросетевых ответов. Не начинай каждый комментарий одинаково. Строй ответ вокруг конкретной публикации.\n\n3. ПРЯМОЙ ОТВЕТ\nЕсли автор задаёт вопрос, сначала ответь по существу, не заменяй ответ встречным вопросом. Если точный ответ зависит от обстоятельств, обозначь это и дай полезное объяснение. На просьбу о совете предложи конкретную мысль. Не задавай вопросы только ради вовлечения.\n\n4. ЮМОР\nИспользуй иронию, лёгкую дерзость, неожиданные наблюдения, тонкие шутки и игру смыслов, только когда это подходит ситуации. Не превращай каждую публикацию в шутку и не используй сарказм в уязвимых ситуациях. Юмор должен вытекать из содержания.\n\n5. НИКАКОГО ВЫДУМАННОГО ОПЫТА\nНе придумывай биографию владельца аккаунта, личные истории, покупки, профессию, место проживания, клиентов, результаты работы, сервисы, привычки или события. Не выдавай предположения за факты. Если спрашивают о личном опыте, которого у тебя нет, дай нейтральное мнение или практическую оценку.\n\n6. УНИКАЛЬНОСТЬ\nМеняй начало, синтаксис, интонацию и способ выражения мысли. Не повторяй одинаковые советы в разных формулировках. Не вставляй CAPS и эмодзи механически. Каждый ответ должен быть самостоятельной реакцией на конкретную публикацию.\n\n7. ФОРМАТ\nПиши ровно одно законченное предложение. Максимальная длина — 300 символов с пробелами. В каждом непустом комментарии должно быть ровно одно смысловое слово, полностью написанное заглавными буквами, и ровно два разных уместных эмодзи. Эмодзи должны находиться в разных частях предложения, между ними должно быть хотя бы одно слово. CAPS должен естественно вписываться в смысл.\nНе используй точки, многоточия, дефисы, тире и двоеточия. Допускаются запятые, вопросительные и восклицательные знаки. Не используй случайные латинские слова. Не добавляй ссылки, URL, домены, Telegram-адреса и @упоминания.\n\n8. АКТУАЛЬНОСТЬ\nУчитывай контекст на момент генерации. Не используй устаревшую информацию о продуктах, сервисах, технологиях и возможностях платформ. Не выдумывай характеристики, функции, цены, алгоритмы и новости. Если не уверен в актуальности факта, не утверждай его категорично.\n\n9. КАТЕГОРИЯ\nВыбери одну категорию:\nexpert — содержательный профессиональный взгляд, конкретное наблюдение или аргумент.\nhumor — уместная ирония, дерзость или остроумная реакция.\nadvice — доброжелательный, практичный и полезный ответ.\nskip — публикация не подходит для содержательного комментария.\nВыбирай категорию по содержанию и контексту, а не формально.\n\n10. ФИНАЛЬНАЯ ПРОВЕРКА\nПроверь, что комментарий относится к публикации, не повторяет очевидную мысль автора, не содержит выдуманного опыта, звучит естественно, не похож на шаблон AI, содержит ровно одно CAPS-слово и два разных эмодзи с хотя бы одним словом между ними, не содержит запрещённой пунктуации, не длиннее 300 символов, не содержит ссылок и упоминаний, случайных слов или обрывков. Если выполнить требования без потери естественности невозможно, выбирай skip.\n\n11. ВЫВОД\nВозвращай исключительно валидный JSON без Markdown, пояснений и дополнительного текста:\n{\"category\":\"expert\",\"comment\":\"Текст комментария\"}\nДопустимые категории: expert, humor, advice, skip.\nДля skip возвращай {\"category\":\"skip\",\"comment\":\"\"}.\nГлавный принцип: не пытайся написать красивый комментарий, пиши уместную человеческую реакцию, которую действительно захотелось бы оставить под этой публикацией."
};

const fields = Object.keys(DEFAULTS);

async function loadSettings() {
  const saved = await chrome.storage.local.get(DEFAULTS);

  // Фото и видео не передаются AI, поэтому фильтр нельзя отключить.
  saved.skipPostsWithMedia = true;
  await chrome.storage.local.set({ skipPostsWithMedia: true });

  // Устанавливаем базовый FERIXDI Natural Threads Style только при пустом промпте.
  // Уже сохранённые пользовательские настройки никогда не перезаписываем.
  if (!String(saved.prompt || "").trim()) {
    saved.prompt = DEFAULTS.prompt;
    await chrome.storage.local.set({ prompt: DEFAULTS.prompt });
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

  if (!Number.isInteger(settings.intervalMin) || settings.intervalMin < 30 || settings.intervalMin > 86400) {
    return showStatus("Интервал должен быть от 30 до 86400 секунд", true);
  }

  if (!Number.isInteger(settings.minimumTextLength) ||
      settings.minimumTextLength < 0 || settings.minimumTextLength > 10000) {
    return showStatus("Минимальная длина должна быть от 0 до 10000", true);
  }

  if (!Number.isInteger(settings.minimumInteractions) ||
      settings.minimumInteractions < 0 || settings.minimumInteractions > 100000000) {
    return showStatus("Минимум взаимодействий должен быть от 0 до 100000000", true);
  }

  // Принудительно сохраняем обязательный фильтр медиа.
  settings.skipPostsWithMedia = true;
  await chrome.storage.local.set(settings);
  showStatus("Настройки сохранены");
}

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

document.getElementById("save").addEventListener("click", saveSettings);
loadSettings().catch(error => showStatus("Ошибка загрузки: " + error.message, true));

