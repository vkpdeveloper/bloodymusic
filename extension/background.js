"use strict";

const origin = "https://music.youtube.com";
const interval = 800;
let pair;
let active;

function validPair(value) {
  return Number.isInteger(value?.tabId) && value.tabId >= 0
    && Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535
    && typeof value.token === "string" && /^[0-9a-f]{64}$/.test(value.token);
}

const ready = chrome.storage.session.get("pair").then(({ pair: saved }) => {
  if (validPair(saved)) pair = saved;
});

function forgetPair() {
  pair = undefined;
  const removed = chrome.storage.session.remove("pair");
  active?.stop();
  return removed;
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await ready;
  if (pair?.tabId === tabId) await forgetPair();
});

async function sync({ port, token }, body, signal) {
  const response = await fetch(`http://127.0.0.1:${port}/sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal,
    body,
  });
  if (response.status === 401 || response.status === 403) return { expired: true };
  if (!response.ok) return;
  const { action, value } = await response.json();
  if (typeof action === "string" && action && typeof value === "string") return { action, value };
}

chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender;
  const tabId = sender?.tab?.id;
  if (port.name !== "bloodymusic" || sender?.id !== chrome.runtime.id
      || sender.origin !== origin || !sender.url?.startsWith(origin + "/")
      || (sender.documentLifecycle && sender.documentLifecycle !== "active")
      || sender.frameId !== 0 || !Number.isInteger(tabId) || tabId < 0) {
    port.disconnect();
    return;
  }

  let closed = false;
  let failures = 0;
  let waiting = false;
  let timer;
  let request;

  function close() {
    closed = true;
    clearTimeout(timer);
    request?.abort();
    if (active === connection) active = undefined;
  }

  function stop() {
    close();
    port.postMessage({ type: "stop" });
  }

  function poll() {
    waiting = true;
    port.postMessage({ type: "snapshot" });
  }

  const connection = { stop };
  port.onDisconnect.addListener(close);
  port.onMessage.addListener(async (message) => {
    await ready;
    if (closed || !message) return;

    if (message.type === "pair" || message.type === "resume") {
      if (active === connection) return stop();
      if (message.type === "pair") {
        const next = { tabId, port: message.port, token: message.token };
        if (!validPair(next) || sender.url.split("#")[0] !== origin + "/") return stop();
        pair = next;
      } else if (pair?.tabId !== tabId) {
        return stop();
      }
      active?.stop();
      active = connection;
      if (message.type === "pair") {
        const saved = pair;
        try {
          await chrome.storage.session.set({ pair });
        } catch {
          if (pair === saved) return forgetPair();
        }
      }
      if (!closed) poll();
      return;
    }

    if (active !== connection || !waiting || message.type !== "sync") return;
    waiting = false;
    const { body } = message;
    if (typeof body !== "string" || new TextEncoder().encode(body).length >= 512 * 1024) return stop();

    const start = Date.now();
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 5000);
    try {
      const command = await sync(pair, body, request.signal);
      if (closed) return;
      failures = 0;
      if (command?.expired) return forgetPair();
      if (["signin", "show", "save", "lyrics", "newPlaylist", "cast"].includes(command?.action)) {
        const tab = await chrome.tabs.update(tabId, { active: true });
        if (!closed) await chrome.windows.update(tab.windowId, { focused: true });
        if (command.action === "show") return;
      }
      if (!closed && command) port.postMessage({ type: "command", ...command });
    } catch {
      // The listener disappears when the desktop session ends.
      if (!closed && ++failures >= 3) return forgetPair();
    } finally {
      clearTimeout(timeout);
      // Timers in a background music tab can be throttled for up to a minute.
      if (!closed) timer = setTimeout(poll, Math.max(0, interval - (Date.now() - start)));
    }
  });
});
