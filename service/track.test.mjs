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
  p.command("open", a.url, tracks);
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
  assert.equal(p.command("ended"), false);
});

test("shelf order, shuffle, repeat, skip, and completed playback only change serial on play", () => {
  const p = fixture();
  p.command("play", "", [a, b, c, a, { url: "https://music.youtube.com/browse/not-a-song" }]);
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
