(() => {
  "use strict";

  const origin = "https://music.youtube.com";
  if (location.origin !== origin) return;

  const queueRows = "ytmusic-player-queue-item, ytmusic-player-queue ytmusic-responsive-list-item-renderer";
  const catalogRows = "ytmusic-responsive-list-item-renderer, ytmusic-two-row-item-renderer, ytmusic-multi-row-list-item-renderer, ytmusic-card-shelf-renderer";
  const rows = queueRows + ", " + catalogRows;
  const menuButton = [
    "ytmusic-menu-renderer #button",
    "ytmusic-menu-renderer #menu-button",
    '[aria-label="More actions" i]', '[aria-label="More options" i]',
    '[title="More actions" i]', '[title="More options" i]',
  ].join(", ");
  const menuLabels = {
    add: /^add to queue$/i,
    nextInQueue: /^play next$/i,
    remove: /^remove from queue$/i,
    raise: /^move (?:song |track |item )?up(?: in queue)?$/i,
    lower: /^move (?:song |track |item )?down(?: in queue)?$/i,
  };

  function visible(node) {
    return node.isConnected !== false && !node.closest('[hidden], [inert], [aria-hidden="true"]')
      && node.checkVisibility?.({ visibilityProperty: true }) !== false;
  }

  function enabled(node) {
    return visible(node) && !node.closest('[disabled], [aria-disabled="true"]');
  }

  function watchId(value) {
    if (typeof value !== "string" || !value.startsWith(origin + "/watch?")) return "";
    try {
      const ids = new URL(value).searchParams.getAll("v");
      return ids.length === 1 && /^[\w-]{11}$/.test(ids[0]) ? ids[0] : "";
    } catch {
      return "";
    }
  }

  // A top search result can itself contain more tracks with their own menus.
  function children(row, selector) {
    return Array.from(row.querySelectorAll(selector)).filter(node => node.closest(rows) === row);
  }

  function rowId(row) {
    const explicit = row.getAttribute("video-id") || row.getAttribute("data-video-id");
    if (explicit) return explicit;
    const link = children(row, 'a[href*="/watch?"]')[0];
    if (link?.href) return watchId(link.href.replace(/^https:\/\/(?:www\.)?youtube\.com\//, origin + "/"));
    const image = children(row, "img")[0];
    const source = image?.currentSrc || image?.src;
    const thumbnail = source?.startsWith("https:") ? source : image?.dataset?.src;
    return thumbnail?.match(/^https:\/\/(?:i\d?\.ytimg\.com|img\.youtube\.com)\/vi(?:_webp)?\/([\w-]{11})\//)?.[1] || "";
  }

  function labelMatches(node, pattern) {
    return [node.getAttribute("aria-label"), node.getAttribute("title"), node.textContent]
      .some(value => value && pattern.test(value.trim().replace(/\s+/g, " ")));
  }

  function openMenus() {
    return Array.from(document.querySelectorAll("ytmusic-menu-popup-renderer")).filter(visible);
  }

  let busy = false;
  async function command(action, value) {
    if (busy || location.origin !== origin || typeof action !== "string") return false;
    if (action === "clearQueue") {
      if (openMenus().length) return false;
      const buttons = document.querySelectorAll(
        'ytmusic-player-queue :is(button, [role="button"], tp-yt-paper-icon-button)',
      );
      const clear = Array.from(buttons).find(node =>
        enabled(node) && !node.closest(queueRows) && labelMatches(node, /^clear queue$/i));
      if (!clear) return false;
      clear.click();
      return true;
    }
    if (!Object.hasOwn(menuLabels, action)) return false;
    const id = watchId(value);
    if (!id || openMenus().length) return false;
    const edit = action !== "add" && action !== "nextInQueue";
    const matches = Array.from(document.querySelectorAll(edit ? queueRows : rows))
      .filter(row => visible(row) && rowId(row) === id);
    // A URL alone cannot identify a particular occurrence of a repeated song.
    if (!matches.length || (edit && matches.length !== 1)) return false;
    const row = matches.find(node => !node.closest("ytmusic-player-queue")) || matches[0];
    const label = menuLabels[action];
    if (action === "raise" || action === "lower") {
      const control = children(row, 'button, [role="button"], tp-yt-paper-icon-button')
        .find(node => enabled(node) && labelMatches(node, label));
      if (control) {
        control.click();
        return true;
      }
    }
    const trigger = children(row, menuButton).find(enabled);
    if (!trigger) return false;

    busy = true;
    try {
      trigger.click();
      // Wait for the site's popup, aborting if the list is recycled or another menu opens.
      let popup;
      for (let attempt = 0; attempt < 20; attempt++) {
        if (!visible(row) || rowId(row) !== id || trigger.closest(rows) !== row) return false;
        const menus = openMenus();
        if (menus.length > 1 || (popup && popup !== menus[0])) return false;
        if (menus.length === 1) {
          popup = menus[0];
          const controlled = trigger.getAttribute("aria-controls");
          if (controlled) {
            const owner = document.getElementById(controlled);
            if (!owner || (!owner.contains(popup) && !popup.contains(owner))) return false;
          }
          if (trigger.getAttribute("aria-expanded") === "false") return false;
          const items = popup.querySelectorAll('ytmusic-menu-service-item-renderer, [role="menuitem"]');
          const target = Array.from(items).find(node => enabled(node) && labelMatches(node, label));
          if (target) {
            target.click();
            return true;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (popup && visible(popup) && trigger.getAttribute("aria-expanded") === "true"
          && enabled(trigger) && rowId(row) === id) {
        trigger.click();
      }
      return false;
    } finally {
      busy = false;
    }
  }

  globalThis.bloodyQueue = { command };
})();
