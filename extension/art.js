(() => {
  "use strict";

  if (location.origin !== "https://music.youtube.com") return;

  // Leave room for base64 expansion within the 48 KiB transport budget.
  const maxBytes = 36 * 1024;
  const maxSourceBytes = 4 * 1024 * 1024;
  const retryAfter = new Map();
  let busy = false;
  let ready = null;

  function allowed(key) {
    if (!key || key.length > 4096 || !/^https:\/\//i.test(key)) return false;
    try {
      const url = new URL(key);
      return !url.username && !url.password && !url.port
        && /(^|\.)(ytimg\.com|googleusercontent\.com|ggpht\.com)$/.test(url.hostname);
    } catch {
      return false;
    }
  }

  function* covers({ cover, suggestions = [], shelves = [], library = [], queue = [] }) {
    // Match the list limits in content.js and visit the front of each shelf first.
    yield cover;
    for (const item of suggestions.slice(0, 9)) yield item.cover;
    const rows = shelves.slice(0, 10);
    for (const { cards } of rows) {
      for (const card of cards.slice(0, 5)) yield card.cover;
    }
    for (const item of library.slice(0, 80)) yield item.cover;
    for (const item of queue.slice(0, 80)) yield item.cover;
    for (const { cards } of rows) {
      for (const card of cards.slice(5, 30)) yield card.cover;
    }
  }

  async function jpeg(image, width, height) {
    const scale = Math.min(1, 220 / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.55]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob?.type === "image/jpeg" && blob.size && blob.size <= maxBytes) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return btoa(String.fromCharCode(...bytes));
      }
    }
    return null;
  }

  async function thumbnail(key) {
    for (const image of document.images) {
      if (!image.complete || !image.naturalWidth || (image.currentSrc || image.src) !== key) continue;
      try {
        return await jpeg(image, image.naturalWidth, image.naturalHeight);
      } catch {
        // A thumbnail displayed without CORS can taint the canvas.
        break;
      }
    }
    const response = await fetch(key, {
      mode: "cors",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "force-cache",
      priority: "low",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok || Number(response.headers.get("content-length")) > maxSourceBytes
        || !/^image\/(jpeg|webp|png|avif)(;|$)/i.test(response.headers.get("content-type"))) {
      await response.body?.cancel();
      return null;
    }
    const blob = await response.blob();
    if (blob.size > maxSourceBytes) return null;
    const bitmap = await createImageBitmap(blob);
    try {
      return await jpeg(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  }

  function remember(key, until) {
    retryAfter.delete(key);
    retryAfter.set(key, until);
    if (retryAfter.size > 512) retryAfter.delete(retryAfter.keys().next().value);
  }

  async function prepare(key) {
    const data = await thumbnail(key).catch(() => null);
    if (data) ready = { key, data };
    else remember(key, Date.now() + 60000);
    busy = false;
  }

  // Poll once per sync. Only one image can be in flight and none are queued
  // from old snapshots, so a player change takes priority on the next poll.
  async function next(snapshot) {
    if (busy) return null;
    const keys = new Set(covers(snapshot));
    const result = ready && keys.has(ready.key) ? ready : null;
    if (result) remember(result.key, Infinity);
    ready = null;
    const now = Date.now();
    for (const key of keys) {
      if (retryAfter.get(key) > now || !allowed(key)) continue;
      busy = true;
      requestIdleCallback(() => prepare(key), { timeout: 250 });
      break;
    }
    return result;
  }

  globalThis.bloodyArt = { next };
})();
