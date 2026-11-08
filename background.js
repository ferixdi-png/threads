chrome.runtime.onInstalled.addListener(async () => {
  const defaults = {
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

  const current = await chrome.storage.local.get(Object.keys(defaults));
  const missing = {};

  for (const [key, value] of Object.entries(defaults)) {
    if (current[key] === undefined) missing[key] = value;
  }

  if (Object.keys(missing).length) {
    await chrome.storage.local.set(missing);
  }
});



