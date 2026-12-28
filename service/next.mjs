const origin = "https://music.youtube.com";
const list = value => Array.isArray(value) ? value : [];
const id = value => typeof value === "string" && /^[\w-]{1,180}$/.test(value) ? value : "";
const pageType = browse => browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;

function text(field) {
  if (typeof field === "string") return field.trim();
  if (typeof field?.simpleText === "string") return field.simpleText.trim();
  return list(field?.runs).map(run => typeof run?.text === "string" ? run.text : "").join("").trim();
}

function cover(image) {
  const sizes = list((image?.musicThumbnailRenderer?.thumbnail || image)?.thumbnails);
  const url = (sizes.find(item => item?.width >= 180) || sizes.at(-1))?.url;
  return typeof url === "string" && url.length <= 4096
    && /^https:\/\/(?:[\w-]+\.)*(?:ytimg\.com|googleusercontent\.com|ggpht\.com)\//i.test(url) ? url : "";
}

const queued = row => row?.playlistPanelVideoRenderer
  || row?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;

// "1:02:03" in seconds.
const seconds = length => /^\d+(:\d\d){1,2}$/.test(length)
  ? length.split(":").reduce((total, part) => total * 60 + Number(part), 0) : 0;

function item(row) {
  const video = queued(row);
  const card = video || row?.musicResponsiveListItemRenderer || row?.musicTwoRowItemRenderer;
  if (!card || card.isPlayable === false) return;
  const column = index => card.flexColumns?.[index]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const label = card.title || column(0);
  const title = text(label);
  if (!title) return;
  const endpoint = card.navigationEndpoint || label?.runs?.[0]?.navigationEndpoint;
  const browse = endpoint?.browseEndpoint;
  const target = id(browse?.browseId);
  const song = id(card.videoId || card.playlistItemData?.videoId || endpoint?.watchEndpoint?.videoId);
  const playlist = id(endpoint?.watchPlaylistEndpoint?.playlistId || card.playlistId);
  let kind, url;
  if (song) {
    kind = "track";
    url = origin + "/watch?v=" + song;
  } else if (target.startsWith("VL") && target.length > 2) {
    kind = "playlist";
    url = origin + "/playlist?list=" + target.slice(2);
  } else if (playlist) {
    kind = "playlist";
    url = origin + "/playlist?list=" + playlist;
  } else if (target) {
    const type = pageType(browse);
    if (type === "MUSIC_PAGE_TYPE_ARTIST" || target.startsWith("UC")) kind = "artist";
    else if (type === "MUSIC_PAGE_TYPE_ALBUM" || /^MP(RE|AL)/.test(target)) kind = "album";
    else if (type === "MUSIC_PAGE_TYPE_PODCAST_SHOW" || /^MP(SP|ED)/.test(target)) kind = "podcast";
    else return;
    url = origin + "/browse/" + target;
  } else return;
  const subtitle = text(card.shortBylineText || card.longBylineText || card.subtitle || column(1));
  const album = text(list(card.longBylineText?.runs).find(run => {
    const target = run?.navigationEndpoint?.browseEndpoint;
    return pageType(target) === "MUSIC_PAGE_TYPE_ALBUM" || /^MP(RE|AL)/.test(id(target?.browseId));
  })?.text);
  const time = text(video?.lengthText);
  return { title, subtitle, ...(album && { album }), kind, url, cover: cover(card.thumbnail || card.thumbnailRenderer), ...(seconds(time) && { time }) };
}

export function next(json, selected) {
  const renderer = json?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer;
  let panel = json?.continuationContents?.playlistPanelContinuation;
  let lyricsId = "";
  for (const tab of list(renderer?.tabs)) {
    const data = tab?.tabRenderer;
    panel ??= data?.content?.musicQueueRenderer?.content?.playlistPanelRenderer;
    const browse = data?.endpoint?.browseEndpoint;
    const key = browse?.browseId;
    if (typeof key !== "string" || !/^[\w-]{1,512}(?:%3D|=){0,2}$/i.test(key)) continue;
    const type = pageType(browse);
    if (type === "MUSIC_PAGE_TYPE_TRACK_LYRICS" || key.startsWith("MPLYt_")) lyricsId = key;
  }
  // For a list play only the selected song matters, wherever it occurs in the panel.
  const contents = list(panel?.contents);
  const match = selected && contents.find(row => queued(row)?.videoId === selected);
  const rows = match ? [match] : contents.slice(0, 80);
  const queue = rows.map(item).filter(entry => entry?.kind === "track");
  const durations = new Map(rows.map(queued).filter(row => row?.videoId).map(row => [row.videoId, seconds(text(row.lengthText))]));
  return { queue, durations, lyricsId };
}

/** The words of a song. `at` is when a line is sung, in milliseconds, or -1 when nobody timed it. */
export function lyrics(json) {
  const contents = json?.contents;
  const timed = contents?.elementRenderer?.newElement?.type?.componentType?.model?.timedLyricsModel?.lyricsData;
  if (Array.isArray(timed?.timedLyricsData)) {
    const lines = timed.timedLyricsData.map(line => {
      const start = line?.cueRange?.startTimeMilliseconds;
      return { at: /^\d{1,9}$/.test(start) ? Number(start) : -1, text: text(line?.lyricLine) };
    });
    // One line without a time would break the order, so then the words simply scroll.
    const usable = lines.every((line, i) => line.at >= 0 && (!i || line.at >= lines[i - 1].at));
    return lines.filter(line => line.text).map(line => usable ? line : { ...line, at: -1 });
  }
  const shelf = list(contents?.sectionListRenderer?.contents).find(section => section?.musicDescriptionShelfRenderer)?.musicDescriptionShelfRenderer;
  return text(shelf?.description).split("\n").map(line => ({ at: -1, text: line.trim() })).filter(line => line.text);
}
