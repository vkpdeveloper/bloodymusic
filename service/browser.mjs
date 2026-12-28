// The browser runs for two things only: the sign-in window, and a moment without a window to
// read the cookies that window left behind. Every function here ends with the browser closed.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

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
  if (isRunning()) child.kill("SIGKILL");
  await exited;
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

/** Whether a login newer than `since` (ms) is in the profile. Reads cookie names, never values. */
export function signedInSince(directory, since) {
  const source = ["Default/Network/Cookies", "Default/Cookies"].map(path => join(directory, path)).find(path => fs.existsSync(path));
  if (!source) return false;
  // The browser owns the database, so only open a private copy.
  const copy = fs.mkdtempSync(join(tmpdir(), "bloodymusic-"));
  let database;
  try {
    for (const suffix of ["", "-journal", "-wal"]) {
      if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, join(copy, "Cookies" + suffix));
    }
    database = new DatabaseSync(join(copy, "Cookies"));
    // Chrome counts microseconds from 1601.
    const names = database.prepare("SELECT name FROM cookies WHERE host_key = '.youtube.com' AND last_update_utc > ?")
      .all((BigInt(Math.floor(since)) + 11644473600000n) * 1000n).map(row => row.name);
    return names.includes("LOGIN_INFO") && (names.includes("SAPISID") || names.includes("__Secure-3PAPISID"));
  } catch {
    return false; // Locked, or copied in the middle of a write. The next look finds it.
  } finally {
    database?.close();
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

/**
 * Opens an ordinary browser window for signing in. Google refuses automated browsers, so nothing
 * is ever attached to it. Resolves with a problem to show, or "", once the browser has closed.
 */
export async function signIn(executable, directory, {
  signal, launch = spawn, windows = process.platform === "darwin" ? countWindows : undefined, interval = 500,
} = {}) {
  await profileFree(directory, signal);
  if (signal?.aborted) return "";
  const since = Date.now();
  const browser = start(launch, executable, directory, ["--new-window", music], "ignore");
  const isRunning = () => browser.running;
  const aborted = new Promise(resolve => signal?.addEventListener("abort", resolve, { once: true }));
  let opened = false;
  let missing = 0;
  try {
    while (isRunning() && !signal?.aborted) {
      await Promise.race([browser.exited, aborted, delay(interval, undefined, { ref: false })]);
      if (!isRunning() || signal?.aborted || signedInSince(directory, since)) break;
      const count = await windows?.(browser.child.pid);
      if (count) {
        opened = true;
        missing = 0;
      } else if (opened && count === 0 && ++missing === 2) break;
    }
  } finally {
    if (isRunning()) {
      await stop(browser, isRunning);
      browser.failure = "";
    }
  }
  return browser.failure;
}

/** Reads the profile's YouTube cookies through a private pipe, without opening a window. */
export async function readCookies(executable, directory, { signal, launch = spawn, timeout = 20000 } = {}) {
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
      const chunks = [];
      output.on("error", reject).on("data", chunk => {
        chunks.push(chunk);
        if (chunk.at(-1) !== 0) return;
        for (const text of Buffer.concat(chunks).toString("utf8").split("\0").filter(Boolean)) {
          const message = JSON.parse(text);
          if (message.id === 1) resolve(message.result?.cookies);
        }
      });
      limit.addEventListener("abort", () => reject(limit.reason), { once: true });
      browser.exited.then(() => reject(new Error(browser.failure || "The browser closed early")));
    });
    send({ id: 1, method: "Storage.getCookies" });
    const cookies = await answer;
    if (!cookies) throw new Error("The browser returned no cookies");
    return cookies.filter(({ domain }) => /(^|\.)youtube\.com$/.test(domain));
  } finally {
    if (browser.running) {
      send({ id: 2, method: "Browser.close" });
      await Promise.race([browser.exited, delay(2000, undefined, { ref: false })]);
    }
    await stop(browser, () => browser.running, 1000);
    input.destroy();
    output.destroy();
  }
}
