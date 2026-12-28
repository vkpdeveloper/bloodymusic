import assert from "node:assert/strict";
import { test } from "node:test";
import * as models from "./models.mjs";

const call = (name, ...args) => JSON.parse(JSON.stringify(models[name](...args)));

const music = "https://music.youtube.com";
const art = "https://lh3.googleusercontent.com/cover";
const words = value => ({ runs: [{ text: value }] });
const browseTo = (browseId, params) => ({ browseEndpoint: { browseId, params } });
const watch = (videoId, playlistId) => ({ watchEndpoint: { videoId, playlistId } });
const link = (value, navigationEndpoint) => ({ text: value, navigationEndpoint });
const image = (url = art) => ({ musicThumbnailRenderer: { thumbnail: { thumbnails: [
  { url: url + "-small", width: 60 }, { url, width: 226 }, { url: url + "-large", width: 544 },
] } } });
const tile = (title, navigationEndpoint, subtitle = "", extra = {}) => ({ musicTwoRowItemRenderer: {
  title: words(title), subtitle: words(subtitle), navigationEndpoint, thumbnailRenderer: image(), ...extra,
} });
const row = (columns, extra = {}) => ({ musicResponsiveListItemRenderer: {
  flexColumns: columns.map(runs => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs } } })), ...extra,
} });
const carousel = (title, contents) => ({ musicCarouselShelfRenderer: {
  header: { musicCarouselShelfBasicHeaderRenderer: { title: words(title) } }, contents,
} });
const button = (title, clickCommand) => ({ musicNavigationButtonRenderer: { buttonText: words(title), clickCommand } });
const page = contents => ({ contents: { singleColumnBrowseResultsRenderer: { tabs: [
  { tabRenderer: { selected: true, content: { sectionListRenderer: { contents } } } },
] } } });

test("home keeps shelves in order and links every kind of card", () => {
  const result = call("browse", page([
    carousel("Speed dial", [
      tile("Mix", browseTo("VLRDmix"), "Artist and more", { badges: [{ musicInlineBadgeRenderer: { icon: { iconType: "KEEP" } } }] }),
      tile("Album", browseTo("MPREb_album"), "Album • Artist"),
      tile("Artist", browseTo("UCartist"), "1M monthly audience"),
      tile("Podcast", browseTo("MPSPshow")),
      tile("Song", watch("video000001", "RDsong"), "Artist"),
      tile("New playlist", { createPlaylistEndpoint: {} }),
    ]),
    carousel("Quick picks", [row([[link("Pick", watch("video000002"))], [link("Singer", browseTo("UCsinger"))], [link("Record", browseTo("MPREb_r"))]])]),
  ]), "home");

  assert.equal(result.heading, "Home");
  assert.deepEqual(result.shelves.map(shelf => shelf.name), ["Speed dial", "Quick picks"]);
  assert.deepEqual(result.shelves[0].cards.map(card => [card.kind, card.url]), [
    ["playlist", music + "/playlist?list=RDmix"],
    ["album", music + "/browse/MPREb_album"],
    ["artist", music + "/channel/UCartist"],
    ["podcast", music + "/browse/MPSPshow"],
    ["track", music + "/watch?v=video000001&list=RDsong"],
  ]);
  assert.deepEqual(result.shelves[0].cards[0], {
    title: "Mix", subtitle: "Playlist", kind: "playlist", cover: art, url: music + "/playlist?list=RDmix", pinned: true,
  });
  assert.equal(result.shelves[1].cards[0].subtitle, "Singer • Record");
});

test("explore separates mood categories from page shortcuts", () => {
  const result = call("browse", page([
    { gridRenderer: { items: [button("Charts", browseTo("FEmusic_charts"))] } },
    carousel("New albums & singles", [tile("Album", browseTo("MPREb_new"))]),
    carousel("Moods & genres", [button("Chill", browseTo("FEmusic_moods_and_genres_category", "chill%3D"))]),
  ]), "explore");
  assert.deepEqual(result.shelves.map(shelf => shelf.name), ["New albums & singles", "Moods & genres"]);
  const mood = result.shelves[1].cards[0];
  assert.equal(mood.kind, "mood");
  assert.equal(new URL(mood.url).searchParams.get("params"), "chill%3D");
});

test("library lists each collection once", () => {
  const liked = tile("Liked Music", browseTo("VLLM"), "Auto playlist");
  const result = call("browse", page([
    { itemSectionRenderer: { contents: [{ gridRenderer: { items: [tile("New playlist", {}), liked, liked] } }] } },
    { musicShelfRenderer: { contents: [row([[{ text: "Saved artist" }], [{ text: "12 songs" }]], { navigationEndpoint: browseTo("MPLAUCsaved") })] } },
  ]), "library");
  assert.equal(result.shelves.length, 1);
  assert.deepEqual(result.shelves[0].cards.map(card => [card.title, card.kind]), [["Liked Music", "playlist"], ["Saved artist", "artist"]]);
});

test("search reads the selected tab, the top result and rows without a shelf", () => {
  const song = (title, video) => row([[link(title, watch(video))], [{ text: "Song" }, { text: " • " }, link("Ado", browseTo("UCado"))]]);
  const response = { contents: { tabbedSearchResultsRenderer: { tabs: [
    { tabRenderer: { content: { sectionListRenderer: { contents: [song("Other tab", "video000009")] } } } },
    { tabRenderer: { selected: true, content: { sectionListRenderer: { contents: [
      { musicCardShelfRenderer: {
        title: { runs: [link("Ado", browseTo("UCado"))] }, subtitle: words("Artist • 5M"), thumbnail: image(),
        contents: [{ messageRenderer: { text: words("More from YouTube") } }, song("Top song", "video000001")],
      } },
      { itemSectionRenderer: { contents: [song("One", "video000002")] } },
      { itemSectionRenderer: { contents: [song("Two", "video000003")] } },
      { musicShelfRenderer: { title: words("Songs"), contents: [song("Three", "video000004")] } },
    ] } } } },
  ] } } };
  const result = call("browse", response, "search");
  assert.deepEqual(result.shelves.map(shelf => [shelf.name, shelf.cards.map(card => card.title)]), [
    ["Top result", ["Ado", "Top song"]], ["Search", ["One", "Two"]], ["Songs", ["Three"]],
  ]);
  assert.equal(result.shelves[0].cards[0].kind, "artist");
  assert.equal(result.shelves[2].cards[0].subtitle, "Ado");
  assert.deepEqual(call("results", response).map(card => card.title), ["Ado", "Top song", "One", "Two", "Three"]);
});

test("album tracks take the artist and artwork from the header", () => {
  const result = call("browse", { contents: { twoColumnBrowseResultsRenderer: {
    secondaryContents: { sectionListRenderer: { contents: [{ musicPlaylistShelfRenderer: { contents: [
      row([[link("Track", watch("video000001"))], [{ text: "171K plays" }]], {
        playlistItemData: { videoId: "video000001" },
        overlay: { musicItemThumbnailOverlayRenderer: { content: { musicPlayButtonRenderer: {
          playNavigationEndpoint: watch("video000001", "OLAK5uy_album"),
        } } } },
      }),
      row([[link("Unavailable", watch("video000002"))]], { musicItemRendererDisplayPolicy: "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT" }),
    ] } }] } },
    tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicResponsiveHeaderRenderer: {
      title: words("A LA SALA"), straplineTextOne: words("Khruangbin"), thumbnail: image(),
    } }] } } } }],
  } } }, "album");
  assert.equal(result.heading, "A LA SALA");
  assert.deepEqual(result.shelves, [{ name: "A LA SALA", cards: [{
    title: "Track", subtitle: "Khruangbin", album: "A LA SALA", kind: "track", cover: art,
    url: music + "/watch?v=video000001&list=OLAK5uy_album",
  }] }]);
});

test("continuations and episodes use the same rows", () => {
  const episode = { musicMultiRowListItemRenderer: {
    title: { runs: [link("Episode", browseTo("MPEDvideo000005"))] }, secondTitle: words("Show"), subtitle: words("1d ago"),
    onTap: watch("video000005"),
  } };
  for (const json of [
    { continuationContents: { musicPlaylistShelfContinuation: { contents: [episode] } } },
    { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [episode] } }] },
  ]) {
    const [shelf] = call("browse", json, "playlist").shelves;
    assert.deepEqual(shelf.cards.map(card => [card.kind, card.subtitle, card.url]),
      [["track", "Show • 1d ago", music + "/watch?v=video000005"]]);
  }
});

test("suggestions support both layouts and separate words from matches", () => {
  const rows = [
    { searchSuggestionRenderer: { suggestion: words("ac/dc & more"), navigationEndpoint: { searchEndpoint: { query: "ac/dc & more" } } } },
    { historySuggestionRenderer: { suggestion: words("old"), navigationEndpoint: { searchEndpoint: { query: "old" } }, serviceEndpoint: { feedbackEndpoint: { feedbackToken: "secret" } } } },
    row([[{ text: "The Cure" }]], { navigationEndpoint: browseTo("UCcure") }),
  ];
  const sections = call("suggestions", { contents: [{ searchSuggestionsSectionRenderer: { contents: rows } }] });
  assert.deepEqual(sections, call("suggestions", { contents: [{ sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: rows } }] } }] }));
  assert.deepEqual(sections.queries, ["ac/dc & more", "old"]);
  assert.deepEqual(sections.items.map(entry => [entry.kind, entry.url]), [["artist", music + "/channel/UCcure"]]);
  assert.doesNotMatch(JSON.stringify(sections), /secret/);
});

test("the profile never contains an email address", () => {
  const menu = header => ({ actions: [{ openPopupAction: { popup: { multiPageMenuRenderer: { header: { activeAccountHeaderRenderer: header } } } } }] });
  const accountPhoto = { thumbnails: [{ url: "https://yt3.ggpht.com/me", width: 88 }] };
  assert.deepEqual(call("profile", menu({ accountName: words("Test"), email: words("me@example.com"), channelHandle: words("@test"), accountPhoto })),
    { account: "Test", handle: "@test", avatar: "https://yt3.ggpht.com/me" });
  assert.deepEqual(call("profile", menu({ accountName: words("me@example.com"), channelHandle: words("me@example.com") })),
    { account: "Signed in", handle: "", avatar: "" });
  assert.deepEqual(call("profile", {}), { account: "", handle: "", avatar: "" });
});

test("the guide returns only playlists and marks pinned ones", () => {
  const entry = (title, browseId, extra) => ({ guideEntryRenderer: { formattedTitle: words(title), navigationEndpoint: browseTo(browseId), ...extra } });
  const result = call("guide", { items: [
    { guideSectionRenderer: { items: [entry("Home", "FEmusic_home")] } },
    { guideSectionRenderer: { items: [
      entry("Liked Music", "VLLM", { badges: [{ musicInlineBadgeRenderer: { icon: { iconType: "KEEP_FILLED" } } }] }), entry("Mine", "VLPLmine"),
    ] } },
  ] });
  assert.deepEqual(result.map(({ title, kind, url, pinned }) => [title, kind, url, pinned]), [
    ["Liked Music", "playlist", music + "/playlist?list=LM", true], ["Mine", "playlist", music + "/playlist?list=PLmine", undefined],
  ]);
});

test("malformed responses and unsafe destinations produce no cards", () => {
  for (const json of [undefined, null, {}, { contents: null }, { error: { code: 401 } }]) {
    assert.deepEqual(call("browse", json, "home"), { heading: "Home", art: "", shelves: [], continuation: "" });
    assert.deepEqual(call("suggestions", json), { queries: [], items: [] });
    assert.deepEqual(call("guide", json), []);
  }
  const result = call("browse", page([carousel("Shelf", [
    null, tile("Bad", browseTo("VL../../x")), tile("External", { urlEndpoint: { url: "https://example.com" } }),
    tile("Safe", browseTo("VLPLsafe"), "", { thumbnailRenderer: image("http://example.com/tracker") }),
  ])]), "home");
  assert.deepEqual(result.shelves[0].cards.map(card => [card.title, card.cover]), [["Safe", ""]]);
});

test("Speed dial reads songs, playlists and albums from the newer card layout", () => {
  const dial = (title, command) => ({ lockupViewModel: {
    contentType: "LOCKUP_CONTENT_TYPE_SPEED_DIAL",
    contentImage: { thumbnailViewModel: { image: { sources: [{ url: art + "-small", width: 60 }, { url: art, width: 226 }] } } },
    metadata: { lockupMetadataViewModel: { title: { content: title }, menuButton: { buttonViewModel: { onTap: {
      innertubeCommand: watch("menuvideo01", "RDmenu") } } } } },
    rendererContext: { commandContext: { onTap: { innertubeCommand: command } } },
  } });
  const [shelf] = call("browse", page([{ musicGridCarouselShelfViewModel: {
    header: { sectionHeaderViewModel: { headline: { content: "Speed dial" } } },
    contents: [dial("Song", watch("video000001")), dial("Mix", browseTo("VLRDmix")), dial("Album", browseTo("MPREb_a")),
      dial("Unknown", { urlEndpoint: { url: "https://example.com" } })],
  } }]), "home").shelves;
  assert.equal(shelf.name, "Speed dial");
  assert.deepEqual(shelf.cards, [
    { title: "Song", subtitle: "", kind: "track", cover: art, url: music + "/watch?v=video000001" },
    { title: "Mix", subtitle: "Playlist", kind: "playlist", cover: art, url: music + "/playlist?list=RDmix" },
    { title: "Album", subtitle: "Album", kind: "album", cover: art, url: music + "/browse/MPREb_a" },
  ]);
});

test("rows say who made them, how long they are and whether they are liked", () => {
  const cards = columns => call("browse", page([{ musicShelfRenderer: { contents: columns.map(([runs, extra]) => row(runs, extra)) } }])).shelves[0].cards;
  const facts = (value, videoId) => [[[link("Name", watch(videoId))], [{ text: value }]]];
  const [timed, found, album, single, bare] = cards([
    [facts("Olivia Dean • The Art • 40M plays", "video000001")[0], {
      fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: words("3:22") } }],
      menu: { menuRenderer: { topLevelButtons: [{ likeButtonRenderer: { likeStatus: "LIKE" } }] } },
    }],
    [facts("Song • 5:38 • 1.2B plays", "video000002")[0]],
    [[[{ text: "Record" }], [{ text: "Album • Daft Punk • 2013" }]], { navigationEndpoint: browseTo("MPREb_a") }],
    [[[{ text: "One" }], [{ text: "Single • 2020" }]], { navigationEndpoint: browseTo("MPREb_b") }],
    [[[{ text: "Someone" }], [{ text: "72M monthly audience" }]], { navigationEndpoint: browseTo("UCx") }],
  ]);
  assert.deepEqual([timed.subtitle, timed.time, timed.liked], ["Olivia Dean • The Art", "3:22", true]);
  assert.deepEqual([found.subtitle, found.time, found.liked], ["", "5:38", undefined]);
  assert.deepEqual([album.subtitle, single.subtitle, bare.subtitle], ["Album by Daft Punk", "Single", "Artist"]);
});

test("a page names its next batch in every layout, but only a playlist's shelf has its own", () => {
  const token = json => call("browse", json).continuation;
  const continuations = value => [{ nextContinuationData: { continuation: value } }];
  const item = value => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: value } } } });
  assert.equal(token({ contents: { sectionListRenderer: { contents: [], continuations: continuations("first") } } }), "first");
  assert.equal(token({ continuationContents: { sectionListContinuation: { contents: [], continuations: continuations("second") } } }), "second");
  assert.equal(token(page([carousel("Shelf", []), item("third")])), "third");
  assert.equal(token(page([{ musicShelfRenderer: { contents: [], continuations: continuations("songs") } }])), "");
  assert.equal(token(page([{ musicPlaylistShelfRenderer: { contents: [item("rest")] } }, item("other lists")])), "rest");
  assert.equal(token({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [item("fourth")] } }] }), "fourth");
});
