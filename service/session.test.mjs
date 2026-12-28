import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Offline, Rejected, Session, accountConfig, authorization, hasAccount, mergeCookies, musicCookies, openVault, readConfig } from "./session.mjs";

const cookie = (name, value = "synthetic", extra = {}) => ({ name, value, domain: ".youtube.com", path: "/", expires: -1, ...extra });
const login = [cookie("SAPISID"), cookie("LOGIN_INFO")];
const config = { user: "0", delegated: "", version: "1.2", visitor: "", country: "IN" };
const page = { LOGGED_IN: true, SESSION_INDEX: "0", DATASYNC_ID: "user||", INNERTUBE_CLIENT_VERSION: "1.3", GL: "DE", VISITOR_DATA: "v" };
const html = values => `<script>ytcfg.set(${JSON.stringify(values)});</script>`;
const loggedOut = { responseContext: { serviceTrackingParams: [{ params: [{ key: "logged_in", value: "0" }] }] } };

const answer = (body, { status = 200, cookies = [] } = {}) => () => {
  const headers = new Headers();
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
};
const offline = () => { throw new TypeError("fetch failed"); };

// `answers` are taken in order; the last one repeats. `site` answers for the website itself.
function fixture(answers, { cookies = login, recovered = [cookie("SAPISID", "newer")], site = [answer(html(page))] } = {}) {
  const calls = [];
  const counts = { recover: 0, expired: 0, changed: 0 };
  const session = new Session({ cookies, config: { ...config } }, {
    transport: async (url, options) => {
      calls.push({ url, ...options });
      const queue = options.method === "POST" ? answers : site;
      return (queue.length > 1 ? queue.shift() : queue[0])();
    },
    recover: async () => {
      counts.recover++;
      if (recovered instanceof Error) throw recovered;
      return recovered;
    },
    expired: () => { counts.expired++; },
    changed: () => { counts.changed++; },
  });
  return { session, calls, counts };
}

test("the signature hashes the time, the preferred key and the site", () => {
  // sha1("100 synthetic https://music.youtube.com")
  assert.equal(authorization([cookie("NOT_SAPISID", "wrong"), cookie("SAPISID")], 100),
    "SAPISIDHASH 100_32cd508e0b77e06581093a452dbf629cd32a533a");
  assert.equal(authorization([cookie("SAPISID", "other"), cookie("__Secure-3PAPISID")], 100), authorization(login, 100));
  assert.notEqual(authorization(login, 100), authorization(login, 101));
});

test("only valid cookies meant for YouTube Music are sent", () => {
  assert.deepEqual(musicCookies([
    cookie("OK"), cookie("MUSIC", "x", { domain: "music.youtube.com" }),
    cookie("WWW", "x", { domain: "www.youtube.com" }), cookie("ROOT", "x", { domain: "youtube.com" }),
    cookie("GOOGLE", "x", { domain: ".google.com" }), cookie("EVIL", "x", { domain: "evil.youtube.com" }),
    cookie("OLD", "x", { expires: 1 }), cookie("PATH", "x", { path: "/other" }), cookie("BAD\n"), cookie("INJECT", "a; b=c"),
  ]).map(({ name }) => name), ["OK", "MUSIC"]);
  assert.equal(hasAccount([cookie("SID")]), false);
  assert.equal(hasAccount(login), true);
});

test("the settings are read from the first complete call and the rest of the page is not awaited", async () => {
  const text = `<script>${html({ ...page, name: 'Beyoncé " } ); ytcfg.set( {' })}<script>ytcfg.set({'CSI': 1})`;
  async function* bytes() {
    for (const byte of Buffer.from(text.slice(0, text.indexOf("<script>ytcfg.set({'CSI")))) yield Uint8Array.of(byte);
    assert.fail("read past the settings");
  }
  assert.equal((await readConfig(bytes())).name, 'Beyoncé " } ); ytcfg.set( {');
  await assert.rejects(readConfig([Buffer.from("<html>")]));
});

test("a brand channel acts on behalf of its page and unidentified accounts are refused", () => {
  assert.deepEqual(accountConfig({ ...page, DATASYNC_ID: "brand||owner", SESSION_INDEX: 2 }),
    { user: "2", delegated: "brand", version: "1.3", visitor: "v", country: "DE" });
  assert.equal(accountConfig(page).delegated, "");
  for (const change of [{ SESSION_INDEX: null }, { DATASYNC_ID: null }]) assert.throws(() => accountConfig({ ...page, ...change }));
});

test("account requests are signed, guest requests carry no account and unknown paths are refused", async () => {
  const { session, calls } = fixture([answer({ contents: [] })]);
  await session.request("/browse", { browseId: "FEmusic_home", context: "ignored" });
  const { url, headers, body } = calls[0];
  assert.equal(url, "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false");
  assert.equal(headers.Cookie, "SAPISID=synthetic; LOGIN_INFO=synthetic");
  assert.match(headers.Authorization, /^SAPISIDHASH \d+_[0-9a-f]{40}$/);
  assert.equal(headers["X-Goog-AuthUser"], "0");
  const { context } = JSON.parse(body);
  assert.deepEqual([context.client.clientVersion, context.client.gl, context.user], ["1.2", "IN", {}]);
  await assert.rejects(session.request("/player"), /Unsupported/);

  const guest = fixture([answer({ ...loggedOut, contents: [] })], { cookies: [] });
  await guest.session.request("/browse");
  assert.equal(guest.session.signed, false);
  assert.equal(guest.calls[0].headers.Authorization, undefined);
  assert.equal(guest.calls[0].headers.Cookie, "SOCS=CAI");
});

test("asking as the phone app carries no account", async () => {
  const { session, calls } = fixture([answer({ contents: [] })]);
  await session.request("/browse", { browseId: "MPLYt_words" }, { phone: true });
  const { headers, body } = calls[0];
  assert.ok(!headers.Cookie && !headers.Authorization);
  assert.equal(JSON.parse(body).context.client.clientName, "ANDROID_MUSIC");
});

test("rotated cookies are kept and saved, but not from an answer that refuses the login", async () => {
  const rotated = answer({}, { cookies: [
    "SIDCC=next; expires=Fri, 01 Jan 2100 00:00:00 GMT; path=/; domain=.youtube.com; Secure", "OTHER=x; domain=.google.com; path=/",
  ] });
  const { session, calls, counts } = fixture([rotated]);
  await session.request("/browse");
  assert.equal(counts.changed, 1);
  await session.request("/browse");
  assert.equal(calls[1].headers.Cookie, "SAPISID=synthetic; LOGIN_INFO=synthetic; SIDCC=next");
  assert.equal(counts.changed, 1);

  const jar = musicCookies([...login, cookie("SIDCC", "old")]);
  assert.deepEqual(mergeCookies(jar, ["SIDCC=; Max-Age=0; path=/; domain=.youtube.com"]).map(({ name }) => name), ["SAPISID", "LOGIN_INFO"]);
  assert.equal(mergeCookies(jar, ["SIDCC=old; path=/; domain=.youtube.com"]), jar);
  const refused = fixture([answer(loggedOut, { cookies: ["SAPISID=EXPIRED; path=/; domain=.youtube.com"] }), offline], { site: [offline] });
  await assert.rejects(refused.session.request("/browse"), Offline);
  assert.equal(refused.session.saved.cookies[0].value, "synthetic");
});

test("a network failure or a busy server never ends the login", async () => {
  for (const failure of [offline, answer("busy", { status: 503 }), answer({ error: { code: 429 } }, { status: 429 })]) {
    const { session, counts } = fixture([failure, answer({ contents: [1] })]);
    await assert.rejects(session.request("/browse"), Offline);
    assert.deepEqual(counts, { recover: 0, expired: 0, changed: 0 });
    assert.deepEqual((await session.request("/browse")).contents, [1]);
  }
});

test("a refused login is read from the profile once, then retried", async () => {
  for (const refusal of [answer(loggedOut), answer({ error: { code: 401 } }, { status: 401 }), answer("no", { status: 401 })]) {
    const { session, calls, counts } = fixture([refusal, answer({ contents: [1] })]);
    assert.deepEqual((await session.request("/browse")).contents, [1]);
    assert.equal(calls.at(-1).headers.Cookie, "SAPISID=newer");
    assert.equal(JSON.parse(calls.at(-1).body).context.client.gl, "DE");
    assert.deepEqual([counts.recover, counts.expired], [1, 0]);
  }
});

test("requests refused together share one read of the profile", async () => {
  const { session, counts } = fixture([answer(loggedOut), answer(loggedOut), answer({ ok: 1 })]);
  await Promise.all([session.request("/browse"), session.request("/guide")]);
  assert.equal(counts.recover, 1);
});

test("a login that stays refused expires once", async () => {
  for (const [answers, options] of [
    [[answer(loggedOut)], { recovered: [] }],
    [[answer(loggedOut)], { site: [answer(html({ LOGGED_IN: false }))] }],
    [[answer(loggedOut)], {}],
  ]) {
    const { session, counts } = fixture(answers, options);
    await Promise.all(["/browse", "/guide"].map(path => assert.rejects(session.request(path), Rejected)));
    await assert.rejects(session.request("/browse"), Rejected);
    assert.deepEqual([counts.recover, counts.expired, session.expired], [1, 1, true]);
  }
});

test("losing the network while renewing keeps the login for another try", async () => {
  const { session, counts } = fixture([answer(loggedOut), answer(loggedOut), answer({ ok: 1 })],
    { site: [offline, answer(html(page))] });
  await assert.rejects(session.request("/browse"), Offline);
  assert.equal(counts.expired, 0);
  assert.equal((await session.request("/browse")).ok, 1);
});

test("failing to read the profile, as when the app quits meanwhile, keeps the login", async () => {
  const { session, counts } = fixture([answer(loggedOut)], { recovered: new Error("The browser closed early") });
  await assert.rejects(session.request("/browse"), Offline);
  assert.deepEqual([counts.recover, counts.expired, session.expired], [1, 0, false]);
});

test("the saved login is private, replaced whole, and encrypted when there is a keychain", async t => {
  const directory = fs.mkdtempSync(join(tmpdir(), "bloodymusic-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const saved = { cookies: musicCookies(login), config };
  let key;
  const keychain = {
    async read() { if (!key) throw new Error("missing"); return key; },
    async create() { return key = Buffer.alloc(32, 7); },
    async remove() { key = undefined; },
  };
  for (const store of [undefined, keychain]) {
    const file = join(directory, store ? "encrypted" : "plain");
    const vault = openVault(file, store ?? null);
    assert.equal(await vault.load(), undefined);
    await Promise.all([vault.save({ ...saved, config: { version: "0" } }), vault.save(saved)]);
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(file, "utf8").includes("synthetic"), !store);
    assert.deepEqual(await openVault(file, store ?? null).load(), saved);
    if (store) {
      const damaged = JSON.parse(fs.readFileSync(file, "utf8"));
      damaged.tag = Buffer.alloc(16).toString("base64");
      fs.writeFileSync(file, JSON.stringify(damaged));
      assert.equal(await openVault(file, store).load(), undefined);
    }
    await vault.clear();
    await vault.save(saved);
    assert.equal(fs.existsSync(file), false);
  }
  assert.equal(key, undefined);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("play reports use the signed player, a fresh playback ID and only YouTube's playback endpoint", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const plays = new Set();
  let base = "https://s.youtube.com/api/stats/playback?test=1";
  const server = createServer(async (req, res) => {
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      assert.equal(data.videoId, "sample00001");
      assert.equal(data.context.client.clientName, "WEB_REMIX");
      assert.ok(req.headers.authorization);
      res.end(JSON.stringify({ playbackTracking: { videostatsPlaybackUrl: { baseUrl: base } } }));
    } else {
      const query = new URL(req.url, "http://localhost").searchParams;
      assert.equal(query.get("c"), "WEB_REMIX");
      assert.equal(query.get("ver"), "2");
      assert.equal(query.get("test"), "1");
      assert.ok(req.headers.cookie);
      assert.match(query.get("cpn"), /^[\w-]{16}$/);
      plays.add(query.get("cpn"));
      res.writeHead(204).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const transport = (address, options) => {
    const url = new URL(address);
    return fetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, options);
  };
  const session = new Session({ cookies: login, config }, { transport });
  const report = () => session.reportPlay("sample00001", new AbortController().signal);
  await report();
  await report();
  assert.equal(plays.size, 2);
  for (base of ["http://s.youtube.com/api/stats/playback", "https://s.youtube.com.bad.invalid/api/stats/playback",
    "https://music.youtube.com:5000/api/stats/playback", "https://user@s.youtube.com/api/stats/playback",
    "https://s.youtube.com/other", undefined]) await report();
  assert.equal(plays.size, 2);
  assert.equal(session.expired, false);
});

test("an unchanged credential with a later expiry is saved too", () => {
  const original = musicCookies([cookie("SAPISID", "same", { expires: Date.now() / 1000 + 60 })]);
  const updated = mergeCookies(original, ["SAPISID=same; Max-Age=7200; path=/; domain=.youtube.com"]);
  assert.ok(updated[0].expires > original[0].expires + 3600);
});

test("an incomplete settings page during recovery is not a sign-out", async () => {
  const { session, counts } = fixture([answer(loggedOut)], { site: [answer(html({}))] });
  await assert.rejects(session.request("/guide"));
  assert.equal(counts.expired, 0);
  assert.ok(!session.expired);
});
