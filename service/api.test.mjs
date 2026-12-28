import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import { openCatalog } from "./api.mjs";
import { Offline } from "./session.mjs";

const site = "https://music.youtube.com";
const song = title => ({ musicTwoRowItemRenderer: { title, navigationEndpoint: { watchEndpoint: { videoId: "sample00001" } } } });
const shelf = title => ({ musicCarouselShelfRenderer: {
  header: { musicCarouselShelfBasicHeaderRenderer: { title: { simpleText: title } } }, contents: [song("Example")],
} });
const next = token => token && [{ nextContinuationData: { continuation: token } }];
const home = { contents: { sectionListRenderer: { contents: [shelf("One")], continuations: next("two") } } };
const batch = (name, token) => ({ continuationContents: { sectionListContinuation: { contents: [shelf(name)], continuations: next(token) } } });

function app({ signed = true, answer = () => undefined, revision = 0 } = {}) {
  const calls = [];
  const pending = new Map();
  const catalog = openCatalog({
    signed,
    async request(path, body = {}) {
      calls.push({ path, body });
      const special = await answer(path, body, calls);
      if (special) return special;
      if (path === "/account/account_menu") {
        return { actions: [{ activeAccountHeaderRenderer: {
          accountName: { simpleText: "Listener" }, channelHandle: { simpleText: "@listener" },
          accountPhoto: { thumbnails: [{ url: "https://yt3.ggpht.com/avatar" }] },
        } }] };
      }
      if (path === "/search" || path === "/music/get_search_suggestions") {
        return new Promise(resolve => pending.set(body.query || body.input, resolve));
      }
      if (path === "/guide") {
        return { items: [{ guideEntryRenderer: { formattedTitle: { simpleText: "First" },
          navigationEndpoint: { browseEndpoint: { browseId: "VLfirst" } } } }] };
      }
      if (body.browseId === "FEmusic_liked_playlists") {
        return { contents: [{ musicTwoRowItemRenderer: { title: "Playlist",
          navigationEndpoint: { browseEndpoint: { browseId: "VLabc123" } } } }] };
      }
      return { contents: [song("Example")] };
    },
  }, { retry: 5, revision });
  return { catalog, calls, pending };
}

test("profile, sidebar and cached pages need no further requests, and playback starts at once", async () => {
  const { catalog, calls } = app();
  assert.equal(catalog.snapshot().account, "Signed in");
  assert.equal(catalog.snapshot().loading, true);
  await settle();
  const first = catalog.snapshot();
  assert.equal(first.handle, "@listener");
  assert.equal(first.avatar, "https://yt3.ggpht.com/avatar");
  assert.deepEqual(first.playlists.map(({ url }) => url), [site + "/playlist?list=first", site + "/playlist?list=abc123"]);
  assert.equal(first.settled, true);
  assert.equal(first.shelves[0].cards[0].title, "Example");
  const n = calls.length;
  for (const view of ["library", "explore", "home"]) {
    catalog.command("open", site + (view === "home" ? "/" : "/" + view));
    await settle();
    assert.equal(catalog.snapshot().view, view);
    assert.equal(catalog.snapshot().shelves.length, 1);
  }
  assert.equal(calls.length, n);
  assert.equal(catalog.command("open", "https://accounts.google.com/"), false);
  assert.match(catalog.snapshot().error, /unavailable/);
  assert.equal(catalog.command("open", first.shelves[0].cards[0].url), true);
  assert.equal(catalog.snapshot().error, "");
  assert.equal(catalog.snapshot().videoId, "sample00001");
  assert.equal(calls.at(-1).path, "/next");
});

test("a guest never asks for account data", async () => {
  const { catalog, calls } = app({ signed: false });
  await settle();
  assert.equal(catalog.snapshot().account, "");
  assert.deepEqual(calls.map(({ path, body }) => body.browseId ?? path), ["FEmusic_home", "FEmusic_new_releases", "FEmusic_explore"]);
});

const answer = (...titles) => ({ contents: titles.map((title, i) => ({ musicTwoRowItemRenderer: {
  title, navigationEndpoint: { watchEndpoint: { videoId: title.padEnd(11, "0") } } } })) });
const typed = (completion, ...titles) => ({ contents: [{ searchSuggestionsSectionRenderer: { contents: [
  { searchSuggestionRenderer: { suggestion: { simpleText: completion } } }, ...answer(...titles).contents,
] } }] });

test("answers for older words are never shown", async () => {
  const waiting = new Map();
  const { catalog } = app({ answer: (path, body) => {
    const words = body.query ?? body.input;
    if (words) return new Promise(resolve => waiting.set(`${path === "/search" ? "search" : "suggest"} ${words}`, resolve));
  } });
  const names = () => catalog.snapshot().found.map(({ title }) => title);
  await settle();
  catalog.command("find", "old");
  catalog.command("find", "new");
  await settle();
  waiting.get("suggest old")(typed("older", "Old"));
  waiting.get("search old")(answer("Old"));
  await settle();
  assert.deepEqual([catalog.snapshot().query, names(), catalog.snapshot().finding], ["new", [], true]);
  waiting.get("suggest new")(typed("new songs", "Newest"));
  await settle();
  assert.deepEqual([names(), catalog.snapshot().completion], [["Newest"], "new songs"]);
  waiting.get("search new")(answer("Best", "Newest"));
  await settle();
  assert.deepEqual([names(), catalog.snapshot().finding], [["Best", "Newest"], false]);
  // Typing the same words again needs no new search.
  catalog.command("find", "");
  assert.deepEqual(names(), []);
  catalog.command("find", "old");
  await settle();
  assert.deepEqual(names(), ["Old"]);
});

test("a playlist plays from its name, and a song chosen meanwhile wins", async () => {
  const waiting = [];
  const { catalog } = app({ answer: (path, body) => body.browseId === "VLslow" ? new Promise(resolve => waiting.push(resolve)) : undefined });
  await settle();
  catalog.command("play", site + "/playlist?list=abc");
  await settle();
  assert.equal(catalog.snapshot().videoId, "sample00001");
  assert.equal(catalog.snapshot().page, 1);
  catalog.command("play", site + "/playlist?list=slow");
  await settle();
  catalog.command("open", site + "/watch?v=chosen00001");
  waiting[0](answer("Late"));
  await settle();
  assert.equal(catalog.snapshot().videoId, "chosen00001");
});

test("a long playlist grows as one list", async () => {
  const rows = (names, token) => [...answer(...names).contents,
    ...(token ? [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } }] : [])];
  const { catalog } = app({ answer: (path, body) => body.browseId === "VLlong"
    ? { contents: [{ musicPlaylistShelfRenderer: { contents: rows(["One"], "rest") } }] }
    : body.continuation === "rest" && { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: rows(["Two", "Three"]) } }] } });
  catalog.command("open", site + "/playlist?list=long");
  await settle();
  const { shelves, more } = catalog.snapshot();
  assert.deepEqual(shelves.map(shelf => shelf.cards.map(card => card.title)), [["One", "Two", "Three"]]);
  assert.equal(more, false);
});

test("Home loads its second batch by itself and the rest on request, on the same page", async () => {
  const answers = { two: batch("Two", "three"), three: batch("Three", "") };
  const { catalog, calls } = app({ answer: (path, body) => body.browseId === "FEmusic_home" ? home : answers[body.continuation] });
  const names = () => catalog.snapshot().shelves.map(({ name }) => name);
  await settle();
  assert.deepEqual(names(), ["One", "Two"]);
  assert.equal(catalog.snapshot().more, true);
  catalog.command("more");
  catalog.command("more");
  await settle();
  assert.deepEqual(names(), ["One", "Two", "Three"]);
  assert.equal(catalog.snapshot().more, false);
  assert.equal(calls.filter(({ body }) => body.continuation === "three").length, 1);
  assert.equal(catalog.snapshot().page, 1);
  catalog.command("more");
  // Coming back shows everything that was loaded.
  catalog.command("open", site + "/explore");
  catalog.command("home");
  await settle();
  assert.deepEqual(names(), ["One", "Two", "Three"]);
  assert.equal(calls.filter(({ body }) => body.continuation).length, 2);
});

test("each accepted navigation counts one page", async () => {
  const { catalog } = app({ revision: 4 });
  const page = () => catalog.snapshot().page;
  assert.equal(page(), 5);
  await settle();
  catalog.command("open", site + "/library/albums");
  assert.equal(page(), 6);
  catalog.command("open", site + "/playlist?list=abc");
  assert.equal(page(), 7);
  assert.equal(catalog.command("open", site + "/library/unknown"), false);
  // Looking something up, warming a page and playing one stay on the same page.
  catalog.command("find", "word");
  catalog.command("warm", site + "/playlist?list=other");
  catalog.command("play", site + "/playlist?list=other");
  assert.equal(page(), 7);
  assert.equal(catalog.revision, 7);
});

test("a lost connection is retried until the page loads, other failures are shown", async () => {
  let failures = 2;
  const { catalog } = app({ answer(path, body) {
    if (body.browseId === "FEmusic_home" && failures-- > 0) throw new Offline();
    if (body.browseId === "FEmusic_charts") throw new Error("no");
  } });
  await delay(2);
  assert.match(catalog.snapshot().error, /Trying again/);
  assert.equal(catalog.snapshot().loading, true);
  await delay(60);
  assert.equal(catalog.snapshot().error, "");
  assert.equal(catalog.snapshot().page, 1);
  assert.equal(catalog.snapshot().shelves.length, 1);
  catalog.command("open", site + "/charts");
  await settle();
  assert.match(catalog.snapshot().error, /Could not load this page/);
  assert.equal(catalog.snapshot().loading, false);
});
