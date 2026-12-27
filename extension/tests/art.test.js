const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = readFileSync(require.resolve("../art.js"), "utf8");
const cover = "https://i.ytimg.com/vi/abc/0.jpg?size=large";
const jpeg = new Blob([Uint8Array.of(255, 216, 255, 217)], { type: "image/jpeg" });

function page(keys, encode = () => jpeg) {
  const jobs = [];
  const requests = [];
  const sizes = [];
  const bitmap = { width: 100, height: 100, close() { this.closed = true; } };
  const context = {
    URL, AbortSignal, btoa,
    location: { origin: "https://music.youtube.com" },
    requestIdleCallback: job => jobs.push(job),
    document: {
      images: keys.map(currentSrc => ({ currentSrc, complete: true, naturalWidth: 640, naturalHeight: 320 })),
      createElement() {
        return {
          getContext: () => ({ drawImage() {} }),
          toBlob(done, type, quality) {
            sizes.push([this.width, this.height, type, quality]);
            done(encode(quality, sizes.length));
          },
        };
      },
    },
    async fetch(key, options) {
      requests.push({ key, options });
      return new Response(jpeg);
    },
    createImageBitmap: async () => bitmap,
  };
  runInNewContext(script, context);
  return { next: context.bloodyArt.next, jobs, requests, sizes, bitmap };
}

test("polls without waiting, prioritizes the player and shelf fronts, and sends each URL once", async () => {
  const cards = Array.from({ length: 6 }, (_, i) => ({ cover: `https://lh3.googleusercontent.com/${i}` }));
  const second = "https://yt3.ggpht.com/second";
  const library = "https://ytimg.com/library";
  const queue = "https://i.ytimg.com/queue";
  const snapshot = {
    cover, shelves: [{ cards }, { cards: [{ cover: second }] }],
    library: [{ cover }, { cover: library }], queue: [{ cover: queue }],
  };
  const expected = [cover, ...cards.slice(0, 5).map(card => card.cover), second, library, queue, cards[5].cover];
  const { next, jobs, requests, sizes } = page(expected);
  assert.equal(await next(snapshot), null);
  for (const key of expected) {
    assert.equal(await next(snapshot), null);
    assert.equal(jobs.length, 1);
    await jobs.shift()();
    const result = await next(snapshot);
    assert.equal(result.key, key);
    assert.equal(result.data, "/9j/2Q==");
  }
  assert.deepEqual(sizes[0], [220, 110, "image/jpeg", 0.8]);
  assert.equal(await next(snapshot), null);
  assert.equal(jobs.length, 0);
  assert.equal(requests.length, 0);
});

test("rejects untrusted URLs before touching loaded images or fetching", async () => {
  const keys = [
    "http://i.ytimg.com/x", "https://ytimg.com.attacker.test/x", "https://notggpht.com/x",
    "https://user:pass@lh3.googleusercontent.com/x", "https://ytimg.com:8080/x",
    "https://ytimg.com@attacker.test/x", "data:image/jpeg;base64,AAAA", "//i.ytimg.com/x", "https:ytimg.com/x",
  ];
  const { next, jobs } = page(keys);
  assert.equal(await next({ library: keys.map(cover => ({ cover })) }), null);
  assert.equal(jobs.length, 0);
});

test("navigation drops obsolete work without marking it as sent", async () => {
  const other = "https://i.ytimg.com/other";
  const { next, jobs } = page([cover, other]);
  await next({ cover });
  await jobs.shift()();
  assert.equal(await next({ cover: other }), null);
  await jobs.shift()();
  assert.equal((await next({ cover: other })).key, other);
  assert.equal(await next({ cover }), null);
  await jobs.shift()();
  assert.equal((await next({ cover })).key, cover);
});

test("a tainted canvas falls back to anonymous CORS and retries an oversized JPEG", async () => {
  const { next, jobs, requests, sizes, bitmap } = page([cover], (quality, attempt) => {
    if (attempt === 1) throw new Error("tainted canvas");
    return quality > 0.6 ? new Blob([new Uint8Array(40000)], { type: "image/jpeg" }) : jpeg;
  });
  await next({ cover });
  await jobs.shift()();
  assert.equal((await next({ cover })).data, "/9j/2Q==");
  assert.equal(requests.length, 1);
  const { key, options } = requests[0];
  assert.equal(key, cover);
  assert.equal(options.mode, "cors");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.deepEqual(sizes.at(-1), [100, 100, "image/jpeg", 0.55]);
  assert.equal(bitmap.closed, true);
});

test("an oversized player image cannot block later covers or spin on retries", async () => {
  const other = "https://i.ytimg.com/other";
  const { next, jobs } = page([cover, other], (_, attempt) =>
    attempt <= 2 ? new Blob([new Uint8Array(40000)], { type: "image/jpeg" }) : jpeg);
  const snapshot = { cover, queue: [{ cover: other }] };
  await next(snapshot);
  await jobs.shift()();
  assert.equal(await next(snapshot), null);
  await jobs.shift()();
  assert.equal((await next(snapshot)).key, other);
  assert.equal(jobs.length, 0);
});
