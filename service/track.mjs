import * as models from "./next.mjs";

const prefix = "https://music.youtube.com/watch?";
function video(url) {
  if (typeof url !== "string" || !url.startsWith(prefix) || url.length > 4096 || /[\s#\\]/.test(url)) return "";
  const ids = new URL(url).searchParams.getAll("v");
  return ids.length === 1 && /^[\w-]{11}$/.test(ids[0]) ? ids[0] : "";
}

// The native queue uses one slot per video, even across different playlists.
function songs(items) {
  const unique = new Map();
  for (const item of items) {
    const id = video(item?.url);
    if (id && !unique.has(id)) unique.set(id, item);
    if (unique.size === 80) break;
  }
  return [...unique.values()];
}

export function openTracks(request, changed = () => {}) {
  let current;
  let queue = [];
  let playSerial = 0;
  let repeat = "off";
  let shuffle = false;
  let original;
  let error = "";
  const ratings = new Map();
  const saving = new Set();
  const index = id => queue.findIndex(item => video(item.url) === id);

  function randomize() {
    original = queue.slice();
    const start = index(current?.id) + 1;
    for (let i = queue.length - 1; i > start; i--) {
      const j = start + Math.floor(Math.random() * (i - start + 1));
      [queue[i], queue[j]] = [queue[j], queue[i]];
    }
  }

  async function load(track) {
    const playlistId = new URL(track.item.url).searchParams.get("list");
    // A song opened on its own plays with its radio.
    const body = { videoId: track.id, playlistId: playlistId && /^[\w-]{1,180}$/.test(playlistId) ? playlistId : "RDAMVM" + track.id };
    try {
      const data = models.next(await request("/next", body));
      if (current !== track) return;
      track.duration = data.durations.get(track.id) || 0;
      const rows = songs(data.queue);
      const match = rows.find(item => video(item.url) === track.id);
      if (match) {
        track.item = {
          ...match, cover: match.cover || track.item.cover, subtitle: match.subtitle || track.item.subtitle,
        };
        const slot = index(track.id);
        if (slot >= 0) queue[slot] = track.item;
      }
      if (track.fill) {
        queue = match ? rows.map(row => row === match ? track.item : row) : [track.item, ...rows].slice(0, 80);
        if (shuffle) randomize();
      }
      return data;
    } catch {
      if (current === track) error = "Could not load the track details.";
    } finally {
      changed();
    }
  }

  function play(item, fill = false) {
    if (!item) return false;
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
  const rated = item => ratings.has(video(item?.url)) ? { ...item, liked: ratings.get(video(item.url)) } : item;

  function neighbour(step) {
    const playing = index(current?.id);
    return playing >= 0 ? playing + step : (current?.removedAt ?? 0) - (step < 0 ? 1 : 0);
  }

  function advance(action) {
    if (action === "ended" && repeat === "one" && current) {
      playSerial++;
      return true;
    }
    if (!queue.length) return false;
    const previous = action === "previous";
    const slot = neighbour(previous ? -1 : 1);
    if (slot >= 0 && slot < queue.length) return play(queue[slot]);
    if (repeat === "all") return play(queue[previous ? queue.length - 1 : 0]);
    if (previous && current) return play(current.item);
    return false;
  }

  function edit(action, id, item) {
    const slot = index(id);
    if (action === "remove") {
      if (slot < 0) return false;
      if (current?.id === id) current.removedAt = slot;
      else if (slot < current?.removedAt) current.removedAt--;
      queue.splice(slot, 1);
    } else if (action === "add" || action === "nextInQueue") {
      if (!item || id === current?.id || (action === "add" && slot >= 0)) return false;
      const anchor = current && index(current.id) === -1;
      if (queue.length + (anchor ? 1 : 0) + (slot < 0 ? 1 : 0) > 80) return false;
      if (slot >= 0) queue.splice(slot, 1);
      if (anchor) queue.unshift(current.item);
      queue.splice(action === "add" ? queue.length : index(current?.id) + 1, 0, item);
    } else return false;
    // Respect edits made while /next was loading or while shuffle was on.
    if (current) current.fill = false;
    original = undefined;
    return true;
  }

  function command(action, value, items = []) {
    error = "";
    switch (action) {
      case "play": {
        const tracks = songs(items);
        if (!tracks.length) return false;
        queue = tracks;
        const started = play(queue[0]);
        if (shuffle) randomize();
        return started;
      }
      case "previous": case "next": case "ended":
        return advance(action);
      case "repeat":
        repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
        return true;
      case "shuffle":
        shuffle = !shuffle;
        if (shuffle) randomize();
        else if (original) queue = original;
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
    const queued = queue[index(id)];
    const item = queued || items.find(row => video(row?.url) === id);
    if (action !== "open") return edit(action, id, item);
    if (queued) return play(queued);
    queue = [item || { title: "", subtitle: "", cover: "", kind: "track", url: value }];
    original = undefined;
    return play(queue[0], true);
  }

  // The song that starts when this one ends.
  function upcoming() {
    if (repeat === "one") return "";
    return video((queue[neighbour(1)] ?? (repeat === "all" ? queue[0] : undefined))?.url);
  }

  function snapshot() {
    const item = current?.item;
    return {
      title: item?.title || "", artist: item?.subtitle?.split(/[•·]/, 1)[0].trim() || "",
      cover: item?.cover || "", videoId: current?.id || "", duration: current?.duration || 0, queue: queue.map(rated),
      shuffle, repeat, playSerial, lyrics: current?.lyrics || [], reading: !!current?.reading,
      ...(error ? { error } : {}),
    };
  }

  return { command, snapshot, upcoming, rated };
}
