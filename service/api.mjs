// The pages, playlists, search and queue behind one account.
import { setTimeout as delay } from "node:timers/promises";
import * as models from "./models.mjs";
import { Offline } from "./session.mjs";
import { MAX_TRACKS, openTracks, video } from "./track.mjs";

const pages = {
  home: "FEmusic_home", history: "FEmusic_history", explore: "FEmusic_explore",
  library: "FEmusic_library_landing", new_releases: "FEmusic_new_releases",
  charts: "FEmusic_charts", moods_and_genres: "FEmusic_moods_and_genres", podcasts: "FEmusic_podcasts",
};
const libraries = {
  playlists: "FEmusic_liked_playlists", albums: "FEmusic_liked_albums",
  artists: "FEmusic_library_corpus_track_artists", podcasts: "FEmusic_library_non_music_audio_list",
};
const origin = "https://music.youtube.com";
export const MAX_SHELVES = 30;
export const MAX_CARDS = 200;
// A page kept in memory this long is asked for again.
const FRESH = 30 * 60 * 1000;
// Nothing went wrong when these have nowhere to go.
const quiet = new Set(["failed", "ended", "next", "previous", "like", "unlike", "lyrics"]);

function route(value) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password || url.hash) return;
  const path = url.pathname.slice(1) || "home";
  if (Object.hasOwn(pages, path)) return { view: path, browseId: pages[path] };
  const [, saved] = /^library\/(\w+)$/.exec(path) ?? [];
  if (saved && Object.hasOwn(libraries, saved)) return { view: "library", browseId: libraries[saved] };
  if (path === "watch" && /^[\w-]{11}$/.test(url.searchParams.get("v"))) return { view: "track" };
  const id = path === "playlist" ? url.searchParams.get("list") :
    /^(?:browse|channel|album|artist|podcast)\/([\w-]+)$/.exec(path)?.[1];
  if (!id || !/^[\w-]{1,180}$/.test(id)) return;
  const browseId = path === "playlist" ? "VL" + id : id;
  const view = browseId.startsWith("UC") ? "artist" : /^MP(RE|AL)/.test(browseId) ? "album" :
    /^MP(SP|ED)/.test(browseId) ? "podcast" : "playlist";
  const params = path === "browse/FEmusic_moods_and_genres_category" && url.searchParams.get("params");
  return { view, browseId, ...(params && { params }) };
}

/** `changed` is called whenever the snapshot may differ. */
export function openCatalog({ request, reportPlay }, { changed = () => {}, retry = 1000 } = {}) {
  let revision = 0;
  let active = true;
  let issue = "";
  const tracks = openTracks(request, changed);
  const reports = new AbortController();
  // Bridge only the short delay before a play reaches the account.
  const recent = new Map();

  const cache = new Map(); // key -> { result, at }
  let profile = { account: "Signed in" };
  let playlists = [];
  let settled = false;
  let page;
  let playingPage;
  let offset = 0;
  let requested = 0;
  // Back restores rows immediately, before the helper can answer a new navigation.
  const displayed = new Set();
  let search = { query: "", found: [], completion: "", finding: false };
  let starting = 0;

  // A lost connection never ends a session or a page. Keep trying while the answer is wanted.
  async function persist(load, wanted, offline = () => {}) {
    for (let wait = retry; ; wait = Math.min(wait * 2, 30000)) {
      try {
        return await load();
      } catch (error) {
        if (!(error instanceof Offline) || !active || !wanted()) throw error;
        offline();
        await delay(wait, undefined, { ref: false });
        if (!active || !wanted()) throw error;
      }
    }
  }
  const always = () => true;

  async function identify() {
    try {
      const info = models.profile(await persist(() => request("/account/account_menu"), always));
      if (info.account || info.avatar || info.handle) {
        profile = { ...info, account: info.account || info.handle || "Signed in" };
      }
    } catch { issue = "Could not load your profile."; }
    changed();
  }

  // The guide has the order the listener knows. The library has the covers, and playlists the guide leaves out.
  async function guide() {
    const [short, saved] = await Promise.all([
      persist(() => request("/guide"), always).then(models.guide, () => []),
      persist(() => load({ view: "library", browseId: libraries.playlists }), always)
        .then(data => data.shelves.flatMap(shelf => shelf.cards).filter(item => item.kind === "playlist"), () => []),
    ]);
    const known = new Map(saved.map(item => [item.url, item]));
    const listed = new Set(short.map(item => item.url));
    playlists = [
      ...short.map(item => ({ ...item, cover: item.cover || known.get(item.url)?.cover || "" })),
      ...saved.filter(item => !listed.has(item.url)),
    ];
    settled = true;
    changed();
  }

  function pruneRecent(serial) {
    const now = Date.now();
    for (const [id, entry] of recent) {
      if (entry.until < now || (entry.preview && entry.serial !== serial)) recent.delete(id);
    }
  }

  function history(shelves, serial) {
    const first = shelves[0];
    pruneRecent(serial);
    // An older occurrence further down Today can be a replay. Keep it
    // at the top until the service returns the new order.
    if (first?.name === "Today" && recent.size) {
      for (const card of first.cards) {
        if (!recent.has(video(card.url))) break;
        if (recent.get(video(card.url)).preview) break;
        recent.delete(video(card.url));
      }
    }
    if (!recent.size) return shelves;
    const cards = [...recent.values()].reverse().map(entry => entry.card);
    if (first?.name !== "Today") return [{ name: "Today", cards }, ...shelves];
    const earlier = first.cards.filter(card => !recent.has(video(card.url)));
    return [{ ...first, cards: [...cards, ...earlier] }, ...shelves.slice(1)];
  }

  function batch(response, view, room = MAX_TRACKS) {
    const data = models.browse(response, view);
    for (const shelf of data.shelves) {
      shelf.cards = shelf.cards.slice(0, room).map(tracks.number);
      room -= shelf.cards.length;
    }
    data.shelves = data.shelves.filter(shelf => shelf.cards.length);
    if (!room) data.continuation = "";
    return { ...data, view, room };
  }

  function load(target) {
    const key = JSON.stringify(target);
    const held = cache.get(key);
    if (held && Date.now() - held.at < FRESH) return held.result;
    const { view, query, browseId, params } = target;
    const result = query ? request("/search", { query }).then(models.results)
      : request("/browse", { browseId, params }).then(response => batch(response, view));
    if (view === "history") return result;
    cache.delete(key);
    cache.set(key, { result, at: Date.now() });
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    result.catch(() => { if (cache.get(key)?.result === result) cache.delete(key); });
    return result;
  }

  function prefetch() {
    if (active && playingPage && tracks.needsMore()) void more(playingPage);
  }

  // Scrolling and playback share the request and the cached rows, even after navigation.
  function more(target) {
    if (!target.continuation) return;
    return target.extending ??= append(target).finally(() => {
      target.extending = undefined;
      if (playingPage === target) prefetch();
      changed();
    });
  }

  async function append(target) {
    const token = target.continuation;
    let rows = [];
    try {
      const response = await persist(() => request("/browse", { continuation: token }),
        () => page === target || playingPage === target);
      const next = batch(response, target.view, target.room);
      rows = next.shelves.flatMap(shelf => shelf.cards);
      const last = target.shelves.at(-1);
      if (target.view === "playlist" && last) last.cards.push(...rows);
      else {
        if (target.view === "history" && last && next.shelves.length &&
            [last.name, next.heading].includes(next.shelves[0].name)) {
          last.cards.push(...next.shelves.shift().cards);
        }
        target.shelves.push(...next.shelves);
      }
      target.room = next.room;
      target.seen ??= new Set();
      target.seen.add(token);
      target.continuation = target.seen.has(next.continuation) ? "" : next.continuation;
    } catch (error) {
      if (error instanceof Offline) return false;
      target.continuation = "";
    }
    if (page === target && rows.length) offset = requested;
    if (playingPage === target) tracks.extend(rows, !!target.continuation);
    return true;
  }

  function remember(data, url) {
    data.url = url;
    displayed.delete(data);
    displayed.add(data);
    if (displayed.size > 64) displayed.delete(displayed.values().next().value);
  }

  function navigate(target, url = origin + "/") {
    if (!target?.browseId) return false;
    const current = ++revision;
    const loading = page = { view: target.view, heading: "", shelves: [], loading: true, url };
    requested = offset = 0;
    const wanted = () => revision === current || playingPage === loading;
    persist(() => load(target), wanted, () => {
      issue = "Could not reach YouTube Music. Trying again.";
      changed();
    }).then(data => {
      if (!wanted()) return;
      remember(data, url);
      // A recent play can already be visible while History is loading.
      if (playingPage === loading) {
        playingPage = data;
        tracks.extend(data.shelves.flatMap(s => s.cards).filter(item => !loading.preview.has(video(item.url))), !!data.continuation);
        prefetch();
      }
      if (revision !== current) return;
      if (page.loading && issue.endsWith("Trying again.")) issue = "";
      page = data;
      if (["home", "playlist"].includes(target.view) && !data.extended) {
        data.extended = true;
        void more(data);
      }
    }, () => {
      if (playingPage === loading) tracks.extend([], false);
      if (revision !== current) return;
      page.loading = false;
      issue = "Could not load this page from YouTube Music. Try again.";
    }).finally(changed);
    return true;
  }

  // Suggestions come first and the full search adds to them. Answers for older words are dropped.
  function find(text) {
    const query = text.trim().slice(0, 300);
    const current = search = { query, found: [], completion: "", finding: !!query };
    if (!query) return true;
    const wanted = () => search === current;
    const add = (first, rest) => {
      const seen = new Set(first.map(item => item.url));
      current.found = [...first, ...rest.filter(item => !seen.has(item.url))].slice(0, 80);
    };
    request("/music/get_search_suggestions", { input: query }).then(response => {
      const { queries, items } = models.suggestions(response);
      const typed = query.toLowerCase();
      current.completion = queries.find(words => words.length > query.length && words.toLowerCase().startsWith(typed)) ?? "";
      add(current.found, items);
      if (wanted()) changed();
    }).catch(() => {});
    persist(() => load({ view: "search", query }), wanted).then(items => add(items, current.found), () => {
      if (wanted()) issue = "Could not search YouTube Music. Try again.";
    }).finally(() => {
      current.finding = false;
      if (wanted()) changed();
    });
    return true;
  }

  function shelves(data) {
    return data.view === "history" ? history(data.shelves, tracks.snapshot(0).playSerial) : data.shelves;
  }

  function pageFor(value, row) {
    const contains = data => shelves(data).some(shelf => shelf.cards.some(item =>
      (!row || row === item.row) && item.url === value));
    if (contains(page)) return page;
    if (row) return [...displayed].reverse().find(contains);
  }

  function start(data, url, value = "", row = 0) {
    const rows = shelves(data).flatMap(shelf => shelf.cards);
    if (!tracks.command(value ? "open" : "play", value, rows, row, { url, more: data.loading || data.continuation })) return false;
    if (data.loading) data.preview = new Set(rows.map(item => video(item.url)));
    playingPage = data;
    prefetch();
    return true;
  }

  // Plays a playlist, album, artist or page from its first song, without showing it.
  function play(target, url) {
    if (!target?.browseId) return false;
    const current = ++starting;
    persist(() => load(target), () => starting === current).then(async data => {
      while (active && starting === current && !start(data, url)) {
        if (!data.continuation) {
          issue = "There are no songs to play here.";
          break;
        }
        if (!await more(data)) break;
      }
    }, () => { if (starting === current) issue = "Could not start this. Try again."; }).finally(changed);
    return true;
  }

  function run(action, value, row) {
    if (action === "find") return find(value);
    if (action === "more") {
      const count = Number(value);
      if (!Number.isSafeInteger(count) || count < 0 || count > MAX_TRACKS) return false;
      requested = count;
      if (count && count < MAX_TRACKS - page.room) offset = count;
      else void more(page);
      return true;
    }
    if (action === "home") return navigate({ view: "home", browseId: pages.home });
    const target = route(value);
    if (action === "warm") {
      if (target?.browseId && target.view !== "history") load(target).catch(() => {});
      return true;
    }
    if (action === "play") return play(target, value);
    if (action === "open" && target?.view !== "track") return navigate(target, value);
    if (["open", "radio", "jump", "next", "previous"].includes(action)) starting++;
    let items = [];
    if (["open", "add", "nextInQueue", "radio"].includes(action)) {
      const data = pageFor(value, row);
      if (action === "open" && data) return start(data, data.url, value, row);
      items = data ? shelves(data).flatMap(shelf => shelf.cards) : search.found;
    }
    const done = tracks.command(action, value, items, row);
    if (done && (action === "radio" || action === "open")) playingPage = undefined;
    prefetch();
    return done;
  }

  run("home");
  void identify();
  void guide();
  // Keep likely navigation targets warm.
  for (const view of ["new_releases", "explore", "library"]) load({ view, browseId: pages[view] }).catch(() => {});

  return {
    upcoming: tracks.upcoming,
    get videoId() { return tracks.videoId; },
    command(action, value = "", row = 0) {
      if (["listening", "played", "abandoned"].includes(action)) {
        const track = tracks.snapshot(80);
        if (!active || !value || track.videoId !== value) return false;
        pruneRecent(track.playSerial);
        if (action === "abandoned") {
          if (recent.get(value)?.preview) recent.delete(value);
        } else {
          const preview = action === "listening";
          const card = track.queue.find(item => item.row === track.playingRow) ?? {
            kind: "track", title: track.title, subtitle: track.artist, cover: track.cover, url: origin + "/watch?v=" + value,
          };
          if (card.title && (!preview || !recent.has(value))) {
            const previous = recent.get(value);
            const row = track.playingFrom === origin + "/history" ? card.row : previous?.card.row;
            recent.delete(value);
            recent.set(value, { card: tracks.number({ ...card, row }), preview, serial: track.playSerial, until: Date.now() + 60_000 });
          }
          if (!preview) void reportPlay?.(value, reports.signal).catch(() => {});
        }
        changed();
        return true;
      }
      issue = "";
      const done = run(action, value, row);
      if (!done && !quiet.has(action)) issue = "That action is unavailable here.";
      changed();
      return done;
    },
    close() { active = false; reports.abort(); recent.clear(); cache.clear(); },
    snapshot() {
      const { view, heading, art, loading, continuation } = page;
      const track = tracks.snapshot(80);
      const visible = [];
      let skip = offset, room = MAX_CARDS, join = false, more = !!continuation;
      for (const shelf of shelves(page)) {
        if (skip >= shelf.cards.length) { skip -= shelf.cards.length; continue; }
        if (!room || visible.length === MAX_SHELVES) { more = true; break; }
        if (skip) join = true;
        const cards = shelf.cards.slice(skip, skip + room);
        visible.push({ name: shelf.name, cards: cards.map(tracks.rated) });
        if (cards.length + skip < shelf.cards.length) more = true;
        room -= cards.length;
        skip = 0;
      }
      return {
        ...profile, view, heading, art, loading, ...search, found: search.found.map(tracks.rated),
        shelves: visible, offset, join, page: revision, more, playlists, settled, ...track, error: issue || track.error || "",
      };
    },
  };
}
