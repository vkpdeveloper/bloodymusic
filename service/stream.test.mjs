import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { buffer, json, text } from "node:stream/consumers";
import test from "node:test";
import { chooseStream, startAudio } from "./stream.mjs";

const CHUNK = 256 * 1024;
const SONG = "aaaaaaaaaaa";

function box(type, ...parts) {
  const body = Buffer.concat(parts.map((part) => typeof part === "number" ? Buffer.from([part >>> 24, part >>> 16, part >>> 8, part]) : part));
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

// A file with YouTube's layout: header, index of two segments, audio.
function songFile(length) {
  const header = box("ftyp", 0);
  const first = Math.floor(length / 2);
  const start = header.length + 32 + 24;
  const index = box("sidx", 0, 1, 1000, 0, 0, 2, first, 10_000, 0, length - start - first, 4_500, 0);
  const audio = Buffer.alloc(length - header.length - index.length);
  for (let i = 0; i < audio.length; i++) audio[i] = i * 31 + (i >> 8);
  return { bytes: Buffer.concat([header, index, audio]), header: header.length, index: header.length + index.length };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 400, "never happened: " + check);
    await pause(5);
  }
}
const name = (i) => "song" + String(i).padStart(7, "0");

async function setup(t, { length = CHUNK * 3 + 1000, media, status, lookup, refuse, guests = ["one"] } = {}) {
  const file = songFile(length);
  const seen = { pages: 0, songs: [], parts: [], lookups: [], ranges: [], cookies: [] };
  const upstream = http.createServer(async (request, response) => {
    const [, host, rest] = /^\/([^/]+)(.*)$/.exec(request.url);
    if (request.headers.cookie) seen.cookies.push(request.headers.cookie);
    if (host === "music.youtube.com") {
      response.end(`ytcfg.set({"VISITOR_DATA":"${guests[Math.min(seen.pages++, guests.length - 1)]}"});`);
    } else if (host === "www.youtube.com") {
      const guest = request.headers["x-goog-visitor-id"];
      const { videoId } = await json(request);
      seen.songs.push(videoId);
      await lookup?.(videoId);
      if (refuse?.(videoId)) return response.writeHead(429).end();
      if (videoId === SONG) seen.lookups.push(guest);
      const player = {
        playabilityStatus: status?.[videoId] ?? { status: "OK" }, videoDetails: { videoId, lengthSeconds: "15" },
        streamingData: { adaptiveFormats: [{
          itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', contentLength: String(length), approxDurationMs: "14500",
          initRange: { start: "0", end: String(file.header - 1) }, indexRange: { start: String(file.header), end: String(file.index - 1) },
          url: `https://rr1.googlevideo.com/audio?id=${videoId}&guest=${guest}&lookup=${seen.lookups.length}&expire=${Date.now() / 1000 + 3600 | 0}`,
        }] },
      };
      response.end(JSON.stringify(player));
    } else {
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range).map(Number);
      const query = new URL(rest, "http://media").searchParams;
      if (start !== length - 1) seen.parts.push(`${query.get("id")} ${start / CHUNK}`);
      if (query.get("id") === SONG && start !== length - 1) seen.ranges.push(start);
      const body = file.bytes.subarray(start, end + 1);
      const headers = { "Content-Range": `bytes ${start}-${end}/${length}`, "Content-Length": body.length };
      if (await media?.({ response, start, end, query, headers, body, seen })) return;
      response.writeHead(206, headers).end(body);
    }
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const connections = {
    open: (address, { method = "GET", headers, body } = {}) => new Promise((resolve, reject) => {
      const url = new URL(address);
      assert.equal(url.protocol, "https:");
      http.request({ port: upstream.address().port, host: "127.0.0.1", path: `/${url.host}${url.pathname}${url.search}`, method, headers }, resolve)
        .on("error", reject).end(body);
    }),
    close() {},
  };
  const audio = await startAudio({ connections });
  // The first lookup only opens the connections.
  await until(() => seen.songs.length);
  await pause(20);
  seen.songs.length = 0;
  t.after(() => {
    audio.close();
    upstream.close();
    upstream.closeAllConnections();
  });
  const get = (path = `${SONG}.m4a`, { method = "GET", ...headers } = {}) => new Promise((resolve, reject) => {
    http.request(new URL(path, audio.base), { method, headers, agent: false }, resolve).on("error", reject).end();
  });
  return { audio, file: file.bytes, seen, get };
}

test("serves ranges, whole songs and HEAD, and downloads each part once", async (t) => {
  const { audio, file, seen, get } = await setup(t);
  const range = async (value) => {
    const response = await get(undefined, { range: value });
    return [response.statusCode, response.headers["content-range"], await buffer(response)];
  };
  const total = file.length;
  assert.deepEqual(await range("bytes=0-1"), [206, `bytes 0-1/${total}`, file.subarray(0, 2)]);
  const readers = await Promise.all([range(`bytes=${CHUNK - 5}-${CHUNK + 5}`), range(`bytes=${CHUNK - 5}-${CHUNK + 5}`), range("bytes=0-")]);
  assert.deepEqual(readers[0], [206, `bytes ${CHUNK - 5}-${CHUNK + 5}/${total}`, file.subarray(CHUNK - 5, CHUNK + 6)]);
  assert.deepEqual(readers[1], readers[0]);
  assert.ok(readers[2][2].equals(file));
  assert.deepEqual(await range("bytes=-10"), [206, `bytes ${total - 10}-${total - 1}/${total}`, file.subarray(-10)]);
  assert.deepEqual(await range(`bytes=${total}-`), [416, `bytes */${total}`, Buffer.alloc(0)]);
  const head = await get(undefined, { method: "HEAD" });
  assert.deepEqual([head.statusCode, head.headers["content-length"], head.headers["content-type"]], [200, String(total), "audio/mp4"]);
  assert.deepEqual(seen.ranges.sort((a, b) => a - b), [0, CHUNK, CHUNK * 2, CHUNK * 3]);
  assert.equal(seen.lookups.length, 1);
  assert.equal(audio.info(SONG).duration, 14.5);
  // The consent choice is the only cookie.
  assert.deepEqual([...new Set(seen.cookies)], ["SOCS=CAI"]);
});

test("lists the file's own segments for AVPlayer", async (t) => {
  const { file, get } = await setup(t);
  const response = await get(`${SONG}.m3u8`);
  assert.equal(response.headers["content-type"], "application/vnd.apple.mpegurl");
  const playlist = await text(response);
  const start = 12 + 56;
  const first = Math.floor(file.length / 2);
  assert.match(playlist, /#EXT-X-MAP:URI="aaaaaaaaaaa\.m4a",BYTERANGE="12@0"/);
  assert.deepEqual([...playlist.matchAll(/#EXTINF:(.*),\n#EXT-X-BYTERANGE:(.*)\n(.*)/g)].map((match) => match.slice(1)), [
    ["10.00000", `${first}@${start}`, "aaaaaaaaaaa.m4a"],
    ["4.50000", `${file.length - start - first}@${start + first}`, "aaaaaaaaaaa.m4a"],
  ]);
  assert.match(playlist, /#EXT-X-ENDLIST/);
});

test("passes audio on before the download of its part completes", async (t) => {
  const gate = Promise.withResolvers();
  const { file, get } = await setup(t, {
    async media({ response, start, headers, body }) {
      if (start) return false;
      response.writeHead(206, headers).write(body.subarray(0, 5000));
      await gate.promise;
      response.end(body.subarray(5000));
      return true;
    },
  });
  const response = await get();
  const [early] = await once(response, "data");
  assert.ok(early.equals(file.subarray(0, 5000)));
  gate.resolve();
  assert.ok(Buffer.concat([early, await buffer(response)]).equals(file));
});

test("replaces a guest session that only gets the start of songs", async (t) => {
  const refused = ({ response, query }) => query.get("guest") === "bad" && response.writeHead(403).end();
  const { file, seen, get } = await setup(t, { guests: ["bad", "bad", "good"], media: refused });
  assert.ok((await buffer(await get())).equals(file));
  assert.equal(seen.lookups.at(-1), "good");

  const all = await setup(t, { guests: ["bad"], media: refused });
  const response = await all.get();
  assert.equal(response.statusCode, 502);
  assert.match(all.audio.info(SONG).error, /Could not reach YouTube/);
  assert.equal(all.seen.lookups.length, 3);
});

test("continues mid-song with a new link after a refusal or a lost connection", async (t) => {
  const { audio, file, seen, get } = await setup(t, {
    media({ response, start, query, headers, body }) {
      if (start === CHUNK && query.get("lookup") === "1") return response.writeHead(403).end();
      if (start !== CHUNK * 2) return false;
      response.writeHead(206, headers).write(body.subarray(0, 1000), () => response.destroy());
      return true;
    },
  });
  assert.ok((await buffer(await get())).equals(file));
  assert.equal(seen.lookups.length, 2);
  // The rest of a broken part is resumed, not downloaded again.
  assert.ok(seen.ranges.includes(CHUNK * 2 + 1000));
  assert.equal(audio.info(SONG).error, undefined);
});

test("a connection error is forgotten once the song loads again with the same link", async (t) => {
  let down = true;
  const { audio, seen } = await setup(t, {
    media({ response, start }) {
      if (!down || start === CHUNK * 3 + 999) return false;
      response.destroy();
      return true;
    },
  });
  audio.play(SONG);
  // Four retries, further apart each time.
  await pause(3700);
  await until(() => audio.info(SONG).error);
  down = false;
  audio.play(SONG);
  await until(() => seen.ranges.includes(CHUNK * 3));
  await until(() => !audio.info(SONG).error);
  assert.equal(seen.lookups.length, 1);
});

test("stops downloading a long recording when the player leaves", async (t) => {
  const { seen, get } = await setup(t, { length: CHUNK * 80 });
  const response = await get();
  await once(response, "data");
  response.destroy();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const count = seen.ranges.length;
  assert.ok(count < 40, `${count} parts`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(seen.ranges.length, count);
});

test("prepares only the start of a song, or only its address", async (t) => {
  const { audio, seen, get } = await setup(t);
  audio.want([{ id: SONG, audio: true }, { id: name(1), audio: false }, { id: "../../../../", audio: true }]);
  await until(() => audio.info(name(1))?.duration && seen.ranges.length);
  await pause(30);
  await buffer(await get(undefined, { range: "bytes=0-99" }));
  audio.want([{ id: name(1), audio: false }, { id: SONG, audio: true }]);
  await pause(30);
  assert.deepEqual(seen.songs.sort(), [SONG, name(1)]);
  assert.deepEqual(seen.parts, [`${SONG} 0`]);
  assert.equal(audio.info("../../../../"), undefined);
});

test("a press overtakes songs that are being prepared, and dropped ones are never looked up", async (t) => {
  const gate = Promise.withResolvers();
  const { audio, seen, get } = await setup(t, { lookup: (id) => id !== SONG && id !== "dQw4w9WgXcQ" && gate.promise });
  audio.want([1, 2, 3, 4, 5].map((i) => ({ id: name(i), audio: true })));
  await until(() => seen.songs.length === 2);
  assert.equal((await get(`${SONG}.m3u8`)).statusCode, 200);
  assert.deepEqual(seen.songs, [name(1), name(2), SONG]);
  audio.want([{ id: name(9), audio: false }]);
  gate.resolve();
  await until(() => audio.info(name(9))?.duration);
  assert.deepEqual(seen.songs, [name(1), name(2), SONG, name(9)]);
});

test("a press on a song that is being prepared shares its lookup and outlives its failure", async (t) => {
  let refusals = 1;
  const { audio, file, seen, get } = await setup(t, { lookup: () => pause(30), refuse: (id) => id === SONG && refusals-- > 0 });
  audio.want([{ id: SONG, audio: true }]);
  await until(() => seen.songs.length);
  assert.ok((await buffer(await get())).equals(file));
  assert.equal(seen.songs.length, 2);
  assert.equal(audio.info(SONG).error, undefined);
});

test("looks up at most twenty unpressed songs a minute, apart from the next one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { audio, seen, get } = await setup(t);
  audio.want(Array.from({ length: 30 }, (_, i) => ({ id: name(i), audio: false })));
  await until(() => seen.songs.length === 20);
  await pause(50);
  assert.equal(seen.songs.length, 20);
  // The next song and a press are never refused.
  audio.want([{ id: name(29), audio: true }, { id: name(39), audio: true, next: true }]);
  await until(() => audio.info(name(39))?.duration);
  assert.equal(seen.songs.length, 21);
  assert.equal((await get(`${SONG}.m3u8`)).statusCode, 200);
  t.mock.timers.tick(61_000);
  audio.want([{ id: name(40), audio: true }]);
  await until(() => audio.info(name(40))?.duration);
  assert.equal(new Set(seen.songs).size, seen.songs.length);
});

test("prepares nothing for a while after a refusal, longer each time, but still plays what is pressed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { audio, seen, get } = await setup(t, { refuse: (id) => id.startsWith("song") });
  const attempt = async (i) => {
    const before = seen.songs.length;
    audio.want([{ id: name(i), audio: true }]);
    await pause(30);
    return seen.songs.length - before;
  };
  assert.equal(await attempt(1), 1);
  assert.equal(await attempt(2), 0);
  assert.equal((await get(`${SONG}.m3u8`)).statusCode, 200);
  t.mock.timers.tick(61_000);
  assert.equal(await attempt(3), 1);
  t.mock.timers.tick(61_000);
  assert.equal(await attempt(4), 0);
  t.mock.timers.tick(60_000);
  assert.equal(await attempt(5), 1);
});

test("a refusal partway through a song still gets the next song ready, and only that one", async (t) => {
  const gate = Promise.withResolvers();
  let working = true;
  const { audio, seen } = await setup(t, {
    guests: ["one", "two", "three"], refuse: (id) => !working && id !== SONG,
    media: async ({ response, start, end, query }) => {
      if (query.get("id") !== SONG || start !== CHUNK || end === start) return;
      await gate.promise;
      return query.get("guest") === "one" && response.writeHead(403).end();
    },
  });
  audio.play(SONG);
  await until(() => seen.ranges.length === 2);
  const songs = (i) => [{ id: name(i), audio: true, next: true }, { id: name(i + 1), audio: false }];
  audio.want(songs(1));
  await until(() => audio.info(name(2))?.duration);
  seen.songs.length = seen.parts.length = 0;
  gate.resolve();
  await until(() => seen.songs.includes(name(1)));
  await pause(30);
  assert.deepEqual(seen.songs.sort(), [SONG, name(1)]);
  audio.want(songs(3));
  await until(() => seen.parts.includes(`${name(3)} 0`));
  // A refused lookup stops that too.
  working = false;
  audio.want(songs(5));
  await until(() => seen.songs.includes(name(5)));
  await pause(20);
  audio.want(songs(7));
  await pause(30);
  assert.deepEqual(seen.songs.sort(), [SONG, name(1), name(3), name(5)]);
});

test("one bad guest session at launch does not keep songs from being prepared", async (t) => {
  const refused = ({ response, query }) => query.get("guest") === "bad" && response.writeHead(403).end();
  const { audio, seen } = await setup(t, { guests: ["bad", "good"], media: refused });
  audio.want([{ id: SONG, audio: true }]);
  await until(() => seen.ranges.length);
  assert.deepEqual(seen.lookups, ["good"]);
});

test("the early list waits for a prepared song and never looks one up by itself", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let working = true;
  const { audio, seen, get } = await setup(t, { lookup: () => pause(20), refuse: () => !working });
  const list = await get(`early/${SONG}.m3u8`);
  assert.equal(list.statusCode, 200);
  assert.match(await text(list), /BYTERANGE="12@0"\n[^]*\n\.\.\/aaaaaaaaaaa\.m4a\n/);
  assert.deepEqual(seen.parts, [`${SONG} 0`]);
  assert.equal((await get(`early/${SONG}.m4a`)).statusCode, 404);
  working = false;
  assert.equal((await get(`early/${name(1)}.m3u8`)).statusCode, 503);
  assert.equal((await get(`early/${name(2)}.m3u8`)).statusCode, 503);
  assert.deepEqual(seen.songs, [SONG, name(1)]);
  audio.close();
});

test("an expired address is looked up again before the song is prepared", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { audio, seen } = await setup(t);
  const want = () => audio.want([{ id: SONG, audio: false }]);
  want();
  await until(() => audio.info(SONG)?.duration);
  want();
  await pause(20);
  assert.equal(seen.songs.length, 1);
  t.mock.timers.tick(3600_000);
  want();
  await until(() => seen.songs.length === 2);
});

test("prepared songs stay within the memory limit and never push out the playing one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { audio, file, seen, get } = await setup(t, { length: CHUNK * 4 });
  audio.play(SONG);
  await until(() => seen.ranges.length === 4);
  for (let i = 0; i < 270; i += 10) {
    t.mock.timers.tick(3600_000);
    audio.want(Array.from({ length: 10 }, (_, n) => ({ id: name(i + n), audio: true })));
    await until(() => seen.parts.length === 4 + i + 10);
  }
  await pause(20);
  const parts = seen.parts.length;
  audio.play(SONG);
  assert.ok((await buffer(await get(undefined, { range: "bytes=0-" }))).equals(file));
  assert.equal(seen.parts.length, parts);
  // The first prepared one is gone.
  audio.want([{ id: name(0), audio: true }]);
  await until(() => seen.parts.length > parts);
});

test("quick presses load only the last song to its end, and a seek decides what loads next", async (t) => {
  const length = CHUNK * 20;
  const { audio, seen, get } = await setup(t, { length, media: async () => { await pause(10); } });
  for (const i of [1, 2, 3]) audio.play(name(i));
  audio.play(SONG);
  await until(() => seen.ranges.length === 2);
  await buffer(await get(undefined, { range: `bytes=${CHUNK * 10}-${CHUNK * 10 + 9}` }));
  await until(() => seen.ranges.length === 20);
  assert.deepEqual(new Set(seen.ranges).size, 20);
  assert.ok(seen.ranges.indexOf(CHUNK * 12) < seen.ranges.indexOf(CHUNK * 5), String(seen.ranges.map((at) => at / CHUNK)));
  assert.ok(!seen.parts.some((part) => /^song/.test(part) && !part.endsWith(" 0")), String(seen.parts));
});

test("explains songs that cannot play", async (t) => {
  const { audio, get } = await setup(t, { status: {
    bbbbbbbbbbb: { status: "ERROR", reason: "Video unavailable" },
    ccccccccccc: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" },
  } });
  assert.equal((await get("bbbbbbbbbbb.m4a")).statusCode, 502);
  assert.equal((await get("ccccccccccc.m3u8")).statusCode, 502);
  assert.equal(audio.info("bbbbbbbbbbb").error, "This song isn't available.");
  assert.equal(audio.info("ccccccccccc").error, "This song has an age limit and can't be played yet.");
});

test("answers only the secret address, song names and its own host", async (t) => {
  const { audio, seen, get } = await setup(t);
  const { host } = new URL(audio.base);
  for (const [path, options] of [
    [`/${SONG}.m4a`], [`/${"0".repeat(64)}/${SONG}.m4a`], ["short.m4a"], [`${SONG}.mp3`], [`${SONG}.m4a?x=1`], [""],
    [`${SONG}.m4a`, { host: "music.example" }], [`${SONG}.m4a`, { host: host.replace("127.0.0.1", "localhost") }],
    [`${SONG}.m4a`, { method: "POST" }],
  ]) assert.equal((await get(path, options)).statusCode, 404, path);
  assert.equal(seen.lookups.length, 0);
});

test("chooses plain AAC from YouTube's own media servers", () => {
  const format = (changes) => ({
    itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', contentLength: "1000", bitrate: 130_000, approxDurationMs: "1000",
    initRange: { start: "0", end: "99" }, indexRange: { start: "100", end: "199" }, url: "https://rr1.googlevideo.com/a", ...changes,
  });
  const choose = (...adaptiveFormats) => chooseStream({
    playabilityStatus: { status: "OK" }, videoDetails: { videoId: SONG }, streamingData: { adaptiveFormats },
  }, SONG).url;
  const other = format({ itag: 139, bitrate: 48_000, url: "https://rr2.googlevideo.com/b" });
  assert.equal(choose(other, format()), "https://rr1.googlevideo.com/a");
  for (const bad of [
    { drmFamilies: ["FAIRPLAY"] }, { signatureCipher: "s=1" }, { url: undefined }, { url: "http://rr1.googlevideo.com/a" },
    { url: "https://googlevideo.com.example/a" }, { url: "https://rr1.googlevideo.com/a?n=1" }, { mimeType: 'audio/webm; codecs="opus"' },
  ]) assert.equal(choose(format(bad), other), "https://rr2.googlevideo.com/b", JSON.stringify(bad));
  const dubbed = format({ audioTrack: { displayName: "Hindi", audioIsDefault: false }, url: "https://rr3.googlevideo.com/c" });
  assert.equal(choose(dubbed, format({ audioTrack: { displayName: "English original", audioIsDefault: true } })), "https://rr1.googlevideo.com/a");
  assert.throws(() => choose(format({ drmFamilies: ["WIDEVINE"] })), /isn't available/);
  assert.throws(() => chooseStream({ playabilityStatus: { status: "OK" }, videoDetails: { videoId: "zzzzzzzzzzz" } }, SONG), /another song/);
});
