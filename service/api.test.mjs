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
  assert.equal(first.playlists[0].url, site + "/playlist?list=abc123");
  assert.equal(first.shelves[0].cards[0].title, "Example");
  const n = calls.length;
  for (const action of ["library", "explore", "home"]) {
    catalog.command(action, "");
    await settle();
    assert.equal(catalog.snapshot().view, action);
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
  assert.deepEqual(calls.map(({ path, body }) => body.browseId ?? path), ["FEmusic_home", "FEmusic_explore"]);
});

test("late searches and suggestions cannot replace newer results", async () => {
  const { catalog, pending } = app();
  for (const word of ["first", "last"]) catalog.command("search", word);
  await settle();
  pending.get("last")({});
  await settle();
  pending.get("first")({});
  await settle();
  assert.equal(catalog.snapshot().heading, "last");
  catalog.command("suggest", "old");
  catalog.command("suggest", "");
  await settle();
  pending.get("old")({ contents: [{ searchSuggestionsSectionRenderer: { contents: [
    { searchSuggestionRenderer: { suggestion: "Old suggestion" } },
  ] } }] });
  await settle();
  assert.equal(catalog.snapshot().suggestions.length, 0);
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
  // Going back shows everything that was loaded.
  catalog.command("explore");
  catalog.command("back");
  await settle();
  assert.deepEqual(names(), ["One", "Two", "Three"]);
  assert.equal(calls.filter(({ body }) => body.continuation).length, 2);
});

test("each accepted navigation counts one page", async () => {
  const { catalog } = app({ revision: 4 });
  const page = () => catalog.snapshot().page;
  assert.equal(page(), 5);
  await settle();
  catalog.command("library", "albums");
  assert.equal(page(), 6);
  catalog.command("open", site + "/playlist?list=abc");
  assert.equal(page(), 7);
  assert.equal(catalog.command("forward"), false);
  assert.equal(catalog.command("mood", "Missing"), false);
  assert.equal(page(), 7);
  catalog.command("back");
  catalog.command("refresh");
  assert.equal(page(), 9);
  assert.equal(catalog.revision, 9);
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
  catalog.command("charts");
  await settle();
  assert.match(catalog.snapshot().error, /Could not load this page/);
  assert.equal(catalog.snapshot().loading, false);
});
