(() => {
  "use strict";

  if (location.origin !== "https://music.youtube.com" || window.top !== window) return;

  const utf8 = new TextEncoder();
  const fieldBytes = { account: 512, title: 1024, artist: 2048, heading: 1024, videoId: 128 };
  let channel;
  let retry;
  let error = "";
  let suggestionQuery = "";

  function encode(snapshot) {
    // An oversized top-level field makes the desktop decoder reject the whole update.
    for (const [key, bytes] of Object.entries(fieldBytes)) {
      const text = snapshot[key];
      if (text && text.length * 3 > bytes) {
        const { read } = utf8.encodeInto(text, new Uint8Array(bytes));
        snapshot[key] = text.slice(0, read);
      }
    }
    // Keep the first items in each list and measure UTF-8, including the artwork.
    for (let limit = 80; ; limit = Math.floor(limit / 2)) {
      const body = JSON.stringify(snapshot, (key, value) => {
        if (!Array.isArray(value)) return value;
        const cap = key === "shelves" ? 10 : key === "cards" ? 30 : 80;
        return value.slice(0, Math.min(cap, limit));
      });
      if (utf8.encode(body).length < 512 * 1024) return body;
      if (!limit) break;
    }
    return JSON.stringify({ artKey: "", artData: "", error: "The page data is too large." });
  }

  async function snapshot() {
    const previousError = error;
    error = "";
    try {
      const data = { ...globalThis.bloodyPlayer.snapshot(), ...globalThis.bloodyCatalog.snapshot() };
      if (suggestionQuery) {
        data.suggestionQuery = suggestionQuery;
        data.suggestions = globalThis.bloodySuggestions.items();
      }
      const art = await globalThis.bloodyArt?.next(data).catch(() => null);
      return encode({ ...data, error: previousError, artKey: art?.key ?? "", artData: art?.data ?? "" });
    } catch {
      return JSON.stringify({ artKey: "", artData: "", error: "Could not read YouTube Music." });
    }
  }

  async function command(action, value) {
    try {
      if (action === "suggest") {
        suggestionQuery = globalThis.bloodySuggestions.query(value) ? value : "";
        return;
      }
      if (suggestionQuery && ["open", "home", "search", "explore", "library", "signin"].includes(action)) {
        suggestionQuery = "";
        globalThis.bloodySuggestions.query("");
      }
      if (["add", "nextInQueue", "remove", "raise", "lower", "clearQueue"].includes(action)) {
        if (!await globalThis.bloodyQueue.command(action, value)) {
          error = "YouTube Music did not offer that queue action for this song.";
        }
        return;
      }
      if (globalThis.bloodyPlayer.command(action, value)) return;
      if (globalThis.bloodyCatalog.command(action, value)) return;
    } catch {
      // A control may disappear during navigation.
    }
    error = "That control is unavailable on this page.";
  }

  function disconnect() {
    clearTimeout(retry);
    channel?.disconnect();
    channel = undefined;
  }

  function connect(handshake) {
    disconnect();
    const port = chrome.runtime.connect({ name: "bloodymusic" });
    let authorized = false;
    channel = port;
    port.onMessage.addListener(async (message) => {
      if (channel !== port) return;
      if (message.type === "stop") disconnect();
      if (message.type === "command") await command(message.action, message.value);
      if (message.type === "snapshot") {
        authorized = true;
        const body = await snapshot();
        if (channel === port) port.postMessage({ type: "sync", body });
      }
    });
    port.onDisconnect.addListener(() => {
      if (channel !== port) return;
      channel = undefined;
      // An unexpected worker restart must still pass the tab check.
      if (authorized && chrome.runtime.id) retry = setTimeout(() => connect({ type: "resume" }), 800);
    });
    port.postMessage(handshake);
  }

  function authorize(hash) {
    if (!hash) {
      connect({ type: "resume" });
      return;
    }
    const match = /^#bloodymusic=([1-9]\d{3,4})\.([0-9a-f]{64})$/.exec(hash);
    if (!match || location.pathname !== "/" || location.search) return;
    const port = Number(match[1]);
    const token = match[2];
    if (port < 1024 || port > 65535) return;
    const approved = window.confirm(
      `Connect this tab to Bloody Music?\n\nOnly approve if you just opened this tab from the Bloody Music desktop app.\n\n` +
      "The app can read your account name, music library and queue, and control playback in this tab."
    );
    if (approved) connect({ type: "pair", port, token });
  }

  function start() {
    const hash = location.hash.startsWith("#bloodymusic=") ? location.hash : "";
    if (hash) history.replaceState(history.state, "", location.href.split("#")[0]);
    if (document.prerendering) {
      document.addEventListener("prerenderingchange", () => authorize(hash), { once: true });
    } else {
      authorize(hash);
    }
  }

  window.addEventListener("hashchange", () => {
    if (location.hash.startsWith("#bloodymusic=")) start();
  });
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) start();
  });
  start();
})();
