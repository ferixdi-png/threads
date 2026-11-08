if (!globalThis.__FERIXDI_CONTENT_READY__) {
  globalThis.__FERIXDI_CONTENT_READY__ = true;

  function automationLog(message, level = "info") {
    try {
      chrome.runtime.sendMessage({ type: "FERIXDI_AUTOMATION_LOG", message, level });
    } catch {}
  }

  function normalizeList(value) {
    return String(value || "")
      .split(/[\n,;]+/)
      .map(x => x.trim().toLocaleLowerCase())
      .filter(Boolean);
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

      const parsed = parseCount(raw);
      if (parsed !== null) result[key] = parsed;
      else if (!raw) result[key] = 0;
    }

    return result;
  }

  async function scanThreadsFeed() {
    const settings = await chrome.storage.local.get({
      stopWords: "",
      seoWords: "",
      minimumTextLength: 35,
      minimumInteractions: 5,
      
      skipRepliesInsideThreads: true,
      skipPostsWithMedia: true
    });

    const stopWords = normalizeList(settings.stopWords);
    const seoWords = normalizeList(settings.seoWords);

    const cards = [...document.querySelectorAll(
      '[data-pressable-container="true"]'
    )].slice(0, 120);

    const results = [];
    const seen = new Set();
    let skipped = 0;
    let failed = 0;

    for (const card of cards) {
      try {
        if (settings.skipRepliesInsideThreads) {
          const isReply = !!card.parentElement?.parentElement
            ?.hasAttribute("data-threadline-target");

          if (isReply) {
            skipped++;
            continue;
          }
        }

        if (settings.skipPostsWithMedia) {
          const images = [...card.querySelectorAll("img")];

          const hasImage = images.some(img => {
            const alt = (img.getAttribute("alt") || "").toLowerCase();
            const avatar = /profile picture|profile photo|profile image|avatar|фото\s+профиля/i.test(alt);

            return !avatar && img.naturalWidth > 0 && img.naturalHeight > 0;
          });

          if (hasImage || card.querySelector("video")) {
            skipped++;
            continue;
          }
        }

        const text = (card.innerText || "").trim();

        if (text.length < Number(settings.minimumTextLength || 0)) {
          skipped++;
          continue;
        }

        const folded = text.toLocaleLowerCase();

        if (stopWords.some(term => folded.includes(term))) {
          skipped++;
          continue;
        }

        if (seoWords.length && !seoWords.some(term => folded.includes(term))) {
          skipped++;
          continue;
        }

        const links = [...card.querySelectorAll("a[href]")].slice(0, 30);

        let author = "";
        let url = "";

        for (const link of links) {
          const href = link.getAttribute("href") || "";
          const linkText = (link.innerText || "").trim();

          if (!author && linkText && linkText.length < 60 &&
              (/\/@[^/]+/.test(href) || href.startsWith("/@"))) {
            author = linkText;
          }

          if (href.includes("/post/")) {
            url = new URL(href, location.origin).href;
            break;
          }
        }

        if (!url) {
          skipped++;
          continue;
        }

        const key = url.split("?")[0];
        if (seen.has(key)) continue;
        seen.add(key);

        const metrics = extractCardMetrics(card);

        const totalInteractions = metrics.likes === null || metrics.comments === null
          ? null
          : metrics.likes + metrics.comments;

        if (Number(settings.minimumInteractions) > 0 &&
            (totalInteractions === null || totalInteractions < Number(settings.minimumInteractions))) {
          skipped++;
          continue;
        }

        results.push({
          key,
          author: author || "Автор не определён",
          text: text.slice(0, 3000),
          url,
          likes: metrics.likes,
          comments: metrics.comments
        });
      } catch (error) {
        failed++;
        console.warn("FERIXDI: ошибка чтения публикации", error);

        if (failed >= Math.max(3, Math.min(6, Math.ceil(cards.length / 2)))) {
          throw new Error("Слишком много ошибок чтения карточек. Обновите ленту и повторите сканирование.");
        }
      }
    }

    return {
      success: true,
      totalCards: cards.length,
      found: results.length,
      skipped,
      failed,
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

    const editorSelector = '[contenteditable="true"][role="textbox"]';
    const publishLabel = "Опубликовать";
    const expandLabel = "Развернуть конструктор";

    async function inspectEditors() {
      const editors = [...document.querySelectorAll(editorSelector)];
      return editors.filter(el => {
        const style = getComputedStyle(el);
        return style.visibility !== "hidden" && style.display !== "none" &&
          el.getClientRects().length > 0;
      }).map((el, index) => {
        let node = el.parentElement, depth = 1, postLinkDepth = -1, publishDepth = -1, postMatch = false;
        while (node && depth <= 12) {
          const text = (node.innerText || "").replace(/\s+/g, " ").trim();
          if (snippet && text.includes(snippet)) postMatch = true;
          if (postLinkDepth < 0) {
            const links = [...node.querySelectorAll('a[href*="/post/"]')];
            if (links.some(a => (a.getAttribute("href") || "").includes(postId))) {
              postLinkDepth = depth;
              postMatch = true;
            }
          }
          if (publishDepth < 0) {
            const buttons = [...node.querySelectorAll('[role="button"]')];
            if (buttons.some(b => (b.innerText || "").replace(/\s+/g, " ").trim() === publishLabel)) {
              publishDepth = depth;
            }
          }
          node = node.parentElement;
          depth++;
        }
        return { el, index, text: (el.innerText || "").trim(), postMatch, postLinkDepth, publishDepth };
      });
    }

    const existingCard = [...document.querySelectorAll('[data-pressable-container="true"]')]
      .find(card => [...card.querySelectorAll('a[href*="/post/"]')]
        .some(a => (a.getAttribute("href") || "").includes(postId)));
    if (!existingCard) throw new Error("Целевая публикация не найдена на открытой странице.");

    const cardText = existingCard.innerText || "";
    if (cardText.includes(replyText)) {
      throw new Error("Такой ответ уже виден в публикации. Повторная отправка отменена.");
    }

    let editorInfo = await inspectEditors();
    let inlineCandidates = editorInfo.filter(x => x.postMatch && x.postLinkDepth > 0);

    // Если редактор ещё не открыт, открываем ответ именно из целевой карточки.
    if (inlineCandidates.length === 0) {
      const replyCandidates = [...existingCard.querySelectorAll(
        'button, [role="button"], [tabindex="0"], [data-testid]'
      )].filter(element => {
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.display === "none" ||
            element.getClientRects().length === 0) return false;

        const svgLabels = [...element.querySelectorAll("svg")].flatMap(svg => [
          svg.getAttribute("aria-label"),
          svg.getAttribute("title"),
          svg.querySelector("title")?.textContent
        ]).filter(Boolean);

        const label = [
          element.getAttribute("aria-label"),
          element.getAttribute("title"),
          element.getAttribute("data-testid"),
          element.innerText,
          ...svgLabels
        ].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

        return /reply|ответ/i.test(label) &&
          !/repost|репост|перевод|translate/i.test(label);
      });
      const replyActions = replyCandidates.filter(element => {
        // Не выбираем вложенный элемент, если его родитель уже является
        // таким же найденным действием ответа.
        return !replyCandidates.some(other => other !== element && other.contains(element));
      });

      if (replyActions.length !== 1) {
        const diagnostics = [...existingCard.querySelectorAll(
          'button, [role="button"], [tabindex="0"], [data-testid]'
        )].filter(element => element.getClientRects().length > 0).map(element => ({
          tag: element.tagName,
          role: element.getAttribute("role"),
          aria: element.getAttribute("aria-label"),
          title: element.getAttribute("title"),
          testid: element.getAttribute("data-testid"),
          text: (element.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80),
          svg: [...element.querySelectorAll("svg")].map(svg =>
            svg.getAttribute("aria-label") || svg.getAttribute("title") ||
            svg.querySelector("title")?.textContent || ""
          ).filter(Boolean).join(",")
        }));
        const svgDiagnostics = [...existingCard.querySelectorAll("svg")].slice(0, 24).map(svg => ({
          svgLabel: svg.getAttribute("aria-label") || svg.getAttribute("title") ||
            svg.querySelector("title")?.textContent || "",
          parentTag: svg.parentElement?.tagName || "",
          parentRole: svg.parentElement?.getAttribute("role") || "",
          parentAria: svg.parentElement?.getAttribute("aria-label") || "",
          parentTestId: svg.parentElement?.getAttribute("data-testid") || "",
          parentHtml: (svg.parentElement?.outerHTML || "").slice(0, 450)
        }));
        automationLog("Кнопка ответа не определена однозначно. Найдено кандидатов: " +
          replyActions.length + ". Элементы карточки: " + JSON.stringify(diagnostics).slice(0, 2500) + ". SVG-контекст: " + JSON.stringify(svgDiagnostics).slice(0, 4500), "error");
        throw new Error("Не удалось однозначно найти кнопку ответа у выбранной публикации. Диагностика элементов записана в журнал.");
      }

      replyActions[0].click();
      await new Promise(resolve => setTimeout(resolve, 1200));
      editorInfo = await inspectEditors();
      inlineCandidates = editorInfo.filter(x => x.postMatch);
    }

    if (inlineCandidates.length !== 1) {
      throw new Error("Не удалось однозначно связать поле ответа с выбранной публикацией. Отправка отменена.");
    }

    let selected = editorInfo.find(x => x.publishDepth > 0 && x.postMatch && x.text === replyText);
    if (!selected) {
      let expanded = editorInfo.filter(x => x.publishDepth > 0 && x.postMatch);
      if (expanded.length === 1) selected = expanded[0];
      else if (expanded.length > 1) throw new Error("Открыто несколько редакторов ответа. Отправка отменена.");
    }

    if (!selected) {
      const inline = inlineCandidates[0];
      const postCard = inline.el.closest('[data-pressable-container="true"]') || existingCard;
      const expandButtons = [...postCard.querySelectorAll('[role="button"][aria-label]')]
        .filter(b => b.getAttribute("aria-label") === expandLabel);
      if (expandButtons.length !== 1) {
        throw new Error("Не удалось однозначно найти кнопку раскрытия редактора ответа.");
      }
      expandButtons[0].click();
      await new Promise(resolve => setTimeout(resolve, 1000));
      editorInfo = await inspectEditors();
      const expanded = editorInfo.filter(x => x.publishDepth > 0 && x.postMatch);
      const exact = expanded.filter(x => x.text === replyText);
      if (exact.length === 1) selected = exact[0];
      else if (expanded.length === 1) selected = expanded[0];
      else throw new Error("Раскрытый редактор ответа не удалось определить однозначно.");
    }

    const field = selected.el;
    const composer = (() => {
      let node = field.parentElement, depth = 1;
      while (node && depth <= selected.publishDepth) { if (depth === selected.publishDepth) return node; node = node.parentElement; depth++; }
      return null;
    })();
    if (!composer) throw new Error("Не найден контейнер редактора ответа.");

    const currentText = (field.innerText || "").trim();
    if (currentText && currentText !== replyText) {
      throw new Error("В редакторе уже находится другой текст. Он не был изменён.");
    }
    if (!currentText) {
      field.focus();
      document.execCommand("insertText", false, replyText);
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: replyText }));
    }
    const normalizeEditorText = value =>
      String(value || "")
        .replace(/[\u00a0\u200b-\u200d\ufeff]/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (normalizeEditorText(field.innerText) !== normalizeEditorText(replyText)) {
      throw new Error("Не удалось проверить текст ответа перед отправкой.");
    }

    const buttons = [...composer.querySelectorAll('[role="button"]')]
      .filter(b => b.getClientRects().length &&
        (b.innerText || "").replace(/\s+/g, " ").trim() === publishLabel &&
        b.getAttribute("aria-disabled") !== "true");
    if (buttons.length !== 1) {
      throw new Error("Кнопка публикации не найдена однозначно внутри выбранного редактора.");
    }

    buttons[0].click();
    try {
      let confirmed = false;
      for (let i = 0; i < 30; i++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        const refreshedCard = [...document.querySelectorAll('[data-pressable-container="true"]')]
          .find(card => [...card.querySelectorAll('a[href*="/post/"]')]
            .some(a => (a.getAttribute("href") || "").includes(postId))) || existingCard;
        const visible = (refreshedCard.innerText || "").includes(replyText);
        const stillOpen = (await inspectEditors()).some(x =>
          x.postMatch && x.publishDepth > 0 && x.text === replyText
        );
        if (visible && !stillOpen) { confirmed = true; break; }
      }
      if (!confirmed) throw new Error("Подтверждение не появилось за 15 секунд.");
    } catch (error) {
      throw new Error("Threads не подтвердил публикацию. Проверь ответ вручную и не запускай повторную отправку. " + String(error?.message || error));
    }
    return { success: true, confirmed: true };
  }

  async function runAutomationCycle() {
    automationLog("Рабочий цикл запущен");
    if (globalThis.__FERIXDI_CYCLE_RUNNING__) { automationLog("Предыдущий цикл ещё выполняется — новый пропущен"); return { success: true, busy: true }; }
    globalThis.__FERIXDI_CYCLE_RUNNING__ = true;
    try {
      const settings = await chrome.storage.local.get({
        commentsPerCycle: 1,
        intervalMin: 30,
        licenseToken: "",
        automationRunning: false,
        prompt: ""
      });
      if (!settings.automationRunning) return { success: false, stopped: true };
      if (!settings.licenseToken) throw new Error("Сначала активируйте доступ.");
      automationLog("Сканируем ленту Threads");
      const scan = await scanThreadsFeed();
      automationLog("Сканирование завершено: карточек " + scan.totalCards + ", найдено подходящих " + scan.found + ", пропущено " + scan.skipped);
      const saved = await chrome.storage.local.get({ publishedHistory: [], uncertainHistory: [], skippedHistory: [] });
      const published = new Set(saved.publishedHistory || []);
      const uncertain = new Set(saved.uncertainHistory || []);
      const skippedHistory = new Set(saved.skippedHistory || []);
      const candidates = scan.posts.filter(post =>
        !published.has(post.key) && !uncertain.has(post.key) && !skippedHistory.has(post.key)
      );
      automationLog("Новых публикаций для обработки: " + candidates.length);
      let sent = 0, skipped = 0, errors = 0;
      const limit = Math.max(1, Math.min(5, Number(settings.commentsPerCycle) || 1));
      const shortStyle = /коротк|кратк|лаконич|без\\s+воды/i.test(String(settings.prompt || ""));
      const maxCommentLength = shortStyle ? 180 : 500;
      const intervalMs = Math.max(30, Number(settings.intervalMin) || 30) * 1000;

      for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
        const post = candidates[candidateIndex];
        if (sent >= limit) break;
        const state = await chrome.storage.local.get("automationRunning");
        if (!state.automationRunning) break;
        try {
          automationLog("AI анализирует публикацию: " + (post.author || "автор не определён"));
          const generated = await chrome.runtime.sendMessage({
            type: "FERIXDI_GENERATE",
            postText: post.text
          });
          if (!generated?.success) throw new Error(generated?.error || "Ошибка генерации");
          if (generated.category === "skip" || !generated.comment) {
            automationLog("AI рекомендует пропустить публикацию: " + post.author);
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

          automationLog("Комментарий подготовлен: " + replyText.length + "/" + maxCommentLength + " символов. Пытаемся опубликовать ответ автору " + post.author);
          const publishedResult = await publishReply(post, replyText);
          if (publishedResult.confirmed) {
            published.add(post.key);
            sent++;
            automationLog("Публикация подтверждена: " + post.author, "success");
            await chrome.storage.local.set({ publishedHistory: [...published].slice(-1000) });
          }
        } catch (error) {
          errors++;
          const message = String(error?.message || error);
          if (/не подтвердил|проверь ответ вручную|повторную отправку/i.test(message)) {
            uncertain.add(post.key);
            await chrome.storage.local.set({ uncertainHistory: [...uncertain].slice(-1000) });
            break;
          }
          automationLog("Ошибка при обработке " + (post.author || "публикации") + ": " + message, "error");
          console.warn("FERIXDI automation:", message);
        } finally {
          // Интервал выдерживается после каждой попытки, включая ошибку или пропуск.
          // Ожидание дробится на части, чтобы кнопка остановки срабатывала сразу.
          if (sent < limit && candidateIndex < candidates.length - 1) {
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
      automationLog("Итог цикла: найдено " + scan.found + ", опубликовано " + sent + ", пропущено " + skipped + ", ошибок " + errors);
      return summary;
    } finally {
      globalThis.__FERIXDI_CYCLE_RUNNING__ = false;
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
      runAutomationCycle().then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
      return true;
    }
  });
}


