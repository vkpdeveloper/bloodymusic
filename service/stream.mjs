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
const IDLE = 4 * 60_000;
const SILENCE = 1200;
// YouTube serves some guest sessions only the start of most songs. Three rarely all do.
const SESSIONS = 3;
// Songs nobody has pressed yet. A guest may look up about 300 an hour before YouTube starts to refuse,
// so a third of that stays free for presses. A minute's worth is a new song pointed at every three seconds.
const LOOKUPS = { together: 2, minute: 20, hour: 200 };
// After a refused lookup nothing is prepared for a minute, then two, four and so on. A refused download only
// means that the guest session was a bad one, so the next song is still looked up in the new session.
const REST = { first: 60_000, longest: 30 * 60_000 };
// Looked up once at launch to open the connections and to test the guest session.
const WARM_UP = "dQw4w9WgXcQ";
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

const UNAVAILABLE = "This song isn't available.";
const AGE_LIMIT = "This song has an age limit and can't be played yet.";
export const CONNECTION = "Could not reach YouTube. Check your connection and try again.";

class SongError extends Error {}
class Refused extends Error {}

function openConnections() {
  // fetch() drops idle connections after four seconds. This agent keeps them for the next click.
  const agent = new https.Agent({ keepAlive: true });
  let used = Date.now();
  function dropIdle() {
    for (const sockets of Object.values(agent.freeSockets)) for (const socket of [...sockets]) socket.destroy();
  }
  const open = (url, options = {}) => new Promise((resolve, reject) => {
    // Google ends idle connections after four minutes, and none survive the computer's sleep.
    if (Date.now() - used > IDLE) dropIdle();
    used = Date.now();
    const { method = "GET", headers, body } = options;
    const request = https.request(url, { method, agent, headers: { "User-Agent": USER_AGENT, ...headers } }, (response) => {
      clearTimeout(silence);
      resolve(response);
    });
    // After a change of network an old connection says nothing at all. A new one answers.
    const silence = setTimeout(() => {
      if (!request.reusedSocket) return;
      dropIdle();
      request.destroy(Object.assign(new Error("No answer"), { code: "ECONNRESET" }));
    }, SILENCE);
    request.setTimeout(TIMEOUT, () => request.destroy(new Error("Timed out")));
    request.on("error", (error) => {
      clearTimeout(silence);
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
  const tracks = new Map(); // id -> { id, source, stream, early, duration, error, unplayable, at }
  const chunks = new Map(); // "id/length/index" -> chunk, least recently used first
  let guest;
  let playing; // The track the listener chose last. Its audio is kept and loaded to the end.
  let pressing; // The same track until its audio starts to arrive. Everything else waits for it.
  let closed = false;

  // { id, audio, next }, likeliest first. Without `audio` only the address is looked up. The next song
  // is never kept waiting for the limits: there is only one for each that plays.
  let wanted = [];
  const ahead = new Set(); // Songs the player is loading before they are pressed.
  const lookups = []; // When songs were looked up that nobody had pressed, over the last hour.
  let looking = 0;
  let warming = true; // Until the first lookup has found a good guest session.
  let rest = { until: 0, length: 0, next: true };
  let step = Promise.withResolvers();

  function currentGuest() {
    if (!guest) {
      const next = { visitor: guestSession(open), trusted: false };
      next.visitor.catch(() => dropGuest(next));
      guest = next;
    }
    return guest;
  }

  function dropGuest(failed) {
    if (guest === failed) guest = undefined;
  }

  // The next session is opened at once, so that no press has to wait for it.
  function replaceGuest(session) {
    dropGuest(session);
    if (!closed) currentGuest();
  }

  function refused(session, next = false) {
    replaceGuest(session);
    if (Date.now() < rest.until) {
      rest.next &&= next;
      return;
    }
    const length = Math.min(Math.max(rest.length * 2, REST.first), REST.longest);
    rest = { until: Date.now() + length, length, next };
  }

  async function lookup(id, sessions = SESSIONS) {
    for (let i = 0; i < sessions; i++) {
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
        refused();
        throw new Refused("YouTube refused the lookup");
      }
      const player = await json(response.headers["content-encoding"] === "gzip"
        ? response.pipe(createGunzip()).on("error", () => response.destroy()) : response);
      if (/not a bot/i.test(JSON.stringify(player.playabilityStatus))) {
        refused(session);
        continue;
      }
      const stream = { ...chooseStream(player, id), session };
      if (session.trusted || await serves(stream)) return stream;
      replaceGuest(session);
    }
    refused();
    throw new Refused("YouTube refused every guest session");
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
    if (tracks.size > 1000) tracks.delete(tracks.keys().next().value);
    return track;
  }

  const fresh = (track) => track.stream?.expires > Date.now() && !track.stream.session.dead;
  const pending = (track) => track.source && !track.stream;
  const start = (track) => chunks.get(`${track.id}/${track.stream?.length}/0`);

  // The track's stream, looked up again if `stale` is the one that stopped working.
  function find(track, stale) {
    if (!track.source || track.source === stale) use(track, lookup(track.id));
    else if (track.early) {
      // Someone presses the song while it is being prepared. Join that lookup, but try harder if it fails.
      use(track, track.source.catch((error) => {
        if (error instanceof SongError) throw error;
        return lookup(track.id);
      }));
    }
    return track.source;
  }

  function use(track, source, early = false) {
    track.source = source;
    track.stream = undefined;
    track.early = early;
    source.then((stream) => {
      if (track.source !== source) return;
      track.early = false;
      track.stream = stream;
      track.duration = stream.duration;
      track.error = undefined;
      track.unplayable = false;
    }, (error) => {
      if (track.source !== source) return;
      track.source = undefined;
      track.unplayable = error instanceof SongError;
      if (!early || track.unplayable) fail(track, error);
    });
  }

  function fail(track, error) {
    track.error = error instanceof SongError ? error.message : CONNECTION;
  }

  // A song that could not be prepared waits for a press, or for the next time it is wanted.
  function forget(id) {
    wanted = wanted.filter((song) => song.id !== id);
    ahead.delete(id);
  }

  // Whether one more song may be looked up that nobody has pressed.
  function room() {
    const now = Date.now();
    while (lookups[0] < now - 3600_000) lookups.shift();
    return lookups.length < LOOKUPS.hour && !(lookups.at(-LOOKUPS.minute) > now - 60_000);
  }

  // Starts what fits of the wanted songs. Runs when the wishes change and when a piece of work ends,
  // so a song that is no longer wanted by then is never started, and nothing runs while nothing changes.
  function prepare() {
    if (closed || warming || pressing) return;
    const resting = Date.now() < rest.until;
    for (const { id, audio, next } of [...[...ahead].map((id) => ({ id, audio: true })), ...wanted]) {
      const track = openTrack(id);
      if (track.unplayable) continue;
      if (fresh(track)) {
        if (!audio || start(track)) continue;
        const chunk = load(track, 0, track.stream.length, true);
        chunk.done.then(() => {
          if (chunk.error) forget(id);
          prepare();
        });
      } else if (!pending(track) && (!resting || (next && rest.next)) && looking < LOOKUPS.together && (next || room())) {
        looking++;
        lookups.push(Date.now());
        const source = lookup(id, 1);
        use(track, source, true);
        source.then(() => { rest.length = 0; }, () => forget(id)).then(() => {
          looking--;
          prepare();
        });
      }
    }
    step.resolve();
    step = Promise.withResolvers();
  }

  // Waits until the start of a song is in memory. Returns false if it will not get there on its own.
  async function prepared(id, response) {
    const track = openTrack(id);
    ahead.add(id);
    try {
      for (prepare(); !(fresh(track) && start(track)); await step.promise) {
        const coming = warming || pressing || pending(track) || (looking && Date.now() >= rest.until && room());
        if (response.destroyed || track.unplayable || !ahead.has(id) || !coming) return false;
      }
      return true;
    } finally {
      ahead.delete(id);
    }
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
          if (response.statusCode === 403) {
            // Links belong to the session and the network they were made on, so the others fail too.
            stream.session.dead = true;
            refused(stream.session, true);
          }
          if (track.source === source) track.source = track.stream = undefined;
          if (track === playing) prepare();
          throw new Refused("YouTube refused the stream");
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
        // Preparing never insists.
        if (closed || error instanceof SongError || attempt === 4 || chunk.early) throw error;
        // The first retry is immediate: it usually only needs a new link.
        if (attempt > 0) await delay(250 * 2 ** attempt, undefined, { ref: false });
      }
    }
  }

  // Every reader of the same part of a song shares one download.
  function load(track, index, total, early = false) {
    const key = `${track.id}/${total}/${index}`;
    let chunk = chunks.get(key);
    chunks.delete(key);
    if (!chunk) {
      let wake = Promise.withResolvers();
      chunk = {
        data: Buffer.allocUnsafe(Math.min(CHUNK, total - index * CHUNK)), total, filled: 0, early, track,
        more: () => wake.promise,
        advance() {
          wake.resolve();
          wake = Promise.withResolvers();
        },
      };
      const started = chunk;
      chunk.done = download(track, index, chunk).then(() => { track.error = undefined; }, (error) => {
        if (chunks.get(key) === started) chunks.delete(key);
        if (!started.early) fail(track, error);
        started.error = error;
        started.advance();
      });
    }
    chunk.early &&= early;
    chunks.set(key, chunk);
    if (chunks.size > CACHED_CHUNKS) {
      // Prepared songs never push out the playing one, unless it is too long to be kept whole.
      const kept = playing?.stream?.length <= WHOLE_SONG * CHUNK ? playing : undefined;
      for (const [key, { track: owner }] of chunks) {
        if (owner === kept) continue;
        chunks.delete(key);
        break;
      }
    }
    return chunk;
  }

  // Loads the chosen song to its end, onwards from where it was last read, so seeking in it is immediate.
  async function play(id) {
    const track = openTrack(id);
    if (playing === track) return;
    playing = pressing = track;
    track.at = 0;
    try {
      const { length } = await find(track);
      const count = Math.ceil(length / CHUNK);
      const parts = Array.from({ length: count > WHOLE_SONG ? 1 : count }, (_, i) => i);
      while (playing === track && !closed) {
        const missing = parts.filter((i) => !chunks.has(`${id}/${length}/${i}`));
        if (!missing.length) return;
        const chunk = load(track, missing.find((i) => i >= track.at) ?? missing[0], length);
        await chunk.done;
        if (chunk.error) throw chunk.error;
        begun(track);
      }
    } catch {
      // The player asks for the same song and hears why it failed. The next press starts over.
      if (playing === track) playing = undefined;
    } finally {
      begun(track);
    }
  }

  function begun(track) {
    if (pressing !== track) return;
    pressing = undefined;
    prepare();
  }

  async function serve(request, response) {
    // "early/" lists a song the player loads before it is pressed.
    const [, early, id, type] = request.headers.host === host && request.url.startsWith(path)
      ? /^(early\/(?=.*m3u8$))?([\w-]{11})\.(m4a|m3u8)$/.exec(request.url.slice(path.length)) ?? [] : [];
    if (!id || !["GET", "HEAD"].includes(request.method)) {
      response.writeHead(404).end();
      return;
    }
    if (early && !await prepared(id, response)) {
      response.writeHead(503).end();
      return;
    }
    // The player asks for this list when a song is pressed, before the app's own command gets here.
    if (type === "m3u8" && !early) void play(id);
    const track = openTrack(id);
    let stream;
    let playlist;
    try {
      stream = await find(track);
      if (type === "m3u8") {
        const chunk = load(track, 0, stream.length);
        const name = early ? `../${id}.m4a` : `${id}.m4a`;
        while (!(playlist = hlsPlaylist(chunk.data, chunk.filled, { ...stream, name }))) {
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
    const { start: first, end, partial } = range;
    response.writeHead(partial ? 206 : 200, {
      "Content-Type": "audio/mp4", "Accept-Ranges": "bytes", "Content-Length": end - first + 1, "Cache-Control": "no-store",
      ...(partial && { "Content-Range": `bytes ${first}-${end}/${length}` }),
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    for (let at = first; at <= end && !response.destroyed;) {
      track.at = Math.floor(at / CHUNK);
      const chunk = load(track, track.at, length);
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
  lookup(WARM_UP).catch(() => {}).then(() => {
    warming = false;
    prepare();
  });

  return {
    base: `http://${host}${path}`,
    play(id) {
      if (ID.test(id)) void play(id);
    },
    // The songs most likely to be pressed, likeliest first. They replace the ones wanted before.
    want(songs) {
      wanted = songs.filter(({ id }) => ID.test(id));
      prepare();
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
