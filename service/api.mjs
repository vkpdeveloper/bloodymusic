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
const REPLAY_MIX = "VLRDTMAK5uy_nilrsVWxrKskY0ZUpVZ3zpB0u4LwWTVJ4";
const HISTORY_LIMIT = 384;
const HISTORY_INTERVAL = 30_000;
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

  let keptHistory, refreshing, afterPlay;
  let reportedDuringRefresh = false;
  let historySerial = 0;
  let refreshAt = 0;
  let replayAt = 0;
  const ranks = new Map();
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
  let failedSearch;
  let starting = 0;
  let menu, menuReply;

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

  function history(data, serial) {
    const { shelves } = data;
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
    // A local play also moves the paging boundary. Keep the order that an
    // already painted row refers to, just like a page replaced by a refresh.
    if (data === page && data === keptHistory) {
      const order = Array.from(recent.values(), entry => entry.card.row).join(",");
      if (data.order !== undefined && data.order !== order) {
        const saved = data.shown.map(shelf => ({ ...shelf, cards: shelf.cards.slice() }));
        remember({ ...data, shelves: saved, shown: undefined, extending: undefined, seen: new Set(data.seen) }, data.url);
        data.historyId = ++historySerial;
        requested = offset = 0;
      }
      data.order = order;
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

  function recording(card) {
    const artist = card.subtitle?.split(" • ", 1)[0];
    return artist && (card.title + "\n" + artist).toLowerCase();
  }

  // Mixes can continue indefinitely. Only the first answer is a ranking.
  async function replayMix() {
    if (Date.now() < replayAt) return;
    replayAt = Date.now() + FRESH;
    try {
      const response = await request("/browse", { browseId: REPLAY_MIX });
      if (!active) return;
      const songs = models.browse(response, "playlist").shelves.flatMap(shelf => shelf.cards)
        .filter(card => video(card.url)).slice(0, 100);
      ranks.clear();
      for (const [i, card] of songs.entries()) {
        for (const key of [video(card.url), recording(card)]) {
          if (key && !ranks.has(key)) ranks.set(key, i + 1);
        }
      }
      if (page.view === "history") {
        requested = offset = 0;
        changed();
      }
    } catch { /* Replay Mix is optional. */ }
  }

  function ranked(card) {
    const replay = ranks.get(video(card.url)) ?? ranks.get(recording(card)) ?? 0;
    return { ...tracks.rated(card), replay };
  }

  // Share the first answer immediately on a cold open. On refresh, finish the
  // continuation before replacing a working page, including its playback rows.
  function refreshHistory() {
    if (!active) return;
    if (refreshing) return refreshing;
    if (keptHistory && Date.now() < refreshAt) return;
    clearTimeout(afterPlay);
    refreshAt = Date.now() + HISTORY_INTERVAL;
    const first = request("/browse", { browseId: pages.history })
      .then(response => batch(response, "history"));
    refreshing = first;
    if (!replayAt) void replayMix();
    first.then(async data => {
      if (!active) return;
      const previous = keptHistory;
      // An unchanged first batch needs neither new row numbers nor another trip for older days.
      data.firstSize = MAX_TRACKS - data.room;
      data.hadMore = !!data.continuation;
      if (previous?.firstSize === data.firstSize && previous.hadMore === data.hadMore && previous.ready &&
          data.shelves.every((shelf, i) => shelf.name === previous.shelves[i]?.name &&
            shelf.cards.every((card, j) => {
              const old = previous.shelves[i].cards[j];
              return old && card.url === old.url && card.title === old.title && card.subtitle === old.subtitle &&
                card.cover === old.cover && card.time === old.time && card.liked === old.liked;
            }))) return;
      data.historyId = ++historySerial;
      if (!previous) keptHistory = data;
      while (active && data.continuation && MAX_TRACKS - data.room < HISTORY_LIMIT) {
        const room = data.room;
        if (!await more(data, true) || room === data.room) return;
      }
      data.ready = true;
      if (!active || !previous) return;
      if (previous.shown) previous.shelves = previous.shown;
      keptHistory = data;
      if (page === previous) {
        remember(data, page.url);
        page = data;
        requested = offset = 0;
        changed();
      }
    }).catch(() => {}).finally(() => {
      refreshing = undefined;
      if (reportedDuringRefresh) reported();
    });
    return first;
  }

  function reported() {
    if (!active || (!refreshing && !keptHistory)) return;
    reportedDuringRefresh = !!refreshing;
    if (refreshing) return;
    clearTimeout(afterPlay);
    if (Date.now() >= refreshAt) void refreshHistory();
    else afterPlay = setTimeout(refreshHistory, refreshAt - Date.now()).unref();
  }

  function load(target) {
    if (target.view === "history") return keptHistory ? Promise.resolve(keptHistory) : refreshHistory();
    const key = JSON.stringify(target);
    const held = cache.get(key);
    if (held && Date.now() - held.at < FRESH) return held.result;
    const { view, query, browseId, params } = target;
    const result = view === "suggestions" ? request("/music/get_search_suggestions", { input: query }).then(models.suggestions)
      : query ? request("/search", { query }).then(models.results)
      : request("/browse", { browseId, params }).then(response => batch(response, view));
    if (view === "home") result.then(() => {
      if (active && !keptHistory) void refreshHistory();
    }, () => {});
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
  function more(target, background = false) {
    if (!target.continuation) return;
    return target.extending ??= append(target, background).finally(() => {
      target.extending = undefined;
      if (playingPage === target) prefetch();
      changed();
    });
  }

  async function append(target, background) {
    const token = target.continuation;
    let rows = [];
    try {
      const response = await persist(() => request("/browse", { continuation: token }),
        () => !background && (page === target || playingPage === target || menu?.data === target));
      if (!active) return false;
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
      if (background || error instanceof Offline) return false;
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

  function savedHistory(id) {
    if (id) return [...displayed].find(data => data.historyId === id);
  }

  function navigate(target, url = origin + "/", row = 0) {
    if (!target?.browseId) return false;
    const current = ++revision;
    requested = offset = 0;
    if (target.view === "history") void replayMix();
    if (target.view === "history" && keptHistory) {
      page = savedHistory(row) ?? keptHistory;
      remember(page, url);
      void refreshHistory();
      return true;
    }
    const loading = page = { view: target.view, heading: "", shelves: [], loading: true, url };
    const wanted = () => active && (revision === current || playingPage === loading);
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
      if (!active) return;
      if (playingPage === loading) tracks.extend([], false);
      if (revision !== current) return;
      page.loading = false;
      issue = "Could not load this page from YouTube Music. Try again.";
    }).finally(changed);
    return true;
  }

  // Suggestions come first and the full search goes below them, so a row never moves once it shows.
  // Answers for older words are dropped.
  function find(text) {
    const query = text.trim().slice(0, 300);
    if (query === search.query && search !== failedSearch) return true;
    const current = search = { query, found: [], completion: "", finding: !!query };
    if (!query) return true;
    const wanted = () => search === current;
    const add = items => {
      const seen = new Set(current.found.map(item => item.url));
      current.found = [...current.found, ...items.filter(item => !seen.has(item.url))].slice(0, 80);
    };
    load({ view: "suggestions", query }).then(({ queries, items }) => {
      const typed = query.toLowerCase();
      current.completion = queries.find(words => words.length > query.length && words.toLowerCase().startsWith(typed)) ?? "";
      add(items);
      if (wanted()) changed();
    }).catch(() => {});
    persist(() => load({ view: "search", query }), wanted).then(add, () => {
      if (!wanted()) return;
      failedSearch = current;
      issue = "Could not search YouTube Music. Try again.";
    }).finally(() => {
      current.finding = false;
      if (wanted()) changed();
    });
    return true;
  }

  // The menu has its own cursor. Only its answer crosses the bridge, so even a
  // very long list leaves the window's snapshot and its byte budget alone.
  async function browseMenu(action, value, page) {
    const moreRows = action === "menuMore";
    if (moreRows && (!menu || menu.page !== page)) return;
    if (!moreRows) {
      menuReply = undefined;
      menu = value ? { page, url: action === "menuList" ? value : "" } : undefined;
      if (!menu) return;
    }
    const current = menu;
    const wanted = () => active && current === menu;
    const offset = moreRows ? Number(value) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_TRACKS) return;
    try {
      if (!moreRows) {
        const target = current.url ? route(value) : { view: "search", query: value.trim().slice(0, 300) };
        if (!target?.browseId && !target?.query) throw new Error();
        const result = await load(target);
        if (!wanted()) return;
        if (current.url) current.data = result;
        else current.found = result.filter(item => video(item.url)).map(tracks.number);
      }
      const data = current.data;
      const rows = () => current.found ?? shelves(data).flatMap(shelf => shelf.cards)
        .filter(item => item.url.length <= 4096 && (video(item.url) || route(item.url)?.browseId));
      let items = rows();
      while (offset >= items.length && data?.continuation) {
        if (!await more(data) || !wanted()) return;
        items = rows();
      }
      const found = items.slice(offset, offset + 40).map(({ title, subtitle, url, row, kind }) =>
        ({ title, subtitle, url, row, kind }));
      menuReply = { session: "menu", page, offset, found, more: offset + found.length < items.length || !!data?.continuation };
    } catch {
      if (!wanted()) return;
      menuReply = { session: "menu", page, offset, error: "Could not load songs. Try again." };
    }
    changed();
  }

  function shelves(data) {
    if (data.view !== "history" || (data.historyId && data !== keptHistory)) return data.shelves;
    data.shown = history(data, tracks.snapshot(0).playSerial);
    return data.shown;
  }

  function pageFor(value, row) {
    const contains = data => shelves(data).some(shelf => shelf.cards.some(item =>
      (!row || row === item.row) && item.url === value));
    if (contains(page)) return page;
    if (row && menu?.data && contains(menu.data)) return menu.data;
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
      if (row && page.view === "history") page = savedHistory(row) ?? page;
      requested = count;
      const size = page.view === "history" ? shelves(page).reduce((n, shelf) => n + shelf.cards.length, 0) : MAX_TRACKS - page.room;
      if (count && count < size) offset = count;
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
    if (action === "open" && target?.view !== "track") return navigate(target, value, row);
    if (["open", "radio", "jump", "next", "previous"].includes(action)) starting++;
    let items = [];
    if (["open", "add", "nextInQueue", "radio"].includes(action)) {
      const data = pageFor(value, row);
      if (action === "open" && data) return start(data, data.url ?? menu.url, value, row);
      items = data ? shelves(data).flatMap(shelf => shelf.cards) : search.found;
      if (action === "radio" && row && menu?.found?.some(item => item.row === row)) items = menu.found;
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
    nearby: tracks.nearby,
    get videoId() { return tracks.videoId; },
    takeMenu() {
      const answer = menuReply;
      menuReply = undefined;
      return answer;
    },
    command(action, value = "", row = 0) {
      if (["menuList", "menuFind", "menuMore"].includes(action)) {
        void browseMenu(action, value, row);
        return true;
      }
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
          if (!preview) void reportPlay?.(value, reports.signal).then(reported, () => {});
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
    close() {
      active = false;
      clearTimeout(afterPlay);
      reports.abort();
      recent.clear();
      ranks.clear();
      cache.clear();
      displayed.clear();
      keptHistory = playingPage = menu = menuReply = undefined;
      page = { shelves: [] };
    },
    snapshot() {
      const { view, heading, art, loading, continuation } = page;
      const track = tracks.snapshot(80);
      const visible = [];
      const groups = shelves(page);
      let skip = offset, room = MAX_CARDS, join = false, more = !!continuation;
      for (const shelf of groups) {
        if (skip >= shelf.cards.length) { skip -= shelf.cards.length; continue; }
        if (!room || visible.length === MAX_SHELVES) { more = true; break; }
        if (skip) join = true;
        const cards = shelf.cards.slice(skip, skip + room);
        visible.push({ name: shelf.name, cards: cards.map(view === "history" ? ranked : tracks.rated) });
        if (cards.length + skip < shelf.cards.length) more = true;
        room -= cards.length;
        skip = 0;
      }
      return {
        ...profile, view, heading, art, loading, ...search, found: search.found.map(tracks.rated),
        shelves: visible, offset, join, historyId: page.historyId, page: revision, more, playlists, settled, ...track, error: issue || track.error || "",
      };
    },
  };
}
