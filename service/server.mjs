import { setTimeout as delay } from "node:timers/promises";
import { MAX_CARDS, MAX_SHELVES, openCatalog } from "./api.mjs";
import { openArtwork } from "./artwork.mjs";
import { readCookies, signIn } from "./browser.mjs";
import { findBrowser, openProfile } from "./profile.mjs";
import { Offline, Rejected, Session, hasAccount, openVault } from "./session.mjs";
import { CONNECTION, startAudio } from "./stream.mjs";

const MAX_BODY = 512 * 1024;
const ARTWORK_ROOM = 384 * 1024;
const fieldBytes = {
  account: 512, handle: 512, title: 1024, artist: 2048, album: 1024, heading: 1024, videoId: 128, error: 1024, query: 2048, completion: 1024,
};
// How many items the app takes from each list. A page's cards may be a whole playlist.
const listCaps = { shelves: MAX_SHELVES, cards: MAX_CARDS, lyrics: 400 };

/** The app's snapshot as JSON, within the limits its decoder enforces. */
export function encode(data) {
  const snapshot = { ...data };
  // An oversized top-level field makes the app reject the whole update.
  for (const [key, bytes] of Object.entries(fieldBytes)) {
    const text = snapshot[key];
    if (text && text.length * 3 > bytes) {
      const { read } = new TextEncoder().encodeInto(text, new Uint8Array(bytes));
      snapshot[key] = text.slice(0, read);
    }
  }
  // Keep the first items of each list.
  for (let limit = 400; limit; limit = Math.floor(limit / 2)) {
    const body = JSON.stringify(snapshot, (key, value) => {
      if (!Array.isArray(value)) return value;
      return value.slice(0, Math.min(listCaps[key] ?? 80, limit));
    });
    if (Buffer.byteLength(body) < MAX_BODY - 1024) return body;
  }
  return JSON.stringify({ account: snapshot.account ?? "", error: "The page data is too large." });
}

export function desktop(line) {
  // The native host writes one line to stdin. This key never reaches a web page,
  // browser argument, URL or file. Each launch has a different loopback listener.
  const match = /^([01])([1-9]\d{3,4})\.([0-9a-f]{64})\n$/.exec(line);
  if (!match || Number(match[2]) < 1024 || Number(match[2]) > 65535) throw new Error("Invalid session");
  const [, mode, port, key] = match;
  return {
    mode: ["resume", "signin"][mode],
    // "{}" waits up to a second for a command. A snapshot is answered at once.
    async sync(body) {
      const response = await fetch(`http://127.0.0.1:${port}/sync`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body,
      });
      if (!response.ok) throw new Error("Desktop disconnected");
      return { ...await response.json(), unread: response.headers.get("x-unread") === "1" };
    },
  };
}

export async function run({ mode, sync }, {
  signal, profile = openProfile, vault: openStore = openVault, find = findBrowser, login = signIn, cookies: read = readCookies,
  audio: openAudio = startAudio, artwork: openCovers = openArtwork, transport, retry = 1000,
} = {}) {
  const jobs = new AbortController();
  const stopped = signal ? AbortSignal.any([jobs.signal, signal]) : jobs.signal;
  let wake = Promise.withResolvers();
  const changed = () => wake.resolve();
  signal?.addEventListener("abort", changed, { once: true });

  let user, vault, audio, session, catalog, work, reading, last;
  let status = { session: "waiting" };
  const artwork = openCovers({ changed });
  const saveSession = () => vault.save(session.saved);

  function show(next) {
    status = next;
    changed();
  }
  function finish(data) {
    last = data;
    changed();
  }

  function executable() {
    const file = find();
    if (!file) finish({ session: "closed", error: "Install Chrome, Edge, Brave or Chromium, then try again." });
    return file;
  }

  function readProfile(file) {
    reading = read(file, user.directory, { signal: stopped });
    return reading;
  }

  function connect(next) {
    session = next;
    catalog = openCatalog({ request: next.request.bind(next), reportPlay: next.reportPlay.bind(next) }, { changed, retry });
    changed();
  }

  function account(saved) {
    const next = new Session(saved, {
      transport,
      changed: () => { if (session === next) saveSession(); },
      recover: async () => {
        const file = find();
        return file ? readProfile(file) : [];
      },
      expired: () => {
        if (session !== next) return;
        user.forget();
        // The desktop stops this helper when it sees the final update.
        vault.clear().catch(() => {}).then(() => finish({ session: "expired" }));
      },
    });
    return next;
  }

  // Turns the profile's cookies into a session once YouTube confirms the login.
  async function adopt(cookies) {
    const next = account({ cookies });
    for (let wait = retry; ; wait = Math.min(wait * 2, 30000)) {
      try {
        await next.refresh();
        break;
      } catch (error) {
        if (!(error instanceof Offline)) throw error;
        show({ session: "waiting", error: "Could not reach YouTube Music. Trying again." });
        await delay(wait, undefined, { signal: stopped });
      }
    }
    user.remember();
    connect(next);
    await saveSession();
  }

  async function resume() {
    const saved = await vault.load();
    if (saved) {
      const next = account(saved);
      connect(next);
      // Home is already loading with the saved settings.
      next.refresh().catch(() => {});
      return;
    }
    if (!user.remembered) return finish({ session: "idle" });
    const file = executable();
    if (!file) return;
    const cookies = await readProfile(file);
    try {
      if (!hasAccount(cookies)) throw new Rejected();
      await adopt(cookies);
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      user.forget();
      finish({ session: "expired" });
    }
  }

  async function openLogin() {
    const file = executable();
    if (!file) return;
    const name = file.split(/[\\/]/).at(-1);
    const browser = /chromium/i.test(name) || /chromium[\\/]application/i.test(file) ? "Chromium"
      : /edge/i.test(name) ? "Edge" : /brave/i.test(name) ? "Brave" : "Chrome";
    show({ session: "login", browser });
    const problem = await login(file, user.directory, { signal: stopped });
    if (stopped.aborted) return;
    show({ session: "waiting" });
    const unfinished = { session: "closed", error: problem || "The sign-in window closed before you signed in." };
    const cookies = await readProfile(file);
    if (!hasAccount(cookies)) return finish(unfinished);
    try {
      await adopt(cookies);
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      finish(unfinished);
    }
  }

  async function signOut() {
    catalog?.close();
    catalog = undefined;
    session = undefined;
    try {
      await vault.clear();
      user.forget();
      user.retire();
      finish({ session: "signedout" });
    } catch {
      finish({ session: "closed", error: "Could not remove your login from this computer. Try signing out again." });
    }
  }

  // One account change at a time, never in the way of commands.
  function begin(job) {
    const current = job().catch(() => {
      if (!stopped.aborted) finish({ session: "closed", error: "Could not read your login from the browser. Try signing in again." });
    }).finally(() => { if (work === current) work = undefined; });
    work = current;
  }

  function command({ action, value = "", row }) {
    if (!action || typeof value !== "string") return;
    if (action === "signout") {
      const previous = work;
      begin(async () => {
        await Promise.allSettled([previous, reading]);
        await signOut();
      });
    } else if (action === "soon") {
      pointed = value;
      prepare();
    } else if (action === "look") {
      artwork.look(value);
      changed();
    } else if (catalog) {
      // Without a connection every song fails. Stay on this one instead of running through the list.
      if (action === "failed" && audio.info(value)?.error === CONNECTION) return;
      catalog.command(action, value, row);
      prepare();
    }
  }

  let pointed = ""; // The song the listener rests on in the app.
  let chosen = "";
  let prepared = "";
  // Start on the audio before the app has even heard about the song, and on those that may follow it.
  function prepare() {
    if (!catalog) return;
    const videoId = catalog.videoId;
    if (videoId && videoId !== chosen) audio.play(videoId);
    chosen = videoId;
    const upcoming = catalog.upcoming();
    const { previous, after } = catalog.nearby();
    // The likeliest get the start of their audio too, the others only their address.
    const songs = new Map([pointed, upcoming, previous].map((id) => [id, true]));
    for (const id of upcoming ? after : []) if (!songs.has(id)) songs.set(id, false);
    songs.delete("");
    songs.delete(videoId);
    const wanted = Array.from(songs, ([id, audio]) => ({ id, audio, next: id === upcoming }));
    if (JSON.stringify(wanted) === prepared) return;
    prepared = JSON.stringify(wanted);
    audio.want(wanted);
  }

  let body = "";
  let sentAt = 0;
  // The next update for the app, or nothing when it already has it.
  function frame() {
    if (last) return JSON.stringify(last);
    let next;
    let covers = [];
    if (catalog) {
      prepare();
      const menu = catalog.takeMenu();
      if (menu) return encode(menu);
      const data = catalog.snapshot();
      const info = audio.info(data.videoId);
      next = encode({
        ...data, audio: audio.base, duration: info?.duration || data.duration, error: data.error || info?.error || "",
        // The song that starts when this one ends, so the app need not ask.
        upNext: data.repeat === "one" ? data.videoId : catalog.upcoming(),
      });
      covers = artwork.take(data, Math.min(ARTWORK_ROOM, MAX_BODY - 1024 - Buffer.byteLength(next)));
    } else next = JSON.stringify(status);
    if (!covers.length && next === body && Date.now() - sentAt < 5000) return;
    body = next;
    sentAt = Date.now();
    return covers.length ? `${next.slice(0, -1)},"artwork":${JSON.stringify(covers)}}` : next;
  }

  try {
    try {
      user = profile();
      vault = openStore(user.session);
    } catch {
      await sync(JSON.stringify({ session: "closed", error: "Could not open the Bloody Music data folder." }));
      return;
    }
    audio = await openAudio();
    begin({ resume, signin: openLogin }[mode]);

    let poll;
    let unread = false;
    while (!stopped.aborted) {
      wake = Promise.withResolvers();
      // The app holds one update at a time. Replacing an unread one would lose its covers.
      const update = !unread || last ? frame() : undefined;
      if (update) {
        const ending = last;
        // The waiting request returns first, so its command is older.
        const replies = await Promise.all([poll, sync(update)]);
        poll = undefined;
        unread = true;
        if (ending) return;
        for (const reply of replies) if (reply) command(reply);
        continue;
      }
      poll ??= sync("{}");
      poll.catch(() => {});
      let reply = await Promise.race([poll, wake.promise]);
      let next;
      if (!reply) {
        if (!unread) continue;
        // The app may have read the last update before this request reached it, and then says
        // nothing for a second. A new request makes it answer the waiting one.
        next = sync("{}");
        next.catch(() => {});
        reply = await poll;
      }
      poll = next;
      unread = reply.unread;
      command(reply);
    }
  } catch {
    // The app closed or stopped listening. Keep the login for next time.
  } finally {
    jobs.abort();
    catalog?.close();
    artwork.close();
    audio?.close();
    // Both end with the browser closed.
    await Promise.allSettled([work, reading]);
  }
}

if (import.meta.main) {
  let line = "";
  for await (const chunk of process.stdin) {
    line += chunk;
    if (line.length > 72) process.exit(1);
  }
  const quit = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => quit.abort());
  await run(desktop(line), { signal: quit.signal });
  process.exit();
}
