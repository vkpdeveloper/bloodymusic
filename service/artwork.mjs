// Fetches covers at the size they are shown and hands each one to the app once.
const PARALLEL = 16;
const BATCH = 16;
const MAX_BYTES = 120 * 1024; // 160 KiB after base64 encoding.
// The app keeps this many covers and drops the oldest. Send a dropped one again when it is needed.
export const APP_COVERS = 600;

/** The address to fetch for a cover, or nothing when the host is not one of YouTube's. */
export function artworkSource(key, size) {
  if (typeof key !== "string" || key.length > 4096 || !/^https:\/\//i.test(key) || !URL.canParse(key)) return;
  const url = new URL(key);
  if (url.username || url.password || url.port || url.protocol !== "https:") return;
  if (/(^|\.)(ytimg|gstatic)\.com$/.test(url.hostname)) return key;
  if (url.hostname === "music.youtube.com" && url.pathname.startsWith("/image/")) return key;
  if (!/(^|\.)(googleusercontent|ggpht)\.com$/.test(url.hostname)) return;
  // Signed links only work unchanged.
  if (url.search || url.hash) return key;
  const [, base, options] = /^(.*?)(?:=([\w-]*))?$/.exec(key);
  const [width, height] = [/(?:^|-)w(\d+)/, /(?:^|-)h(\d+)/].map(part => part.exec(options)?.[1]);
  // Only square covers can change size without cropping. "rj" asks for JPEG.
  const rest = (options ?? "").split("-").filter(part => part && !/^r[a-z]$/.test(part));
  const resized = width !== height ? rest
    : [width ? `w${size}-h${size}` : `s${size}`, ...rest.filter(part => !/^[swh]\d+$/.test(part))];
  return `${base}=${[...resized, "rj"].join("-")}`;
}

// In the order they are likely to be seen. The page shows its rows one below the other.
function* covers({ account, avatar, cover, art, found = [], shelves = [], playlists = [], queue = [] }, near) {
  yield near;
  yield cover;
  if (account) yield avatar;
  yield art;
  for (const item of found) yield item.cover;
  let preview = 0;
  previewRows: for (const { cards } of shelves) {
    for (const card of cards) {
      yield card.cover;
      if (++preview === 24) break previewRows;
    }
  }
  for (const item of playlists) yield item.cover;
  for (const item of queue) yield item.cover;
  for (const { cards } of shelves) for (const card of cards) yield card.cover;
}

/** `changed` is called when a cover is ready to send. */
export function openArtwork({ changed = () => {} } = {}) {
  const images = new Map(); // key -> { size, data }, least recently used first
  const loading = new Map(); // "size key" -> AbortController
  const failed = new Map(); // "size key" -> time to try again
  const sent = new Map(); // key -> size, in the order the app received them
  let owner = "";
  let wanted = [];
  let large = [];
  let near = "";

  const sizeOf = key => large.includes(key) ? 640 : 320;

  async function fetchImage(key, size, signal) {
    // A detailed 640 px cover can exceed the app's limit for one image.
    for (const pixels of size === 640 ? [640, 480] : [320, 226]) {
      const url = artworkSource(key, pixels);
      const response = await fetch(url, {
        redirect: "error", headers: { Accept: "image/jpeg,image/webp,image/png" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      });
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || !/^image\/(jpeg|webp|png)(;|$)/i.test(type) || Number(response.headers.get("content-length")) > 4 * 1024 * 1024) {
        await response.body?.cancel();
        return;
      }
      // A chunked response can exceed the limit even without a Content-Length.
      const chunks = [];
      let bytes = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) break;
          chunks.push(chunk);
        }
      }
      if (bytes && bytes <= MAX_BYTES) return Buffer.concat(chunks, bytes).toString("base64");
      if (url === key) return;
    }
  }

  async function load(key, size) {
    const id = `${size} ${key}`;
    const controller = new AbortController();
    loading.set(id, controller);
    let data;
    let wait = 60_000;
    try {
      data = await fetchImage(key, size, controller.signal);
    } catch {
      wait = 5000; // The connection failed, not the cover.
    }
    loading.delete(id);
    if (data) {
      if (!(images.get(key)?.size > size)) {
        images.delete(key);
        images.set(key, { size, data });
        if (images.size > APP_COVERS) images.delete(images.keys().next().value);
      }
      changed();
    } else if (!controller.signal.aborted) failed.set(id, Date.now() + wait);
    fill();
  }

  function fill() {
    for (const key of wanted) {
      if (loading.size >= PARALLEL) return;
      const size = sizeOf(key);
      const id = `${size} ${key}`;
      if (sent.get(key) >= size || images.get(key)?.size >= size || loading.has(id) || failed.get(id) > Date.now()) continue;
      void load(key, size);
    }
  }

  function record(key, size) {
    if (!sent.has(key) && sent.size >= APP_COVERS) {
      for (const old of sent.keys()) {
        if (large.includes(old)) continue;
        sent.delete(old);
        break;
      }
    }
    sent.set(key, size);
  }

  return {
    /** Up to 16 ready covers whose JSON fits in `room` bytes. */
    take(snapshot, room) {
      const { account = "", handle = "", avatar = "", cover } = snapshot;
      // The app drops its covers when the account changes.
      if (owner.account !== account || owner.handle !== handle || owner.avatar !== avatar) {
        owner = { account, handle, avatar };
        sent.clear();
      }
      large = [near, cover, avatar].filter(Boolean);
      const unique = new Set();
      for (const key of covers(snapshot, near)) {
        if (!unique.has(key) && artworkSource(key, 320)) unique.add(key);
        if (unique.size === APP_COVERS - 2) break;
      }
      wanted = [...unique];
      const needed = new Set(wanted.map(key => `${sizeOf(key)} ${key}`));
      for (const [id, controller] of loading) if (!needed.has(id)) controller.abort();
      const batch = [];
      for (const key of wanted) {
        const image = images.get(key);
        if (!image || sent.get(key) >= image.size) continue;
        const cost = image.data.length + JSON.stringify(key).length + 24;
        if (cost > room) continue;
        room -= cost;
        batch.push({ key, data: image.data });
        record(key, image.size);
        if (batch.length === BATCH) break;
      }
      fill();
      return batch;
    },
    /** The cover the app is showing large. */
    look(key) { near = key; },
    close() {
      wanted = [];
      for (const controller of loading.values()) controller.abort();
    },
  };
}
