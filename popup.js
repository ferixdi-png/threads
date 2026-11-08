const state = document.getElementById("state");
const results = document.getElementById("results");
const scanButton = document.getElementById("scan");

document.getElementById("settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

scanButton.addEventListener("click", async () => {
  scanButton.disabled = true;
  state.textContent = "Подключаемся к Threads...";
  results.replaceChildren();

  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });

    if (!tab?.id || !/^https:\/\/(www\.)?threads\.(com|net)\//.test(tab.url || "")) {
      throw new Error("Откройте Threads в активной вкладке");
    }

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"]
    });

    const response = await chrome.tabs.sendMessage(
      tab.id,
      { type: "FERIXDI_SCAN_FEED" }
    );

    if (!response?.success) {
      throw new Error(response?.error || "Не удалось прочитать ленту");
    }

    state.textContent =
      `Карточек: ${response.totalCards} · Найдено: ${response.found} · Пропущено: ${response.skipped}`;

    for (const post of response.posts.slice(0, 15)) {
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

      card.append(author, text, link);
      results.append(card);
    }

    if (!response.found) {
      state.textContent += ". Подходящие публикации не найдены.";
    }
  } catch (error) {
    state.textContent = error.message;
    console.error("FERIXDI:", error);
  } finally {
    scanButton.disabled = false;
  }
});
