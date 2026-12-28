import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { openTracks } from "./track.mjs";

const root = "https://music.youtube.com/watch?v=";
const tracks = ["a", "b", "c", "d"].map(title => ({
  title, subtitle: "Artist • Album", kind: "track", url: root + title.repeat(11), cover: "",
}));
const [a, b, c, d] = tracks;
const names = player => Array.from(player.snapshot().queue, item => item.title);

function fixture() {
  const calls = [];
  const player = openTracks((path, body, options) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    calls.push({ path, body: structuredClone(body), options, resolve, reject });
    return promise;
  });
  return { ...player, calls };
}

function nextResponse(...items) {
  const contents = items.map(({ url, title }) => ({
    playlistPanelVideoRenderer: { videoId: new URL(url).searchParams.get("v"), title: { simpleText: title } },
  }));
  const tabs = [
    { tabRenderer: { content: { musicQueueRenderer: { content: { playlistPanelRenderer: { contents } } } } } },
    { tabRenderer: { endpoint: { browseEndpoint: { browseId: "MPLYt_words" } } } },
  ];
  return { contents: { singleColumnMusicWatchNextResultsRenderer: {
    tabbedRenderer: { watchNextTabbedResultsRenderer: { tabs } },
  } } };
}

test("open validates one watch ID, starts immediately and only enriches the current song", async () => {
  const p = fixture();
  for (const bad of [a.url.replace(".com", ".com.invalid"), a.url + "&v=" + "b".repeat(11), root + "short", root + "a#x", ""]) {
    assert.equal(p.command("open", bad, tracks), false);
  }
  assert.equal(p.command("play", "", []), false);
  assert.equal(p.command("like"), false);
  assert.equal(p.calls.length, 0);
  assert.equal(p.command("open", a.url, tracks), true);
  assert.equal(p.snapshot().artist, "Artist");
  assert.equal(p.snapshot().playSerial, 1);
  p.command("open", b.url);
  assert.equal(p.snapshot().videoId, "b".repeat(11));
  assert.equal(p.calls[1].path, "/next");
  assert.deepEqual(p.calls[1].body, { videoId: "b".repeat(11), playlistId: "RDAMVM" + "b".repeat(11) });
  p.calls[1].resolve(nextResponse(b, c));
  p.calls[0].resolve(nextResponse(a, d));
  await settle();
  assert.deepEqual(names(p), ["b", "c"]);
  assert.equal(p.snapshot().title, "b");
  assert.equal(p.snapshot().playSerial, 2);
  assert.equal(p.calls.length, 2);
});

test("manual edits take precedence over late queue responses", async () => {
  const p = fixture();
  p.command("radio", a.url, tracks);
  assert.ok(p.command("add", b.url, tracks));
  assert.equal(p.command("add", b.url + "&list=x", tracks), false);
  p.command("add", c.url, tracks);
  p.command("nextInQueue", c.url);
  assert.deepEqual(names(p), ["a", "c", "b"]);
  p.calls[0].resolve(nextResponse(a, d));
  await settle();
  p.command("remove", b.url);
  assert.deepEqual(names(p), ["a", "c"]);
  assert.equal(p.snapshot().playSerial, 1);
  p.command("next");
  p.command("remove", a.url);
  p.command("remove", c.url);
  p.calls[1].resolve(nextResponse(c, d));
  await settle();
  assert.deepEqual(names(p), []);
  assert.equal(p.snapshot().title, "c");
  assert.equal(p.snapshot().playSerial, 2);
  assert.equal(p.snapshot().canNext, false);
  assert.equal(p.command("ended"), false);
});

test("shelf order, shuffle, repeat, skip, and completed playback only change serial on play", () => {
  const p = fixture();
  p.command("play", "", [a, b, c, { url: "https://music.youtube.com/browse/not-a-song" }]);
  p.command("shuffle");
  assert.equal(p.snapshot().shuffle, true);
  assert.equal(names(p)[0], "a");
  p.command("shuffle");
  assert.deepEqual(names(p), ["a", "b", "c"]);
  p.command("repeat");
  assert.equal(p.snapshot().repeat, "all");
  assert.equal(p.snapshot().playSerial, 1);
  p.command("previous");
  assert.equal(p.snapshot().title, "c");
  p.command("ended");
  assert.equal(p.snapshot().title, "a");
  p.command("repeat");
  p.command("ended");
  assert.equal(p.snapshot().title, "a");
  assert.equal(p.snapshot().playSerial, 4);
  p.command("next");
  assert.equal(p.snapshot().title, "b");
  assert.equal(p.snapshot().playSerial, 5);
  p.command("repeat");
  p.command("remove", b.url);
  p.command("ended");
  assert.equal(p.snapshot().title, "c");
});

test("lyrics load once on demand, as the phone app, and cannot cross tracks", async () => {
  const p = fixture();
  p.command("open", a.url, tracks);
  p.command("lyrics");
  p.command("lyrics");
  assert.equal(p.snapshot().reading, true);
  p.calls[0].resolve(nextResponse(a, b));
  await settle();
  assert.equal(p.calls.length, 2);
  assert.deepEqual([p.calls[1].path, p.calls[1].body, p.calls[1].options], ["/browse", { browseId: "MPLYt_words" }, { phone: true }]);
  const contents = [{ musicDescriptionShelfRenderer: { description: "Test fixture" } }];
  p.calls[1].resolve({ contents: { sectionListRenderer: { contents } } });
  await settle();
  assert.deepEqual(p.snapshot().lyrics, [{ at: -1, text: "Test fixture" }]);
  assert.equal(p.snapshot().reading, false);
  p.command("lyrics");
  p.command("next");
  p.calls[2].resolve(nextResponse(b));
  await settle();
  p.command("lyrics");
  await settle();
  p.command("open", a.url, tracks);
  p.calls[3].reject(new Error("late reply"));
  await settle();
  assert.deepEqual(p.snapshot().lyrics, []);
  assert.equal(p.snapshot().reading, false);
  assert.equal(p.snapshot().error, undefined);
});

test("any song can be liked, and a failure changes nothing", async () => {
  const p = fixture();
  p.command("play", "", [a, b]);
  assert.equal(p.command("like", b.url), true);
  assert.equal(p.command("like", b.url), false);
  assert.equal(p.rated(b).liked, undefined);
  assert.deepEqual([p.calls[1].path, p.calls[1].body], ["/like/like", { target: { videoId: "b".repeat(11) } }]);
  p.calls[1].resolve({});
  await settle();
  assert.equal(p.snapshot().queue[1].liked, true);
  p.command("unlike", b.url);
  assert.equal(p.calls[2].path, "/like/removelike");
  p.calls[2].reject(new Error("no"));
  await settle();
  assert.equal(p.rated(b).liked, true);
  assert.match(p.snapshot().error, /like/);
  assert.equal(p.snapshot().playSerial, 1);
});

test("the song to prepare follows the queue, repeat and removals", () => {
  const p = fixture();
  assert.equal(p.upcoming(), "");
  p.command("play", "", [a, b, c]);
  assert.equal(p.upcoming(), "b".repeat(11));
  p.command("remove", b.url);
  assert.equal(p.upcoming(), "c".repeat(11));
  p.command("remove", a.url);
  assert.equal(p.upcoming(), "c".repeat(11));
  p.command("next");
  assert.equal(p.upcoming(), "");
  p.command("repeat");
  assert.equal(p.upcoming(), "c".repeat(11));
  p.command("repeat");
  assert.equal(p.upcoming(), "");
});

test("the songs around the playing one follow its row, not its name", () => {
  const p = fixture();
  assert.deepEqual(p.nearby(), { previous: "", after: [] });
  p.command("play", "", [a, b, a, c, b]);
  p.command("next");
  p.command("next");
  assert.deepEqual([p.nearby().previous, p.upcoming(), p.nearby().after], ["b".repeat(11), "c".repeat(11), ["b".repeat(11)]]);
});

test("remote modes set an exact value and track details keep the album", async () => {
  const p = fixture();
  p.command("play", "", tracks);
  assert.equal(p.snapshot().canNext, true);
  assert.equal(p.snapshot().album, "Album");
  const answer = nextResponse(a);
  const [tab] = answer.contents.singleColumnMusicWatchNextResultsRenderer.tabbedRenderer.watchNextTabbedResultsRenderer.tabs;
  const [row] = tab.tabRenderer.content.musicQueueRenderer.content.playlistPanelRenderer.contents;
  row.playlistPanelVideoRenderer.longBylineText = { runs: [
    { text: "Artist • " }, { text: "New album", navigationEndpoint: { browseEndpoint: { browseId: "MPREabc" } } },
  ] };
  p.calls[0].resolve(answer);
  await settle();
  assert.equal(p.snapshot().album, "New album");
  p.command("shuffle", "on");
  const shuffled = names(p);
  p.command("shuffle", "on");
  assert.equal(p.snapshot().shuffle, true);
  assert.deepEqual(names(p), shuffled);
  p.command("shuffle", "off");
  assert.deepEqual(names(p), ["a", "b", "c", "d"]);
  for (const mode of ["one", "one", "all", "off"]) {
    p.command("repeat", mode);
    assert.equal(p.snapshot().repeat, mode);
  }
});

test("a pressed row owns the order, including repeats, instead of radio or the old queue", async () => {
  const p = fixture();
  p.command("open", a.url, [a, b, c]);
  assert.equal(p.upcoming(), "b".repeat(11));
  p.calls[0].resolve(nextResponse({ ...a, title: "Details" }, d));
  await settle();
  assert.equal(p.snapshot().title, "Details");
  p.command("ended");
  assert.equal(p.snapshot().title, "b");
  const second = { ...b, row: 42 };
  p.command("open", b.url, [b, c, second, a], 42);
  assert.equal(p.upcoming(), "a".repeat(11));
  p.command("previous");
  assert.equal(p.snapshot().title, "c");
  p.command("jump", b.url, [], 42);
  p.command("ended");
  assert.equal(p.snapshot().title, "a");
  assert.equal(p.command("ended"), false);
  p.command("remove", b.url, [], 42);
  assert.deepEqual(names(p), ["b", "c", "a"]);
  p.command("radio", b.url + "&list=other", tracks);
  assert.equal(p.calls.at(-1).body.playlistId, "RDAMVMbbbbbbbbbbb");
  p.calls.at(-1).resolve(nextResponse(b, d));
  await settle();
  assert.deepEqual(names(p), ["b", "d"]);
});

test("edits and new batches survive shuffle, including removal of the playing row", () => {
  const p = fixture();
  p.command("play", "", [a, b, c]);
  p.command("shuffle", "on");
  p.command("jump", b.url);
  p.command("nextInQueue", a.url);
  p.command("add", d.url, [d]);
  p.command("shuffle", "off");
  assert.deepEqual(names(p), ["b", "a", "c", "d"]);
  p.command("remove", b.url);
  p.command("nextInQueue", c.url);
  p.command("ended");
  assert.equal(p.snapshot().title, "c");
  p.command("ended");
  assert.equal(p.snapshot().title, "a");
});

test("a failed song skips even on repeat one, stale failures and a full failed lap stop", () => {
  const p = fixture();
  p.command("play", "", [a, b, c]);
  p.command("repeat", "one");
  p.command("failed", "aaaaaaaaaaa");
  assert.equal(p.snapshot().title, "b");
  assert.equal(p.command("failed", "aaaaaaaaaaa"), false);
  assert.equal(p.command("ended", "aaaaaaaaaaa"), false);
  p.command("repeat", "all");
  p.command("failed", "bbbbbbbbbbb");
  assert.equal(p.snapshot().title, "c");
  assert.equal(p.command("failed", "ccccccccccc"), false);
  assert.equal(p.snapshot().playSerial, 3);
  p.command("ended");
  assert.equal(p.snapshot().title, "a");
});

test("details for a selected song past the first 80 panel rows still arrive without changing the list", async () => {
  const p = fixture();
  p.command("open", c.url, [c, b]);
  const reply = nextResponse(...Array(100).fill(a), { ...c, title: "Full title" });
  const [tab] = reply.contents.singleColumnMusicWatchNextResultsRenderer.tabbedRenderer.watchNextTabbedResultsRenderer.tabs;
  tab.tabRenderer.content.musicQueueRenderer.content.playlistPanelRenderer.contents.at(-1).playlistPanelVideoRenderer.lengthText = "3:01";
  p.calls[0].resolve(reply);
  await settle();
  assert.equal(p.snapshot().duration, 181);
  assert.deepEqual(names(p), ["Full title", "b"]);
});
