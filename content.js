if (!globalThis.__FERIXDI_CONTENT_READY__) {
  globalThis.__FERIXDI_CONTENT_READY__ = true;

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
      minimumInteractions: 3,
      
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

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== "FERIXDI_SCAN_FEED") return;

    scanThreadsFeed()
      .then(sendResponse)
      .catch(error => sendResponse({
        success: false,
        error: error.message
      }));

    return true;
  });
}


