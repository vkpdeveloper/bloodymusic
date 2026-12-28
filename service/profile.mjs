import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

function browserPaths(platform, env, home) {
  if (platform === "darwin") {
    const names = ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"];
    return names.flatMap(name => ["/Applications", join(home, "Applications")]
      .map(root => join(root, name + ".app", "Contents", "MacOS", name)));
  }
  if (platform === "win32") {
    const roots = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]
      .filter(root => root && isAbsolute(root));
    const apps = [
      "Google/Chrome/Application/chrome.exe",
      "Microsoft/Edge/Application/msedge.exe",
      "BraveSoftware/Brave-Browser/Application/brave.exe",
      "Chromium/Application/chrome.exe",
    ];
    return apps.flatMap(app => roots.map(root => join(root, app)));
  }
  if (platform === "linux") {
    return [
      "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/google-chrome",
      "/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable", "/opt/microsoft/msedge/msedge",
      "/usr/bin/brave-browser", "/usr/bin/brave-browser-stable", "/opt/brave.com/brave/brave-browser",
      "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium",
    ];
  }
  return [];
}

export function findBrowser({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  for (const file of browserPaths(platform, env, home)) {
    try {
      if (!isAbsolute(file) || !fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // Missing or inaccessible installation. Try the next supported browser.
    }
  }
  return null;
}

function dataHome(platform, env, home) {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.LOCALAPPDATA || join(home, "AppData", "Local");
  if (platform === "linux") return env.XDG_DATA_HOME || join(home, ".local", "share");
  throw new Error("Unsupported browser platform");
}

const unsafe = () => new Error("Unsafe Bloody Music profile directory");

function privateDirectory(path) {
  const existing = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!existing) fs.mkdirSync(path, { mode: 0o700 });
  else if (!existing.isDirectory() || existing.isSymbolicLink()
    || (process.getuid && existing.uid !== process.getuid())) throw unsafe();
  return !existing;
}

function markerExists(path, size = 0) {
  const file = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!file) return false;
  if (!file.isFile() || file.nlink !== 1 || file.size !== size) throw unsafe();
  return true;
}

export function openProfile({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const base = dataHome(platform, env, home);
  if (!isAbsolute(base) || dirname(base) === base) throw unsafe();
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const root = join(fs.realpathSync.native(base), platform === "linux" ? "bloodymusic" : "Bloody Music");
  privateDirectory(root);
  const directory = join(root, "browser");
  const owner = join(directory, ".bloodymusic-profile");
  const marker = join(directory, ".resume");
  const create = (path, value = "") => fs.writeFileSync(path, value, { flag: "wx", mode: 0o600 });

  // Never adopt an existing browser directory that this app didn't create.
  if (privateDirectory(directory)) create(owner, randomUUID());
  if (!markerExists(owner, 36)) throw unsafe();
  // A stale handle must never retire a new session, even if the inode is reused.
  const generation = fs.readFileSync(owner, "utf8");
  if (!/^[a-f0-9-]{36}$/.test(generation)) throw unsafe();
  const original = fs.lstatSync(directory);
  let retired = false;
  function check() {
    if (retired || fs.realpathSync.native(directory) !== directory) throw unsafe();
    const current = fs.lstatSync(directory);
    if (current.dev !== original.dev || current.ino !== original.ino
      || !markerExists(owner, 36) || fs.readFileSync(owner, "utf8") !== generation) throw unsafe();
  }
  check();
  if (process.platform !== "win32" && (original.mode & 0o077)) fs.chmodSync(directory, 0o700);

  return {
    directory,
    session: join(root, "session"),
    get remembered() {
      if (retired) return false;
      check();
      return markerExists(marker);
    },
    remember() {
      check();
      if (!markerExists(marker)) create(marker);
    },
    forget() {
      check();
      if (markerExists(marker)) fs.unlinkSync(marker);
    },
    retire() {
      if (retired) return;
      check();
      fs.rmSync(directory, { recursive: true, maxRetries: 3 });
      retired = true;
    },
  };
}
