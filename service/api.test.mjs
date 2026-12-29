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

function app({ answer = () => undefined } = {}) {
  const calls = [];
  const pending = new Map();
  const catalog = openCatalog({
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
  }, { retry: 5 });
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
  // The full search adds rows below the ones already showing.
  waiting.get("search new")(answer("Best", "Newest"));
  await settle();
  assert.deepEqual([names(), catalog.snapshot().finding], [["Newest", "Best"], false]);
  // Typing the same words again needs no new search and keeps the order.
  catalog.command("find", "");
  assert.deepEqual(names(), []);
  catalog.command("find", "new");
  await settle();
  assert.deepEqual(names(), ["Newest", "Best"]);
  catalog.command("find", "old");
  await settle();
  assert.deepEqual(names(), ["Old"]);
});

test("asking for the same words again keeps the answer on screen, and tries again after a failure", async () => {
  let broken = false;
  const { catalog, calls } = app({ answer: (path, body) => {
    if (broken && path === "/search") throw new Error("no");
    if (body.query || body.input) return answer("One", "Two");
  } });
  const names = () => catalog.snapshot().found.map(({ title }) => title);
  catalog.command("find", "word");
  await settle();
  assert.deepEqual(names(), ["One", "Two"]);
  catalog.command("find", "word ");
  assert.deepEqual([names(), catalog.snapshot().finding], [["One", "Two"], false]);
  broken = true;
  catalog.command("find", "other");
  await settle();
  assert.match(catalog.snapshot().error, /Could not search/);
  broken = false;
  const n = calls.length;
  catalog.command("find", "other");
  await settle();
  assert.ok(calls.slice(n).some(({ path }) => path === "/search"));
  assert.equal(catalog.snapshot().error, "");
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
  const { catalog } = app();
  const page = () => catalog.snapshot().page;
  assert.equal(page(), 1);
  await settle();
  catalog.command("open", site + "/library/albums");
  assert.equal(page(), 2);
  catalog.command("open", site + "/playlist?list=abc");
  assert.equal(page(), 3);
  assert.equal(catalog.command("open", site + "/library/unknown"), false);
  // Looking something up, warming a page and playing one stay on the same page.
  catalog.command("find", "word");
  catalog.command("warm", site + "/playlist?list=other");
  catalog.command("play", site + "/playlist?list=other");
  assert.equal(page(), 3);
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

test("History is fresh, groups days, merges recent plays by video and queues from the chosen row", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const day = (title, ...songs) => ({ musicShelfRenderer: { title, contents: answer(...songs).contents } });
  const reports = [];
  let visits = 0;
  const catalog = openCatalog({
    async request(path, body = {}) {
      if (body.browseId === "FEmusic_home") return answer("First", "Second");
      if (body.browseId === "FEmusic_history") {
        visits++;
        const contents = [day("Today", ...visits < 3 ? ["Third"] : ["Second", "First", "Third"])];
        if (visits === 1) contents.push(day("Yesterday", "First"));
        return { contents: { sectionListRenderer: { contents, continuations: next(visits === 3 && "older") } } };
      }
      if (body.continuation === "older") {
        return { continuationContents: { sectionListContinuation: { contents: [
          day("Today", "Fourth"), day("Yesterday", "Fifth", "Sixth"),
        ] } } };
      }
      return {};
    },
    async reportPlay(id) { reports.push(id); throw new Error("Offline"); },
  });
  await settle();
  const days = () => catalog.snapshot().shelves.map(shelf => [shelf.name, ...shelf.cards.map(card => card.title)]);
  const [first, second] = catalog.snapshot().shelves[0].cards;
  catalog.command("open", first.url);
  catalog.command("listening", "First000000");
  catalog.command("warm", site + "/history");
  assert.equal(visits, 1);
  catalog.command("open", site + "/history");
  assert.deepEqual(days(), [["Today", "First", "Third"], ["Yesterday", "First"]]);
  assert.deepEqual(reports, []);
  await settle();
  assert.deepEqual(days(), [["Today", "First", "Third"], ["Yesterday", "First"]]);
  catalog.command("played", "First000000");
  catalog.command("home");
  await settle();
  t.mock.timers.tick(30_000);
  catalog.command("open", second.url);
  catalog.command("listening", "Second00000");
  catalog.command("open", site + "/history");
  await settle();
  assert.deepEqual(days(), [["Today", "Second", "First", "Third"]]);
  catalog.command("abandoned", "Second00000");
  assert.deepEqual(days(), [["Today", "First", "Third"]]);
  catalog.command("listening", "Second00000");
  t.mock.timers.tick(30_000);
  catalog.command("played", "Second00000");
  catalog.command("open", site + "/history");
  await settle();
  assert.equal(visits, 3);
  assert.deepEqual(reports, ["First000000", "Second00000"]);
  assert.equal(catalog.snapshot().error, "");
  assert.deepEqual(days(), [["Today", "Second", "First", "Third", "Fourth"], ["Yesterday", "Fifth", "Sixth"]]);
  catalog.command("more");
  await settle();
  assert.deepEqual(days(), [["Today", "Second", "First", "Third", "Fourth"], ["Yesterday", "Fifth", "Sixth"]]);
  const url = catalog.snapshot().shelves[0].cards[2].url;
  assert.ok(catalog.command("open", url));
  assert.deepEqual(catalog.snapshot().queue.map(item => item.title), ["Second", "First", "Third", "Fourth", "Fifth", "Sixth"]);
  catalog.command("next");
  assert.equal(catalog.snapshot().title, "Fourth");
  catalog.close();
});

const playlist = name => site + "/playlist?list=" + name;
const titles = catalog => catalog.snapshot().queue.map(card => card.title);
const listAnswer = (titles, token) => ({ contents: [{ musicPlaylistShelfRenderer: {
  contents: answer(...titles).contents, continuations: next(token),
} }] });

test("Back can play a saved row before the new page answers, even with a shared song", async () => {
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_home") return answer("A", "Shared", "C");
    if (body.browseId === "VLother") return answer("Shared", "D");
  } });
  await settle();
  const shared = catalog.snapshot().shelves[0].cards[1];
  catalog.command("open", playlist("other"));
  await settle();
  catalog.command("open", shared.url);
  assert.deepEqual(titles(catalog), ["Shared", "D"]);
  catalog.command("home");
  catalog.command("open", shared.url, shared.row);
  assert.equal(catalog.upcoming(), "C0000000000");
  await settle();
  assert.deepEqual(titles(catalog), ["A", "Shared", "C"]);
  assert.equal(catalog.snapshot().playingFrom, site + "/");
  catalog.command("previous");
  assert.equal(catalog.snapshot().title, "A");
});

test("an unfinished batch resumes a waiting end after navigation, before repeat or an appended song", async () => {
  const late = Promise.withResolvers();
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "VLlong") return listAnswer(["One", "Two"], "more");
    if (body.continuation === "more") return late.promise;
  } });
  catalog.command("play", playlist("long"));
  await settle();
  catalog.command("find", "other");
  catalog.command("open", site + "/charts");
  await settle();
  catalog.command("add", site + "/watch?v=sample00001");
  catalog.command("repeat", "all");
  catalog.command("next");
  catalog.command("ended");
  assert.equal(catalog.snapshot().title, "Two");
  late.resolve(listAnswer(["Three"]));
  await settle();
  assert.equal(catalog.snapshot().title, "Three");
  assert.deepEqual(titles(catalog), ["One", "Two", "Three", "Example"]);
  assert.equal(catalog.upcoming(), "sample00001");
});

test("scroll and autoplay share a single continuation and late answers cannot change another queue", async () => {
  const late = Promise.withResolvers();
  const { catalog, calls } = app({ answer: (_, body) => {
    if (body.browseId === "VLslow") return listAnswer(["A"], "slow");
    if (body.continuation === "slow") return late.promise;
    if (body.browseId === "VLfast") return answer("A", "B");
  } });
  catalog.command("open", playlist("slow"));
  await settle();
  catalog.command("open", catalog.snapshot().shelves[0].cards[0].url);
  catalog.command("more");
  catalog.command("ended");
  catalog.command("play", playlist("fast"));
  await settle();
  late.resolve(answer("C"));
  await settle();
  assert.equal(calls.filter(call => call.body.continuation === "slow").length, 1);
  assert.deepEqual(titles(catalog), ["A", "B"]);
  assert.equal(catalog.snapshot().playingFrom, playlist("fast"));
});

test("a thousand songs stay playable with a small update around the selected occurrence", async () => {
  const songs = Array.from({ length: 1200 }, (_, i) => "S" + String(i).padStart(4, "0"));
  const { catalog } = app({ answer: (_, body) => body.browseId === "VLbig" && listAnswer(songs) });
  catalog.command("open", playlist("big"));
  await settle();
  assert.ok(catalog.snapshot().more);
  for (let i = 200; i <= 1000; i += 200) catalog.command("more", String(i));
  const last = catalog.snapshot().shelves[0].cards.at(-2);
  assert.equal(last.title, "S1198");
  catalog.command("open", last.url, last.row);
  assert.equal(catalog.snapshot().title, "S1198");
  assert.ok(titles(catalog).length <= 80 && titles(catalog).includes("S1198"));
  catalog.command("ended");
  assert.equal(catalog.snapshot().title, "S1199");
  assert.equal(catalog.command("ended"), false);
  catalog.command("repeat", "all");
  catalog.command("ended");
  assert.equal(catalog.snapshot().title, "S0000");
});

test("scrolling at exactly 200 can fetch a new batch and join it to the page and queue", async () => {
  const first = Array.from({ length: 100 }, (_, i) => "A" + String(i).padStart(3, "0"));
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "VLscroll") return listAnswer(first, "second");
    if (body.continuation === "second") return listAnswer(first, "third");
    if (body.continuation === "third") return listAnswer(["Last"]);
  } });
  catalog.command("open", playlist("scroll"));
  await settle();
  const cards = catalog.snapshot().shelves[0].cards;
  catalog.command("open", cards[0].url, cards[0].row);
  catalog.command("more", "200");
  await settle();
  const snapshot = catalog.snapshot();
  assert.equal(snapshot.offset, 200);
  assert.equal(snapshot.join, true);
  assert.equal(snapshot.shelves[0].cards[0].title, "Last");
  catalog.command("jump", cards[199].url, cards[199].row);
  assert.equal(catalog.upcoming(), "Last0000000");
});

test("playing a page name continues through an opening group with no songs", async () => {
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_charts") return listAnswer([], "songs");
    if (body.continuation === "songs") return answer("Start", "Next");
  } });
  catalog.command("play", site + "/charts");
  await settle();
  assert.deepEqual(titles(catalog), ["Start", "Next"]);
});

test("a recent History row can start while the page is loading and keep its order after leaving", async () => {
  const late = Promise.withResolvers();
  const { catalog } = app({ answer: (_, body) => body.browseId === "FEmusic_history" && late.promise });
  await settle();
  catalog.command("open", catalog.snapshot().shelves[0].cards[0].url);
  catalog.command("played", "sample00001");
  catalog.command("open", site + "/history");
  const recent = catalog.snapshot().shelves[0].cards[0];
  catalog.command("open", recent.url, recent.row);
  catalog.command("ended");
  catalog.command("home");
  late.resolve(answer("Other", "Older"));
  await settle();
  assert.deepEqual(titles(catalog), ["Example", "Other", "Older"]);
  assert.equal(catalog.snapshot().title, "Other");
});

test("a row pressed as its History preview becomes permanent still plays History, never radio", async () => {
  const { catalog } = app({ answer: (_, body) => body.browseId === "FEmusic_history" && answer("Other", "Older") });
  await settle();
  catalog.command("open", catalog.snapshot().shelves[0].cards[0].url);
  catalog.command("listening", "sample00001");
  catalog.command("open", site + "/history");
  await settle();
  const recent = catalog.snapshot().shelves[0].cards[0];
  catalog.command("played", "sample00001");
  catalog.command("open", recent.url, recent.row);
  assert.deepEqual(titles(catalog), ["Example", "Other", "Older"]);
});

test("a row from Back or a local search can still be put next before the helper's page changes", async () => {
  const { catalog } = app({ answer: (_, body) => body.browseId === "FEmusic_home" && answer("One", "Two") });
  await settle();
  const second = catalog.snapshot().shelves[0].cards[1];
  catalog.command("play", playlist("other"));
  catalog.command("open", site + "/charts");
  await settle();
  catalog.command("home");
  assert.ok(catalog.command("nextInQueue", second.url, second.row));
  assert.equal(catalog.upcoming(), "Two00000000");
});

test("menu lists keep the window intact and play the exact occurrence, queue and radio", async () => {
  const { catalog, calls } = app({ answer(path, body) {
    if (body.browseId === "VLmix") return listAnswer(["Same", "First", "Same", "Last"]);
    if (body.browseId === "FEmusic_home") return answer("Same", "Window");
    if (body.query) return answer(body.query, "Other");
    if (path === "/next") return { continuationContents: { playlistPanelContinuation: { contents: [
      { playlistPanelVideoRenderer: { title: "Radio", videoId: "radio000001" } },
    ] } } };
  } });
  catalog.command("find", "Window");
  await settle();
  const window = () => {
    const { view, page, shelves, query, found, offset, loading } = catalog.snapshot();
    return { view, page, shelves, query, found, offset, loading };
  };
  const before = window();
  catalog.command("menuList", playlist("mix"), 1);
  await settle();
  const { found } = catalog.takeMenu();
  catalog.command("play", playlist("mix"));
  await settle();
  assert.equal(catalog.upcoming(), "First000000");
  assert.equal(calls.filter(c => c.body.browseId === "VLmix").length, 1);
  catalog.command("open", found[2].url, found[2].row);
  assert.equal(catalog.upcoming(), "Last0000000");
  catalog.command("next");
  assert.equal(catalog.snapshot().title, "Last");
  catalog.command("jump", found[1].url, found[1].row);
  assert.equal(catalog.upcoming(), "Same0000000");
  catalog.command("menuFind", "Same", 2);
  await settle();
  const result = catalog.takeMenu().found[0];
  catalog.command("radio", result.url, result.row);
  assert.equal(calls.at(-1).body.playlistId, "RDAMVMSame0000000");
  await settle();
  assert.equal(catalog.upcoming(), "radio000001");
  assert.deepEqual(window(), before);
});

test("late menu replies cannot replace a newer list, search or a closed session", async () => {
  const late = Promise.withResolvers();
  const { catalog } = app({ answer(_, body) {
    if (body.query === "old" || body.browseId === "VLslow") return late.promise;
    if (body.query === "now") return answer("Now");
    if (body.browseId === "VLlong") return listAnswer(Array.from({ length: 41 }, (_, i) => "A" + i), "next");
    if (body.continuation) return listAnswer(["Last"]);
  } });
  catalog.command("menuFind", "old", 1);
  catalog.command("menuList", playlist("slow"), 2);
  catalog.command("menuFind", "now", 3);
  await settle();
  late.resolve(answer("Old"));
  await settle();
  assert.equal(catalog.takeMenu().found[0].title, "Now");
  catalog.command("menuList", playlist("long"), 4);
  await settle();
  const first = catalog.takeMenu();
  assert.equal(first.more, true);
  catalog.command("menuMore", String(first.found.length), 4);
  await settle();
  const second = catalog.takeMenu();
  assert.equal(second.found[0].title, "A40");
  catalog.command("menuMore", "41", 4);
  await settle();
  const last = catalog.takeMenu();
  assert.equal(last.found[0].title, "Last");
  catalog.command("open", second.found[0].url, second.found[0].row);
  assert.equal(catalog.upcoming(), "Last0000000");
  catalog.command("menuFind", "now", 5);
  catalog.close();
  await settle();
  assert.equal(catalog.takeMenu(), undefined);
});

const historyUrl = site + "/history";
const historyPage = (songs, token) => ({ contents: { sectionListRenderer: {
  contents: [{ musicShelfRenderer: { title: "Today", contents: answer(...songs).contents } }],
  continuations: next(token),
} } });

test("History has 384 plays ready on the opening command, including the continuation", async () => {
  const songs = Array.from({ length: 384 }, (_, i) => "S" + String(i).padStart(4, "0"));
  const { catalog, calls } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_history") return historyPage(songs.slice(0, 200), "older");
    if (body.continuation === "older") return historyPage(songs.slice(200));
  } });
  await settle();
  catalog.command("open", historyUrl);
  const first = catalog.snapshot();
  assert.equal(first.shelves[0]?.cards.length, 200);
  assert.ok(!first.loading && first.more);
  catalog.command("more", "200");
  const last = catalog.snapshot();
  assert.equal(last.offset, 200);
  assert.ok(last.join && !last.more);
  assert.equal(last.shelves[0].cards.at(-1).title, "S0383");
  assert.equal(calls.filter(c => c.body.continuation === "older").length, 1);
});

test("History waits for Home, joins a cold open and shows the first part before the rest", async () => {
  const start = Promise.withResolvers(), first = Promise.withResolvers(), second = Promise.withResolvers();
  const { catalog, calls } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_home") return start.promise;
    if (body.browseId === "FEmusic_history") return first.promise;
    if (body.continuation === "old") return second.promise;
  } });
  const requests = () => calls.filter(c => c.body.browseId === "FEmusic_history").length;
  await settle();
  assert.equal(requests(), 0);
  start.resolve(home);
  await settle();
  assert.equal(requests(), 1);
  catalog.command("open", historyUrl);
  catalog.command("open", historyUrl);
  assert.equal(requests(), 1);
  first.resolve(historyPage(["Here"], "old"));
  await settle();
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "Here");
  catalog.command("more", "1");
  second.resolve(historyPage(["Earlier"]));
  await settle();
  assert.equal(calls.filter(c => c.body.continuation === "old").length, 1);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "Earlier");
});

test("a quiet refresh keeps both the saved and new History rows playable in order", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const fresh = Promise.withResolvers();
  let visits = 0;
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_history") return ++visits === 1 ? historyPage(["A", "B", "C"]) : fresh.promise;
  } });
  await settle();
  t.mock.timers.tick(30_000);
  catalog.command("open", historyUrl);
  catalog.command("open", historyUrl);
  const saved = catalog.snapshot();
  const b = saved.shelves[0].cards[1];
  assert.equal(visits, 2);
  fresh.resolve(historyPage(["New", "B", "A"]));
  await settle();
  const current = catalog.snapshot();
  assert.equal(current.page, saved.page);
  assert.equal(current.shelves[0].cards[0].title, "New");
  const nextB = current.shelves[0].cards[1];
  assert.notEqual(nextB.row, b.row);
  for (const [card, next] of [[b, "C"], [nextB, "A"]]) {
    catalog.command("open", card.url, card.row);
    assert.equal(catalog.snapshot().playingRow, card.row);
    catalog.command("next");
    assert.equal(catalog.snapshot().title, next);
  }
  catalog.command("more", "2", saved.historyId);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "C");
  catalog.command("open", historyUrl);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "New");
});

test("an offline refresh or failed continuation leaves the complete History on screen", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  let visits = 0;
  const { catalog } = app({ answer: (_, body) => {
    if (body.continuation === "broken") throw new Error();
    if (body.browseId !== "FEmusic_history") return;
    if (++visits === 1) return historyPage(["Old", "Older"]);
    if (visits === 2) throw new Offline();
    return historyPage(["New"], "broken");
  } });
  await settle();
  catalog.command("open", historyUrl);
  const saved = catalog.snapshot();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(30_000);
    catalog.command("open", historyUrl);
    await settle();
    const data = catalog.snapshot();
    assert.deepEqual(data.shelves, saved.shelves);
    assert.ok(!data.error && !data.loading);
  }
  assert.equal(visits, 3);
});

test("a burst of reports and opens schedules one follow-up and never polls", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  let visits = 0;
  const catalog = openCatalog({
    async request(path, body = {}) {
      if (body.browseId === "FEmusic_history") return historyPage([++visits === 1 ? "A" : "B"]);
      return answer("B");
    },
    async reportPlay() {},
  });
  await settle();
  catalog.command("open", catalog.snapshot().shelves[0].cards[0].url);
  for (let i = 0; i < 3; i++) {
    catalog.command("played", "B0000000000");
    catalog.command("open", historyUrl);
  }
  await settle();
  assert.equal(visits, 1);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "B");
  t.mock.timers.tick(30_000);
  await settle();
  t.mock.timers.tick(300_000);
  await settle();
  assert.equal(visits, 2);
  assert.deepEqual(catalog.snapshot().shelves[0].cards.map(c => c.title), ["B"]);
});

test("sign-out discards History and a late answer cannot reach either account", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const late = Promise.withResolvers();
  let visits = 0;
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_history") return ++visits === 1 ? historyPage(["Old"]) : late.promise;
  } });
  await settle();
  t.mock.timers.tick(30_000);
  catalog.command("open", historyUrl);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "Old");
  catalog.close();
  const other = app({ answer: (_, b) => b.browseId === "FEmusic_history" && historyPage(["New"]) });
  late.resolve(historyPage(["Late"]));
  await settle();
  assert.deepEqual(catalog.snapshot().shelves, []);
  other.catalog.command("open", historyUrl);
  assert.equal(other.catalog.snapshot().shelves[0].cards[0].title, "New");
});

const mixId = "VLRDTMAK5uy_nilrsVWxrKskY0ZUpVZ3zpB0u4LwWTVJ4";

test("Replay Mix prefers video ids, falls back to title and artist and never follows the mix", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const song = (id, title, subtitle) => ({ musicTwoRowItemRenderer: {
    title, subtitle, navigationEndpoint: { watchEndpoint: { videoId: id.padEnd(11, "0") } },
  } });
  let mixes = 0;
  const { catalog, calls } = app({ answer: (_, body) => {
    if (body.browseId === mixId) {
      mixes++;
      return { contents: [{ musicPlaylistShelfRenderer: { contents: [
        song("A", "Same", "Singer • Album"), song("B", "Same", "Singer"),
      ], continuations: next("endless") } }] };
    }
    if (body.browseId === "FEmusic_history") return { contents: [
      song("B", "Same", "Singer"), song("C", "Same", "Singer • Other"), song("D", "Same", "Else"),
      song("E", "Same", ""), song("F", "Other", "Singer"),
    ] };
  } });
  await settle();
  assert.equal(mixes, 1);
  catalog.command("open", historyUrl);
  assert.deepEqual(catalog.snapshot().shelves[0].cards.map(c => c.replay), [2, 1, 0, 0, 0]);
  t.mock.timers.tick(30 * 60_000 + 1);
  assert.equal(mixes, 1);
  catalog.command("open", historyUrl);
  catalog.command("open", historyUrl);
  await settle();
  assert.equal(mixes, 2);
  assert.ok(!calls.some(c => c.body.continuation === "endless"));
});

test("Replay Mix is optional and a late ranking belongs only to its account", async () => {
  const late = Promise.withResolvers();
  const listener = mix => app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_history") return historyPage(["Song"]);
    if (body.browseId === mixId) return mix();
  } }).catalog;
  const old = listener(() => late.promise);
  await settle();
  old.command("open", historyUrl);
  assert.equal(old.snapshot().shelves[0].cards[0].replay, 0);
  old.close();
  late.resolve(answer("Song"));
  for (const mix of [() => ({}), () => { throw new Error("refused"); }]) {
    const catalog = listener(mix);
    await settle();
    catalog.command("open", historyUrl);
    assert.equal(catalog.snapshot().shelves[0].cards[0].replay, 0);
    assert.equal(catalog.snapshot().error, "");
    catalog.close();
  }
  assert.deepEqual(old.snapshot().shelves, []);
});

test("a local play moves to the top without shifting a saved History continuation", async () => {
  const songs = Array.from({ length: 205 }, (_, i) => "S" + String(i).padStart(4, "0"));
  const { catalog } = app({ answer: (_, body) => {
    if (body.browseId === "FEmusic_history") return historyPage(songs);
    if (body.browseId === "FEmusic_home") return answer("New");
  } });
  await settle();
  catalog.command("open", catalog.snapshot().shelves[0].cards[0].url);
  catalog.command("open", historyUrl);
  const saved = catalog.snapshot();
  catalog.command("more", "200", saved.historyId);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "S0200");
  catalog.command("played", "New00000000");
  const current = catalog.snapshot();
  assert.equal(current.offset, 0);
  assert.equal(current.shelves[0].cards[0].title, "New");
  catalog.command("more", "200", saved.historyId);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "S0200");
  catalog.command("open", historyUrl);
  catalog.command("more", "200", current.historyId);
  assert.equal(catalog.snapshot().shelves[0].cards[0].title, "S0199");
});
