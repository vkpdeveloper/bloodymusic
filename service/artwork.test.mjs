import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { APP_COVERS, artworkSource, openArtwork } from "./artwork.mjs";

const cover = "https://lh3.googleusercontent.com/album=w60-h60-l90-rj";
const avatar = "https://yt3.ggpht.com/channel=s88-c-k-c0x00ffffff-no-rj";
const cards = count => Array.from({ length: count }, (_, i) => ({ cover: `https://i.ytimg.com/art${i}` }));
const image = (bytes = 3, type = "image/jpeg") => new Response(new Uint8Array(bytes), { headers: { "content-type": type } });
const room = 384 * 1024;

function page(t, load = () => image()) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    return load(url);
  });
  return { artwork: openArtwork(), requests };
}

async function drain(artwork, snapshot, limit = room) {
  const received = [];
  for (let i = 0; i < 100; i++) {
    received.push(...artwork.take(snapshot, limit).map(({ key }) => key));
    await settle();
  }
  return received;
}

test("covers are requested as JPEG at the shown size and only from YouTube's hosts", () => {
  assert.equal(artworkSource(cover, 320), "https://lh3.googleusercontent.com/album=w320-h320-l90-rj");
  assert.equal(artworkSource(avatar, 640), "https://yt3.ggpht.com/channel=s640-c-k-c0x00ffffff-no-rj");
  assert.equal(artworkSource("https://yt3.googleusercontent.com/a=w226-h226-l90-rw", 320), "https://yt3.googleusercontent.com/a=w320-h320-l90-rj");
  assert.equal(artworkSource("https://yt3.ggpht.com/plain", 320), "https://yt3.ggpht.com/plain=s320-rj");
  assert.equal(artworkSource("https://lh3.googleusercontent.com/wide=w320-h180", 640), "https://lh3.googleusercontent.com/wide=w320-h180-rj");
  for (const same of [cover + "?sig=example", "https://i.ytimg.com/vi/x/hqdefault.jpg", "https://music.youtube.com/image/mix"]) {
    assert.equal(artworkSource(same, 320), same);
  }
  for (const bad of [
    "http://i.ytimg.com/x", "https://ytimg.com.attacker.test/x", "https://notggpht.com/x", "https://music.youtube.com/watch",
    "https://user:pass@lh3.googleusercontent.com/x", "https://ytimg.com:8080/x", "https://ytimg.com@attacker.test/x",
    "data:image/jpeg;base64,AAAA", "//i.ytimg.com/x", "https:ytimg.com/x", "", undefined,
  ]) assert.equal(artworkSource(bad, 320), undefined, bad);
});

test("many covers load together, each is sent once, the important ones first", async t => {
  const pending = Promise.withResolvers();
  const { artwork, requests } = page(t, async () => { await pending.promise; return image(); });
  const found = cards(40);
  const snapshot = { account: "Listener", cover, avatar, found, playlists: found.slice(0, 1) };
  assert.deepEqual(artwork.take(snapshot, room), []);
  assert.equal(requests.length, 16);
  assert.equal(requests[0].url, artworkSource(cover, 640));
  assert.equal(requests[0].options.redirect, "error");
  pending.resolve();
  await settle();
  assert.equal(artwork.take(snapshot, room).length, 16);
  assert.deepEqual(await drain(artwork, snapshot), found.slice(14).map(card => card.cover));
  assert.equal(requests.length, 42);
});

test("a cover is sent again at full size once it is shown large", async t => {
  const { artwork, requests } = page(t);
  assert.deepEqual(await drain(artwork, { found: [{ cover }] }), [cover]);
  assert.deepEqual(await drain(artwork, { found: [{ cover }], cover }), [cover]);
  assert.deepEqual(await drain(artwork, { found: [{ cover }] }), []);
  const [next] = cards(1);
  artwork.look(cover);
  assert.deepEqual(await drain(artwork, { found: [next, { cover }] }), [next.cover]);
  assert.deepEqual(requests.map(({ url }) => url), [artworkSource(cover, 320), artworkSource(cover, 640), next.cover]);
});

test("an account change sends covers again without downloading them again", async t => {
  const { artwork, requests } = page(t);
  const snapshot = { account: "Signed in", avatar: "", found: cards(3) };
  assert.equal((await drain(artwork, snapshot)).length, 3);
  assert.equal((await drain(artwork, { ...snapshot, account: "Listener" })).length, 3);
  assert.equal(requests.length, 3);
});

test("batches stay within the room left in the update and the app's limit for one image", async t => {
  const { artwork, requests } = page(t, url => image(url.includes("w640") ? 200_000 : 90_000));
  const snapshot = { cover, found: cards(5) };
  artwork.take(snapshot, room);
  await settle();
  await settle();
  const batch = artwork.take(snapshot, room);
  assert.equal(batch.length, 3);
  assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= room);
  assert.ok(batch.every(({ data }) => data.length <= 160 * 1024));
  assert.ok(requests.some(({ url }) => url === artworkSource(cover, 480)));
  assert.deepEqual(artwork.take(snapshot, 1000), []);
});

test("covers the app has dropped are sent again when they are needed", async t => {
  const { artwork } = page(t);
  const all = cards(APP_COVERS + 40).map(({ cover }) => cover);
  for (let i = 0; i < all.length; i += 80) {
    await drain(artwork, { found: all.slice(i, i + 80).map(cover => ({ cover })) });
  }
  assert.deepEqual(await drain(artwork, { found: [{ cover: all[0] }, { cover: all.at(-1) }] }), [all[0]]);
});

test("unusable answers and lost connections hold nothing up and are not repeated at once", async t => {
  const { artwork, requests } = page(t, url => {
    if (url.endsWith("art0")) throw new TypeError("fetch failed");
    if (url.endsWith("art1")) return image(3, "image/avif");
    if (url.endsWith("art2")) return new Response("", { status: 404 });
    return image();
  });
  assert.deepEqual(await drain(artwork, { found: cards(4) }), ["https://i.ytimg.com/art3"]);
  assert.equal(requests.length, 4);
});

test("leaving a page stops its downloads", async t => {
  const { artwork, requests } = page(t, () => new Promise(() => {}));
  artwork.take({ found: cards(2) }, room);
  artwork.take({ found: cards(1) }, room);
  assert.deepEqual(requests.map(({ options }) => options.signal.aborted), [false, true]);
  artwork.close();
  assert.equal(requests[0].options.signal.aborted, true);
});

test("an oversized chunked cover stops downloading and retries at the smaller size", async t => {
  let cancelled = false;
  let chunks = 0;
  const { artwork, requests } = page(t, url => {
    if (url.includes("w480")) return image(120 * 1024);
    return new Response(new ReadableStream({
      pull(controller) {
        if (++chunks > 10) controller.close();
        else controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() { cancelled = true; },
    }), { headers: { "content-type": "image/jpeg" } });
  });
  const snapshot = { cover };
  artwork.take(snapshot, room);
  await settle();
  assert.equal(cancelled, true);
  assert.equal(requests.length, 2);
  assert.equal(artwork.take(snapshot, room)[0].data.length, 160 * 1024);
});
