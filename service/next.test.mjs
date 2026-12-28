import assert from "node:assert/strict";
import { test } from "node:test";
import { lyrics, next } from "./next.mjs";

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
    { tabRenderer: { content: { musicQueueRenderer: { content: { playlistPanelRenderer: { contents } } } } } },
    { tabRenderer: { endpoint: browse("lyrics_a%3D", "MUSIC_PAGE_TYPE_TRACK_LYRICS") } },
  ];
  const data = next({ contents: { singleColumnMusicWatchNextResultsRenderer: {
    tabbedRenderer: { watchNextTabbedResultsRenderer: { tabs } },
  } } });
  assert.deepEqual([...data.durations], [["one", 3723], ["two", 0]]);
  assert.equal(data.lyricsId, "lyrics_a%3D");
  assert.deepEqual(Array.from(data.queue, row => row.title), ["Entry one", "Second", "Entry one"]);
  assert.deepEqual(structuredClone(data.queue[0]), {
    title: "Entry one", subtitle: "Artist", kind: "track", url: origin + "/watch?v=one", cover, time: "1:02:03",
  });
});

const timed = (...rows) => ({ contents: { elementRenderer: { newElement: { type: { componentType: { model: { timedLyricsModel: { lyricsData: {
  timedLyricsData: rows.map(([lyricLine, startTimeMilliseconds]) => ({ lyricLine, cueRange: { startTimeMilliseconds } })),
} } } } } } } } });

test("lyrics keep their times, and lose them all when one line has none", () => {
  assert.deepEqual(lyrics(timed(["One", "1200"], ["", "3000"], ["Two", "4100"])), [{ at: 1200, text: "One" }, { at: 4100, text: "Two" }]);
  for (const bad of [undefined, "soon", "900"]) {
    assert.deepEqual(lyrics(timed(["One", "1200"], ["Two", bad])), [{ at: -1, text: "One" }, { at: -1, text: "Two" }]);
  }
  const plain = sections({ musicDescriptionShelfRenderer: { description: runs("Row A", "\r\n\nRow B"), footer: runs("Source") } });
  assert.deepEqual(lyrics(plain), [{ at: -1, text: "Row A" }, { at: -1, text: "Row B" }]);
  assert.deepEqual(lyrics({ description: "Ignored" }), []);
});

test("a continued queue keeps only songs", () => {
  const row = { musicResponsiveListItemRenderer: { playlistItemData: { videoId: "a_1" },
    flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: runs("Track") } }] } };
  const queue = contents => next({ continuationContents: { playlistPanelContinuation: { contents } } }).queue;
  assert.equal(queue([null, row, { musicTwoRowItemRenderer: { title: runs("Item"), navigationEndpoint: browse("VLlist") } }]).length, 1);
});
