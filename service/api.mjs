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
// Nothing went wrong when these have nowhere to go.
const quiet = new Set(["ended", "next", "previous", "like", "dislike"]);

function route(value) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password || url.hash) return;
  const path = url.pathname.slice(1) || "home";
  if (Object.hasOwn(pages, path)) return { view: path, browseId: pages[path] };
  if (path === "search") return { view: "search", query: url.searchParams.get("q") };
  if (path === "watch" && /^[\w-]{11}$/.test(url.searchParams.get("v"))) return { view: "track" };
  const id = path === "playlist" ? url.searchParams.get("list") :
    /^(?:browse|channel|album|artist|podcast)\/([\w-]+)$/.exec(path)?.[1];
  if (!id || !/^[\w-]{1,180}$/.test(id)) return;
  const browseId = path === "playlist" ? "VL" + id : id;
  const view = browseId.startsWith("UC") ? "artist" : /^MP(RE|AL)/.test(browseId) ? "album" :
    /^MP(SP|ED)/.test(browseId) ? "podcast" : "playlist";
  return { view, browseId };
}

/** `changed` is called whenever the snapshot may differ. `revision` continues the page count. */
export function openCatalog({ request, signed }, { changed = () => {}, revision = 0, retry = 1000 } = {}) {
  let active = true;
  let issue = "";
  const tracks = openTracks(request, changed);
  const cache = new Map();
  const history = [];
  let index = -1;
  let profile = { account: signed ? "Signed in" : "" };
  let playlists = [];
  let page;
  let suggestionQuery = "", suggestions = [];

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
    } catch { issue = "Could not load your profile. Open Account to retry."; }
    changed();
  }

  async function guide() {
    if (!signed) return;
    // Some accounts list their playlists only in the library.
    playlists = await persist(() => request("/guide"), always).then(models.guide, () => []);
    if (!playlists.length) {
      const list = await persist(() => load({ view: "library", browseId: libraries.playlists }), always);
      playlists = list.library.filter(item => item.kind === "playlist");
    }
    changed();
  }

  function load(target, refresh = false) {
    const key = JSON.stringify(target);
    if (!refresh && cache.has(key)) return cache.get(key);
    const { view, query, browseId, params } = target;
    const result = (query ? request("/search", { query }) : request("/browse", { browseId, params }))
      .then(response => {
        const data = models.browse(response, view);
        return { ...data, heading: query || data.heading || view, view };
      });
    cache.set(key, result);
    if (cache.size > 16) cache.delete(cache.keys().next().value);
    result.catch(() => { if (cache.get(key) === result) cache.delete(key); });
    return result;
  }

  // Adds the next batch to the page itself, so a cached page keeps everything it has loaded.
  async function more(target) {
    const token = target.continuation;
    if (!token || target.extending) return;
    target.extending = true;
    try {
      const next = models.browse(await persist(() => request("/browse", { continuation: token }), () => page === target), target.view);
      target.shelves = [...target.shelves, ...next.shelves].slice(0, MAX_SHELVES);
      target.continuation = target.shelves.length < MAX_SHELVES && next.continuation !== token ? next.continuation : "";
    } catch (error) {
      if (!(error instanceof Offline)) target.continuation = "";
    } finally {
      target.extending = false;
      changed();
    }
  }

  function navigate(target, push = true, refresh = false) {
    if (!target || (!target.browseId && !target.query)) return false;
    if (push) {
      history.splice(index + 1);
      history.push(target);
      if (history.length > 64) history.shift();
      index = history.length - 1;
    }
    suggestions = [];
    suggestionQuery = "";
    const current = ++revision;
    const wanted = () => revision === current;
    page = { view: target.view, heading: target.query || "", shelves: [], loading: true };
    persist(() => load(target, refresh), wanted, () => {
      issue = "Could not reach YouTube Music. Trying again.";
      changed();
    }).then(data => {
      if (!wanted()) return;
      if (page.loading && issue.endsWith("Trying again.")) issue = "";
      page = data;
      // The first answer holds only a few shelves. Fetch the second before anyone scrolls.
      if (target.view === "home" && !data.extended) {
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

  function run(action, value) {
    if (action === "suggest") {
      suggestionQuery = value.trim().slice(0, 300);
      suggestions = [];
      const input = suggestionQuery;
      if (input) request("/music/get_search_suggestions", { input }).then(response => {
        if (input !== suggestionQuery) return;
        suggestions = models.suggestions(response);
        changed();
      }).catch(() => {});
      return true;
    }
    if (action === "profile") { void identify(); return true; }
    if (action === "more") { void more(page); return true; }
    if (action === "search") return navigate({ view: "search", query: value.trim() });
    if (action === "library" && Object.hasOwn(libraries, value)) return navigate({ view: "library", browseId: libraries[value] });
    if (Object.hasOwn(pages, action)) return navigate({ view: action, browseId: pages[action] });
    if (action === "mood") {
      const item = page.filters?.find(filter => filter.title === value);
      return !!item && navigate({ view: "home", browseId: item.browseId, params: item.params });
    }
    if (action === "open") {
      const target = route(value);
      if (target?.view !== "track") return navigate(target);
    }
    if (action === "back" || action === "forward") {
      const next = index + (action === "back" ? -1 : 1);
      return !!history[next] && navigate(history[index = next], false);
    }
    if (action === "refresh") return navigate(history[index], false, true);
    const items = action === "playShelf" ? page.shelves.find(s => s.name === value)?.cards || []
      : [...suggestions, ...page.shelves.flatMap(s => s.cards), ...page.library || [], ...playlists];
    return tracks.command(action, value, items);
  }

  navigate({ view: "home", browseId: pages.home });
  void identify();
  guide().catch(() => {});
  // Keep likely navigation targets warm.
  load({ view: "explore", browseId: pages.explore }).catch(() => {});
  if (signed) load({ view: "library", browseId: pages.library }).catch(() => {});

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
      const { filters, continuation, extending, extended, ...visible } = page;
      const track = tracks.snapshot();
      return {
        ...profile, ...visible, page: revision, more: !!continuation, playlists, suggestionQuery, suggestions,
        ...track, error: issue || track.error || "",
      };
    },
  };
}
