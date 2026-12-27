(() => {
  "use strict";

  const origin = "https://music.youtube.com";
  if (location.origin !== origin) return;

  const controls = {
    toggle: '#play-pause-button, .play-pause-button, [aria-label="Play"], [aria-label="Pause"]',
    next: '.next-button, #next-button, [aria-label="Next"], [title="Next"]',
    previous: '.previous-button, #previous-button, [aria-label="Previous"], [title="Previous"]',
    shuffle: '.shuffle, #shuffle, [aria-label^="Shuffle"], [title^="Shuffle"]',
    repeat: '.repeat, #repeat, [aria-label^="Repeat"], [title^="Repeat"]',
    like: '#button-shape-like button, ytmusic-like-button-renderer .like, #like-button, [aria-label="Like"]',
    dislike: '#button-shape-dislike button, ytmusic-like-button-renderer .dislike, #dislike-button, [aria-label="Dislike"], [aria-label="Remove dislike"]',
    mute: '#volume-button, #mute-button, button.volume, tp-yt-paper-icon-button.volume, [aria-label="Mute"], [aria-label="Unmute"]',
  };
  const cast = [
    "ytmusic-cast-button-renderer button",
    "ytmusic-cast-button-renderer tp-yt-paper-icon-button",
    'ytmusic-cast-button-renderer [role="button"]',
    "ytmusic-nav-bar google-cast-launcher",
    "ytmusic-nav-bar #cast-button",
    "ytmusic-nav-bar .cast-button",
    'ytmusic-nav-bar [aria-label="Cast" i]',
    'ytmusic-nav-bar [title="Cast" i]',
  ].join(", ");

  function mediaElement() {
    return document.querySelector("ytmusic-player video, ytmusic-player audio, #movie_player video")
      || document.querySelector("video.html5-main-video");
  }

  function label(element) {
    return (element?.textContent?.trim() || element?.getAttribute("title") || "")
      .replace(/\s+/g, " ").trim();
  }

  function parseUrl(value) {
    if (!value) return null;
    try {
      const url = new URL(value, origin);
      return url.protocol === "https:" && !url.username && !url.password ? url : null;
    } catch {
      return null;
    }
  }

  function coverUrl(root) {
    const image = root?.querySelector("img.image, #thumbnail img, ytmusic-thumbnail-renderer img, img#img")
      || root?.querySelector("img");
    return parseUrl(image?.currentSrc || image?.src)?.href || parseUrl(image?.dataset?.src)?.href || "";
  }

  function videoIdFromLink(href) {
    const url = parseUrl(href);
    if (url?.pathname !== "/watch" || !/^(?:www\.|music\.)?youtube\.com$/.test(url.hostname)) return "";
    const id = url.searchParams.get("v");
    return id && /^[\w-]+$/.test(id) ? id : "";
  }

  function itemId(root, cover) {
    const id = root?.getAttribute("video-id") || root?.getAttribute("data-video-id");
    if (id && /^[\w-]+$/.test(id)) return id;
    const link = root?.querySelector('a[href*="/watch?"]');
    // Some queue rows only expose the video ID in the thumbnail path.
    return videoIdFromLink(link?.href) || cover.match(/\/vi(?:_webp)?\/([\w-]+)\//)?.[1] || "";
  }

  function readQueue() {
    const queue = [];
    let selectedId = "";
    const rows = document.querySelectorAll("ytmusic-player-queue-item, ytmusic-player-queue ytmusic-responsive-list-item-renderer");
    for (const row of rows) {
      const title = label(row.querySelector(".song-title, .title, #title, .title-column, .flex-column"));
      const cover = coverUrl(row);
      const id = itemId(row, cover);
      if (id && row.matches('[selected], [aria-current="true"], [play-button-state="playing"]')) selectedId = id;
      if (!title || !id) continue;
      queue.push({
        title,
        subtitle: label(row.querySelector(".byline, .subtitle, #subtitle, .secondary-flex-columns")),
        cover,
        url: `${origin}/watch?v=${id}`,
        kind: "track",
      });
    }
    return { queue, selectedId };
  }

  function pressed(button) {
    return button?.matches('[aria-pressed="true"], [aria-checked="true"], [active], .active') ?? false;
  }

  function repeatMode(bar) {
    const button = bar?.querySelector(controls.repeat);
    const mode = bar?.getAttribute("repeat-mode") || button?.getAttribute("repeat-mode")
      || button?.getAttribute("title") || button?.getAttribute("aria-label") || "";
    if (/(?:^|[\s_-])(one|single|1)$/i.test(mode)) return "one";
    if (/(?:^|[\s_-])(off|none)$/i.test(mode)) return "off";
    if (/(?:^|[\s_-])all$/i.test(mode) || pressed(button)) return "all";
    return "off";
  }

  function snapshot() {
    const bar = document.querySelector("ytmusic-player-bar");
    const media = mediaElement();
    const cover = coverUrl(bar);
    const byline = label(bar?.querySelector(".byline") || bar?.querySelector(".subtitle"));
    const like = bar?.querySelector("ytmusic-like-button-renderer, #like-button-renderer");
    const shuffle = bar?.querySelector(controls.shuffle);
    const { queue, selectedId } = readQueue();
    return {
      title: label(bar?.querySelector(".title, #title")),
      artist: byline.split(/[•·]/, 1)[0].trim(),
      cover,
      videoId: itemId(bar, cover)
        || videoIdFromLink(document.querySelector("#movie_player .ytp-title-link")?.href)
        || selectedId
        || videoIdFromLink(location.href),
      playing: !!media && !media.paused && !media.ended,
      position: Number.isFinite(media?.currentTime) ? media.currentTime : 0,
      duration: Number.isFinite(media?.duration) ? media.duration : 0,
      volume: media && !media.muted ? Math.round(media.volume * 100) : 0,
      liked: like?.getAttribute("like-status") === "LIKE" || pressed(bar?.querySelector(controls.like)),
      shuffle: !!bar?.hasAttribute("shuffle-on") || pressed(shuffle)
        || !!shuffle?.matches('[title="Shuffle on" i], [aria-label="Shuffle on" i]'),
      repeat: repeatMode(bar),
      queue,
    };
  }

  function enabled(button) {
    return !!button && !button.matches('[disabled], [aria-disabled="true"], [hidden], [aria-hidden="true"]');
  }

  function command(action, value) {
    if (action === "save") {
      // The user chooses the destination on YouTube Music.
      const menu = document.querySelector("ytmusic-player-bar ytmusic-menu-renderer #button, ytmusic-player-bar .menu");
      menu?.click();
      return !!menu;
    }
    if (action === "cast") {
      const button = document.querySelector(cast);
      if (!enabled(button) || button.checkVisibility?.({ visibilityProperty: true }) === false) return false;
      button.click();
      return true;
    }
    if (action === "lyrics") {
      const tabs = Array.from(document.querySelectorAll("ytmusic-player-page [role=tab], ytmusic-player-page tp-yt-paper-tab"));
      let tab = tabs.find(node => node.id === "lyrics-tab"
        || /^lyrics$/i.test(label(node)) || /^lyrics$/i.test(node.getAttribute("aria-label")));
      // In other languages, use the middle tab only in the standard three-tab player.
      if (!tab && tabs.length === 3 && tabs.every(node => node.matches("#tabs [role=tab], #tabs tp-yt-paper-tab"))) {
        tab = tabs[1];
      }
      if (!enabled(tab)) return false;
      const expand = document.querySelector("ytmusic-player-bar .expand-button");
      if (enabled(expand) && expand.checkVisibility?.({ visibilityProperty: true }) !== false) expand.click();
      tab.click();
      return true;
    }
    if (action !== "seek" && action !== "volume") {
      if (!Object.hasOwn(controls, action)) return false;
      const button = document.querySelector("ytmusic-player-bar")?.querySelector(controls[action]);
      if (button) {
        if (!enabled(button)) return false;
        button.click();
        return true;
      }
    }

    const media = mediaElement();
    if (!media) return false;
    switch (action) {
      case "toggle":
        if (media.paused || media.ended) media.play().catch(() => {});
        else media.pause();
        return true;
      case "mute":
        media.muted = !media.muted;
        return true;
      case "seek":
      case "volume": {
        const amount = Number(value);
        if (!value?.trim() || !Number.isFinite(amount)) return false;
        if (action === "seek") {
          if (!Number.isFinite(media.duration)) return false;
          media.currentTime = Math.max(0, Math.min(amount, media.duration));
        } else {
          media.volume = Math.max(0, Math.min(amount, 100)) / 100;
          if (media.volume > 0) media.muted = false;
        }
        return true;
      }
      default:
        return false;
    }
  }

  globalThis.bloodyPlayer = { snapshot, command };
})();
