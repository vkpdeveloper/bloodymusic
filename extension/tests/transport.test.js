const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const { setImmediate: flush } = require("node:timers/promises");

const background = readFileSync(join(__dirname, "../background.js"), "utf8");
const content = readFileSync(join(__dirname, "../content.js"), "utf8");
const origin = "https://music.youtube.com";
const token = "c0ffee" + "b".repeat(58);
const hash = "#bloodymusic=54321." + token;
const saved = { tabId: 3, port: 54321, token };

function event() {
  let listener;
  return {
    addListener(fn) { listener = fn; },
    emit(...args) { return listener?.(...args); },
  };
}

function worker(pair) {
  const requests = [];
  const replies = [];
  const actions = [];
  const timers = new Map();
  const runtime = { id: "test", onConnect: event() };
  const tabs = {
    onRemoved: event(),
    async update(id, options) { actions.push(["tab", id, options.active]); return { windowId: 5 }; },
  };
  const windows = { async update(id, options) { actions.push(["window", id, options.focused]); } };
  const session = {
    async get() { return { pair }; },
    async set(data) { pair = structuredClone(data.pair); },
    async remove(key) { if (key === "pair") pair = undefined; },
  };
  const clock = {
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  async function fetch(url, options) {
    requests.push({ url, ...options });
    const reply = await replies.shift();
    if (reply instanceof Error) throw reply;
    const status = typeof reply === "number" ? reply : 200;
    return { status, ok: status === 200, json: async () => reply ?? { action: "", value: "" } };
  }
  runInNewContext(background, {
    chrome: { runtime, tabs, windows, storage: { session } },
    ...clock, Date: { now: () => 0 }, fetch, AbortController, TextEncoder,
  });

  function connect(sender = {}) {
    const client = { onMessage: event(), onDisconnect: event() };
    const server = {
      name: "bloodymusic", onMessage: event(), onDisconnect: event(),
      sender: { id: runtime.id, origin, url: origin + "/", frameId: 0, tab: { id: 3 }, ...sender },
    };
    for (const [from, to] of [[client, server], [server, client]]) {
      from.postMessage = (data) => queueMicrotask(() => to.onMessage.emit(structuredClone(data)));
      from.disconnect = () => queueMicrotask(() => to.onDisconnect.emit());
    }
    runtime.onConnect.emit(server);
    return client;
  }

  function page({ fragment = "", tab = 3, approve = true, player = {}, catalog = {}, art, prerendering = false } = {}) {
    const location = new URL(origin + "/" + fragment);
    const prompts = [];
    const events = {};
    const window = {
      addEventListener(name, fn) { events[name] = fn; },
      confirm(message) { prompts.push([location.hash, message]); return approve; },
    };
    window.top = window;
    let reads = 0;
    runInNewContext(content, {
      location, window, document: { prerendering, addEventListener: window.addEventListener }, ...clock, TextEncoder,
      history: { replaceState(_state, _title, url) { location.href = url; } },
      chrome: { runtime: { id: runtime.id, connect: () => connect({ tab: { id: tab } }) } },
      bloodyPlayer: {
        snapshot() { reads++; return { title: "Example", ...player }; },
        command(...args) { actions.push(["player", ...args]); return args[0] === "toggle"; },
      },
      bloodyCatalog: {
        snapshot() { return { account: "Listener", ...catalog }; },
        command(...args) { actions.push(["catalog", ...args]); return true; },
      },
      bloodySuggestions: {
        query(value) { actions.push(["suggest", value]); return true; },
        items() { return [{ title: "Live suggestion", kind: "suggestion", url: origin + "/search?q=live" }]; },
      },
      bloodyQueue: {
        async command(action, value) { actions.push(["queue", action, value]); return true; },
      },
      bloodyArt: { next: async () => {
        if (art instanceof Error) throw art;
        return art;
      } },
    });
    return { location, prompts, events, reads: () => reads };
  }

  async function tick() {
    const [fn] = timers.keys();
    assert.equal(timers.get(fn), 800);
    timers.delete(fn);
    fn();
    await flush();
  }
  return { page, connect, requests, replies, actions, timers, tabs, tick, pair: () => pair };
}

test("strip fragments before confirmation and never snapshot rejected or unpaired pages", async () => {
  const w = worker();
  for (const fragment of [hash, "", hash.toUpperCase().replace("BLOODYMUSIC", "bloodymusic"),
    hash.replace("54321", "65536"), hash.replace("54321", "80"), hash + "0"]) {
    const page = w.page({ fragment, approve: false });
    await flush();
    assert.equal(page.location.hash, "");
    assert.equal(page.prompts.length, fragment === hash ? 1 : 0);
    if (fragment === hash) {
      const [[atPrompt, message]] = page.prompts;
      assert.equal(atPrompt, "");
      assert.match(message, /just opened this tab/);
      assert.doesNotMatch(message, /c0ffee/);
      assert.ok(!message.includes(token));
    }
    assert.equal(page.reads(), 0);
  }
  assert.equal(w.pair(), undefined);
  assert.equal(w.requests.length, 0);
  assert.equal(w.timers.size, 0);
});

test("worker independently rejects invalid senders, credentials and stored data", async () => {
  const w = worker({ ...saved, token: "invalid" });
  const page = w.page();
  for (const sender of [{ origin: "https://example.org" }, { url: origin + ".example.org/" },
    { url: origin + "/watch" }, { documentLifecycle: "prerender" },
    { frameId: 1 }, { id: "other" }, { tab: { id: -1 } }]) {
    w.connect(sender).postMessage({ type: "pair", ...saved });
  }
  for (const bad of [{ port: 65536 }, { port: "54321" }, { token: token.toUpperCase() }]) {
    w.connect().postMessage({ type: "pair", ...saved, ...bad });
  }
  await flush();
  assert.equal(w.pair().token, "invalid");
  assert.equal(page.reads(), 0);
  assert.equal(w.requests.length, 0);
});

test("strip tokens during prerender and wait for activation before asking to pair", async () => {
  const w = worker();
  const page = w.page({ fragment: hash, prerendering: true });
  assert.equal(page.location.hash, "");
  assert.equal(page.prompts.length, 0);
  assert.equal(page.reads(), 0);
  page.events.prerenderingchange();
  await flush();
  assert.equal(page.prompts.length, 1);
  assert.equal(page.reads(), 1);
});

test("pair a previously unpaired document and resume after a history restore", async () => {
  const w = worker();
  const page = w.page();
  await flush();
  assert.equal(page.reads(), 0);
  page.location.hash = hash;
  page.events.hashchange();
  await flush();
  page.events.pagehide();
  await flush();
  assert.equal(w.timers.size, 0);
  page.events.pageshow({ persisted: true });
  await flush();
  assert.equal(page.reads(), 2);
  assert.equal(page.prompts.length, 1);
});

test("post only from the paired tab, dispatch in order and focus the tab before sign-in", async () => {
  const w = worker();
  w.replies.push({ action: "toggle", value: "" }, { action: "signin", value: "" });
  const page = w.page({ fragment: hash, art: { key: "cover", data: "anBlZw==" } });
  await flush();
  const other = w.page({ tab: 4 });
  await w.tick();
  assert.deepEqual(w.pair(), saved);
  assert.equal(page.reads(), 2);
  assert.equal(other.reads(), 0);
  const [request] = w.requests;
  assert.equal(request.url, "http://127.0.0.1:54321/sync");
  assert.equal(request.method, "POST");
  assert.equal(request.credentials, "omit");
  assert.equal(request.redirect, "error");
  assert.equal(request.headers.Authorization, "Bearer " + token);
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.body), {
    title: "Example", account: "Listener", artKey: "cover", artData: "anBlZw==", error: "",
  });
  assert.deepEqual(w.actions, [
    ["player", "toggle", ""], ["tab", 3, true], ["window", 5, true],
    ["player", "signin", ""], ["catalog", "signin", ""],
  ]);
});

test("resume on return from sign-in, retry offline, and revoke on tab close or denied requests", async () => {
  for (const status of [401, 403, "close"]) {
    const w = worker(saved);
    w.replies.push(new Error("offline"), { action: "seek", value: 1 }, { action: "", value: "" }, status);
    const page = w.page();
    await flush();
    await w.tick();
    page.events.pagehide();
    await flush();
    assert.equal(w.timers.size, 0);
    assert.deepEqual(w.pair(), saved);
    w.page();
    await flush();
    if (status === "close") await w.tabs.onRemoved.emit(3);
    else await w.tick();
    await flush();
    assert.equal(w.pair(), undefined);
    assert.equal(w.timers.size, 0);
    assert.deepEqual(w.actions, []);
    const returning = w.page();
    await flush();
    assert.equal(returning.reads(), 0);
  }
});

test("cap nested arrays by serialized UTF-8 bytes, retaining player data", async () => {
  const w = worker(saved);
  const cards = Array(500).fill({ title: "音".repeat(600) });
  w.page({
    player: { queue: cards },
    catalog: { heading: "音".repeat(600), library: cards, shelves: Array(50).fill({ cards }) },
  });
  await flush();
  const [{ body }] = w.requests;
  assert.ok(Buffer.byteLength(body) < 512 * 1024);
  const state = JSON.parse(body);
  assert.equal(state.title, "Example");
  assert.equal(state.heading, "音".repeat(341));
  assert.ok(state.queue.length && state.library.length && state.shelves[0].cards.length);
  assert.deepEqual([state.error, state.artKey, state.artData], ["", "", ""]);
});

test("an expired response from a replaced tab cannot remove the new pairing", async () => {
  const w = worker();
  let expire;
  w.replies.push(new Promise((resolve) => { expire = resolve; }));
  const previous = w.page({ fragment: hash });
  await flush();
  const current = w.page({ fragment: hash.replace("54321", "56789"), tab: 4 });
  await flush();
  assert.equal(w.requests[0].signal.aborted, true);
  expire(401);
  await flush();
  await w.tabs.onRemoved.emit(3);
  await w.tick();
  assert.deepEqual(w.pair(), { tabId: 4, port: 56789, token });
  assert.equal(previous.reads(), 1);
  assert.equal(current.reads(), 2);
});

test("missing artwork cannot interrupt playback updates", async () => {
  const w = worker(saved);
  w.page({ art: new Error("image unavailable") });
  await flush();
  assert.deepEqual(JSON.parse(w.requests[0].body), {
    title: "Example", account: "Listener", artKey: "", artData: "", error: "",
  });
});

test("stop sending the library after the desktop app exits", async () => {
  const w = worker(saved);
  w.replies.push(new Error("closed"), new Error("closed"), new Error("closed"));
  w.page();
  await flush();
  await w.tick();
  await w.tick();
  assert.equal(w.pair(), undefined);
  assert.equal(w.timers.size, 0);
});

test("the paired tab supplies suggestions and dispatches queue actions separately from playback", async () => {
  const w = worker();
  const url = origin + "/watch?v=abcdefghijk";
  w.replies.push({ action: "suggest", value: "live" }, { action: "nextInQueue", value: url },
    { action: "search", value: "live" });
  w.page({ fragment: hash });
  await flush();
  await w.tick();
  const second = JSON.parse(w.requests[1].body);
  assert.equal(second.suggestionQuery, "live");
  assert.equal(second.suggestions[0].title, "Live suggestion");
  await w.tick();
  await w.tick();
  assert.equal(JSON.parse(w.requests[3].body).suggestions, undefined);
  assert.deepEqual(w.actions, [
    ["suggest", "live"], ["queue", "nextInQueue", url], ["suggest", ""],
    ["player", "search", "live"], ["catalog", "search", "live"],
  ]);
});
