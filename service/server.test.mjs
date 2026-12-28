import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { desktop, encode, run } from "./server.mjs";
import { CONNECTION } from "./stream.mjs";
import { Offline } from "./session.mjs";

const cookie = name => ({ name, value: "synthetic", domain: ".youtube.com", path: "/", expires: -1 });
const login = [cookie("SAPISID"), cookie("LOGIN_INFO")];
const saved = { cookies: login, config: { user: "0", delegated: "", version: "1.2", visitor: "", country: "IN" } };
const loggedOut = { responseContext: { serviceTrackingParams: [{ params: [{ key: "logged_in", value: "0" }] }] } };
const song = { musicTwoRowItemRenderer: { title: "Example", navigationEndpoint: { watchEndpoint: { videoId: "sample00001" } } } };

// The app, the browser and YouTube, all pretend. The real session and catalog run in between.
function fixture({ mode = "resume", remembered = false, session, cookies = login, unread = false } = {}) {
  const f = { events: [], wanted: [], updates: [], commands: [], site: "in", api: () => ({ contents: [song] }), cookies, covers: [] };
  const user = {
    directory: "/temporary/music", session: "/temporary/session", remembered,
    remember() { f.events.push("remember"); this.remembered = true; },
    forget() { this.remembered = false; },
    retire() { f.events.push("retire"); },
  };
  let quit = false;
  let nudge = () => {};
  let heard = Promise.withResolvers();
  // Like the app's listener: an empty request is held until there is a command or another request.
  // By then the app has already read the last update, unless `unread` says it never does.
  async function sync(body) {
    nudge();
    if (quit) throw new Error("App closed");
    if (body !== "{}") {
      f.updates.push(JSON.parse(body));
      heard.resolve();
      heard = Promise.withResolvers();
      return { action: "", value: "", unread: true };
    }
    if (!f.commands.length) await Promise.race([new Promise(resolve => { nudge = resolve; }), delay(1000, undefined, { ref: false })]);
    if (quit) throw new Error("App closed");
    return { action: "", value: "", ...f.commands.shift(), unread };
  }
  async function transport(url, { method, body }) {
    if (f.site === "offline") throw new TypeError("fetch failed");
    if (method === "POST") return Response.json(await f.api(new URL(url).pathname.replace("/youtubei/v1", ""), JSON.parse(body)));
    const signedIn = f.site === "in";
    return new Response(`ytcfg.set(${JSON.stringify({ LOGGED_IN: signedIn, SESSION_INDEX: "0", DATASYNC_ID: "user||" })});`);
  }
  f.browser = async ({ onLogin }) => {
    if (f.cookies.some(c => c.name === "LOGIN_INFO")) onLogin?.();
    return "";
  };
  f.send = (action, value = "", row = 0) => { f.commands.push({ action, value, row }); nudge(); };
  f.quit = () => { quit = true; nudge(); };
  f.until = async check => {
    for (let seen = 0; ; ) {
      for (; seen < f.updates.length; seen++) if (check(f.updates[seen])) return f.updates[seen];
      const settled = await Promise.race([heard.promise.then(() => true), delay(2000, false, { ref: false })]);
      assert.ok(settled, "the expected update never came: " + JSON.stringify(f.updates.map(u => u.session ?? u.view)));
    }
  };
  f.start = () => run({ mode, sync }, {
    profile: () => user, hasLogin: () => !!f.existing,
    vault: () => ({
      load: async () => session,
      save: async value => { assert.ok(value.cookies.length); f.events.push("save"); },
      clear: async () => { f.events.push("clear"); if (f.stuck) throw new Error("locked"); },
    }),
    find: () => f.missing ? null : f.executable ?? "/usr/bin/microsoft-edge",
    login: async (_, directory, options) => {
      f.events.push("login");
      assert.equal(directory, user.directory);
      return f.browser(options);
    },
    cookies: async (_, directory, options) => {
      f.events.push("read");
      f.renew = options.renew;
      return f.read ? f.read(options) : f.cookies;
    },
    audio: async () => ({ base: "http://127.0.0.1:9/key/", play: id => f.events.push("play " + id), want: songs => f.wanted.push(songs.map(({ id, audio }) => id + (audio ? "+" : ""))), info: () => f.info, close: () => f.events.push("audio closed") }),
    artwork: () => ({ take: () => f.covers.splice(0, 1), close() {} }),
    transport, retry: 5,
  });
  f.user = user;
  return f;
}
const loaded = update => update.view && !update.loading;

test("a saved session opens Home without a browser", async () => {
  const f = fixture({ session: saved });
  const running = f.start();
  const home = await f.until(loaded);
  assert.equal(home.session, undefined);
  assert.equal(home.audio, "http://127.0.0.1:9/key/");
  assert.equal(home.shelves[0].cards[0].title, "Example");
  f.quit();
  await running;
  assert.ok(!f.events.includes("read") && !f.events.includes("login"));
});

test("an existing login without a saved session is read without a sign-in window", async () => {
  const f = fixture({ remembered: true });
  const running = f.start();
  await f.until(loaded);
  f.quit();
  await running;
  assert.deepEqual(f.events.slice(0, 3), ["read", "remember", "save"]);
  assert.ok(!f.updates.some(({ session }) => session === "login"));
});

test("a new user stays idle, and sign-in needs no extra step", async () => {
  const idle = fixture();
  await idle.start();
  assert.deepEqual(idle.updates.at(-1), { session: "idle" });
  assert.deepEqual(idle.events, ["audio closed"]);

  const f = fixture({ mode: "signin" });
  f.browser = async ({ onLogin }) => { await delay(20); onLogin?.(); return ""; };
  const running = f.start();
  await f.until(loaded);
  f.quit();
  await running;
  assert.equal(f.updates[0].browser, "Edge");
  assert.deepEqual([...new Set(f.updates.map(({ session }) => session))], ["login", "signing", undefined]);
  assert.deepEqual(f.events.slice(0, 4), ["login", "read", "remember", "save"]);
});

test("the sign-in button gets the browser name without its path", async () => {
  for (const [executable, browser] of [
    ["/usr/bin/google-chrome-stable", "Chrome"], ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Edge"],
    ["/usr/bin/brave-browser", "Brave"], ["C:\\Chromium\\Application\\chrome.exe", "Chromium"],
  ]) {
    const f = Object.assign(fixture({ mode: "signin", cookies: [] }), { executable });
    await f.start();
    assert.deepEqual(f.updates[0], { session: "login", browser });
  }
});

test("a window closed without a login, a refused login and a missing browser are explained", async () => {
  for (const [change, message] of [
    [{ cookies: [cookie("YSC")] }, /closed before you signed in/], [{ site: "out" }, /Could not sign in/],
    [{ missing: true }, /Install Chrome/], [{ cookies: [], browser: async () => "Could not start" }, /Could not start/],
    [{ read: async () => { throw new Error("no answer"); } }, /Could not read your login/],
  ]) {
    const f = Object.assign(fixture({ mode: "signin" }), change);
    await f.start();
    assert.equal(f.updates.at(-1).session, "closed");
    assert.match(f.updates.at(-1).error, message);
    assert.equal(f.user.remembered, false);
    assert.ok(!f.events.includes("save"));
  }
});

test("being offline never signs anyone out", async () => {
  for (const options of [{ session: saved }, { remembered: true }]) {
    const f = fixture(options);
    f.site = "offline";
    const running = f.start();
    await f.until(({ error }) => /Trying again/.test(error));
    f.site = "in";
    await f.until(loaded);
    f.quit();
    await running;
    assert.ok(!f.events.includes("clear"));
    assert.ok(!f.updates.some(({ session }) => session === "expired"));
  }
});

test("an expired login is forgotten and ends the session", async () => {
  const f = fixture({ session: saved, remembered: true, cookies: [] });
  f.site = "out";
  f.api = () => ({ ...loggedOut, contents: [song] });
  const running = f.start();
  await f.until(({ session }) => session === "expired");
  await running;
  assert.equal(f.updates.filter(({ session }) => session === "expired").length, 1);
  assert.equal(f.user.remembered, false);
  assert.deepEqual(f.events.filter(event => /read|clear|login/.test(event)), ["read", "clear"]);
});

test("signing out removes the saved login and the browser profile, and says when it could not", async () => {
  for (const stuck of [false, true]) {
    const f = Object.assign(fixture({ session: saved }), { stuck });
    const running = f.start();
    await f.until(loaded);
    f.send("signout");
    await running;
    assert.equal(f.updates.at(-1).session, stuck ? "closed" : "signedout");
    assert.equal(f.events.includes("retire"), !stuck);
  }
});

test("play commands never wait for the network", async () => {
  const f = Object.assign(fixture({ session: saved }), { missing: true, info: { duration: 12 } });
  const running = f.start();
  await f.until(loaded);
  f.api = () => new Promise(() => {});
  f.send("find", "never answered");
  f.send("open", "https://music.youtube.com/watch?v=sample00002");
  const playing = await f.until(({ videoId }) => videoId === "sample00002");
  assert.equal(playing.duration, 12);
  assert.ok(playing.playSerial > 0);
  for (const field of ["playing", "position", "volume"]) assert.ok(!(field in playing), field);
  f.quit();
  await running;
  assert.ok(f.events.includes("play sample00002"));
  assert.ok(!f.events.includes("read"));
});

test("a lost connection stays on the song, one that cannot be played is skipped", async () => {
  const f = fixture({ session: saved });
  const id = n => String(n).repeat(11);
  f.api = path => path === "/browse" ? { contents: [1, 2, 3].map(n => (
    { musicTwoRowItemRenderer: { title: "Song " + n, navigationEndpoint: { watchEndpoint: { videoId: id(n) } } } })) } : {};
  const running = f.start();
  const { shelves: [{ cards }] } = await f.until(loaded);
  f.send("open", cards[0].url, cards[0].row);
  await f.until(update => update.videoId === id(1));
  f.info = { error: CONNECTION };
  f.send("failed", id(1));
  await delay(30);
  assert.equal(f.updates.at(-1).videoId, id(1));
  f.info = { error: "This song isn't available." };
  f.send("failed", id(1));
  await f.until(update => update.videoId === id(2));
  f.quit();
  await running;
});

test("the likeliest songs are prepared first: pointed at, next, previous, then the two after", async () => {
  const f = fixture({ session: saved });
  const ids = [1, 2, 3, 4, 5, 6].map(n => "queued0000" + n);
  // The first song is in the list twice, so only the row says which one plays.
  const list = [ids[1], ...ids];
  f.api = path => path === "/browse" ? { contents: list.map(id => (
    { musicTwoRowItemRenderer: { title: id, navigationEndpoint: { watchEndpoint: { videoId: id } } } })) } : {};
  const running = f.start();
  const { shelves: [{ cards }] } = await f.until(loaded);
  f.send("open", cards[2].url, cards[2].row);
  const playing = await f.until(({ queue, videoId }) => videoId === ids[1] && queue.length === 7);
  assert.equal(playing.upNext, ids[2]);
  f.send("soon", "sample00001");
  while (f.wanted.at(-1)?.[0] !== "sample00001+") await delay(2);
  assert.deepEqual(f.wanted.at(-1), ["sample00001+", ids[2] + "+", ids[0] + "+", ids[3], ids[4]]);
  const count = f.wanted.length;
  f.send("soon", "sample00001");
  f.send("repeat", "one");
  assert.equal((await f.until(({ repeat }) => repeat === "one")).upNext, ids[1]);
  assert.equal(f.wanted.length, count + 1);
  f.quit();
  await running;
  assert.equal(f.events.filter(event => event.startsWith("play ")).length, 1);
});

test("a result is sent at once although the app read the last update unnoticed", async () => {
  const f = fixture({ session: saved });
  const running = f.start();
  await f.until(loaded);
  f.api = async () => { await delay(30); return { contents: [song] }; };
  const started = performance.now();
  f.send("find", "word");
  await f.until(({ found, finding }) => found?.length && !finding);
  assert.ok(performance.now() - started < 500);
  f.quit();
  await running;
});

test("covers are not replaced before the app has read them", async () => {
  const f = fixture({ session: saved, unread: true });
  f.covers.push({ key: "a", data: "AA==" }, { key: "b", data: "AA==" });
  const running = f.start();
  await delay(80);
  f.quit();
  await running;
  // Nothing was read, so nothing but the first update was sent.
  assert.equal(f.updates.length, 1);
});

test("closing the app during sign-in or a cookie read ends the browser first", async () => {
  for (const step of ["browser", "read"]) {
    const f = fixture({ mode: "signin" });
    let closed = false;
    const opened = Promise.withResolvers();
    f[step] = async ({ signal }) => {
      opened.resolve();
      await new Promise(resolve => signal.addEventListener("abort", resolve));
      await delay(20);
      closed = true;
      if (step === "read") throw signal.reason;
      return "";
    };
    const running = f.start();
    await opened.promise;
    f.quit();
    await running;
    assert.ok(closed, step);
    assert.ok(!f.events.includes("save"));
  }
});

test("updates stay within the app's limits", () => {
  const long = encode({ title: "\u00e9".repeat(5000), lyrics: Array(500).fill({ at: 1, text: "x" }), error: "line\nbreak" });
  assert.ok(Buffer.byteLength(JSON.parse(long).title) <= 1024);
  assert.equal(JSON.parse(long).lyrics.length, 400);
  assert.equal(JSON.parse(long).error, "line\nbreak");
  const card = { title: "t".repeat(400), url: "u".repeat(400) };
  const shelves = Array.from({ length: 40 }, (_, i) => ({ name: String(i), cards: Array(50).fill(card) }));
  const big = encode({ account: "Listener", shelves, queue: Array(200).fill(card) });
  assert.ok(Buffer.byteLength(big) < 512 * 1024);
  assert.equal(JSON.parse(big).account, "Listener");
  const small = JSON.parse(encode({ shelves: shelves.map(({ name }) => ({ name, cards: Array(50).fill({}) })), queue: Array(200).fill({}) }));
  assert.deepEqual([small.shelves.length, small.shelves[0].cards.length, small.queue.length], [30, 50, 80]);
});

test("only native loopback endpoints with per-launch credentials can be used", async t => {
  const key = "b".repeat(64);
  for (const invalid of ["", "10", "1101", "065536", "21234", "31234", "01234@evil.invalid"]) {
    assert.throws(() => desktop(`${invalid}.${key}\n`));
  }
  const client = desktop(`154321.${key}\n`);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "http://127.0.0.1:54321/sync");
    assert.equal(options.headers.Authorization, "Bearer " + key);
    assert.equal(options.redirect, "error");
    assert.equal(options.body, "{}");
    return Response.json({ action: "home", value: "" }, { headers: { "X-Unread": "1" } });
  });
  assert.equal(client.mode, "signin");
  assert.deepEqual(await client.sync("{}"), { action: "home", value: "", unread: true });
});

test("the server plays every row across shelves, batches and lists sharing a song", async t => {
  const f = fixture({ session: saved });
  const id = n => String(n).padStart(11, "0");
  const row = n => ({ musicTwoRowItemRenderer: { title: "Song " + n, navigationEndpoint: { watchEndpoint: { videoId: id(n) } } } });
  const album = { musicTwoRowItemRenderer: { title: "Record", navigationEndpoint: { browseEndpoint: { browseId: "MPREabc" } } } };
  const group = (...contents) => ({ musicShelfRenderer: { contents } });
  const batches = [];
  f.api = (path, body) => {
    if (body.browseId === "FEmusic_home") return { contents: [group(row(1), album, row(2)), group(album, row(3), row(2), row(4))] };
    if (body.browseId === "VLleft") return { contents: [row(5), row(6), row(7)] };
    if (body.browseId === "VLright") return { contents: [row(6), row(8), row(9)] };
    if (body.browseId === "VLlong" || body.continuation) {
      const from = Number(body.continuation || 0);
      batches.push(from);
      return { contents: [{ musicPlaylistShelfRenderer: {
        contents: Array.from({ length: 25 }, (_, i) => row(100 + from + i)),
        continuations: from < 175 ? [{ nextContinuationData: { continuation: String(from + 25) } }] : [],
      } }] };
    }
    if (path === "/next") return { continuationContents: { playlistPanelContinuation: { contents: [
      { playlistPanelVideoRenderer: { videoId: body.videoId, title: "Song " + Number(body.videoId), lengthText: "3:00" } },
      { playlistPanelVideoRenderer: { videoId: id(999), title: "Unrelated" } },
    ] } } };
    return {};
  };
  const running = f.start();
  t.after(async () => { f.quit(); await running; });
  let serial = 0;
  async function through(page, numbers) {
    const first = page.shelves[0].cards.find(item => item.title === "Song " + numbers[0]);
    f.send("open", first.url, first.row);
    for (const [i, n] of numbers.entries()) {
      serial++;
      const playing = await f.until(data => data.playSerial === serial && data.duration === 180);
      assert.equal(playing.videoId, id(n));
      assert.ok(playing.queue.some(item => item.row === playing.playingRow && item.title === "Song " + n));
      assert.equal(playing.canNext, i < numbers.length - 1);
      if (playing.canNext) {
        assert.equal(playing.upNext, id(numbers[i + 1]));
        assert.ok(f.wanted.at(-1).includes(id(numbers[i + 1]) + "+"));
        f.send("ended", playing.videoId, serial);
      }
    }
    f.send("ended", id(numbers.at(-1)), serial);
    f.send("repeat", "one");
    assert.equal((await f.until(data => data.repeat === "one" && data.playSerial >= serial)).playSerial, serial);
    f.send("repeat", "off");
  }
  const open = async (list, page) => {
    f.send("open", "https://music.youtube.com/playlist?list=" + list);
    return f.until(data => data.page === page && !data.loading);
  };
  await through(await f.until(loaded), [1, 2, 3, 2, 4]);
  t.diagnostic("Mixed page: 1, 2, 3, 2, 4. All 5 in order, stopped.");
  await through(await open("long", 2), Array.from({ length: 200 }, (_, i) => i + 100));
  assert.deepEqual(batches, [0, 25, 50, 75, 100, 125, 150, 175]);
  t.diagnostic("Long playlist: 100 through 299. All 200 in order, 8 batches of 25, stopped.");
  await through(await open("left", 3), [5, 6, 7]);
  await through(await open("right", 4), [6, 8, 9]);
  assert.ok(!f.wanted.flat().some(song => song.startsWith(id(999))));
  t.diagnostic("Shared song: 5, 6, 7 then 6, 8, 9. Both lists stopped. All 211 plays checked.");
});

test("the menu sends its own reply over the existing connection and quits with the desktop", async () => {
  const f = fixture({ session: saved });
  const running = f.start();
  const home = await f.until(loaded);
  f.send("menuList", "https://music.youtube.com/playlist?list=LM", 3);
  const list = await f.until(update => update.session === "menu" && update.page === 3);
  assert.equal(list.view, undefined);
  assert.equal(list.found[0].title, "Example");
  f.send("open", list.found[0].url, list.found[0].row);
  const playing = await f.until(update => update.videoId === "sample00001");
  assert.equal(playing.page, home.page);
  assert.equal(playing.view, home.view);
  assert.equal(playing.playingFrom, "https://music.youtube.com/playlist?list=LM");
  f.send("menuFind", "Example", 4);
  const search = await f.until(update => update.session === "menu" && update.page === 4);
  assert.equal(search.found[0].title, "Example");
  f.quit();
  await running;
  assert.equal(f.events.filter(event => event === "audio closed").length, 1);
});

test("a refused saved login renews quietly before Home, once across concurrent requests", async () => {
  const f = fixture({ session: saved, remembered: true });
  f.api = () => f.renew ? { contents: [song] } : loggedOut;
  const running = f.start();
  await f.until(loaded);
  f.quit();
  await running;
  assert.equal(f.renew, true);
  assert.deepEqual(f.events.filter(event => /read|clear|login/.test(event)), ["read"]);
  assert.ok(!f.updates.some(data => data.view && data.loading && !data.settled));
});

test("Sign in tries an existing profile before showing a window, unless offline", async () => {
  for (const site of ["in", "out", "offline"]) {
    const f = Object.assign(fixture({ mode: "signin", remembered: true }), { existing: true, site });
    f.browser = async ({ onLogin }) => { f.site = "in"; onLogin?.(); return ""; };
    const running = f.start();
    if (site === "offline") {
      await f.until(data => /Trying again/.test(data.error));
      f.site = "in";
    }
    await f.until(loaded);
    f.quit();
    await running;
    assert.deepEqual(f.events.filter(event => /read|clear|login/.test(event)),
      site === "out" ? ["read", "login", "read"] : ["read"]);
    assert.equal(f.renew, site !== "out");
    assert.ok(f.user.remembered);
  }
});

test("a login starts the flight during shutdown, a close without one skips both flight and read", async () => {
  const f = fixture({ mode: "signin" });
  const release = Promise.withResolvers();
  f.browser = async ({ onLogin }) => { await delay(10); onLogin?.(); await release.promise; return ""; };
  const running = f.start();
  await f.until(data => data.session === "signing");
  assert.ok(!f.events.includes("read"));
  f.site = "out";
  release.resolve();
  await running;
  assert.equal(f.updates.at(-1).session, "closed");
  assert.ok(!f.events.includes("save"));

  const empty = fixture({ mode: "signin", cookies: [] });
  await empty.start();
  assert.ok(!empty.updates.some(data => data.session === "signing"));
  assert.ok(!empty.events.includes("read"));
});

test("closing during quiet renewal waits for the browser without opening another one", async () => {
  const f = Object.assign(fixture({ mode: "signin", remembered: true }), { existing: true });
  let closed = false;
  f.read = async ({ signal }) => {
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    await delay(10);
    closed = true;
    throw signal.reason;
  };
  const running = f.start();
  await f.until(data => data.session === "checking");
  f.quit();
  await running;
  assert.ok(closed && f.user.remembered);
  assert.deepEqual(f.events, ["read", "audio closed"]);
});

test("the saved settings page can also refuse a login before the API does", async () => {
  const f = Object.assign(fixture({ session: saved, remembered: true }), { site: "out" });
  f.read = async () => { f.site = "in"; return login; };
  const running = f.start();
  await f.until(loaded);
  await delay(20);
  f.quit();
  await running;
  assert.equal(f.renew, true);
  assert.equal(f.events.filter(event => event === "read").length, 1);
  assert.ok(f.user.remembered);
});

test("an offline browser visit waits for connectivity without repeatedly starting Chrome", async () => {
  for (const mode of ["resume", "signin"]) {
    const f = Object.assign(fixture({ mode, remembered: true }), { existing: true, site: "offline" });
    f.read = async () => {
      if (f.site === "offline") throw new Offline();
      return login;
    };
    const running = f.start();
    await f.until(data => /Trying again/.test(data.error));
    await delay(35);
    assert.deepEqual(f.events, ["read"]);
    f.site = "in";
    await f.until(loaded);
    f.quit();
    await running;
    assert.ok(f.user.remembered);
    assert.deepEqual(f.events.filter(event => /read|clear|login/.test(event)), ["read", "read"]);
  }
});
