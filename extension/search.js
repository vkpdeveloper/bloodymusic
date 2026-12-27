(() => {
  "use strict";

  const origin = "https://music.youtube.com";
  if (location.origin !== origin) return;

  const rows = [
    "ytmusic-search-suggestion-renderer",
    "ytmusic-search-suggestions-section-renderer ytmusic-responsive-list-item-renderer",
    "ytmusic-search-box ytmusic-responsive-list-item-renderer",
    "ytmusic-search-box [role=option]",
  ].join(", ");
  let field;
  let term = "";

  function query(value) {
    if (typeof value !== "string" || value.length > 300) return false;
    const next = value.trim();
    const input = document.querySelector("ytmusic-search-box input");
    const ours = field === input && input && input.value === term;
    // Never replace text the user is editing or move focus to the paired tab.
    if (!input || input.disabled || input.readOnly ||
        (document.activeElement === input && document.hasFocus?.() !== false)) {
      field = undefined;
      term = "";
      return false;
    }
    if (ours && term === next) return true;
    field = next ? input : undefined;
    term = next;
    if (!next && !ours) return true;
    input.value = next;
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      composed: true,
      inputType: next ? "insertReplacementText" : "deleteContentBackward",
      data: next || null,
    }));
    return true;
  }

  function urlOf(value) {
    if (!value || value.length > 4096) return null;
    try {
      const url = new URL(value, origin);
      if (url.protocol === "https:" && !url.username && !url.password && !url.hash) return url;
    } catch {
      // A suggestion may briefly have an incomplete href while the list updates.
    }
    return null;
  }

  function itemKind(url) {
    if (url?.origin !== origin) return "";
    const path = url.pathname;
    if (path === "/watch" && /^[\w-]+$/.test(url.searchParams.get("v") || "")) return "track";
    if (path === "/playlist" && /^[\w-]+$/.test(url.searchParams.get("list") || "")) return "playlist";
    if (/^\/(?:(?:artist|channel)\/|browse\/UC|@)[\w.-]+$/.test(path)) return "artist";
    if (/^\/browse\/VL[\w-]+$/.test(path)) return "playlist";
    if (/^\/(?:album\/|browse\/MP(?:RE|AL))[\w-]+$/.test(path)) return "album";
    return "";
  }

  function label(node) {
    return node?.textContent?.trim().replace(/\s+/g, " ") || "";
  }

  function items() {
    if (!term || !field?.isConnected || field.value !== term) return [];
    const results = new Map();
    for (const row of document.querySelectorAll(rows)) {
      if (row.closest('[hidden], [inert], [aria-hidden="true"]') ||
          row.checkVisibility?.({ visibilityProperty: true }) === false) continue;

      const name = row.querySelector(".suggestion-text, #suggestion-text, #title, .title, .song-title, .flex-column, yt-formatted-string");
      const title = label(name || row);
      if (!title || title.length > 240) continue;
      const subtitle = label(row.querySelector(".subtitle, #subtitle, .byline, .secondary-flex-columns")).slice(0, 400);
      const link = name?.closest("a[href]") || name?.querySelector("a[href]") || row.closest("a[href]") ||
        row.querySelector('a[href*="/watch?"]') || row.querySelector('a[href*="/playlist?"]') || row.querySelector("a[href]");
      const target = urlOf(link?.getAttribute("href"));
      const kind = itemKind(target);
      const url = kind ? target.href : origin + "/search?q=" + encodeURIComponent(title);
      const image = row.querySelector("img");
      const thumbnail = urlOf(image?.currentSrc || image?.src || image?.dataset?.src);
      const cover = thumbnail && /(^|\.)(ytimg\.com|googleusercontent\.com|ggpht\.com)$/.test(thumbnail.hostname)
        ? thumbnail.href : "";
      if (!results.has(url)) results.set(url, { title, subtitle, cover, url, kind: kind || "suggestion" });
      if (results.size === 9) break;
    }
    return [...results.values()];
  }

  globalThis.bloodySuggestions = { query, items };
})();
