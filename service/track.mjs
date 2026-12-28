import * as models from "./next.mjs";

const prefix = "https://music.youtube.com/watch?";
export function video(url) {
  if (typeof url !== "string" || !url.startsWith(prefix) || url.length > 4096 || /[\s#\\]/.test(url)) return "";
  // The common form generated for every page row.
  const direct = /^v=([\w-]{11})(?:&list=[\w-]+)?$/.exec(url.slice(prefix.length));
  if (direct) return direct[1];
  const ids = new URL(url).searchParams.getAll("v");
  return ids.length === 1 && /^[\w-]{11}$/.test(ids[0]) ? ids[0] : "";
}

export const MAX_TRACKS = 10_000;

export function openTracks(request, changed = () => {}) {
  let current;
  let queue = [];
  let order = queue;
  let playSerial = 0;
  let repeat = "off";
  let shuffle = false;
  let error = "";
  let source = "";
  let more = false;
  let waiting = "";
  let serial = 0;
  const ratings = new Map();
  const saving = new Set();
  const failed = new Set();
  const added = new Set();

  // A row survives details, shuffle, and a trip through Back. Two copies of a song have distinct rows.
  const number = item => item.row ? item : { ...item, row: ++serial };
  const songs = items => items.filter(item => video(item?.url)).slice(0, MAX_TRACKS).map(number);
  const index = () => queue.indexOf(current?.item);
  const orders = () => shuffle ? [order, queue] : [order];

  function randomize(start = index() + 1) {
    queue = queue.slice();
    for (let i = boundary() - 1; i > start; i--) {
      const j = start + Math.floor(Math.random() * (i - start + 1));
      [queue[i], queue[j]] = [queue[j], queue[i]];
    }
  }

  function start(items, item, context = {}) {
    added.clear();
    failed.clear();
    more = !!context.more;
    source = context.url || "";
    order = queue = items;
    current = undefined;
    play(item, context.radio);
    if (shuffle) randomize();
    return true;
  }

  async function load(track) {
    const playlistId = !track.fill && new URL(track.item.url).searchParams.get("list");
    // A song opened on its own plays with its radio.
    const body = { videoId: track.id, playlistId: playlistId && /^[\w-]{1,180}$/.test(playlistId) ? playlistId : "RDAMVM" + track.id };
    try {
      const data = models.next(await request("/next", body), track.fill ? undefined : track.id);
      if (current !== track) return;
      track.duration = data.durations.get(track.id) || 0;
      const rows = data.queue;
      const match = rows.find(item => video(item.url) === track.id);
      if (match) {
        track.detailsItem = {
          ...track.item, ...match, url: track.item.url, album: match.album || track.item.album || track.item.subtitle?.split(" • ")[1],
          cover: match.cover || track.item.cover, subtitle: match.subtitle || track.item.subtitle,
        };
      }
      if (track.fill) {
        const rest = rows.filter(row => video(row.url) !== track.id);
        order = queue = [track.item, ...songs(rest)];
        if (shuffle) randomize();
      }
      return data;
    } catch {
      if (current === track) error = "Could not load the track details.";
    } finally {
      if (current === track && track.fill) {
        track.fill = false;
        resume();
      }
      changed();
    }
  }

  function play(item, fill = false) {
    if (!item) return false;
    if (current?.removed) {
      added.delete(current.item);
      for (const list of orders()) list.splice(list.indexOf(current.item), 1);
    }
    waiting = "";
    playSerial++;
    current = { id: video(item.url), item, fill, lyrics: [], reading: false, read: false };
    current.details = load(current);
    return true;
  }

  async function words(track) {
    if (track.reading || track.read) return;
    track.reading = true;
    try {
      const details = await track.details;
      if (!details || current !== track) return;
      // Only the phone app's answer says when each line is sung.
      if (details.lyricsId) track.lyrics = models.lyrics(await request("/browse", { browseId: details.lyricsId }, { phone: true }));
      track.read = true;
    } catch {
      if (current === track) error = "Could not load the lyrics.";
    } finally {
      track.reading = false;
      changed();
    }
  }

  async function rate(id, liked) {
    saving.add(id);
    try {
      const result = await request(liked ? "/like/like" : "/like/removelike", { target: { videoId: id } });
      if (result?.error || result?.status === "STATUS_FAILED") throw new Error();
      ratings.set(id, liked);
    } catch {
      error = "Could not save your like.";
    } finally {
      saving.delete(id);
      changed();
    }
  }

  // Likes made here are newer than the page or queue that listed the song.
  const rated = item => ratings.size && ratings.has(video(item?.url)) ? { ...item, liked: ratings.get(video(item.url)) } : item;

  // Add to queue means after the entire list, even if the last page hasn't arrived.
  function boundary() {
    return queue.length - added.size;
  }

  function pending(slot) {
    return current?.fill || (more && slot === boundary());
  }

  function advance(action) {
    const previous = action === "previous";
    if (action === "ended" && repeat === "one" && current && !current.removed) {
      playSerial++;
      return true;
    }
    const slot = index() + (previous ? -1 : 1);
    if ((!previous && pending(slot)) || (previous && slot < 0 && repeat === "all" && more)) {
      waiting = action;
      return true;
    }
    let item = queue[slot];
    if (!item && repeat === "all") item = previous ? queue.at(-1) : queue[0];
    if (previous && !item) item = current?.item;
    if (current?.removed && item === current.item) return false;
    if (action === "failed" && failed.has(item)) return false;
    return play(item);
  }

  function resume() {
    if (!waiting) return;
    const action = waiting;
    waiting = "";
    advance(action);
  }

  function extend(items, hasMore) {
    const batch = songs(items).slice(0, MAX_TRACKS - order.length);
    for (const list of orders()) list.splice(list.length - added.size, 0, ...batch);
    more = hasMore && order.length < MAX_TRACKS;
    if (shuffle && batch.length) randomize(boundary() - batch.length);
    resume();
  }

  function edit(action, queued, item) {
    if (action === "remove") {
      if (!queued || (queued === current?.item && current.removed)) return false;
      // Keep a removed playing row as an invisible cursor in both orders until the next play.
      if (queued === current?.item) current.removed = true;
      else {
        added.delete(queued);
        for (const list of orders()) list.splice(list.indexOf(queued), 1);
      }
    } else if (action === "add" || action === "nextInQueue") {
      if (!item || (queued && (queued === current?.item || action === "add"))) return false;
      if (!queued && order.length >= MAX_TRACKS) return false;
      const entry = queued || number(item);
      if (action === "add") added.add(entry);
      else added.delete(entry);
      for (const list of orders()) {
        if (queued) list.splice(list.indexOf(queued), 1);
        const at = action === "add" ? list.length : list.indexOf(current?.item) + 1;
        list.splice(at, 0, entry);
      }
    } else return false;
    if (current) current.fill = false;
    resume();
    return true;
  }

  function command(action, value, items = [], row = 0, context = {}) {
    error = "";
    switch (action) {
      case "play": {
        const tracks = songs(items);
        return !!tracks.length && start(tracks, tracks[0], context);
      }
      case "previous": case "next": case "ended": case "failed":
        if ((value && current?.id !== value) || (row && row !== playSerial)) return false;
        if (action === "failed") {
          if (!current) return false;
          failed.add(current.item);
        } else failed.clear();
        return advance(action);
      case "repeat":
        if (["one", "all", "off"].includes(value)) repeat = value;
        else repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
        return true;
      case "shuffle":
        if (value === (shuffle ? "on" : "off")) return true;
        shuffle = !shuffle;
        if (shuffle) randomize();
        else queue = order;
        return true;
      case "lyrics":
        if (!current) return false;
        void words(current);
        return true;
    }
    const id = video(value);
    if (!id) return false;
    if (action === "like" || action === "unlike") {
      if (saving.has(id)) return false;
      void rate(id, action === "like");
      return true;
    }
    const matches = item => (!row || item.row === row) && video(item.url) === id;
    if (action === "open") {
      const tracks = songs(items);
      const selected = tracks.find(matches);
      if (selected) return start(tracks, selected, context);
    }
    if (action === "radio" || action === "open") {
      const match = items.find(item => video(item.url) === id);
      // An evicted list row can still play on its own. Only Search or a bare link starts radio.
      const radio = action === "radio" || !row;
      const item = number({ title: "", subtitle: "", cover: "", kind: "track", ...match, url: value, row: radio ? 0 : row });
      return start([item], item, { radio });
    }
    const queued = queue.find(matches);
    if (action === "jump") {
      if (!queued || (current?.removed && queued === current.item)) return false;
      failed.clear();
      return play(queued);
    }
    return edit(action, queued, queued || items.find(matches));
  }

  // The song that starts when this one ends.
  function upcoming() {
    const slot = index() + 1;
    if (repeat === "one" || pending(slot)) return "";
    return video((queue[slot] ?? (repeat === "all" ? queue[0] : undefined))?.url);
  }

  // The songs a listener may go to after that: the one before this, and the two after the next.
  function nearby() {
    const at = index();
    const next = at + 1 < queue.length ? at + 1 : 0;
    return { previous: video(queue[at - 1]?.url), after: queue.slice(next + 1, next + 3).map(item => video(item.url)) };
  }

  function snapshot(limit = queue.length) {
    const item = current?.detailsItem || current?.item;
    const at = index();
    const first = Math.max(0, Math.min(at - 20, queue.length - limit));
    const visible = queue.slice(first, first + limit).filter(entry => !current?.removed || entry !== current.item);
    return {
      title: item?.title || "", artist: item?.subtitle?.split(/[•·]/, 1)[0].trim() || "",
      album: item?.album || item?.subtitle?.split(" • ")[1]?.trim() || "",
      cover: item?.cover || "", videoId: current?.id || "", duration: current?.duration || 0,
      playingRow: current?.item.row || 0, playingFrom: source,
      queue: visible.map(entry => rated(entry === current?.item ? item : entry)),
      canNext: more || at + 1 < queue.length || (repeat === "all" && !!visible.length),
      shuffle, repeat, playSerial, lyrics: current?.lyrics || [], reading: !!current?.reading,
      ...(error ? { error } : {}),
    };
  }

  const needsMore = () => more && (!!waiting || boundary() - index() <= 10);
  return { command, snapshot, upcoming, nearby, rated, number, extend, needsMore, get videoId() { return current?.id || ""; } };
}
