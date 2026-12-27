const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = readFileSync(require.resolve("../search.js"), "utf8");
const origin = "https://music.youtube.com";

function suggestions(rows) {
  const events = [];
  const input = {
    isConnected: true,
    value: "",
    dispatchEvent(event) { events.push(event); },
  };
  const document = {
    querySelector: selector => selector === "ytmusic-search-box input" ? input : null,
    querySelectorAll: selector => selector.includes("ytmusic-search-suggestion-renderer") ? rows : [],
  };
  const context = { document, location: { origin }, URL, InputEvent: Event };
  runInNewContext(script, context);
  const { query, items } = context.bloodySuggestions;
  return { document, input, events, query, items: () => structuredClone(items()) };
}

function suggestion(title, href, subtitle = "", image = "") {
  const link = href ? { getAttribute: key => key === "href" ? href : null } : null;
  const name = { textContent: title, closest: () => link, querySelector: () => null };
  return {
    closest: () => null,
    querySelector(selector) {
      if (selector.includes(".suggestion-text")) return name;
      if (selector.includes(".subtitle")) return { textContent: subtitle };
      if (selector === "img") return { src: image };
      return null;
    },
  };
}

test("autocomplete dispatches only input, without taking focus or submitting a search", () => {
  const { query, input, items, events, document } = suggestions([suggestion("Mix & jazz")]);
  assert.deepEqual(items(), []);
  assert.equal(query("  mix  "), true);
  assert.equal(query("mix"), true);
  assert.equal(input.value, "mix");
  assert.equal(document.activeElement, undefined);
  assert.deepEqual(events.map(event => event.type), ["input"]);
  assert.ok(events[0].bubbles && events[0].composed);
  assert.deepEqual(items(), [{
    title: "Mix & jazz", subtitle: "", cover: "", kind: "suggestion",
    url: origin + "/search?q=Mix%20%26%20jazz",
  }]);
  query("");
  assert.equal(input.value, "");
  assert.deepEqual(items(), []);
});

test("typing in the tab takes priority and stale suggestions disappear", () => {
  const { query, document, input, items, events } = suggestions([suggestion("Old result")]);
  query("old");
  input.value = "user text";
  assert.deepEqual(items(), []);
  document.activeElement = input;
  assert.equal(query("new"), false);
  document.activeElement = undefined;
  query("");
  assert.equal(input.value, "user text");
  assert.equal(events.length, 1);
});

test("watch, artist and playlist links survive while unrelated URLs become text queries", () => {
  const cover = "https://i.ytimg.com/vi/example/hqdefault.jpg";
  const { query, items } = suggestions([
    suggestion("First", "/watch?v=video", "Artist", cover),
    suggestion("Second", "/channel/UC_artist"),
    suggestion("Third", origin + "/playlist?list=PL_list"),
    suggestion("Fourth", "https://music.youtube.com.example.org/watch?v=wrong", "", "https://example.org/a.jpg"),
    suggestion("Fifth", "/watch?v=video#private"),
    suggestion("Sixth", "https://user@music.youtube.com/playlist?list=x"),
  ]);
  query("mix");
  assert.deepEqual(items()[0], { title: "First", subtitle: "Artist", cover, kind: "track", url: origin + "/watch?v=video" });
  assert.deepEqual(items().map(item => item.kind), ["track", "artist", "playlist", "suggestion", "suggestion", "suggestion"]);
  assert.equal(items()[3].cover, "");
  assert.equal(items()[3].url, origin + "/search?q=Fourth");
});

test("only nine distinct visible results are published for the active field", () => {
  const { query, input, items } = suggestions([
    { closest: () => true },
    { closest: () => null, checkVisibility: () => false },
    suggestion("Result 0"),
    ...Array.from({ length: 15 }, (_, i) => suggestion("Result " + i)),
  ]);
  query("result");
  assert.equal(items().length, 9);
  assert.equal(items()[8].title, "Result 8");
  input.isConnected = false;
  assert.deepEqual(items(), []);
});
