(() => {
  "use strict";

  const origin = "https://music.youtube.com";
  if (location.origin !== origin) return;

  const rows = [
    "ytmusic-two-row-item-renderer",
    "ytmusic-responsive-list-item-renderer",
    "ytmusic-multi-row-list-item-renderer",
    "ytmusic-card-shelf-renderer",
  ].join(", ");
  const shelves = [
    "ytmusic-carousel-shelf-renderer",
    "ytmusic-shelf-renderer",
    "ytmusic-playlist-shelf-renderer",
    "ytmusic-grid-renderer",
    "ytmusic-card-shelf-renderer",
  ].join(", ");
  const entry = "ytmusic-guide-entry-renderer, ytmusic-guide-playlist-entry-renderer";
  const guide = `ytmusic-guide-renderer, ytmusic-guide-section-renderer, #guide, ${entry}`;
  const signIn = [
    "ytmusic-nav-bar .sign-in-link",
    "ytmusic-nav-bar #sign-in-button",
    'ytmusic-nav-bar a[href^="/signin"]',
    'ytmusic-nav-bar a[href^="https://accounts.google.com/ServiceLogin" i]',
  ].join(", ");
  const newPlaylist = [
    "#new-playlist-button",
    "#create-playlist-button",
    ':is(button, [role="button"]):is([aria-label="New playlist" i], [aria-label="Create playlist" i])',
    ':is(button, [role="button"]):is([title="New playlist" i], [title="Create playlist" i])',
  ].join(", ");
  const headers = [
    "h1",
    "ytmusic-detail-header-renderer .title",
    "ytmusic-responsive-header-renderer .title",
    "ytmusic-immersive-header-renderer .title",
    "ytmusic-visual-header-renderer .title",
  ].join(", ");
  const shelfHeaders = [
    "h2",
    ":is(#header, .header) :is(.title, #title)",
    "ytmusic-carousel-shelf-basic-header-renderer :is(.title, #title)",
    "ytmusic-card-shelf-header-basic-renderer .title",
    ":scope > .title",
    ":scope > #title",
  ].join(", ");

  function visible(node) {
    return !node.closest('[hidden], [inert], [aria-hidden="true"]')
      && node.checkVisibility?.({ visibilityProperty: true }) !== false;
  }

  function firstVisible(root, selector) {
    return Array.from(root.querySelectorAll(selector)).find(visible);
  }

  function label(node) {
    return (node?.textContent?.trim() || node?.getAttribute("title") || "")
      .replace(/\s+/g, " ").trim();
  }

  function account() {
    if (firstVisible(document, signIn)) return "";
    const avatar = firstVisible(document, "ytmusic-settings-button img, #avatar-btn img, ytmusic-nav-bar img#avatar, ytmusic-nav-bar #avatar img");
    if (!avatar) return "";
    const name = avatar.getAttribute("alt")?.trim();
    return name && !/^(avatar( image)?|profile (photo|picture)|account( menu)?)$/i.test(name)
      ? name : "Signed in";
  }

  function parseUrl(value) {
    if (!value?.trim()) return null;
    try {
      const url = new URL(value, origin);
      if (url.protocol === "https:" && !url.username && !url.password) return url;
    } catch {
      // A partially rendered link or thumbnail can have an invalid URL.
    }
    return null;
  }

  function pageUrl(value) {
    const url = parseUrl(value);
    if (url?.origin !== origin || url.hash.startsWith("#bloodymusic=")) return null;
    const path = url.pathname;
    if (path === "/watch") return /^[\w-]+$/.test(url.searchParams.get("v") || "") ? url : null;
    if (path === "/playlist") return /^[\w-]+$/.test(url.searchParams.get("list") || "") ? url : null;
    if (path === "/" || /^\/(?:search|explore|history|podcasts|new_releases|charts|moods_and_genres|library(?:\/[\w-]+)?|@[\w.-]+)\/?$/.test(path)
      || /^\/(?:browse|channel|album|artist|podcast)\/[\w.-]+\/?$/.test(path)) return url;
    return null;
  }

  function viewOf(url, subtitle = "") {
    const [, route, id = ""] = url.pathname.split("/");
    if (!route) return "home";
    if (route === "browse" && id.startsWith("FEmusic_")) {
      if (id.startsWith("FEmusic_library")) return "library";
      return id.slice("FEmusic_".length) || "browse";
    }
    if (route === "watch") return "track";
    if (route === "channel" || route.startsWith("@")) return "artist";
    if (route === "browse" || route === "playlist") {
      if (id.startsWith("UC")) return "artist";
      if (/^MP(RE|AL)/.test(id) || url.searchParams.get("list")?.startsWith("OLAK5uy")) return "album";
      if (/^MP(SP|ED)/.test(id) || /^podcast\b/i.test(subtitle)) return "podcast";
      if (/^(album|single|ep)\b/i.test(subtitle)) return "album";
      if (/^artist\b/i.test(subtitle)) return "artist";
      return "playlist";
    }
    return route;
  }

  function item(row) {
    // A top search result has its own heading and may contain additional track rows.
    const topResult = row.localName === "ytmusic-card-shelf-renderer";
    const titleNode = topResult
      ? row.querySelector(".title a[href], a.title[href], #title a[href]")
      : row.querySelector(".title, #title, .flex-column, .song-title");
    const titleLink = titleNode?.closest("a[href]") || titleNode?.querySelector("a[href]");
    const link = titleLink || row.closest("a[href]") || row.querySelector("a[href]");
    if (topResult && link?.closest(rows) !== row) return null;
    const title = label(titleNode) || label(link);
    if (!title) return null;

    const image = row.querySelector("ytmusic-thumbnail-renderer img, #thumbnail img") || row.querySelector("img");
    const thumbnail = parseUrl(image?.currentSrc || image?.src) || parseUrl(image?.dataset?.src);
    const cover = thumbnail?.href || "";
    let url = pageUrl(link?.getAttribute("href"));
    // Some playlist rows link the artist but expose the track only through its thumbnail.
    if (!url || (!titleLink && link.closest(".subtitle, #subtitle, .byline, .flex-column"))) {
      const id = row.getAttribute("video-id") || row.getAttribute("data-video-id")
        || thumbnail?.pathname.match(/^\/vi(?:_webp)?\/([\w-]+)\//)?.[1];
      if (!id || !/^[\w-]+$/.test(id)) return null;
      url = new URL("/watch?v=" + id, origin);
    }
    const subtitle = label(row.querySelector(".subtitle, #subtitle, .byline") || row.querySelectorAll(".flex-column")[1]);
    const kind = viewOf(url, subtitle);
    if (!["track", "album", "playlist", "artist", "podcast"].includes(kind)) return null;
    return { title, subtitle, cover, url: url.href, kind };
  }

  function libraryItems(collections) {
    const items = new Map();
    for (const link of document.querySelectorAll(`:is(${guide}) a[href]`)) {
      if (!visible(link)) continue;
      const card = item(link.closest(entry) || link);
      if (card) items.set(card.url, card);
    }
    for (const { cards } of collections) {
      for (const card of cards) items.set(card.url, card);
    }
    return [...items.values()];
  }

  function snapshot() {
    const url = new URL(location.href);
    const view = viewOf(url);
    const page = document.querySelector("#page-manager") || document;
    const header = firstVisible(page, headers);
    const heading = label(header) || url.searchParams.get("q") || view[0].toUpperCase() + view.slice(1).replaceAll("_", " ");
    const groups = new Map();
    for (const row of page.querySelectorAll(rows)) {
      if (!visible(row) || row.closest(guide + ", ytmusic-player-page, ytmusic-player-queue, ytmusic-player-bar")) continue;
      const card = item(row);
      if (!card) continue;
      const shelf = row.closest(shelves);
      if (!groups.has(shelf)) {
        const title = shelf?.querySelector(shelfHeaders);
        groups.set(shelf, { name: label(title) || heading, cards: [] });
      }
      groups.get(shelf).cards.push(card);
    }
    if (view === "moods_and_genres" || view === "explore") {
      for (const node of page.querySelectorAll("ytmusic-navigation-button-renderer button")) {
        if (!visible(node)) continue;
        const shelf = node.closest(shelves);
        if (!shelf) continue;
        const name = label(shelf.querySelector(shelfHeaders)) || heading;
        if (view === "explore" && name !== "Moods and genres") continue;
        if (!groups.has(shelf)) groups.set(shelf, { name, cards: [] });
        groups.get(shelf).cards.push({
          title: label(node), kind: "mood", url: origin + "/moods_and_genres",
        });
      }
    }
    const library = libraryItems(view === "library" ? groups.values() : []);
    return { account: account(), view, heading, library, shelves: [...groups.values()] };
  }

  function navigate(url) {
    if (!url) return false;
    // Let the site's router handle existing links so playback can continue.
    for (const link of document.querySelectorAll("a[href]:not([download])")) {
      if (link.href === url.href && visible(link) && (!link.target || link.target === "_self")) {
        link.click();
        return true;
      }
    }
    location.assign(url.href);
    return true;
  }

  function command(action, value) {
    switch (action) {
      case "home": return navigate(pageUrl("/"));
      case "explore": return navigate(pageUrl("/explore"));
      case "library": return navigate(pageUrl("/library"));
      case "open": return navigate(pageUrl(value));
      case "search": {
        const query = value?.trim();
        if (!query) return false;
        const input = document.querySelector("ytmusic-search-box input");
        if (input) {
          input.value = query;
          input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          if (input.form) {
            input.form.requestSubmit();
            return true;
          }
          const enter = new KeyboardEvent("keydown", {
            key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true, composed: true,
          });
          const before = location.href;
          if (!input.dispatchEvent(enter) || location.href !== before) return true;
        }
        return navigate(pageUrl("/search?q=" + encodeURIComponent(query)));
      }
      case "mood": {
        const target = Array.from(document.querySelectorAll(
          "ytmusic-navigation-button-renderer button, ytmusic-chip-cloud-chip-renderer a",
        )).find(node => visible(node) && label(node) === value);
        if (!target) return false;
        target.click();
        return true;
      }
      case "playShelf": {
        const target = Array.from(document.querySelectorAll(shelves)).find(node =>
          visible(node) && label(node.querySelector(shelfHeaders)) === value);
        if (!target) return false;
        const control = firstVisible(target, 'button[aria-label="Play all" i]');
        if (!control || control.disabled) return false;
        control.click();
        return true;
      }
      case "newPlaylist": {
        const button = firstVisible(document, newPlaylist)
          || Array.from(document.querySelectorAll(`:is(${guide}) button`))
            .find(node => visible(node) && /^(new|create) playlist$/i.test(label(node)));
        const control = button?.querySelector("button") || button;
        if (!control || control.closest('[disabled], [aria-disabled="true"]')) return false;
        control.click();
        return true;
      }
      case "signin": {
        const button = firstVisible(document, signIn);
        if (!button) return false;
        button.click();
        return true;
      }
      case "back": history.back(); return true;
      case "forward": history.forward(); return true;
      case "refresh": location.reload(); return true;
      default: return false;
    }
  }

  globalThis.bloodyCatalog = { snapshot, command };
})();
