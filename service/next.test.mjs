import assert from "node:assert/strict";
import { test } from "node:test";
import { lyrics, next, related } from "./next.mjs";

const origin = "https://music.youtube.com";
const runs = (...parts) => ({ runs: parts.map(text => ({ text })) });
const sections = (...contents) => ({ contents: { sectionListRenderer: { contents } } });
const browse = (browseId, pageType) => ({ browseEndpoint: {
  browseId, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType } },
} });

test("watch next preserves repeated songs and resolves localized tabs by page type", () => {
  const cover = "https://i.ytimg.com/vi/example/hqdefault.jpg";
  const first = { playlistPanelVideoRenderer: {
    videoId: "one", title: runs("Entry ", "one"), shortBylineText: { simpleText: "Artist" }, lengthText: runs("1:02:03"),
    thumbnail: { thumbnails: [{ url: cover, width: 320 }] },
  } };
  const second = { playlistPanelVideoWrapperRenderer: { primaryRenderer: {
    playlistPanelVideoRenderer: { title: runs("Second"), videoId: "two" },
  } } };
  const contents = [first, second, null, { continuationItemRenderer: {} }, first];
  const tabs = [
    { tabRenderer: { endpoint: browse("related_a", "MUSIC_PAGE_TYPE_TRACK_RELATED") } },
    { tabRenderer: { content: { musicQueueRenderer: { content: { playlistPanelRenderer: { contents } } } } } },
    { tabRenderer: { endpoint: browse("lyrics_a%3D", "MUSIC_PAGE_TYPE_TRACK_LYRICS") } },
  ];
  const data = next({ contents: { singleColumnMusicWatchNextResultsRenderer: {
    tabbedRenderer: { watchNextTabbedResultsRenderer: { tabs } },
  } } });
  assert.deepEqual([...data.durations], [["one", 3723], ["two", 0]]);
  assert.equal(data.relatedId, "related_a");
  assert.equal(data.lyricsId, "lyrics_a%3D");
  assert.deepEqual(Array.from(data.queue, row => row.title), ["Entry one", "Second", "Entry one"]);
  assert.deepEqual(structuredClone(data.queue[0]), {
    title: "Entry one", subtitle: "Artist", kind: "track", url: origin + "/watch?v=one", cover,
  });
});

test("lyrics retain line breaks and source text and ignore unrelated fields", () => {
  const plain = sections({ musicDescriptionShelfRenderer: { description: runs("Row A", "\nRow B"), footer: runs("Test fixture") } });
  const data = { timedLyricsData: [{ lyricLine: "Row A" }, { lyricLine: "Row B" }], sourceMessage: "Test fixture" };
  const model = { timedLyricsModel: { lyricsData: data } };
  const timed = { contents: { elementRenderer: { newElement: { type: { componentType: { model } } } } } };
  for (const response of [plain, timed]) {
    assert.deepEqual(structuredClone(lyrics(response)), { lyrics: "Row A\nRow B", lyricsSource: "Test fixture" });
  }
  assert.deepEqual(structuredClone(lyrics({ description: "Ignored" })), { lyrics: "", lyricsSource: "" });
});

test("related reads list rows and carousel cards, validates IDs and excludes off-site links", () => {
  const column = text => ({ musicResponsiveListItemFlexColumnRenderer: { text: runs(text) } });
  const row = { musicResponsiveListItemRenderer: {
    playlistItemData: { videoId: "a_1" }, flexColumns: [column("Track"), column("Artist")],
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: "https://ytimg.com.example.org/photo" }] } } },
  } };
  const tile = browseId => ({ musicTwoRowItemRenderer: { title: runs("Item"), navigationEndpoint: browse(browseId) } });
  const data = related(sections(
    { musicShelfRenderer: { contents: [row, row, tile("VLbad&extra=field")] } },
    { musicCarouselShelfRenderer: { contents: [tile("UCabc"), tile("MPREalbum"), tile("VLlist"), tile("https://example.org")] } },
  ));
  assert.deepEqual(Array.from(data, entry => entry.kind), ["track", "artist", "album", "playlist"]);
  assert.equal(data[0].cover, "");
  assert.equal(data[0].subtitle, "Artist");
  assert.equal(data.at(-1).url, origin + "/playlist?list=list");
  assert.ok(data.every(entry => new URL(entry.url).origin === origin));
  assert.equal(next({ continuationContents: { playlistPanelContinuation: { contents: [null, row] } } }).queue.length, 1);
});
