// Finds a song's direct audio on YouTube as a guest and serves it to the app's player over
// loopback. No account cookie is ever part of these requests.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { json } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { createGunzip } from "node:zlib";

const ID = /^[\w-]{11}$/;
const CHUNK = 256 * 1024;
const CACHED_CHUNKS = 256; // 64 MB, about an hour of music.
const WHOLE_SONG = 64; // Chunks. Longer recordings load only as they play.
const TIMEOUT = 8000;
// YouTube serves some guest sessions only the start of most songs. Three rarely all do.
const SESSIONS = 3;
// Looked up once at launch to open the connections and to test the guest session.
const WARM_UP = "dQw4w9WgXcQ";
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

const UNAVAILABLE = "This song isn't available.";
const AGE_LIMIT = "This song has an age limit and can't be played yet.";
export const CONNECTION = "Could not reach YouTube. Check your connection and try again.";

class SongError extends Error {}

function openConnections() {
  // fetch() drops idle connections after four seconds. This agent keeps them for the next click.
  const agent = new https.Agent({ keepAlive: true });
  const open = (url, options = {}) => new Promise((resolve, reject) => {
    const { method = "GET", headers, body } = options;
    const request = https.request(url, { method, agent, headers: { "User-Agent": USER_AGENT, ...headers } }, resolve);
    request.setTimeout(TIMEOUT, () => request.destroy(new Error("Timed out")));
    request.on("error", (error) => {
      // The server may close an idle connection just as it is reused.
      if (request.reusedSocket && error.code === "ECONNRESET") resolve(open(url, options));
      else reject(error);
    });
    request.end(body);
  });
  return { open, close: () => agent.destroy() };
}

async function guestSession(open) {
  // SOCS declines optional cookies. Without it Europe gets a consent page instead.
  const page = await open("https://music.youtube.com/", { headers: { Cookie: "SOCS=CAI" } });
  let text = "";
  for await (const bytes of page) {
    text += bytes.toString("latin1");
    const visitor = /"VISITOR_DATA":("[^"]+")/.exec(text);
    if (visitor) return JSON.parse(visitor[1]);
    if (text.length > 4 * 1024 * 1024) break;
  }
  throw new Error("No guest session");
}

function isMedia(address) {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === "https:" && url.hostname.endsWith(".googlevideo.com");
}

function playable(format) {
  return /^audio\/mp4; codecs="mp4a/.test(format.mimeType) && isMedia(format.url) && format.contentLength > 0 &&
    !format.drmFamilies?.length && !format.signatureCipher && !format.cipher &&
    Number(format.initRange?.end) < Number(format.indexRange?.start) && format.indexRange.end < CHUNK &&
    // An "n" parameter is a challenge for the web player. YouTube slows the stream down without its answer.
    !new URL(format.url).searchParams.has("n");
}

export function chooseStream(player, id) {
  const status = player.playabilityStatus ?? {};
  if (status.status !== "OK") {
    const age = status.desktopLegacyAgeGateReason ||
      /confirm your age|age-restricted|inappropriate|age_(verification|check)_required/i.test(`${status.status} ${status.reason}`);
    throw new SongError(age ? AGE_LIMIT : UNAVAILABLE);
  }
  if (player.videoDetails?.videoId !== id) throw new Error("YouTube returned another song");
  const rank = (format) => [
    /original/i.test(format.audioTrack?.displayName) ? 2 : format.audioTrack?.audioIsDefault === false ? 0 : 1,
    format.isDrc ? 0 : 1,
    format.itag === 140 ? 1 : 0,
    format.bitrate ?? 0,
  ];
  const [format] = (player.streamingData?.adaptiveFormats ?? []).filter(playable).sort((a, b) => {
    const [left, right] = [rank(a), rank(b)];
    const i = left.findIndex((value, index) => value !== right[index]);
    return i < 0 ? 0 : right[i] - left[i];
  });
  if (!format || player.videoDetails.isLive) throw new SongError(UNAVAILABLE);
  const expires = Number(new URL(format.url).searchParams.get("expire")) * 1000 || Date.now() + 5 * 60_000;
  return {
    url: format.url,
    length: Number(format.contentLength),
    header: Number(format.initRange.end) + 1,
    index: { start: Number(format.indexRange.start), end: Number(format.indexRange.end) + 1 },
    duration: Number(format.approxDurationMs) / 1000 || Number(player.videoDetails.lengthSeconds) || undefined,
    expires: expires - 60_000,
  };
}

// AVPlayer reads a whole fragmented file before it starts, but only one segment of an HLS playlist.
// The file's own segment index has all the playlist needs. Returns undefined until it has arrived.
export function hlsPlaylist(data, ready, { name, header, index }) {
  if (ready < index.end) return undefined;
  if (data.toString("latin1", index.start + 4, index.start + 8) !== "sidx") throw new Error("No segment index");
  const scale = data.readUInt32BE(index.start + 16);
  const count = index.start + (data[index.start + 8] === 0 ? 30 : 38);
  let longest = 0;
  let at = index.end;
  const segments = [];
  for (let i = 0; i < data.readUInt16BE(count); i++) {
    const entry = count + 2 + i * 12;
    const size = data.readUInt32BE(entry) & 0x7fffffff;
    const seconds = data.readUInt32BE(entry + 4) / scale;
    longest = Math.max(longest, seconds);
    segments.push(`#EXTINF:${seconds.toFixed(5)},\n#EXT-X-BYTERANGE:${size}@${at}\n${name}`);
    at += size;
  }
  return [
    "#EXTM3U", "#EXT-X-VERSION:7", `#EXT-X-TARGETDURATION:${Math.ceil(longest)}`, "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-MAP:URI="${name}",BYTERANGE="${header}@0"`, ...segments, "#EXT-X-ENDLIST", "",
  ].join("\n");
}

function requestedRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return { start: 0, end: length - 1, partial: false };
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), length - 1) : length - 1;
  return start <= end ? { start, end, partial: true } : undefined;
}

export async function startAudio({ connections = openConnections() } = {}) {
  const { open } = connections;
  const tracks = new Map(); // id -> { id, source, duration, error }
  const chunks = new Map(); // "id/length/index" -> chunk, least recently used first
  let guest;
  let playing;
  let closed = false;

  function currentGuest() {
    if (!guest) {
      const next = { visitor: guestSession(open), trusted: false };
      next.visitor.catch(() => dropGuest(next));
      guest = next;
    }
    return guest;
  }

  function dropGuest(refused) {
    if (guest === refused) guest = undefined;
  }

  async function lookup(id) {
    for (let i = 0; i < SESSIONS; i++) {
      const session = currentGuest();
      const response = await open("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json", "Accept-Encoding": "gzip", Origin: "https://www.youtube.com",
          "X-YouTube-Client-Name": "101", "X-YouTube-Client-Version": "1.02", "X-Goog-Visitor-Id": await session.visitor,
        },
        body: JSON.stringify({
          context: { client: {
            clientName: "VISIONOS", clientVersion: "1.02", deviceMake: "Apple", deviceModel: "RealityDevice17,1",
            osName: "visionOS", osVersion: "26.5.23O471", userAgent: USER_AGENT, hl: "en", timeZone: "UTC", utcOffsetMinutes: 0,
          } },
          videoId: id, contentCheckOk: true, racyCheckOk: true,
          playbackContext: { contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" } },
        }),
      });
      if (response.statusCode !== 200) {
        response.destroy();
        throw new Error("YouTube refused the lookup");
      }
      const player = await json(response.headers["content-encoding"] === "gzip"
        ? response.pipe(createGunzip()).on("error", () => response.destroy()) : response);
      if (/not a bot/i.test(JSON.stringify(player.playabilityStatus))) {
        dropGuest(session);
        continue;
      }
      const stream = { ...chooseStream(player, id), session };
      if (session.trusted || await serves(stream)) return stream;
      dropGuest(session);
    }
    throw new Error("YouTube refused every guest session");
  }

  // A busy media server can point to another one.
  async function openMedia(url, start, end, redirects = 3) {
    const response = await open(url, { headers: { Range: `bytes=${start}-${end}` } });
    const { location } = response.headers;
    if (response.statusCode !== 302 || !redirects || !isMedia(location)) return response;
    response.resume();
    return openMedia(location, start, end, redirects - 1);
  }

  // A refused session gets the start of a song but not its last byte.
  async function serves({ url, length, session }) {
    try {
      const response = await openMedia(url, length - 1, length - 1);
      response.resume();
      if (response.statusCode === 206) session.trusted = true;
      return response.statusCode !== 403;
    } catch {
      return true; // The download reports connection problems.
    }
  }

  function openTrack(id) {
    const track = tracks.get(id) ?? { id };
    tracks.delete(id);
    tracks.set(id, track);
    if (tracks.size > 200) tracks.delete(tracks.keys().next().value);
    return track;
  }

  // The track's stream, looked up again if `stale` is the one that stopped working.
  function find(track, stale) {
    if (!track.source || track.source === stale) {
      const source = lookup(track.id);
      track.source = source;
      source.then((stream) => {
        track.duration = stream.duration;
        track.error = undefined;
      }, (error) => {
        if (track.source === source) track.source = undefined;
        fail(track, error);
      });
    }
    return track.source;
  }

  function fail(track, error) {
    track.error = error instanceof SongError ? error.message : CONNECTION;
  }

  async function download(track, index, chunk) {
    const first = index * CHUNK;
    for (let attempt = 0; ; attempt++) {
      try {
        let source = find(track);
        if ((await source).expires < Date.now()) source = find(track, source);
        const stream = await source;
        if (stream.length !== chunk.total) {
          tracks.delete(track.id);
          throw new SongError(CONNECTION);
        }
        const from = first + chunk.filled;
        const response = await openMedia(stream.url, from, first + chunk.data.length - 1);
        if (response.statusCode !== 206 || !response.headers["content-range"]?.startsWith(`bytes ${from}-`)) {
          response.destroy();
          if (response.statusCode === 403) dropGuest(stream.session);
          if (track.source === source) track.source = undefined;
          throw new Error("YouTube refused the stream");
        }
        for await (const bytes of response) {
          if (closed || chunk.filled + bytes.length > chunk.data.length) throw new Error("Unexpected audio");
          bytes.copy(chunk.data, chunk.filled);
          chunk.filled += bytes.length;
          chunk.advance();
        }
        if (chunk.filled < chunk.data.length) throw new Error("Connection lost");
        return;
      } catch (error) {
        if (closed || error instanceof SongError || attempt === 4) throw error;
        // The first retry is immediate: it usually only needs a new link.
        if (attempt > 0) await delay(250 * 2 ** attempt, undefined, { ref: false });
      }
    }
  }

  // Every reader of the same part of a song shares one download.
  function load(track, index, total) {
    const key = `${track.id}/${total}/${index}`;
    let chunk = chunks.get(key);
    chunks.delete(key);
    if (!chunk) {
      let wake = Promise.withResolvers();
      chunk = {
        data: Buffer.allocUnsafe(Math.min(CHUNK, total - index * CHUNK)), total, filled: 0,
        more: () => wake.promise,
        advance() {
          wake.resolve();
          wake = Promise.withResolvers();
        },
      };
      const started = chunk;
      chunk.done = download(track, index, chunk).catch((error) => {
        if (chunks.get(key) === started) chunks.delete(key);
        fail(track, error);
        started.error = error;
        started.advance();
      });
    }
    chunks.set(key, chunk);
    if (chunks.size > CACHED_CHUNKS) chunks.delete(chunks.keys().next().value);
    return chunk;
  }

  // Load the rest of the playing song early, so seeking in it is immediate.
  async function loadSong(track, length) {
    if (playing === track) return;
    playing = track;
    const count = Math.ceil(length / CHUNK);
    for (let i = 0; i < count && count <= WHOLE_SONG && playing === track && !closed; i++) {
      const chunk = load(track, i, length);
      await chunk.done;
      if (chunk.error) return;
    }
  }

  async function serve(request, response) {
    const [, id, type] = request.headers.host === host && request.url.startsWith(path)
      ? /^([\w-]{11})\.(m4a|m3u8)$/.exec(request.url.slice(path.length)) ?? [] : [];
    if (!id || !["GET", "HEAD"].includes(request.method)) {
      response.writeHead(404).end();
      return;
    }
    const track = openTrack(id);
    let stream;
    let playlist;
    try {
      stream = await find(track);
      if (type === "m3u8") {
        const chunk = load(track, 0, stream.length);
        while (!(playlist = hlsPlaylist(chunk.data, chunk.filled, { ...stream, name: `${id}.m4a` }))) {
          if (chunk.error) throw chunk.error;
          await chunk.more();
        }
      }
    } catch {
      response.writeHead(502).end();
      return;
    }
    const { length } = stream;
    if (playlist) {
      response.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl", "Content-Length": playlist.length });
      response.end(request.method === "HEAD" ? undefined : playlist);
      return;
    }
    const range = requestedRange(request.headers.range, length);
    if (!range) {
      response.writeHead(416, { "Content-Range": `bytes */${length}` }).end();
      return;
    }
    const { start, end, partial } = range;
    response.writeHead(partial ? 206 : 200, {
      "Content-Type": "audio/mp4", "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Cache-Control": "no-store",
      ...(partial && { "Content-Range": `bytes ${start}-${end}/${length}` }),
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    void loadSong(track, length);
    for (let at = start; at <= end && !response.destroyed;) {
      const chunk = load(track, Math.floor(at / CHUNK), length);
      const offset = at % CHUNK;
      while (chunk.filled <= offset && !chunk.error) await chunk.more();
      if (chunk.filled <= offset) {
        response.destroy();
        return;
      }
      const bytes = chunk.data.subarray(offset, Math.min(chunk.filled, offset + end - at + 1));
      at += bytes.length;
      if (!response.write(bytes) && !response.destroyed) {
        const stop = new AbortController();
        await Promise.race(["drain", "close"].map((event) => once(response, event, { signal: stop.signal }))).catch(() => {});
        stop.abort();
      }
    }
    response.end();
  }

  const server = http.createServer((request, response) => {
    serve(request, response).catch(() => response.destroy());
  });
  server.maxConnections = 32;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = `127.0.0.1:${server.address().port}`;
  const path = `/${randomBytes(32).toString("hex")}/`;
  lookup(WARM_UP).catch(() => {});

  return {
    base: `http://${host}${path}`,
    prepare(id) {
      if (!ID.test(id)) return;
      const track = openTrack(id);
      find(track).then(({ length }) => load(track, 0, length)).catch(() => {});
    },
    info(id) {
      const track = tracks.get(id);
      return track && { duration: track.duration, error: track.error };
    },
    close() {
      closed = true;
      server.close();
      server.closeAllConnections();
      connections.close();
    },
  };
}
