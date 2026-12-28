// Turns YouTube Music web API responses into the fields the app displays.
// Pure functions: no requests. Only titles, subtitles, artwork and
// destinations leave this file, never tokens, tracking data or an email address.
const origin = "https://music.youtube.com";
const rowKeys = [
  "musicResponsiveListItemRenderer", "musicTwoRowItemRenderer", "musicMultiRowListItemRenderer",
  "musicCardShelfRenderer", "guideEntryRenderer", "musicGuideEntryRenderer", "lockupViewModel",
];
const shelfKeys = [
  "musicCarouselShelfRenderer", "musicImmersiveCarouselShelfRenderer", "musicShelfRenderer",
  "musicPlaylistShelfRenderer", "musicCardShelfRenderer", "gridRenderer", "musicGridRenderer",
  "musicShelfContinuation", "musicPlaylistShelfContinuation", "gridContinuation",
  "musicGridCarouselShelfViewModel",
];
const headerKeys = [
  "musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer", "musicImmersiveHeaderRenderer",
  "musicVisualHeaderRenderer", "musicHeaderRenderer",
];
const moodCategory = "FEmusic_moods_and_genres_category";

const list = value => Array.isArray(value) ? value : [];
const id = value => typeof value === "string" && /^[\w-]{1,256}$/.test(value) ? value : "";
const firstOf = (node, keys) => node?.[keys.find(key => node[key])];

function text(field) {
  const value = typeof field === "string" ? field : typeof field?.simpleText === "string" ? field.simpleText
    : typeof field?.content === "string" ? field.content
    : list(field?.runs).map(run => typeof run?.text === "string" ? run.text : "").join("");
  return value.replace(/\s+/g, " ").trim();
}

function cover(image) {
  const source = image?.musicThumbnailRenderer || image?.croppedSquareThumbnailRenderer || image;
  const sizes = list((source?.thumbnail || source)?.thumbnails);
  const url = (sizes.find(size => size?.width >= 180) || sizes.at(-1))?.url;
  // Mixes use artwork served by YouTube Music itself, and Liked Music uses gstatic.
  return typeof url === "string" && url.length <= 4096
    && /^https:\/\/(?:music\.youtube\.com\/image\/|(?:[\w-]+\.)*(?:ytimg|googleusercontent|ggpht|gstatic)\.com\/)/i.test(url)
    ? url : "";
}

// Every value stored under `key`, in response order.
function collect(node, key, found = []) {
  if (!node || typeof node !== "object") return found;
  if (node[key]) found.push(node[key]);
  for (const child of Object.values(node)) collect(child, key, found);
  return found;
}

function collection(endpoint) {
  const browse = endpoint?.browseEndpoint;
  const value = id(browse?.browseId);
  const type = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || "";
  const playlist = value.startsWith("VL") ? value.slice(2) : id(endpoint?.watchPlaylistEndpoint?.playlistId);
  if (playlist) {
    return { kind: playlist.startsWith("OLAK5uy") ? "album" : "playlist", url: `${origin}/playlist?list=${playlist}` };
  }
  if (/^UC./.test(value)) return { kind: "artist", url: `${origin}/channel/${value}` };
  let kind = "";
  if (value.startsWith("MPRE") || /_(?:ALBUM|AUDIOBOOK|RELEASE_DETAIL)$/.test(type)) kind = "album";
  else if (value.startsWith("MPLA") || /_(?:ARTIST|USER_CHANNEL|ARTIST_DETAIL)$/.test(type)) kind = "artist";
  else if (value.startsWith("MPSP") || /_PODCAST_SHOW_DETAIL_PAGE$/.test(type)) kind = "podcast";
  if (kind && value) return { kind, url: `${origin}/browse/${value}` };
}

function track(row, endpoint, target) {
  const played = (row.overlay || row.thumbnailOverlay)?.musicItemThumbnailOverlayRenderer
    ?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint;
  const watches = [endpoint?.watchEndpoint, row.onTap?.watchEndpoint];
  // A collection's play button may name its first song, so it identifies only song rows.
  if (!target) watches.push(played);
  const episode = id(endpoint?.browseEndpoint?.browseId);
  const video = id(row.playlistItemData?.videoId) || watches.map(watch => id(watch?.videoId)).find(Boolean)
    || (episode.startsWith("MPED") ? episode.slice(4) : "");
  if (!video) return;
  const playlist = [...watches, played].filter(watch => watch?.videoId === video)
    .map(watch => id(watch.playlistId)).find(Boolean);
  return { kind: "track", url: `${origin}/watch?v=${video}${playlist ? `&list=${playlist}` : ""}` };
}

function isPinned(row) {
  const icons = [
    row.icon, ...list(row.additionalIcons),
    ...[row.badges, row.subtitleBadges].flatMap(list).map(badge => badge?.musicInlineBadgeRenderer?.icon),
  ];
  return row.isPinned === true || icons.some(icon => /^(?:KEEP|KEEP_FILLED|PIN)$/.test(icon?.iconType));
}

// Speed dial cards use YouTube's newer view models. Read them as ordinary rows.
function lockup(view) {
  return {
    title: view.metadata?.lockupMetadataViewModel?.title,
    navigationEndpoint: view.rendererContext?.commandContext?.onTap?.innertubeCommand,
    thumbnail: { thumbnails: view.contentImage?.thumbnailViewModel?.image?.sources },
  };
}

const types = /^(?:Song|Video|Episode|Album|Single|EP|Audiobook|Artist|Playlist|Podcast|Profile)$/;
const counts = /^[\d.,]+[KMB]? (?:plays|views|songs|tracks|subscribers|monthly (?:audience|listeners))$/i;
const clock = /^\d+(?::\d\d){1,2}$/;

// What a list says next to a name: the artist and album of a song, the kind of anything else.
function describe(kind, parts) {
  const all = parts.flatMap(part => part.split(/\s*•\s*/)).filter(Boolean);
  const facts = all.filter(fact => !types.test(fact) && !counts.test(fact) && !clock.test(fact));
  if (kind === "track") return facts.slice(0, 2).join(" • ");
  if (kind !== "album") return kind.charAt(0).toUpperCase() + kind.slice(1);
  const by = facts.find(fact => !/^\d{4}$/.test(fact));
  return (all.find(fact => /^(?:Single|EP|Audiobook)$/.test(fact)) || "Album") + (by ? " by " + by : "");
}

// `page` supplies the artist and artwork that an album page shows only in its header.
function item(node, page) {
  const row = node?.lockupViewModel ? lockup(node.lockupViewModel) : firstOf(node, rowKeys);
  if (!row || row.musicItemRendererDisplayPolicy === "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT") return;
  const columns = list(row.flexColumns).map(column => column?.musicResponsiveListItemFlexColumnRenderer?.text);
  const label = text(columns[0]) ? columns[0] : row.title || row.formattedTitle;
  const title = text(label);
  if (!title) return;
  const endpoint = list(label.runs)[0]?.navigationEndpoint || row.navigationEndpoint;
  const target = collection(endpoint);
  const destination = track(row, endpoint, target) || target;
  if (!destination) return;

  const details = [...columns.slice(1), row.secondTitle, row.subtitle || row.formattedSubtitle];
  const parts = details.map(text).filter(Boolean);
  if (page?.artist && destination.kind === "track"
    && !details.some(field => list(field?.runs).some(run => collection(run?.navigationEndpoint)?.kind === "artist"))
    && !parts.some(part => part.includes(page.artist))) parts.unshift(page.artist);
  const time = [text(row.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text), ...parts.flatMap(part => part.split(" • "))]
    .find(part => clock.test(part));
  const liked = list(row.menu?.menuRenderer?.topLevelButtons).some(button => button?.likeButtonRenderer?.likeStatus === "LIKE");
  return {
    title, subtitle: describe(destination.kind, parts), kind: destination.kind,
    cover: cover(row.thumbnail || row.thumbnailRenderer) || page?.cover || "", url: destination.url,
    ...(destination.kind === "track" && page?.album && { album: page.album }),
    ...(time && { time }), ...(liked && { liked }), ...(isPinned(row) && { pinned: true }),
  };
}

function card(node, page) {
  const mood = node?.musicNavigationButtonRenderer;
  if (!mood) return item(node, page);
  const title = text(mood.buttonText);
  const { browseId, params = "" } = mood.clickCommand?.browseEndpoint ?? {};
  if (!title || browseId !== moodCategory || !/^[\w%=+/.~-]{0,8192}$/.test(params)) return;
  const url = `${origin}/browse/${browseId}${params && `?params=${encodeURIComponent(params)}`}`;
  return { title, subtitle: "", kind: "mood", cover: "", url };
}

function shelfName(shelf, top) {
  const title = Object.values(shelf.header || {}).map(value => text(value?.title || value?.headline)).find(Boolean);
  if (top) return title || "Top result";
  return title || text(shelf.title);
}

function readShelves(roots, page) {
  const shelves = [];
  let loose;
  const add = (name, cards) => {
    if (cards.length) shelves.push({ name: name || page.heading, cards });
  };
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const shelf = firstOf(node, shelfKeys);
    if (shelf) {
      loose = undefined;
      const top = Boolean(node.musicCardShelfRenderer);
      const rows = list(shelf.contents || shelf.items);
      const first = top ? card(node, page) : undefined;
      // Songs listed under an artist don't repeat the name.
      const under = first?.kind === "artist" ? { ...page, artist: first.title } : page;
      return add(shelfName(shelf, top), [first, ...rows.map(row => card(row, under))].filter(Boolean));
    }
    const single = card(node, page);
    if (single) {
      // Continuations and some search layouts send rows without a shelf.
      if (loose) loose.cards.push(single);
      else {
        add("", [single]);
        loose = shelves.at(-1);
      }
      return;
    }
    if (firstOf(node, rowKeys)) return;
    if (Array.isArray(node.tabs)) {
      visit(node.tabs.find(tab => tab?.tabRenderer?.selected) || node.tabs[0]);
    }
    for (const [key, child] of Object.entries(node)) {
      if (!["tabs", "header", "menu", "subheaders"].includes(key)) visit(child);
    }
  }
  roots.forEach(visit);
  return shelves;
}

const nextToken = (node, items) => node.continuations?.[0]?.nextContinuationData?.continuation
  || items.at(-1)?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;

// The token for the next batch of songs in a playlist, or of shelves on any other page.
function continuation(roots, view) {
  for (const shelf of ["musicPlaylistShelfRenderer", "musicPlaylistShelfContinuation", "appendContinuationItemsAction",
    ...(view === "history" ? ["musicShelfRenderer", "musicShelfContinuation"] : [])]
    .flatMap(key => collect(roots, key))) {
    const token = nextToken(shelf, list(shelf.contents || shelf.continuationItems));
    if (typeof token === "string" && token.length <= 16384) return token;
  }
  for (const list of ["sectionListRenderer", "sectionListContinuation"].flatMap(key => collect(roots, key))) {
    const token = nextToken(list, Array.isArray(list.contents) ? list.contents : []);
    if (typeof token === "string" && token.length <= 16384) return token;
  }
  return "";
}

const unique = (values, key) => [...new Map(values.map(value => [key(value), value])).values()];

export function browse(json, view = "home") {
  const roots = [json?.contents, json?.continuationContents, json?.onResponseReceivedActions];
  const header = headerKeys.flatMap(key => collect([json?.header, json?.contents], key))
    .find(value => text(value.title));
  const name = view.replaceAll("_", " ");
  const heading = text(header?.title) || name.charAt(0).toUpperCase() + name.slice(1);
  const page = { heading };
  const art = cover(header?.thumbnail);
  if (view === "album") {
    const artists = list(header?.subtitle?.runs)
      .filter(run => collection(run?.navigationEndpoint)?.kind === "artist").map(text => text.text);
    page.artist = text(header?.straplineTextOne) || artists.join(", ");
    page.cover = art;
    page.album = text(header?.title);
  }
  let shelves = readShelves(roots, page);
  if (view === "library") {
    const cards = unique(shelves.flatMap(shelf => shelf.cards), value => value.url);
    shelves = cards.length ? [{ name: heading, cards }] : [];
  }
  return { heading, art, shelves, continuation: continuation(roots, view) };
}

/** Search results in one list, best match first. */
export const results = json => unique(browse(json, "search").shelves.flatMap(shelf => shelf.cards), value => value.url);

/** What YouTube Music offers while you type: a way to finish the words, and direct matches. */
export function suggestions(json) {
  // Some sessions receive ordinary shelves instead of suggestion sections.
  const sections = ["searchSuggestionsSectionRenderer", "musicShelfRenderer"]
    .flatMap(key => collect(json?.contents, key));
  const rows = sections.flatMap(section => list(section.contents));
  const queries = rows.map(node => node?.searchSuggestionRenderer || node?.historySuggestionRenderer).filter(Boolean)
    .map(row => text(row.navigationEndpoint?.searchEndpoint?.query) || text(row.suggestion)).filter(Boolean);
  return { queries, items: unique(rows.map(node => item(node)).filter(Boolean), value => value.url) };
}

export function profile(json) {
  const header = collect(json?.actions, "activeAccountHeaderRenderer")[0];
  if (!header) return { account: "", handle: "", avatar: "" };
  const name = text(header.accountName);
  const handle = text(header.channelHandle || header.accountByline);
  const publicHandle = /^@[^@\s]+$/.test(handle) ? handle : "";
  // An account without a profile name can show its email address there.
  const account = name && !/\S@\S/.test(name) ? name : publicHandle || "Signed in";
  return { account, handle: publicHandle, avatar: cover(header.accountPhoto) };
}

export function guide(json) {
  const entries = ["guideEntryRenderer", "musicGuideEntryRenderer"].flatMap(key =>
    collect(json?.items, key).map(row => item({ [key]: row })));
  return unique(entries.filter(entry => entry?.kind === "playlist"), entry => entry.url);
}
