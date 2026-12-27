const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = readFileSync(require.resolve("../player.js"), "utf8");
const origin = "https://music.youtube.com";

function element(children = {}, attributes = {}, selectors = []) {
  return {
    querySelector: (css) => css.split(", ").map((key) => children[key]).find(Boolean) || null,
    getAttribute: (name) => attributes[name] ?? null,
    hasAttribute: (name) => Object.hasOwn(attributes, name),
    matches: (css) => css.split(", ").some((key) => selectors.includes(key)),
  };
}

function player({ bar, media, rows = [], tabs = [], cast, expand, href = origin } = {}) {
  const document = element({
    "ytmusic-player-bar": bar, "ytmusic-player video": media,
    "ytmusic-nav-bar #cast-button": cast, "ytmusic-player-bar .expand-button": expand,
  });
  document.querySelectorAll = (css) => {
    if (css.includes("ytmusic-player-queue-item")) return rows;
    if (css.includes("ytmusic-player-page [role=tab]")) return tabs;
    return [];
  };
  const context = { document, location: new URL(href), URL };
  runInNewContext(script, context);
  return context.bloodyPlayer;
}

test("snapshot uses player metadata and returns only queue entries with watch links", () => {
  const cover = "https://i.ytimg.com/vi_webp/first/maxresdefault.webp";
  const bar = element({
    ".title": { textContent: "  First  " },
    ".byline": { textContent: "Artist A & Artist B • Album • 2026" },
    "img.image": { currentSrc: "https://example.org/art.jpg" },
    "ytmusic-like-button-renderer": element({}, { "like-status": "LIKE" }),
    ".shuffle": element({}, {}, ['[aria-pressed="true"]']),
    ".repeat": element({}, { title: "Repeat one" }),
  });
  const rows = [
    element({
      ".song-title": { textContent: "First" },
      "img#img": { src: "data:image/gif;base64,abc", dataset: { src: cover } },
    }, {}, ["[selected]"]),
    element({
      ".title": { textContent: "Second" },
      ".byline": { textContent: "Artist C" },
      'a[href*="/watch?"]': { href: "/watch?list=abc&v=second" },
      img: { src: "data:image/png;base64,abc" },
    }),
    element({ ".title": { textContent: "No watch link" } }),
  ];
  const media = { currentTime: 2.5, duration: 123, volume: 0.37, paused: false, ended: false };
  const { snapshot } = player({ bar, rows, media });
  assert.deepEqual(structuredClone(snapshot()), {
    title: "First", artist: "Artist A & Artist B", cover: "https://example.org/art.jpg",
    videoId: "first", playing: true, position: 2.5, duration: 123, volume: 37,
    liked: true, shuffle: true, repeat: "one",
    queue: [
      { title: "First", subtitle: "", cover, url: origin + "/watch?v=first", kind: "track" },
      { title: "Second", subtitle: "Artist C", cover: "", url: origin + "/watch?v=second", kind: "track" },
    ],
  });
});

test("commands click only enabled player controls", () => {
  const clicks = [];
  const children = {};
  const buttons = {
    toggle: "#play-pause-button", next: ".next-button", previous: ".previous-button",
    shuffle: ".shuffle", repeat: ".repeat", like: "#button-shape-like button",
    dislike: "#button-shape-dislike button", mute: "#volume-button",
  };
  const { command } = player({ bar: element(children) });
  for (const [action, selector] of Object.entries(buttons)) {
    children[selector] = { ...element(), click: () => clicks.push(action) };
    assert.equal(command(action, ""), true);
  }
  children[".next-button"] = element({}, {}, ['[aria-disabled="true"]']);
  assert.equal(command("next", ""), false);
  assert.equal(command("constructor", ""), false);
  assert.deepEqual(clicks, Object.keys(buttons));
});

test("cast uses the site's enabled Cast button", () => {
  let clicks = 0;
  const cast = { ...element(), click: () => clicks++ };
  assert.equal(player({ cast }).command("cast", ""), true);
  assert.equal(player({ cast: element({}, {}, ["[disabled]"]) }).command("cast", ""), false);
  assert.equal(player({ cast: { ...cast, checkVisibility: () => false } }).command("cast", ""), false);
  assert.equal(clicks, 1);
  for (const action of ["cast", "dislike", "lyrics"]) assert.equal(player().command(action, ""), false);
});

test("lyrics finds the named tab and leaves the player alone when unavailable", () => {
  const clicks = [];
  const expand = { ...element(), click: () => clicks.push("expand") };
  const tabs = ["Up next", "Related"].map(textContent => ({ ...element(), textContent }));
  const { command } = player({ tabs, expand });
  assert.equal(command("lyrics", ""), false);
  tabs.push({ ...element({}, {}, ['[aria-disabled="true"]']), textContent: "LYRICS" });
  assert.equal(command("lyrics", ""), false);
  tabs[2] = { ...element(), textContent: "LYRICS", click: () => clicks.push("lyrics") };
  assert.equal(command("lyrics", ""), true);
  assert.deepEqual(clicks, ["expand", "lyrics"]);
});

test("localized lyrics uses the middle tab only in the player's three-tab strip", () => {
  const clicks = [];
  const tabs = ["À suivre", "Paroles", "Titres similaires"].map(textContent => ({
    ...element({}, {}, ["#tabs [role=tab]"]), textContent, click: () => clicks.push(textContent),
  }));
  const { command } = player({ tabs });
  assert.equal(command("lyrics", ""), true);
  tabs.pop();
  assert.equal(command("lyrics", ""), false);
  assert.deepEqual(clicks, ["Paroles"]);
});

test("media controls clamp inputs and reject invalid or unavailable operations", () => {
  const media = {
    currentTime: 1, duration: 35, volume: 0.6, muted: true, paused: true,
    async play() { this.paused = false; },
    pause() { this.paused = true; },
  };
  const { command, snapshot } = player({ media, href: origin + "/watch?v=now" });
  assert.equal(snapshot().videoId, "now");
  assert.equal(command("toggle", ""), true);
  assert.equal(snapshot().playing, true);
  assert.equal(command("toggle", ""), true);
  assert.equal(snapshot().playing, false);
  assert.equal(snapshot().volume, 0);
  assert.equal(command("volume", "25"), true);
  assert.equal(media.volume, 0.25);
  assert.equal(media.muted, false);
  assert.equal(command("mute", ""), true);
  assert.equal(media.muted, true);
  assert.equal(command("seek", "100"), true);
  assert.equal(media.currentTime, 35);
  assert.equal(command("seek", "   "), false);
  assert.equal(command("volume", "Infinity"), false);
  media.duration = NaN;
  assert.equal(snapshot().duration, 0);
  assert.equal(command("seek", "5"), false);
  assert.equal(player().command("toggle", ""), false);
  assert.equal(player({ href: "https://example.org/" }), undefined);
});
