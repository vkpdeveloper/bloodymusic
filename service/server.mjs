import { setTimeout as delay } from "node:timers/promises";
import { MAX_CARDS, MAX_SHELVES, openCatalog } from "./api.mjs";
import { openArtwork } from "./artwork.mjs";
import { readCookies, signIn, signedInSince } from "./browser.mjs";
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
  hasLogin = signedInSince,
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

  async function whenOnline(load) {
    for (let wait = retry; ; wait = Math.min(wait * 2, 30000)) {
      try {
        stopped.throwIfAborted();
        return await load();
      } catch (error) {
        if (!(error instanceof Offline)) throw error;
        show({ session: "waiting", error: "Could not reach YouTube Music. Trying again." });
        await delay(wait, undefined, { signal: stopped });
      }
    }
  }

  async function readProfile(file, renew) {
    const owner = session;
    try {
      reading = read(file, user.directory, { signal: stopped, renew });
      return await reading;
    } catch (error) {
      if (!(error instanceof Offline) || stopped.aborted) throw error;
      // Wait for the site, without reopening Chrome on every retry.
      const guest = new Session({}, { transport });
      await whenOnline(() => guest.refresh());
      if (stopped.aborted || session !== owner) throw error;
      reading = read(file, user.directory, { signal: stopped, renew });
      return reading;
    }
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
        if (stopped.aborted || session !== next) throw new Offline();
        const file = executable();
        if (!file) throw new Offline("Cannot open the browser");
        try {
          return await readProfile(file, true);
        } catch (error) {
          if (!stopped.aborted && session === next) finish({ session: "closed", error: "Could not refresh your login." });
          throw error;
        }
      },
      expired: () => {
        if (session !== next) return;
        user.forget();
        // The desktop stops this helper when it sees the final update.
        const error = mode === "signin" && !shown ? "Could not sign in." : "";
        vault.clear().catch(() => {}).then(() => finish({ session: "expired", error }));
      },
    });
    return next;
  }

  // Turns the profile's cookies into a session once YouTube confirms the login.
  async function adopt(cookies) {
    if (!hasAccount(cookies)) throw new Rejected();
    const next = account({ cookies });
    await whenOnline(() => next.refresh());
    stopped.throwIfAborted();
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
      next.resume().catch(() => {});
      return;
    }
    if (!user.remembered) return finish({ session: "idle" });
    const file = executable();
    if (!file) return;
    try {
      await adopt(await readProfile(file, true));
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      user.forget();
      finish({ session: "expired" });
    }
  }

  async function openLogin() {
    const file = executable();
    if (!file) return;
    if (hasLogin(user.directory)) {
      show({ session: "checking" });
      try {
        await adopt(await readProfile(file, true));
        return;
      } catch (error) {
        if (stopped.aborted || error instanceof Offline) throw error;
        // The profile may be signed out or unavailable. Offer an ordinary window.
      }
    }
    const name = file.split(/[\\/]/).at(-1);
    const browser = /chromium/i.test(name) || /chromium[\\/]application/i.test(file) ? "Chromium"
      : /edge/i.test(name) ? "Edge" : /brave/i.test(name) ? "Brave" : /chrome/i.test(name) ? "Chrome" : "";
    show({ session: "login", browser });
    let noticed = false;
    const problem = await login(file, user.directory, {
      signal: stopped,
      onLogin() {
        noticed = true;
        show({ session: "signing" });
      },
    });
    if (stopped.aborted) return;
    if (problem || !noticed) return finish({ session: "closed", error: problem || "The window closed before you signed in." });
    try {
      await adopt(await readProfile(file, false));
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      finish({ session: "closed", error: "Could not sign in." });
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
    const current = job().catch(error => {
      if (!stopped.aborted) finish({ session: "closed", error: error instanceof Offline
        ? "Could not reach YouTube Music. Try again." : "Could not read your login from the browser." });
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

  let shown = false;
  let body = "";
  let sentAt = 0;
  // The next update for the app, or nothing when it already has it.
  function frame() {
    if (last) return JSON.stringify(last);
    let next;
    let covers = [];
    const data = catalog?.snapshot();
    // A catalog starts with a placeholder account, before any request has succeeded.
    if (data && !session.expired && (shown || !data.loading || data.settled || data.account !== "Signed in")) {
      shown = true;
      prepare();
      const menu = catalog.takeMenu();
      if (menu) return encode(menu);
      const info = audio.info(data.videoId);
      next = encode({
        ...data, audio: audio.base, duration: info?.duration || data.duration, error: data.error || info?.error || "",
        // The song that starts when this one ends, so the app need not ask.
        upNext: data.repeat === "one" ? data.videoId : catalog.upcoming(),
      });
      covers = artwork.take(data, Math.min(ARTWORK_ROOM, MAX_BODY - 1024 - Buffer.byteLength(next)));
    } else next = JSON.stringify(data?.error ? { session: "waiting", error: data.error } : status);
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
