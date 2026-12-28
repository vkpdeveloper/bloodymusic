import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readCookies, signIn, signedInSince } from "./browser.mjs";

const program = resolve("browser");

function folder(t) {
  const path = fs.mkdtempSync(join(tmpdir(), "bloodymusic-test-"));
  t.after(() => fs.rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
  return path;
}

// Stands in for the browser with a real process, so a test can tell whether it was left running.
function browser(script) {
  const started = {};
  started.launch = (file, args, options) => {
    assert.equal(file, program);
    Object.assign(started, { args, options });
    started.child = spawn(process.execPath, ["-e", script], options);
    return started.child;
  };
  started.running = () => started.child.exitCode === null && started.child.signalCode === null;
  return started;
}
const stays = "setInterval(() => {}, 1000)";

function saveLogin(profile, names, when = Date.now() + 1000, host = ".youtube.com") {
  fs.mkdirSync(join(profile, "Default"), { recursive: true });
  const database = new DatabaseSync(join(profile, "Default", "Cookies"));
  database.exec("CREATE TABLE IF NOT EXISTS cookies (host_key TEXT, name TEXT, encrypted_value BLOB, last_update_utc INTEGER)");
  const insert = database.prepare("INSERT INTO cookies VALUES (?, ?, x'00', ?)");
  for (const name of names) insert.run(host, name, (BigInt(when) + 11644473600000n) * 1000n);
  database.close();
}

test("a login is recognized by new account cookies on YouTube only", t => {
  const since = Date.now();
  const cases = [
    [["SAPISID", "LOGIN_INFO"], undefined, undefined, true],
    [["__Secure-3PAPISID", "LOGIN_INFO"], undefined, undefined, true],
    [["SAPISID"], undefined, undefined, false],
    [["YSC", "LOGIN_INFO"], undefined, undefined, false],
    [["SAPISID", "LOGIN_INFO"], since - 60000, undefined, false],
    [["SAPISID", "LOGIN_INFO"], undefined, ".google.com", false],
  ];
  assert.equal(signedInSince(folder(t), since), false);
  for (const [names, when, host, expected] of cases) {
    const profile = folder(t);
    saveLogin(profile, names, when, host);
    assert.equal(signedInSince(profile, since), expected, names.join());
  }
  const damaged = folder(t);
  fs.mkdirSync(join(damaged, "Default"));
  fs.writeFileSync(join(damaged, "Default", "Cookies"), "half written");
  assert.equal(signedInSince(damaged, since), false);
});

test("the sign-in window is an ordinary browser and closes itself after the login", async t => {
  const profile = folder(t);
  const window = browser(stays);
  const done = signIn(program, profile, { launch: window.launch, windows: async () => 1, interval: 20 });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(window.running());
  assert.equal(window.options.stdio, "ignore");
  assert.equal(window.args.at(-1), "https://music.youtube.com/");
  assert.ok(window.args.includes("--user-data-dir=" + profile));
  assert.ok(window.args.every(arg => !/debugging|automation|extension|headless/.test(arg)));
  saveLogin(profile, ["SAPISID", "LOGIN_INFO"]);
  assert.equal(await done, "");
  assert.equal(window.running(), false);
});

test("closing the window ends sign-in, also when the browser itself keeps running", async t => {
  const quit = browser("");
  assert.equal(await signIn(program, folder(t), { launch: quit.launch, windows: undefined, interval: 20 }), "");
  const open = browser(stays);
  const counts = [0, undefined, 1, 0, 1, 0, 0];
  assert.equal(await signIn(program, folder(t), { launch: open.launch, windows: async () => counts.shift(), interval: 5 }), "");
  assert.equal(counts.length, 0);
  assert.equal(open.running(), false);
});

test("cancelling closes the sign-in window and a failed browser is reported", async t => {
  const window = browser(stays);
  const cancel = new AbortController();
  const done = signIn(program, folder(t), { launch: window.launch, windows: async () => 1, interval: 20, signal: cancel.signal });
  setTimeout(() => cancel.abort(), 60);
  await done;
  assert.equal(window.running(), false);
  assert.match(await signIn(program, folder(t), { launch: browser("process.exit(3)").launch, windows: undefined }), /stopped unexpectedly/);
  const missing = () => spawn(join(folder(t), "missing"), [], { stdio: "ignore" });
  assert.match(await signIn(program, folder(t), { launch: missing, windows: undefined }), /Could not open/);
});

const answers = `
  const { createReadStream, writeSync } = require("node:fs");
  const cookies = [{ name: "SAPISID", domain: ".youtube.com" }, { name: "SID", domain: ".google.com" }, { name: "X", domain: ".notyoutube.com" }];
  createReadStream(null, { fd: 3 }).on("data", data => {
    for (const text of data.toString().split("\\0").filter(Boolean)) {
      const { id, method } = JSON.parse(text);
      if (method === "Browser.close") process.exit();
      const body = Buffer.from(JSON.stringify({ id, result: { cookies } }) + "\\0");
      writeSync(4, body.subarray(0, 9));
      setTimeout(() => writeSync(4, body.subarray(9)), 20);
    }
  });`;

test("cookies are read over a private pipe without a window, and only YouTube's are kept", async t => {
  const hidden = browser(answers);
  const cookies = await readCookies(program, folder(t), { launch: hidden.launch });
  assert.deepEqual(cookies.map(({ name }) => name), ["SAPISID"]);
  assert.ok(hidden.args.includes("--headless=new"));
  assert.ok(hidden.args.includes("--remote-debugging-pipe"));
  assert.ok(!hidden.args.some(arg => /--remote-debugging-port|--no-sandbox/.test(arg)));
  assert.equal(hidden.running(), false);
});

test("a browser that never answers, exits early or is cancelled is not left running", async t => {
  const silent = browser(stays);
  await assert.rejects(readCookies(program, folder(t), { launch: silent.launch, timeout: 100 }));
  assert.equal(silent.running(), false);
  await assert.rejects(readCookies(program, folder(t), { launch: browser("").launch }));
  const cancelled = browser(stays);
  await assert.rejects(readCookies(program, folder(t), { launch: cancelled.launch, signal: AbortSignal.timeout(100) }));
  assert.equal(cancelled.running(), false);
});
