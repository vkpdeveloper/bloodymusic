import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import { findBrowser, openProfile } from "./profile.mjs";

function fixture(t, platform = "linux") {
  const home = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "bloodymusic-profile-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: join(home, "Local"), XDG_DATA_HOME: join(home, "data") };
  return { home, env, platform };
}

test("discovery prefers Chrome, skips inaccessible programs and never launches a browser", t => {
  const settings = fixture(t);
  const installed = new Set();
  t.mock.method(fs, "statSync", file => ({ isFile: () => installed.has(file) }));
  t.mock.method(fs, "accessSync", file => {
    if (file === "/usr/bin/google-chrome") throw new Error("not executable");
  });
  assert.equal(findBrowser(settings), null);
  installed.add("/usr/bin/google-chrome");
  installed.add("/usr/bin/chromium");
  assert.equal(findBrowser(settings), "/usr/bin/chromium");
  installed.add("/usr/bin/google-chrome-stable");
  assert.equal(findBrowser(settings), "/usr/bin/google-chrome-stable");
  const mac = { ...settings, platform: "darwin" };
  installed.add(join("/Applications", "Ardia.app", "Contents", "MacOS", "Ardia"));
  assert.equal(findBrowser(mac), null);
  installed.add(join("/Applications", "Chromium.app", "Contents", "MacOS", "Chromium"));
  const chrome = join("Google Chrome.app", "Contents", "MacOS", "Google Chrome");
  installed.add(join(settings.home, "Applications", chrome));
  assert.equal(findBrowser(mac), join(settings.home, "Applications", chrome));
  installed.add(join("/Applications", chrome));
  assert.equal(findBrowser(mac), join("/Applications", chrome));
  const edge = join(settings.env.LOCALAPPDATA, "Microsoft/Edge/Application/msedge.exe");
  installed.add(edge);
  assert.equal(findBrowser({ ...settings, platform: "win32" }), edge);
  t.mock.restoreAll();
});

for (const platform of ["linux", "win32", "darwin"]) {
  test(platform + " stores the resume marker in a private, dedicated profile", t => {
    const settings = fixture(t, platform);
    settings.env.CHROME_USER_DATA_DIR = join(settings.home, "other-profile");
    const profile = openProfile(settings);
    assert.ok(isAbsolute(profile.directory));
    assert.ok(profile.directory.startsWith(settings.home));
    assert.equal(fs.existsSync(settings.env.CHROME_USER_DATA_DIR), false);
    if (process.platform !== "win32") assert.equal(fs.statSync(profile.directory).mode & 0o077, 0);
    assert.equal(profile.remembered, false);
    profile.remember();
    profile.remember();
    const reopened = openProfile(settings);
    assert.equal(reopened.directory, profile.directory);
    assert.equal(reopened.remembered, true);
    reopened.forget();
    reopened.forget();
    assert.equal(profile.remembered, false);
    const sibling = join(dirname(profile.directory), "keep");
    fs.writeFileSync(sibling, "keep");
    profile.remember();
    profile.retire();
    profile.retire();
    assert.equal(profile.remembered, false);
    assert.equal(fs.existsSync(profile.directory), false);
    assert.equal(fs.readFileSync(sibling, "utf8"), "keep");
    assert.equal(openProfile(settings).remembered, false);
    assert.throws(() => reopened.retire(), /Unsafe/);
  });
}

test("refuses arbitrary existing folders, relative paths and a substituted link", t => {
  const settings = fixture(t);
  const profile = openProfile(settings);
  const data = join(settings.home, "unrelated");
  fs.renameSync(profile.directory, data);
  fs.mkdirSync(profile.directory);
  assert.throws(() => openProfile(settings), /Unsafe/);
  fs.rmdirSync(profile.directory);
  fs.symlinkSync(data, profile.directory, "junction");
  assert.throws(() => openProfile(settings), /Unsafe/);
  assert.throws(() => profile.retire(), /Unsafe/);
  assert.ok(fs.existsSync(data));
  settings.env.XDG_DATA_HOME = "../relative";
  assert.throws(() => openProfile(settings), /Unsafe/);
});

test("cleanup unlinks nested links without following them", t => {
  const settings = fixture(t);
  const profile = openProfile(settings);
  const other = join(settings.home, "elsewhere");
  fs.mkdirSync(other);
  fs.writeFileSync(join(other, "preserve"), "keep");
  fs.symlinkSync(other, join(profile.directory, "link"), "junction");
  profile.retire();
  assert.equal(fs.readFileSync(join(other, "preserve"), "utf8"), "keep");
});
