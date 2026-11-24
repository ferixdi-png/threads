if (!globalThis.__FERIXDI_CONTENT_READY__) {
  globalThis.__FERIXDI_CONTENT_READY__ = true;

  function automationLog(message, level = "info") {
    try {
      chrome.runtime.sendMessage({ type: "FERIXDI_AUTOMATION_LOG", message, level }).catch(() => {});
    } catch {}
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const minutes = Math.floor(total / 60);
    const remainder = total % 60;
    if (minutes && remainder) return minutes + " мин " + remainder + " сек";
    if (minutes) return minutes + " мин";
    return remainder + " сек";
  }

  function normalizeList(value) {
    return String(value || "")
      .split(/[\n,;]+/)
      .map(x => x.trim().toLocaleLowerCase())
      .filter(Boolean);
  }

  function getForYouTabState() {
    const normalize = value => String(value || "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
    const nodes = [...document.querySelectorAll('[role="tab"], a, button, [role="button"], [aria-label], [title]')];
    const matches = nodes.map(node => {
      const labels = [
        node.innerText,
        node.getAttribute("aria-label"),
        node.getAttribute("title")
      ].filter(Boolean).map(normalize);
      if (!labels.some(label => /^(для вас|for you)$/.test(label))) return null;
      let selected = false;
      let current = node;
      for (let depth = 0; current && depth < 3; depth++, current = current.parentElement) {
        const className = typeof current.className === "string" ? current.className : "";
        if (
          current.getAttribute("aria-selected") === "true" ||
          current.getAttribute("aria-current") === "page" ||
          current.getAttribute("aria-pressed") === "true" ||
          current.getAttribute("data-state") === "active" ||
          current.getAttribute("data-active") === "true" ||
          /(^|\s)(active|selected|current)(\s|$)/i.test(className)
        ) {
          selected = true;
          break;
        }
      }
      return { selected, role: node.getAttribute("role") || node.tagName.toLowerCase() };
    }).filter(Boolean);
    return {
      found: matches.length > 0,
      selected: matches.some(item => item.selected),
      count: matches.length
    };
  }

  function matchesSeoTerm(text, term) {
    const source = String(text || "").normalize("NFKC").toLocaleLowerCase();
    const keyword = String(term || "").normalize("NFKC").toLocaleLowerCase().trim();
    if (!keyword) return false;

    // Короткие аббревиатуры вроде AI и ИИ ищем как отдельные слова,
    // иначе "ai" ошибочно совпадает с daily, said, paid и другими словами.
    if ([...keyword].length <= 3) {
      const escaped = keyword.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
      return new RegExp("(^|[^\\p{L}\\p{N}_])" + escaped + "($|[^\\p{L}\\p{N}_])", "iu").test(source);
    }

    if (source.includes(keyword)) return true;

    // Учитываем обычные русские словоформы: «генерация/генерации»,
    // «нейросети/нейросетей», чтобы ключ не зависел от падежа.
    if (/^[а-яё]+$/i.test(keyword)) {
      const endings = ["иями", "ями", "ами", "ией", "иях", "ого", "ему", "ому", "ыми", "ими",
        "ая", "яя", "ое", "ее", "ые", "ие", "ый", "ий", "ой", "ам", "ям", "ах", "ях",
        "ов", "ев", "ей", "ию", "ью", "ия", "ии", "ья", "а", "я", "ы", "и", "е", "у", "ю", "ь"];
      const ending = endings.find(item => keyword.endsWith(item) && keyword.length - item.length >= 4);
      const stem = ending ? keyword.slice(0, -ending.length) : keyword;
      return stem.length >= 4 && source.includes(stem);
    }
    return false;
  }

  function parseCount(value) {
    if (value == null) return null;

    const text = String(value)
      .toLowerCase()
      .replace(/\u00a0/g, " ")
      .replace(/\u202f/g, " ")
      .trim();

    const match = text.match(/(\d+(?:[.,]\d+)?)\s*(тыс\.?|тысяч|млн\.?|миллион(?:а|ов)?|млрд\.?|k|m|b)?/i);
    if (!match) return null;

    const number = Number(match[1].replace(",", "."));
    if (!Number.isFinite(number)) return null;

    const suffix = (match[2] || "").replace(/\./g, "").toLowerCase();

    let multiplier = 1;
    if (["тыс", "тысяч", "k"].includes(suffix)) multiplier = 1000;
    if (["млн", "миллион", "миллиона", "миллионов", "m"].includes(suffix)) multiplier = 1000000;
    if (["млрд", "b"].includes(suffix)) multiplier = 1000000000;

    return Math.round(number * multiplier);
  }

  function extractCardMetrics(card) {
    const result = { likes: null, comments: null };

    for (const svg of card.querySelectorAll("svg")) {
      const title = (
        svg.getAttribute("title") ||
        svg.querySelector("title")?.textContent ||
        ""
      ).trim().toLocaleLowerCase();

      let key = null;
      let node = null;

      if (title.includes("нравится") || title.includes("like")) {
        key = "likes";
        node = svg.parentElement;
      } else if (
        title === "ответ" ||
        title.includes("ответить") ||
        title === "reply" ||
        title.includes("repl")
      ) {
        key = "comments";
        node = svg.parentElement?.parentElement;
      }

      if (!key || !node) continue;

      const raw = (
        node.innerText ||
        node.getAttribute("aria-label") ||
        ""
      ).trim();

      // Пустой/неотрисованный счётчик — неизвестное значение, а не ноль.
      // Threads часто не показывает число рядом с SVG или меняет разметку кнопки.
      const parsed = parseCount(raw);
      if (parsed !== null) result[key] = parsed;
    }

    return result;
  }

  async function scanThreadsFeed() {
    const forYou = getForYouTabState();
    if (!forYou.selected) {
      if (forYou.found) {
        throw new Error("Для начала работы выберите вкладку Threads «Для вас». Сейчас активна другая вкладка.");
      }
      const pageText = String(document.body?.innerText || "").toLocaleLowerCase();
      const loginPage = /\/login|\/accounts\/login/i.test(location.pathname) ||
        /log in to threads|войдите в threads|войти в threads|войти в аккаунт/i.test(pageText);
      if (loginPage) {
        throw new Error("Сначала авторизуйтесь в своём аккаунте Threads в этой вкладке, затем откройте «Для вас» и запустите расширение.");
      }
      throw new Error("Не удалось проверить выбранную вкладку Threads. Убедитесь, что вы авторизованы, откройте «Для вас» и повторите запуск.");
    }
    automationLog("Лента «Для вас» открыта. Проверяем публикации.");

    const settings = await chrome.storage.local.get({
      stopWords: "",
      seoWords: "",
      minimumTextLength: 35,
      minimumInteractions: 5,
      
      skipRepliesInsideThreads: true
    });

    const stopWords = normalizeList(settings.stopWords);
    const seoWords = normalizeList(settings.seoWords);

    automationLog("Фильтры включены: " +
      (seoWords.length ? "ищем по словам: " + seoWords.join(", ") : "поиск по SEO-словам выключен") +
      "; стоп-слов: " + stopWords.length +
      "; минимум текста: " + Number(settings.minimumTextLength ?? 35) + " симв." +
      "; минимум реакций: " + Number(settings.minimumInteractions ?? 5) +
      "; ответы в ветках: " + (settings.skipRepliesInsideThreads ? "пропускаем" : "проверяем") +
      "; фото и видео: пропускаем (медиа не передаётся AI)");

    // После обновления страницы Threads восстанавливает ленту асинхронно.
    // Не считаем пустой DOM готовой лентой: ждём появления карточек до 30 секунд.
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    let cards = [];
    for (let attempt = 0; attempt < 60; attempt++) {
      const pressableCards = [...document.querySelectorAll('[data-pressable-container="true"]')];
      // В некоторых вариантах интерфейса Threads контейнер публикации меняется,
      // но ссылка на сам пост остаётся. Используем её как основной ориентир.
      const postAnchors = [...document.querySelectorAll('a[href]')].filter(anchor => {
        try {
          const parsed = new URL(anchor.getAttribute("href") || "", location.origin);
          return /\/post\/[^/]+/.test(parsed.pathname) &&
            /(^|\.)threads\.(com|net)$/i.test(parsed.hostname);
        } catch {
          return false;
        }
      });
      const linkedCards = [...new Set(postAnchors
        .map(anchor => anchor.closest('[data-pressable-container="true"]') || anchor.closest("article"))
        .filter(Boolean))];
      cards = linkedCards.length ? linkedCards : pressableCards;
      if (cards.length) break;
      if (attempt === 0 || (attempt + 1) % 10 === 0) {
        automationLog("Ждём, пока Threads загрузит публикации…");
      }
      await wait(500);
    }
    if (!cards.length) {
      const bodyText = String(document.body?.innerText || "").replace(/\\s+/g, " ").trim();
      const diagnostic = {
        readyState: document.readyState,
        url: location.href,
        title: document.title,
        bodyPreview: bodyText.slice(0, 220),
        feedContainers: document.querySelectorAll('main,[role="main"],[role="feed"]').length
      };
      throw new Error("После обновления Threads лента не появилась за 30 секунд. " + JSON.stringify(diagnostic));
    }
    // Собираем не только уже видимые карточки: постепенно прокручиваем ленту,
    // чтобы Threads подгрузил следующие публикации. Храним ссылки на DOM-карточки
    // и дедуплицируем их по URL публикации.
    const cardUrl = card => {
      for (const anchor of card.querySelectorAll('a[href]')) {
        try {
          const parsed = new URL(anchor.getAttribute("href") || "", location.origin);
          if (/\/post\/[^/]+/.test(parsed.pathname) &&
              /(^|\.)threads\.(com|net)$/i.test(parsed.hostname)) return parsed.href.split("?")[0];
        } catch {}
      }
      return "";
    };
    const collected = new Map();
    const collectVisibleCards = () => {
      const anchors = [...document.querySelectorAll('a[href]')].filter(anchor => {
        try {
          const parsed = new URL(anchor.getAttribute("href") || "", location.origin);
          return /\/post\/[^/]+/.test(parsed.pathname) &&
            /(^|\.)threads\.(com|net)$/i.test(parsed.hostname);
        } catch { return false; }
      });
      const linked = [...new Set(anchors
        .map(anchor => anchor.closest('[data-pressable-container="true"]') || anchor.closest("article"))
        .filter(Boolean))];
      const current = linked.length ? linked : [...document.querySelectorAll('[data-pressable-container="true"]')];
      for (const card of current) {
        const url = cardUrl(card);
        if (url && !collected.has(url)) collected.set(url, card);
      }
      return current.length;
    };

    collectVisibleCards();
    const firstCard = cards[0];
    let scrollContainer = null;
    for (let node = firstCard; node && node !== document.body; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight + 180) {
        const overflowY = getComputedStyle(node).overflowY;
        if (overflowY === "auto" || overflowY === "scroll") {
          scrollContainer = node;
          break;
        }
      }
    }
    const documentScroller = document.scrollingElement || document.documentElement;
    const scrollTarget = scrollContainer || documentScroller;
    const originalScrollTop = scrollTarget.scrollTop;
    const maxScrolls = 8;
    let previousCount = collected.size;
    let stagnant = 0;
    for (let pass = 0; pass < maxScrolls; pass++) {
      const step = Math.max(450, Math.floor((scrollTarget.clientHeight || window.innerHeight || 800) * 0.72));
      scrollTarget.scrollTop = Math.min(scrollTarget.scrollTop + step, scrollTarget.scrollHeight);
      if (!scrollContainer) window.scrollTo(0, scrollTarget.scrollTop);
      await wait(750);
      collectVisibleCards();
      if (collected.size === previousCount) stagnant++;
      else stagnant = 0;
      previousCount = collected.size;
      if (stagnant >= 2 || collected.size >= 300) break;
    }
    // Возвращаем пользователя к исходному месту в ленте.
    scrollTarget.scrollTop = originalScrollTop;
    if (!scrollContainer) window.scrollTo(0, originalScrollTop);

    if (collected.size) cards = [...collected.values()];
    cards = cards.slice(0, 300);
    automationLog("Лента загружена. Собрано публикаций: " + cards.length + " (до 300 за проход).");

    const results = [];
    const seen = new Set();
    let skipped = 0;
    let failed = 0;
    const skipReasons = {
      replies: 0,
      media: 0,
      textTooShort: 0,
      stopWord: 0,
      seoMismatch: 0,
      missingPostUrl: 0,
      interactionsUnknownOrLow: 0,
      interactionsUnknown: 0
    };

    for (const card of cards) {
      try {
        if (settings.skipRepliesInsideThreads) {
          const isReply = !!card.parentElement?.parentElement
            ?.hasAttribute("data-threadline-target");

          if (isReply) {
            skipped++;
            skipReasons.replies++;
            continue;
          }
        }

        const skipPostsWithMedia = true; // Фото и видео не передаются модели, поэтому фильтр всегда включён.
        if (skipPostsWithMedia) {
          const images = [...card.querySelectorAll("img")];

          const hasImage = images.some(img => {
            const alt = (img.getAttribute("alt") || "").toLowerCase();
            const avatar = /profile picture|profile photo|profile image|avatar|фото\s+профиля/i.test(alt);

            return !avatar && img.naturalWidth > 0 && img.naturalHeight > 0;
          });

          if (hasImage || card.querySelector("video")) {
            skipped++;
            skipReasons.media++;
            continue;
          }
        }

        const text = (card.innerText || "").trim();

        if (text.length < Number(settings.minimumTextLength || 0)) {
          skipped++;
          skipReasons.textTooShort++;
          continue;
        }

        const folded = text.normalize("NFKC").toLocaleLowerCase();

        if (stopWords.some(term => folded.includes(term.normalize("NFKC").toLocaleLowerCase()))) {
          skipped++;
          skipReasons.stopWord++;
          continue;
        }

        const matchedSeoTerm = seoWords.find(term => matchesSeoTerm(folded, term)) || "";
        if (seoWords.length && !matchedSeoTerm) {
          skipped++;
          skipReasons.seoMismatch++;
          continue;
        }

        const links = [...card.querySelectorAll("a[href]")];

        let author = "";
        let authorUrl = "";
        let url = "";

        for (const link of links) {
          const href = link.getAttribute("href") || "";
          const linkText = (link.innerText || "").trim();

          if (!author && linkText && linkText.length < 60 &&
              (/\/@[^/]+/.test(href) || href.startsWith("/@"))) {
            author = linkText;
            authorUrl = new URL(href, location.origin).href;
          }

          if (!url) {
            try {
              const parsed = new URL(href, location.origin);
              if (/\/post\/[^/]+/.test(parsed.pathname) &&
                  /(^|\.)threads\.(com|net)$/i.test(parsed.hostname)) {
                url = parsed.href;
              }
            } catch {}
          }
        }

        if (!url) {
          skipped++;
          skipReasons.missingPostUrl++;
          continue;
        }

        const key = url.split("?")[0];
        if (seen.has(key)) continue;
        seen.add(key);

        const timeElement = card.querySelector("time");
        const postTime = (timeElement?.innerText || timeElement?.textContent || "").trim();
        const metrics = extractCardMetrics(card);

        // Если хотя бы один счётчик уже достигает порога, публикация точно подходит.
        // Не отбрасываем её только потому, что второй счётчик Threads не отрисовал.
        const interactionsKnown = metrics.likes !== null && metrics.comments !== null;
        const knownInteractions = interactionsKnown ? metrics.likes + metrics.comments : null;
        if (!interactionsKnown) skipReasons.interactionsUnknown++;

        // Не отбрасываем пост, если Threads не отрисовал один из счётчиков.
        // Порог применяется только при наличии обоих достоверных значений.
        if (Number(settings.minimumInteractions) > 0 &&
            interactionsKnown &&
            knownInteractions < Number(settings.minimumInteractions)) {
          skipped++;
          skipReasons.interactionsUnknownOrLow++;
          continue;
        }

        results.push({
          key,
          author: author || "Автор не определён",
          authorUrl,
          time: postTime,
          text: text.slice(0, 3000),
          url,
          matchedSeoTerm,
          likes: metrics.likes,
          comments: metrics.comments,
          interactionsKnown
        });
      } catch (error) {
        failed++;
        console.warn("FERIXDI: ошибка чтения публикации", error);

        if (failed >= Math.max(3, Math.min(6, Math.ceil(cards.length / 2)))) {
          throw new Error("Слишком много ошибок чтения карточек. Обновите ленту и повторите сканирование.");
        }
      }
    }

    const skipLabels = [
      ["replies", "ответы внутри веток"],
      ["media", "фото и видео"],
      ["textTooShort", "слишком короткий текст"],
      ["stopWord", "стоп-слова"],
      ["seoMismatch", "нет SEO-совпадений"],
      ["missingPostUrl", "не удалось определить публикацию"],
      ["interactionsUnknownOrLow", "мало реакций"],
      ["interactionsUnknown", "счётчики не отображаются — оставили на проверку"]
    ];
    const reasonsText = skipLabels
      .filter(([key]) => skipReasons[key] > 0)
      .map(([key, label]) => label + ": " + skipReasons[key])
      .join("; ");
    automationLog(reasonsText ? "Почему пропустили: " + reasonsText : "Все публикации прошли фильтры.");
    if (seoWords.length) {
      const matched = results.map(post => post.matchedSeoTerm).filter(Boolean);
      automationLog("Нашли совпадения по SEO-словам: " +
        (matched.length ? matched.join(", ") : "пока нет"));
    }
    return {
      success: true,
      totalCards: cards.length,
      found: results.length,
      skipped,
      failed,
      skipReasons,
      posts: results
    };
  }


  async function publishReply(post, replyText) {
    const postUrl = String(post?.url || "").trim();
    replyText = String(replyText || "").trim();
    if (!postUrl || !postUrl.includes("/post/") || !replyText) {
      throw new Error("Не удалось определить публикацию или текст ответа.");
    }

    const postId = postUrl.split("/post/")[1]?.split(/[?#/]/)[0];
    const lines = String(post.text || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const author = String(post.author || "").trim().replace(/^@/, "");
    const postLines = lines[0]?.replace(/^@/, "") === author
      ? (lines.length > 2 ? lines.slice(2) : lines.slice(1))
      : lines;
    const targetText = postLines.join(" ").replace(/\s+/g, " ").trim();
    const snippet = targetText.slice(0, 55);
    if (!postId || snippet.length < 15) {
      throw new Error("Не удалось однозначно определить исходную публикацию. Отправка отменена.");
    }

    const originalUrl = location.href;
    const alreadyOnTarget = location.href.includes("/post/" + postId);
    let navigatedToPost = false;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const isVisible = element => {
      if (!element) return false;
      const style = getComputedStyle(element);
      return style.visibility !== "hidden" && style.display !== "none" &&
        element.getClientRects().length > 0;
    };
    const normalize = value => String(value || "")
      .replace(/[\u00a0\u200b-\u200d\ufeff]/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

    try {
      // Повторяем проверенный локальный сценарий: открываем точную публикацию,
      // а не пытаемся угадать иконку ответа среди SVG-кнопок ленты.
      if (!alreadyOnTarget) {
        const targetCard = [...document.querySelectorAll('[data-pressable-container="true"]')]
          .find(card => [...card.querySelectorAll('a[href*="/post/"]')]
            .some(a => (a.getAttribute("href") || "").includes(postId)));
        if (!targetCard) {
          throw new Error("Целевая публикация отсутствует в текущей ленте. Отправка отменена.");
        }

        const targetLinks = [...targetCard.querySelectorAll('a[href*="/post/"]')]
          .filter(a => (a.getAttribute("href") || "").includes(postId));
        if (targetLinks.length !== 1) {
          throw new Error("Ссылка на выбранную публикацию не определена однозначно.");
        }

        if (normalize(targetCard.innerText).includes(normalize(replyText))) {
          throw new Error("Такой ответ уже виден в публикации. Повторная отправка отменена.");
        }

        targetLinks[0].click();
        for (let i = 0; i < 40; i++) {
          await wait(250);
          if (location.href.includes("/post/" + postId)) {
            navigatedToPost = true;
            break;
          }
        }
        if (!location.href.includes("/post/" + postId)) {
          throw new Error("Threads не открыл точную публикацию по выбранной ссылке.");
        }
      }

      // После перехода в карточку Threads ещё дорисовывает содержимое публикации.
      // Даём странице время на гидратацию, как в локальном приложении.
      await wait(1800);
      const currentPostId = (() => {
        const match = String(location.pathname || "").match(/\/post\/([^/?#]+)/);
        return match ? match[1] : "";
      })();
      if (currentPostId !== postId) {
        throw new Error("Открыта не та публикация: ожидался ID " + postId + ", фактически " + (currentPostId || "не определён") + ". Отправка отменена.");
      }

      const pageText = normalize(document.body?.innerText || "");
      const snippetFound = pageText.includes(normalize(snippet));
      if (!snippetFound) {
        // В Threads текст карточки и страницы может отличаться из-за сокращения,
        // форматирования и асинхронной подгрузки. Точный post ID в URL — главный
        // идентификатор; не блокируем правильную публикацию из-за несовпадения текста.
        // Текст в карточке может отображаться сокращённо — точный адрес публикации уже проверен.
      }
      if (author && author !== "Автор не определён") {
        const authorLinkFound = [...document.querySelectorAll('a[href*="/@"]')]
          .some(link => {
            const href = String(link.getAttribute("href") || "").toLocaleLowerCase();
            const text = normalize(link.innerText).replace(/^@/, "").toLocaleLowerCase();
            const expected = author.replace(/^@/, "").toLocaleLowerCase();
            return href.includes("/@" + expected) || text === expected;
          });
        if (!authorLinkFound && pageText.toLocaleLowerCase().includes(author.toLocaleLowerCase())) {
          // Автор найден на странице.
        } else if (!authorLinkFound) {
          // Продолжаем проверку по точному адресу публикации.
        }
      }
      if (pageText.includes(normalize(replyText))) {
        throw new Error("Такой ответ уже присутствует на странице. Повторная отправка отменена.");
      }

      // Используем совместимый селектор редактора Threads: role=textbox
      // или aria-placeholder, как в текущей и локальной версиях интерфейса.
      const editorSelector = '[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-placeholder^="Ответьте"]';
      let editors = [];
      for (let i = 0; i < 40; i++) {
        editors = [...document.querySelectorAll(editorSelector)].filter(isVisible);
        if (editors.length) break;
        await wait(250);
      }
      if (editors.length !== 1) {
        throw new Error("Поле ответа Threads не найдено однозначно на открытой публикации. Найдено: " + editors.length);
      }

      const field = editors[0];
      const readEditorText = () => normalize(
        field.innerText || field.textContent || field.getAttribute("data-lexical-editor") || ""
      );
      const expectedReply = normalize(replyText);
      const existingText = readEditorText();
      if (existingText && existingText !== expectedReply) {
        throw new Error("В поле ответа уже находится другой текст. Он не был изменён.");
      }
      if (!existingText) {
        field.click();
        field.focus();
        // Не используем execCommand: в текущем редакторе Threads он приводит
        // к двойному добавлению текста. Заменяем содержимое редактора одним узлом,
        // затем отправляем ровно одно событие input для синхронизации состояния UI.
        const range = document.createRange();
        range.selectNodeContents(field);
        range.deleteContents();
        const textNode = document.createTextNode(replyText);
        range.insertNode(textNode);
        const inserted = true;
        field.dispatchEvent(new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: replyText
        }));
        await wait(250);
        let actualText = readEditorText();
        if (actualText !== expectedReply) {
          const inner = normalize(field.innerText);
          const text = normalize(field.textContent);
          actualText = inner || text;
        }
        if (actualText !== expectedReply) {
          const innerDiagnostic = normalize(field.innerText);
          const textDiagnostic = normalize(field.textContent);
          throw new Error(
            "Не удалось проверить точный текст ответа перед отправкой (domInsert=" +
            String(inserted) +
            ", expectedLength=" + expectedReply.length +
            ", innerTextLength=" + innerDiagnostic.length +
            ", textContentLength=" + textDiagnostic.length +
            ", expected=" + JSON.stringify(expectedReply.slice(0, 350)) +
            ", innerText=" + JSON.stringify(innerDiagnostic.slice(0, 350)) +
            ", textContent=" + JSON.stringify(textDiagnostic.slice(0, 350)) + ")."
          );
        }
      }
      if (readEditorText() !== expectedReply) {
        throw new Error("Текст в поле ответа изменился после проверки. Отправка отменена.");
      }

      // Отправляем ответ клавишей Enter, как в локальном сценарии.
      // Не ищем кнопку публикации: её DOM-положение меняется между версиями Threads.
      field.focus();
      const sendStartedAt = Date.now();
      field.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      }));
      field.dispatchEvent(new KeyboardEvent("keyup", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      }));
      automationLog("Ответ отправлен. Проверяем, что он появился (до 15 секунд).");

      // Ищем подтверждение, но даже если Threads подтвердил ответ раньше,
      // не возвращаемся к ленте до истечения полных 15 секунд после Enter.
      let confirmed = false;
      for (let i = 0; i < 30; i++) {
        await wait(500);
        const bodyText = normalize(document.body?.innerText || "");
        const editorStillHasDraft = [...document.querySelectorAll(editorSelector)]
          .filter(isVisible)
          .some(editor => normalize(editor.innerText) === normalize(replyText));
        if (bodyText.includes(normalize(replyText)) && !editorStillHasDraft) {
          confirmed = true;
          break;
        }
      }
      if (!confirmed) {
        throw new Error("После Enter Threads не подтвердил публикацию за 15 секунд. Проверь ответ вручную: повторная отправка заблокирована.");
      }
      const remainingSafetyWait = Math.max(0, 15000 - (Date.now() - sendStartedAt));
      if (remainingSafetyWait > 0) await wait(remainingSafetyWait);

      return { success: true, confirmed: true, waitedAfterSendMs: Date.now() - sendStartedAt };
    } finally {
      // Возвращаемся к исходной ленте в той же вкладке, чтобы следующий
      // кандидат обрабатывался в прежнем контексте. Не открываем новые вкладки.
      if (navigatedToPost && !originalUrl.includes("/post/")) {
        try {
          history.back();
          for (let i = 0; i < 40; i++) {
            await wait(250);
            if (location.href === originalUrl || !location.href.includes("/post/")) break;
          }
        } catch (error) {
          automationLog("Не удалось автоматически вернуться к исходной ленте: " + String(error?.message || error), "error");
        }
      }
    }
  }

  async function runAutomationCycle() {
    automationLog("Начали проверять ленту.");
    if (globalThis.__FERIXDI_CYCLE_RUNNING__) { automationLog("Проверка ещё выполняется. Дождитесь её завершения."); return { success: true, busy: true }; }
    globalThis.__FERIXDI_CYCLE_RUNNING__ = true;
    const heartbeatTimer = setInterval(() => {
      try {
        chrome.runtime.sendMessage({ type: "FERIXDI_AUTOMATION_HEARTBEAT" }).catch(() => {});
      } catch {}
    }, 15000);
    try {
      const cycleStartedAt = Date.now();
      await chrome.storage.local.set({ cycleInProgress: true, cycleStartedAt, cycleHeartbeatAt: cycleStartedAt });
      const settings = await chrome.storage.local.get({
        commentsPerCycle: 1,
        intervalMin: 30,
        licenseToken: "",
        licensePlan: "full",
        automationRunning: false,
        prompt: "",
        responseLength: 300
      });
      if (!settings.automationRunning) return { success: false, stopped: true };
      if (!settings.licenseToken) throw new Error("Сначала активируйте доступ.");
      automationLog("Читаем публикации в ленте…");
      const scan = await scanThreadsFeed();
      automationLog("Проверили " + scan.totalCards + " публикаций: подходят " + scan.found + ", пропустили " + scan.skipped + ".");
      const saved = await chrome.storage.local.get({ publishedHistory: [], uncertainHistory: [], skippedHistory: [] });
      const published = new Set(saved.publishedHistory || []);
      const uncertain = new Set(saved.uncertainHistory || []);
      const skippedHistory = new Set(saved.skippedHistory || []);
      const candidates = scan.posts.filter(post =>
        !published.has(post.key) && !uncertain.has(post.key) && !skippedHistory.has(post.key)
      );
      automationLog("Новых публикаций для ответа: " + candidates.length + ".");
      let sent = 0, skipped = 0, errors = 0;
      const limit = Math.max(1, Math.min(5, Number(settings.commentsPerCycle) || 1));
      const promptText = String(settings.prompt || "");
      const shortStyle = /коротк|кратк|лаконич|без\s+воды/i.test(promptText);
      const declaredLength = promptText.match(/максимальная длина\s*[—:-]\s*(\d+)\s*символ/i);
      const configuredLength = Number(settings.responseLength);
      const requestedLength = Number.isFinite(configuredLength) && configuredLength >= 180
        ? configuredLength
        : declaredLength ? Number(declaredLength[1]) : (shortStyle ? 180 : 300);
      const maxCommentLength = Number.isFinite(requestedLength) ? Math.max(1, Math.min(500, requestedLength)) : 300;
      const minimumIntervalSeconds = settings.licensePlan === "test" ? 180 : 30;
      const intervalMs = Math.max(minimumIntervalSeconds, Number(settings.intervalMin) || 30) * 1000;

      for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
        const post = candidates[candidateIndex];
        if (sent >= limit) break;
        const state = await chrome.storage.local.get("automationRunning");
        if (!state.automationRunning) break;
        try {
          automationLog("Читаем публикацию " + (post.author ? "@" + post.author : "без имени автора") + " и готовим ответ…");
          const generated = await chrome.runtime.sendMessage({
            type: "FERIXDI_GENERATE",
            postText: post.text
          });
          if (!generated?.success) throw new Error(generated?.error || "Ошибка генерации");
          if (generated.category === "skip" || !generated.comment) {
            const skipReason = String(generated.reason || "").trim();
            automationLog("Пропускаем публикацию " + (post.author ? "@" + post.author : "") +
              ": " + (skipReason ? "AI: " + skipReason : "AI не нашёл подходящего ответа."));
            skipped++;
            skippedHistory.add(post.key);
            await chrome.storage.local.set({ skippedHistory: [...skippedHistory].slice(-1000) });
            continue;
          }

          let replyText = String(generated.comment || "").replace(/\s+/g, " ").trim();

          // Финальная защита: сравниваем текст без пробелов и пунктуации.
          // Это обнаруживает склейку вида «конец.Для» без пробела между копиями.
          const normalizeDuplicate = value =>
            value.toLocaleLowerCase("ru-RU").replace(/[\s\p{P}\p{S}]+/gu, "");
          const normalizedReply = normalizeDuplicate(replyText);
          if (normalizedReply.length >= 2 && normalizedReply.length % 2 === 0) {
            const halfNormalized = normalizedReply.length / 2;
            if (normalizedReply.slice(0, halfNormalized) === normalizedReply.slice(halfNormalized)) {
              let boundary = 0;
              for (let i = 1; i <= replyText.length; i++) {
                if (normalizeDuplicate(replyText.slice(0, i)).length === halfNormalized) {
                  boundary = i;
                  break;
                }
              }
              if (boundary > 0) {
                replyText = replyText.slice(0, boundary).trim();
                automationLog("Обнаружен повтор комментария без пробела — дубль удалён");
              }
            }
          }

          // Финальная проверка лимита до открытия редактора. Для короткого стиля — 180 символов.
          if (replyText.length > maxCommentLength) {
            const shortened = replyText.slice(0, maxCommentLength);
            const sentenceEnd = Math.max(shortened.lastIndexOf("!"), shortened.lastIndexOf("?"), shortened.lastIndexOf("."));
            const lastSpace = shortened.lastIndexOf(" ");
            const cutAt = sentenceEnd >= Math.floor(maxCommentLength * 0.55)
              ? sentenceEnd + 1
              : lastSpace >= Math.floor(maxCommentLength * 0.55)
                ? lastSpace
                : maxCommentLength;
            replyText = shortened.slice(0, cutAt).trim();
            automationLog("Комментарий сокращён до лимита стиля: " + maxCommentLength);
          }
          if (!replyText || replyText.length > maxCommentLength) {
            throw new Error("Ответ превышает установленный лимит " + maxCommentLength + " символов или пустой. Отправка отменена.");
          }

          automationLog("Ответ готов (" + replyText.length + " символов). Отправляем " + (post.author ? "@" + post.author : "автору") + "…");
          const publishedResult = await publishReply(post, replyText);
          if (publishedResult.confirmed) {
            published.add(post.key);
            sent++;
            automationLog("Публикация подтверждена: " + post.author, "success");
            await chrome.storage.local.set({ publishedHistory: [...published].slice(-1000) });
            try {
              const report = await chrome.runtime.sendMessage({
                type: "FERIXDI_SEND_REPLY_REPORT",
                post,
                replyText
              });
              if (!report?.success && !report?.skipped) {
                automationLog("Ответ опубликован, но отчёт Telegram не отправлен: " + (report?.error || "неизвестная ошибка"), "error");
              }
            } catch (reportError) {
              automationLog("Ответ опубликован, но не удалось передать отчёт Telegram: " + String(reportError?.message || reportError), "error");
            }
          }
        } catch (error) {
          errors++;
          const message = String(error?.message || error);
          if (/не подтвердил|проверь ответ вручную|повторную отправку/i.test(message)) {
            // Не повторяем потенциально уже отправленный ответ, чтобы не создать дубль.
            // Но ошибка одной публикации не останавливает весь цикл: идём к следующей.
            uncertain.add(post.key);
            await chrome.storage.local.set({ uncertainHistory: [...uncertain].slice(-1000) });
            automationLog("Не удалось проверить, появился ли ответ. Проверьте эту публикацию вручную — повторно отправлять его не будем.", "error");
            continue;
          }
          automationLog("Ошибка при обработке " + (post.author || "публикации") + ": " + message, "error");
          console.warn("FERIXDI automation:", message);
        } finally {
          // Интервал выдерживается после каждой попытки, включая ошибку или пропуск.
          // Ожидание дробится на части, чтобы кнопка остановки срабатывала сразу.
          if (sent < limit && candidateIndex < candidates.length - 1) {
            automationLog("Пауза между публикациями: " + formatDuration(intervalMs / 1000) + " — ждём перед следующим ответом.");
            let remaining = intervalMs;
            while (remaining > 0) {
              const runState = await chrome.storage.local.get("automationRunning");
              if (!runState.automationRunning) break;
              const slice = Math.min(500, remaining);
              await new Promise(resolve => setTimeout(resolve, slice));
              remaining -= slice;
            }
          }
        }
      }
      const summary = { success: true, found: scan.found, sent, skipped, errors };
      automationLog("Готово. Подходящих публикаций: " + scan.found + ", ответов отправлено: " + sent + ", пропущено AI: " + skipped + ", ошибок: " + errors + ".");
      return summary;
    } finally {
      try {
        await chrome.storage.local.set({ cycleInProgress: false, cycleStartedAt: 0, cycleHeartbeatAt: 0 });
      } catch (error) {
        console.warn("FERIXDI: не удалось сбросить статус рабочего цикла", error);
      }
      clearInterval(heartbeatTimer);
      globalThis.__FERIXDI_CYCLE_RUNNING__ = false;
      try {
        chrome.runtime.sendMessage({ type: "FERIXDI_CYCLE_FINISHED" }).catch(() => {});
      } catch {}
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "FERIXDI_SCAN_FEED") {
      scanThreadsFeed().then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (message?.type === "FERIXDI_PUBLISH_REPLY") {
      publishReply(message.post, message.comment).then(sendResponse)
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
    if (message?.type === "FERIXDI_AUTOMATION_CYCLE") {
      // Не держим message channel открытым на весь цикл: он может длиться
      // дольше жизненного цикла вкладки/сообщения. Подтверждаем запуск сразу,
      // а ход и итог цикла продолжаем передавать через журнал автоматизации.
      if (globalThis.__FERIXDI_CYCLE_RUNNING__) {
        sendResponse({ success: true, busy: true });
        return false;
      }
      const cycleTask = runAutomationCycle();
      sendResponse({ success: true, started: true });
      cycleTask.catch(error => {
        automationLog("Рабочий цикл завершился с ошибкой: " + String(error?.message || error), "error");
      });
      return false;
    }
  });
}


