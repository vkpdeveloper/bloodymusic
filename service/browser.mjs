// Sign-in uses an ordinary browser window. Only the windowless browser that reads
// or renews the profile gets a private pipe. Both exit before the next launch.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { Offline } from "./session.mjs";

const music = "https://music.youtube.com/";
// With a locked Linux keyring, a browser without a window waits forever for someone to unlock it.
// The saved session next to this profile is a private file there too.
const keyring = process.platform === "linux" ? ["--password-store=basic"] : [];

function start(launch, executable, directory, args, stdio) {
  if (!isAbsolute(executable) || !isAbsolute(directory)) throw new Error("Invalid browser path");
  const child = launch(executable, [`--user-data-dir=${directory}`, "--no-first-run", "--no-default-browser-check",
    "--disable-background-mode", ...keyring, ...args], { stdio });
  const browser = { child, running: true, failure: "" };
  browser.exited = new Promise(resolve => {
    child.once("error", () => {
      browser.running = false;
      browser.failure = "Could not open the browser. Check that it is installed correctly.";
      resolve();
    });
    child.once("exit", (code, signal) => {
      browser.running = false;
      if (code || signal) browser.failure = "The browser stopped unexpectedly. Try again.";
      resolve();
    });
  });
  return browser;
}

// Chromium treats SIGINT as Quit, which also saves its cookies. On Windows taskkill without
// /F asks the windows to close. Force it only when that does not work.
async function stop({ child, exited }, isRunning, wait = 5000) {
  if (!isRunning()) return;
  if (process.platform === "win32") execFile("taskkill", ["/PID", String(child.pid)], () => {});
  else child.kill("SIGINT");
  await Promise.race([exited, delay(wait, undefined, { ref: false })]);
  if (isRunning()) {
    child.kill("SIGKILL");
    await exited;
    throw new Error("The browser did not finish saving the login");
  }
}

// A browser that is still closing would take over a new launch on the same profile.
async function profileFree(directory, signal) {
  for (let i = 0; i < 50 && !signal?.aborted; i++) {
    try {
      process.kill(Number(fs.readlinkSync(join(directory, "SingletonLock")).split("-").at(-1)), 0);
    } catch {
      return; // No lock, or its browser is gone.
    }
    await delay(100);
  }
  if (!signal?.aborted) throw new Error("The browser profile is still in use");
}

// Chrome keeps running without windows on a Mac. Counting windows needs no permission there.
export function countWindows(pid) {
  const script = `ObjC.import("CoreGraphics");
    ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0)))
      .filter(w => w.kCGWindowOwnerPID === ${Number(pid)} && w.kCGWindowBounds.Height > 1).length`;
  return new Promise(resolve => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 3000 },
      (error, output) => resolve(error ? undefined : Number(output)));
  });
}

// Only names and times leave SQLite. A locked database gets another chance on the next
// poll and after Quit, when Chromium has flushed the last transaction.
export function signedInSince(directory, since = 0) {
  const source = ["Default/Network/Cookies", "Default/Cookies"].map(path => join(directory, path)).find(path => fs.existsSync(path));
  if (!source) return false;
  let database;
  try {
    database = new DatabaseSync(source, { readOnly: true });
    // Chrome counts microseconds from 1601.
    const micros = ms => (BigInt(Math.floor(ms)) + 11644473600000n) * 1000n;
    const rows = database.prepare(`SELECT name, last_update_utc > ? AS fresh FROM cookies
      WHERE host_key = '.youtube.com' AND (expires_utc = 0 OR expires_utc > ?)`).all(micros(since), micros(Date.now()));
    const has = name => rows.some(row => row.name === name);
    if (!has("LOGIN_INFO") || !(has("SAPISID") || has("__Secure-3PAPISID"))) return false;
    // Returning listeners keep LOGIN_INFO. A new session timestamp, unlike SIDCC or
    // visitor cookies alone, is also evidence of a visit with that account.
    return !since || rows.some(({ name, fresh }) => fresh &&
      ["LOGIN_INFO", "__Secure-1PSIDTS", "__Secure-3PSIDTS", "__Secure-1PSIDRTS", "__Secure-3PSIDRTS"].includes(name));
  } catch {
    return false;
  } finally {
    database?.close();
  }
}

/**
 * Opens an ordinary browser window for signing in. Google refuses automated browsers, so nothing
 * is ever attached to it. Resolves with a problem to show, or "", once the browser has closed.
 */
export async function signIn(executable, directory, {
  signal, launch = spawn, windows = process.platform === "darwin" ? countWindows : undefined, interval = 180, onLogin = () => {},
} = {}) {
  await profileFree(directory, signal);
  if (signal?.aborted) return "";
  const since = Date.now();
  const browser = start(launch, executable, directory, ["--new-window", music], "ignore");
  const isRunning = () => browser.running;
  const aborted = new Promise(resolve => signal?.addEventListener("abort", resolve, { once: true }));
  let opened = false;
  let missing = 0;
  let noticed = false;
  try {
    while (isRunning() && !signal?.aborted) {
      await Promise.race([browser.exited, aborted, delay(missing ? Math.min(50, interval) : interval, undefined, { ref: false })]);
      if (!isRunning() || signal?.aborted) break;
      if (signedInSince(directory, since)) {
        noticed = true;
        break;
      }
      if (!windows) continue;
      const count = await Promise.race([windows(browser.child.pid), browser.exited, aborted]);
      if (count) {
        opened = true;
        missing = 0;
      } else if (opened && count === 0 && ++missing === 2) break;
    }
    if (!signal?.aborted && !browser.failure && (noticed || signedInSince(directory))) {
      noticed = true;
      onLogin();
    }
  } finally {
    if (isRunning()) {
      await stop(browser, isRunning);
      browser.failure = "";
    }
  }
  if (!noticed && !signal?.aborted && !browser.failure && signedInSince(directory)) onLogin();
  return browser.failure;
}

/** Reads the profile's YouTube cookies through a private pipe, without opening a window. */
export async function readCookies(executable, directory, { signal, launch = spawn, timeout = 20000, renew = false } = {}) {
  await profileFree(directory, signal);
  signal?.throwIfAborted();
  const browser = start(launch, executable, directory, ["--headless=new", "--remote-debugging-pipe", "about:blank"],
    ["ignore", "ignore", "ignore", "pipe", "pipe"]);
  const [, , , input, output] = browser.child.stdio;
  const limit = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  const send = message => input.write(JSON.stringify(message) + "\0");
  try {
    input.on("error", () => {});
    const answer = new Promise((resolve, reject) => {
      let pending = "";
      let page;
      let navigating = false;
      const read = () => send({ id: 5, method: "Storage.getCookies" });
      output.setEncoding("utf8").on("error", reject).on("data", chunk => {
        const messages = (pending + chunk).split("\0");
        pending = messages.pop();
        for (const text of messages) {
          let message;
          try { message = JSON.parse(text); } catch { return reject(new Error("Invalid browser reply")); }
          const { id, result, method, sessionId } = message;
          if (message.error || (id && !result)) return reject(new Error("The browser could not read the profile"));
          if (id === 1) {
            send({ id: 2, method: "Target.attachToTarget", params: { targetId: result.targetId, flatten: true } });
          } else if (id === 2) {
            page = result.sessionId;
            send({ id: 3, method: "Page.enable", sessionId: page });
          } else if (id === 3) {
            send({ id: 4, method: "Page.navigate", sessionId: page, params: { url: music } });
          } else if (id === 4) {
            if (result.errorText) return reject(new Offline("Could not open YouTube Music"));
            // The initial blank document may also have sent a load event.
            navigating = true;
          } else if (navigating && sessionId === page && method === "Page.domContentEventFired") {
            navigating = false;
            read();
          } else if (id === 5) resolve(result?.cookies);
        }
      });
      limit.addEventListener("abort", () => reject(limit.reason), { once: true });
      browser.exited.then(() => reject(new Error(browser.failure || "The browser closed early")));
      if (renew) send({ id: 1, method: "Target.createTarget", params: { url: "about:blank" } });
      else read();
    });
    const cookies = await answer;
    if (!cookies) throw new Error("The browser returned no cookies");
    return cookies.filter(({ domain }) => /(^|\.)youtube\.com$/.test(domain));
  } finally {
    if (browser.running) {
      send({ id: 6, method: "Browser.close" });
      await Promise.race([browser.exited, delay(2000, undefined, { ref: false })]);
    }
    // Cookies already in hand are good even if the browser had to be killed.
    await stop(browser, () => browser.running, 1000).catch(() => {});
    input.destroy();
    output.destroy();
  }
}
