const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = readFileSync(require.resolve("../catalog.js"), "utf8");
const origin = "https://music.youtube.com";

function catalog(path, { rows = [], links = [], avatar } = {}) {
  const actions = [];
  const context = {
    URL,
    location: { origin, href: origin + path, assign: url => actions.push(url), reload: () => actions.push("reload") },
    history: { back: () => actions.push("back"), forward: () => actions.push("forward") },
    document: {
      querySelector: () => null,
      querySelectorAll(selector) {
        if (selector.startsWith("a[href]")) return links;
        if (selector.includes("ytmusic-two-row-item-renderer")) return rows;
        if (selector.includes("ytmusic-settings-button") && avatar) return [avatar];
        return [];
      },
    },
  };
  runInNewContext(script, context);
  return { ...context.bloodyCatalog, actions };
}

function row(shelf, title, href, subtitle, src) {
  const link = { getAttribute: key => key === "href" ? href : null };
  const titleNode = { textContent: title, closest: () => link };
  return {
    closest: selector => selector.includes("ytmusic-carousel-shelf-renderer") ? shelf : null,
    getAttribute: () => null,
    querySelector(selector) {
      if (selector.includes(".title")) return titleNode;
      if (selector.includes(".subtitle")) return { textContent: subtitle };
      if (selector === "img" && src) return { currentSrc: src };
      return null;
    },
  };
}

test("snapshot groups visible cards by shelf and resolves music links", () => {
  const albums = { querySelector: () => ({ textContent: "Albums" }) };
  const songs = { querySelector: () => ({ textContent: "Songs" }) };
  const cover = "https://lh3.googleusercontent.com/cover";
  const rows = [
    row(albums, "  First   album  ", "browse/MPREone", "Artist", cover),
    row(songs, "First song", "/watch?v=one&list=PL1", "Artist", "data:image/png,abc"),
    row(songs, "External", "https://example.org/watch?v=two", "Artist"),
    { checkVisibility: () => false, closest: () => null },
  ];
  const avatar = { closest: () => null, getAttribute: () => "Avatar image" };
  const { snapshot } = catalog("/search?q=First+song", { rows, avatar });
  assert.deepEqual(structuredClone(snapshot()), {
    account: "Signed in", view: "search", heading: "First song", library: [],
    shelves: [
      { name: "Albums", cards: [
        { title: "First album", subtitle: "Artist", cover, url: origin + "/browse/MPREone", kind: "album" },
      ] },
      { name: "Songs", cards: [
        { title: "First song", subtitle: "Artist", cover: "", url: origin + "/watch?v=one&list=PL1", kind: "track" },
      ] },
    ],
  });
});

test("playlist rows never substitute the artist link for a missing track link", () => {
  const cover = "https://i.ytimg.com/vi_webp/track-id/hqdefault.webp";
  const artist = { getAttribute: () => "/channel/UCartist", closest: () => true };
  const title = { textContent: "Song", closest: () => null, querySelector: () => null };
  const track = {
    closest: () => null,
    getAttribute: () => null,
    querySelector(selector) {
      if (selector.includes(".title")) return title;
      if (selector.includes(".subtitle")) return { textContent: "Artist" };
      if (selector === "a[href]") return artist;
      if (selector === "img") return { currentSrc: cover };
      return null;
    },
  };
  const { snapshot } = catalog("/playlist?list=PL1", { rows: [track] });
  const { account, view, shelves } = structuredClone(snapshot());
  assert.equal(account, "");
  assert.equal(view, "playlist");
  assert.deepEqual(shelves[0].cards, [
    { title: "Song", subtitle: "Artist", cover, url: origin + "/watch?v=track-id", kind: "track" },
  ]);
});

test("open refuses external destinations, non-content routes and pairing fragments", () => {
  const { command, actions } = catalog("/");
  for (const url of [
    "", " ", "javascript:alert(1)", "//example.org/watch?v=one", "https://music.youtube.com.example.org/",
    "https://user@music.youtube.com/", "http://music.youtube.com/", origin + ":8000/library",
    origin + "/redirect?q=example.org", origin + "/logout", origin + "/#bloodymusic=bad",
  ]) {
    assert.equal(command("open", url), false, url);
  }
  assert.deepEqual(actions, []);
});

test("commands prefer site links and safely encode fallback searches", () => {
  const href = origin + "/playlist?list=PL1";
  let clicks = 0;
  const link = { href, closest: () => null, click: () => clicks++ };
  const { command, actions } = catalog("/", { links: [link] });
  assert.equal(command("open", href), true);
  assert.equal(clicks, 1);
  assert.equal(command("search", "   "), false);
  assert.equal(command("search", " A&B #1 "), true);
  assert.equal(command("signin", ""), false);
  assert.equal(command("unknown", ""), false);
  for (const action of ["library", "home", "back", "forward", "refresh"]) {
    assert.equal(command(action, ""), true);
  }
  assert.deepEqual(actions, [origin + "/search?q=A%26B%20%231", origin + "/library", origin + "/", "back", "forward", "reload"]);
});
