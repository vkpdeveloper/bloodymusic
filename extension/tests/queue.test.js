const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = readFileSync(require.resolve("../queue.js"), "utf8");
const origin = "https://music.youtube.com";
const id = "aBcd-1234_5";
const watch = origin + "/watch?v=" + id;

function fixture(href = origin) {
  const clicks = [];
  const rows = [];
  const clears = [];
  let menus = [];
  function node(text, onClick = () => clicks.push(text)) {
    return {
      textContent: text,
      getAttribute(name) { return this[name] ?? null; },
      closest(css) {
        if (css.includes("[hidden]")) return this.hidden ? this : null;
        if (css.includes("[disabled]")) return this.disabled ? this : null;
        if (css === "ytmusic-player-queue") return this.inQueue ? this : null;
        return this.parentRow;
      },
      click: onClick,
    };
  }
  function row(inQueue, videoId, options = []) {
    const target = node("");
    target.inQueue = inQueue;
    target["video-id"] = videoId;
    const trigger = node("More actions", () => {
      clicks.push("open");
      menus = [{ ...node(""), querySelectorAll: () => options }];
    });
    target.querySelectorAll = selector => {
      const element = selector.startsWith("a[") ? target.link : selector === "img" ? target.image
        : selector.startsWith("button") ? target.move : trigger;
      if (!element) return [];
      element.parentRow = target;
      return [element];
    };
    rows.push(target);
    return target;
  }
  const document = { querySelectorAll(selector) {
    if (selector === "ytmusic-menu-popup-renderer") return menus;
    if (selector.startsWith("ytmusic-player-queue :is")) return clears;
    return selector.includes("ytmusic-two-row") ? rows : rows.filter(row => row.inQueue);
  } };
  const ctx = { document, location: new URL(href), URL, setTimeout: fn => queueMicrotask(fn) };
  runInNewContext(script, ctx);
  return { clicks, row, node, clears, menus, command: ctx.bloodyQueue?.command };
}

test("catalog actions choose exact labels for the requested video", async () => {
  for (const [action, expected] of [["add", "Add to queue"], ["nextInQueue", "Play next"]]) {
    const { command, row, node, clicks } = fixture();
    row(false, "differentID", [node("Add to queue")]);
    row(false, "", [node("Play next"), node("Add to playlist"), node("Add to queue")])
      .link = Object.assign(node(""), { href: origin + "/watch?list=xyz&v=" + id });
    assert.equal(await command(action, watch), true);
    assert.deepEqual(clicks, ["open", expected]);
  }
});

test("only a unique visible queue row can be removed, including thumbnail-only entries", async () => {
  const { command, row, node, clicks } = fixture();
  row(false, id, [node("Remove from library")]);
  const target = row(true, "", [node("Remove from library"), node("Remove from queue")]);
  target.image = Object.assign(node(""), { currentSrc: "https://i.ytimg.com/vi_webp/" + id + "/mqdefault.webp" });
  const duplicate = row(true, id);
  assert.equal(await command("remove", watch), false);
  duplicate.hidden = true;
  assert.equal(await command("remove", watch), true);
  assert.deepEqual(clicks, ["open", "Remove from queue"]);
});

test("reorder and clear use the site's own buttons and never bulk-remove tracks", async () => {
  const { command, row, node, clicks, clears } = fixture();
  const item = row(true, id);
  item.move = node("Move up");
  assert.equal(await command("raise", watch), true);
  item.move = node("Move down");
  assert.equal(await command("lower", watch), true);
  clears.push(node("Remove from queue"));
  assert.equal(await command("clearQueue", ""), false);
  clears.push(node("Clear queue"));
  assert.equal(await command("clearQueue", ""), true);
  assert.deepEqual(clicks, ["Move up", "Move down", "Clear queue"]);
});

test("rejects untrusted links, unsupported commands, stale menus and unavailable actions", async () => {
  assert.equal(fixture("https://www.youtube.com").command, undefined);
  const { command, row, node, clicks, menus } = fixture();
  row(true, id, [node("Remove from playlist")]);
  for (const url of ["/watch?v=" + id, watch + "&v=" + id, watch.replace("https:", "http:"),
    watch.replace(".com/", ".com.evil.test/"), watch + "a"]) {
    assert.equal(await command("remove", url), false);
  }
  assert.equal(await command("constructor", watch), false);
  menus.push(node("Unrelated popup"));
  assert.equal(await command("remove", watch), false);
  assert.deepEqual(clicks, []);
  menus.pop();
  assert.equal(await command("remove", watch), false);
  assert.deepEqual(clicks, ["open"]);
});

test("a delayed menu cannot act on a recycled queue row", async () => {
  const { command, row, node, clicks } = fixture();
  const options = [];
  const item = row(true, id, options);
  const pending = command("remove", watch);
  const concurrent = command("add", watch);
  item["video-id"] = "differentID";
  options.push(node("Remove from queue"));
  assert.equal(await concurrent, false);
  assert.equal(await pending, false);
  assert.deepEqual(clicks, ["open"]);
});
