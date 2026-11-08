const API_BASE_URL = "https://ferixdi-threads-api-7ar1.onrender.com";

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
  prompt: ""
};

async function getInstallationId() {
  const saved = await chrome.storage.local.get("installationId");
  if (saved.installationId) return saved.installationId;
  const installationId = crypto.randomUUID();
  await chrome.storage.local.set({ installationId });
  return installationId;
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

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const missing = {};
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (current[key] === undefined) missing[key] = value;
  }
  if (Object.keys(missing).length) await chrome.storage.local.set(missing);
  await getInstallationId();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message?.type === "FERIXDI_GET_LICENSE") {
      const data = await chrome.storage.local.get(["licenseToken", "licenseExpiresAt"]);
      const active = Boolean(
        data.licenseToken &&
        data.licenseExpiresAt &&
        new Date(data.licenseExpiresAt).getTime() > Date.now()
      );
      return { success: true, active, expiresAt: data.licenseExpiresAt || null };
    }

    if (message?.type === "FERIXDI_ACTIVATE") {
      const code = String(message.code || "").trim();
      if (!code) throw new Error("Введите промокод");
      const installationId = await getInstallationId();
      const data = await postJson("/api/activate", { code, installationId });
      await chrome.storage.local.set({
        licenseToken: data.token,
        licenseExpiresAt: data.expiresAt
      });
      return { success: true, expiresAt: data.expiresAt };
    }

    if (message?.type === "FERIXDI_GENERATE") {
      const saved = await chrome.storage.local.get(["licenseToken", "prompt"]);
      if (!saved.licenseToken) throw new Error("Сначала активируйте доступ");
      const data = await postJson("/api/generate", {
        postText: String(message.postText || ""),
        customPrompt: String(saved.prompt || "")
      }, saved.licenseToken);
      return { success: true, ...data };
    }

    throw new Error("Неизвестная команда расширения");
  })()
    .then(sendResponse)
    .catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});