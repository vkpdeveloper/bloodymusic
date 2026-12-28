// The pages, playlists, search and queue behind one account or guest session.
import { setTimeout as delay } from "node:timers/promises";
import * as models from "./models.mjs";
import { Offline } from "./session.mjs";
import { openTracks } from "./track.mjs";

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
const quiet = new Set(["ended", "next", "previous", "like", "unlike", "lyrics"]);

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

/** `changed` is called whenever the snapshot may differ. `revision` continues the page count. */
export function openCatalog({ request, signed }, { changed = () => {}, revision = 0, retry = 1000 } = {}) {
  let active = true;
  let issue = "";
  const tracks = openTracks(request, changed);
  const cache = new Map(); // key -> { result, at }
  let profile = { account: signed ? "Signed in" : "" };
  let playlists = [];
  let settled = !signed;
  let page;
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
    if (!signed) return;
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
    if (!signed) return;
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

  function load(target) {
    const key = JSON.stringify(target);
    const held = cache.get(key);
    if (held && Date.now() - held.at < FRESH) return held.result;
    const { view, query, browseId, params } = target;
    const result = query ? request("/search", { query }).then(models.results)
      : request("/browse", { browseId, params }).then(response => ({ ...models.browse(response, view), view }));
    cache.delete(key);
    cache.set(key, { result, at: Date.now() });
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    result.catch(() => { if (cache.get(key)?.result === result) cache.delete(key); });
    return result;
  }

  // Adds the next batch to the page itself, so a cached page keeps everything it has loaded.
  async function more(target) {
    const token = target.continuation;
    if (!token || target.extending) return;
    target.extending = true;
    try {
      const next = models.browse(await persist(() => request("/browse", { continuation: token }), () => page === target), target.view);
      const last = target.shelves.at(-1);
      let full;
      if (target.view === "playlist" && last) {
        // The rest of the same songs.
        const cards = [...last.cards, ...next.shelves.flatMap(shelf => shelf.cards)].slice(0, MAX_CARDS);
        target.shelves = [...target.shelves.slice(0, -1), { ...last, cards }];
        full = cards.length === MAX_CARDS;
      } else {
        target.shelves = [...target.shelves, ...next.shelves].slice(0, MAX_SHELVES);
        full = target.shelves.length === MAX_SHELVES;
      }
      target.continuation = !full && next.continuation !== token ? next.continuation : "";
    } catch (error) {
      if (!(error instanceof Offline)) target.continuation = "";
    } finally {
      target.extending = false;
      changed();
    }
  }

  function navigate(target) {
    if (!target?.browseId) return false;
    const current = ++revision;
    const wanted = () => revision === current;
    page = { view: target.view, heading: "", shelves: [], loading: true };
    persist(() => load(target), wanted, () => {
      issue = "Could not reach YouTube Music. Trying again.";
      changed();
    }).then(data => {
      if (!wanted()) return;
      if (page.loading && issue.endsWith("Trying again.")) issue = "";
      page = data;
      // The first answer holds only a few shelves. Fetch the second before anyone scrolls.
      if (["home", "playlist"].includes(target.view) && !data.extended) {
        data.extended = true;
        void more(data);
      }
    }, () => {
      if (!wanted()) return;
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

  // Plays a playlist, album, artist or page from its first song, without showing it.
  function play(target) {
    if (!target?.browseId) return false;
    const current = ++starting;
    persist(() => load(target), () => starting === current).then(data => {
      if (starting !== current) return;
      if (!tracks.command("play", "", data.shelves.flatMap(shelf => shelf.cards))) issue = "There are no songs to play here.";
    }, () => { if (starting === current) issue = "Could not start this. Try again."; }).finally(changed);
    return true;
  }

  function run(action, value) {
    if (action === "find") return find(value);
    if (action === "more") { void more(page); return true; }
    if (action === "home") return navigate({ view: "home", browseId: pages.home });
    const target = route(value);
    if (action === "warm") {
      if (target?.browseId) load(target).catch(() => {});
      return true;
    }
    if (action === "play") return play(target);
    if (action === "open" && target?.view !== "track") return navigate(target);
    if (["open", "next", "previous"].includes(action)) starting++;
    return tracks.command(action, value, [...search.found, ...page.shelves.flatMap(shelf => shelf.cards)]);
  }

  run("home");
  void identify();
  void guide();
  // Keep likely navigation targets warm.
  for (const view of ["new_releases", "explore", ...(signed ? ["library"] : [])]) load({ view, browseId: pages[view] }).catch(() => {});

  return {
    get revision() { return revision; },
    upcoming: tracks.upcoming,
    command(action, value = "") {
      issue = "";
      const done = run(action, value);
      if (!done && !quiet.has(action)) issue = "That action is unavailable here.";
      changed();
      return done;
    },
    close() { active = false; cache.clear(); },
    snapshot() {
      const { continuation, extending, extended, ...visible } = page;
      const track = tracks.snapshot();
      return {
        ...profile, ...visible, ...search, found: search.found.map(tracks.rated),
        shelves: visible.shelves.map(shelf => ({ ...shelf, cards: shelf.cards.map(tracks.rated) })),
        page: revision, more: !!continuation, playlists, settled, ...track, error: issue || track.error || "",
      };
    },
  };
}
