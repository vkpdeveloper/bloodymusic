import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { desktop, encode, run } from "./server.mjs";

const cookie = name => ({ name, value: "synthetic", domain: ".youtube.com", path: "/", expires: -1 });
const login = [cookie("SAPISID"), cookie("LOGIN_INFO")];
const saved = { cookies: login, config: { user: "0", delegated: "", version: "1.2", visitor: "", country: "IN" } };
const loggedOut = { responseContext: { serviceTrackingParams: [{ params: [{ key: "logged_in", value: "0" }] }] } };
const song = { musicTwoRowItemRenderer: { title: "Example", navigationEndpoint: { watchEndpoint: { videoId: "sample00001" } } } };

// The app, the browser and YouTube, all pretend. The real session and catalog run in between.
function fixture({ mode = "resume", remembered = false, session, cookies = login, unread = false } = {}) {
  const f = { events: [], updates: [], commands: [], site: "in", api: () => ({ contents: [song] }), cookies, covers: [] };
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
  async function transport(url, { method }) {
    if (f.site === "offline") throw new TypeError("fetch failed");
    if (method === "POST") return Response.json(await f.api(new URL(url).pathname.replace("/youtubei/v1", "")));
    const signedIn = f.site === "in";
    return new Response(`ytcfg.set(${JSON.stringify({ LOGGED_IN: signedIn, SESSION_INDEX: "0", DATASYNC_ID: "user||" })});`);
  }
  f.browser = async () => "";
  f.send = (action, value = "") => { f.commands.push({ action, value }); nudge(); };
  f.quit = () => { quit = true; nudge(); };
  f.until = async check => {
    for (let seen = 0; ; ) {
      for (; seen < f.updates.length; seen++) if (check(f.updates[seen])) return f.updates[seen];
      const settled = await Promise.race([heard.promise.then(() => true), delay(2000, false, { ref: false })]);
      assert.ok(settled, "the expected update never came: " + JSON.stringify(f.updates.map(u => u.session ?? u.view)));
    }
  };
  f.start = () => run({ mode, sync }, {
    profile: () => user,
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
      return f.read ? f.read(options) : f.cookies;
    },
    audio: async () => ({ base: "http://127.0.0.1:9/key/", prepare: id => f.events.push("prepare " + id), info: () => f.info, close: () => f.events.push("audio closed") }),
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
  f.browser = () => delay(20, "");
  const running = f.start();
  await f.until(loaded);
  f.quit();
  await running;
  assert.equal(f.updates[0].browser, "Edge");
  assert.deepEqual([...new Set(f.updates.map(({ session }) => session))], ["login", "waiting", undefined]);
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
    [{ cookies: [cookie("YSC")] }, /closed before you signed in/], [{ site: "out" }, /closed before you signed in/],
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
  assert.ok(f.events.includes("prepare sample00002"));
  assert.ok(!f.events.includes("read"));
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
