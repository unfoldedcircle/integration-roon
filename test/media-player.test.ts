import test from "ava";
import * as uc from "@unfoldedcircle/integration-api";
import { displayTitle, optionalText, RoonMediaPlayer, truncate, type RoonDriver } from "../src/media-player.js";
import type { BrowseAndLoadResult, BrowseService } from "../src/roon-browse.js";
import type { Item } from "node-roon-api-browse";
import log from "../src/loggers.js";
import { createMediaPath, splitMediaPath } from "../src/util.js";
import { OutputVolumes } from "../src/output-volume.js";

function createTestPlayer(browseServicePartial: Partial<BrowseService>): RoonMediaPlayer {
  const driver: RoonDriver = {
    roonPaired: true,
    speakerGroups: { waitForChange: () => undefined } as never,
    outputIdOfPlayer: () => undefined,
    roonTransport: null,
    browseService: {
      buildImageUrl: (imageKey: string) => `http://localhost/image/${imageKey}`,
      ...browseServicePartial
    } as BrowseService,
    getDefaultZoneOutput: () => undefined,
    getGroupedOutputs: () => [],
    getZoneOrOutputId: (entityId: string) => entityId,
    setEntityState: () => {},
    outputVolumes: new OutputVolumes({ roonTransport: null, outputVolumeChanged: () => {} })
  };

  return new RoonMediaPlayer("zone-1", "Living Room", {}, driver);
}

test("browse (item_key mode): handles empty and whitespace titles on header and items", async (t) => {
  const items: Item[] = [
    {
      title: "",
      subtitle: "Unknown Artist",
      item_key: "123:1",
      hint: "list"
    },
    {
      title: "   ",
      subtitle: "Untagged Track",
      item_key: "123:2",
      hint: "action"
    },
    {
      title: "  Valid Album  ",
      subtitle: "Artist",
      item_key: "123:3",
      hint: "list"
    }
  ];

  const player = createTestPlayer({
    browseAndLoad: async (): Promise<BrowseAndLoadResult> => ({
      list: {
        level: 2,
        title: "",
        subtitle: "Unknown Artist",
        count: items.length
      },
      items
    })
  });

  const options: uc.BrowseOptions = {
    media_id: "123:0",
    stable_ids: false,
    paging: new uc.Paging(1, 10)
  };

  const res = await player.browse(options);
  t.true(res instanceof uc.BrowseResult);
  const browseResult = res as uc.BrowseResult;

  t.is(browseResult.media?.title, "-");
  t.is(browseResult.media?.items?.length, 3);

  const [emptyList, whitespaceAction, validList] = browseResult.media!.items!;

  t.is(emptyList?.title, "-");
  t.is(emptyList?.media_id, "123:1");
  t.is(emptyList?.can_play, true);
  t.is(emptyList?.can_browse, true);

  t.is(whitespaceAction?.title, "-");
  t.is(whitespaceAction?.media_id, "123:2");
  t.is(whitespaceAction?.can_play, true);
  t.is(whitespaceAction?.can_browse, false);

  t.is(validList?.title, "Valid Album");
  t.is(validList?.media_id, "123:3");
  t.is(validList?.can_play, true);
  t.is(validList?.can_browse, true);
});

test("browse (path mode at root and subpath): marks empty and whitespace titles as non-addressable", async (t) => {
  const items: Item[] = [
    {
      title: "",
      subtitle: "Unknown Artist",
      item_key: "123:1",
      hint: "list"
    },
    {
      title: "   ",
      subtitle: "Blank Artist",
      item_key: "123:2",
      hint: "action"
    },
    {
      title: "  Untrimmed Album  ",
      subtitle: "Artist",
      item_key: "123:3",
      hint: "list"
    }
  ];

  const player = createTestPlayer({
    browsePathAndLoad: async (): Promise<BrowseAndLoadResult> => ({
      list: {
        level: 2,
        title: "Albums",
        count: items.length
      },
      items
    })
  });

  // 1. Root browse in path mode (media_id omitted -> mediaPath = "")
  const rootRes = await player.browse({
    stable_ids: true,
    paging: new uc.Paging(1, 10)
  });
  t.true(rootRes instanceof uc.BrowseResult);
  const rootItems = (rootRes as uc.BrowseResult).media!.items!;

  t.is(rootItems[0]?.title, "-");
  t.is(rootItems[0]?.can_play, false);
  t.is(rootItems[0]?.can_browse, false);

  t.is(rootItems[1]?.title, "-");
  t.is(rootItems[1]?.can_play, false);
  t.is(rootItems[1]?.can_browse, false);

  t.is(rootItems[2]?.title, "Untrimmed Album");
  t.is(rootItems[2]?.media_id, "  Untrimmed Album  ");
  t.is(rootItems[2]?.can_play, true);
  t.is(rootItems[2]?.can_browse, true);

  // 2. Nested path browse in path mode (media_id = "Library/Albums")
  const subRes = await player.browse({
    media_id: "Library/Albums",
    stable_ids: true,
    paging: new uc.Paging(1, 10)
  });
  t.true(subRes instanceof uc.BrowseResult);
  const subItems = (subRes as uc.BrowseResult).media!.items!;

  t.is(subItems[0]?.title, "-");
  t.is(subItems[0]?.media_id, "");
  t.is(subItems[0]?.can_play, false);
  t.is(subItems[0]?.can_browse, false);

  t.is(subItems[2]?.title, "Untrimmed Album");
  t.is(subItems[2]?.media_id, "Library/Albums/  Untrimmed Album  ");
  t.is(subItems[2]?.can_play, true);
  t.is(subItems[2]?.can_browse, true);
});

test("search: handles items with empty title", async (t) => {
  const player = createTestPlayer({
    fullTextSearch: async (): Promise<BrowseAndLoadResult> => ({
      list: { level: 0, title: "Search", count: 1 },
      items: [
        {
          title: "",
          subtitle: "Unknown Artist",
          item_key: "999:1",
          hint: "list"
        }
      ]
    })
  });

  const res = await player.search({
    query: "unknown",
    stable_ids: false,
    paging: new uc.Paging(1, 10)
  });

  t.true(res instanceof uc.SearchResult);
  const searchResult = res as uc.SearchResult;
  t.is(searchResult.media.length, 1);
  t.is(searchResult.media[0]?.title, "-");
  t.is(searchResult.media[0]?.media_id, "999:1");
  t.is(searchResult.media[0]?.can_play, true);
  t.is(searchResult.media[0]?.can_browse, true);
});

test("browse: omits empty and null subtitles (issue #829 My Live Radio)", async (t) => {
  const items: Item[] = [
    {
      title: "BBC Radio 1 Dance",
      subtitle: "London, UK English",
      image_key: "afd611dd",
      item_key: "40:0",
      hint: "action"
    },
    { title: "Mix Megapol", subtitle: "", image_key: "2a26161f", item_key: "40:2", hint: "action" },
    { title: "Radio Rock", subtitle: "   ", image_key: "4457c52a", item_key: "40:4", hint: "action" },
    // Roon sends null, even though the type says string | undefined
    { title: "Radio SuomiPop", subtitle: null as unknown as string, item_key: "40:5", hint: "action" }
  ];
  const list = { level: 1, title: "My Live Radio", subtitle: "", count: items.length };

  const player = createTestPlayer({
    browseAndLoad: async (): Promise<BrowseAndLoadResult> => ({ list, items })
  });

  const res = await player.browse({ media_id: "39:2", stable_ids: false, paging: new uc.Paging(1, 20) });
  t.true(res instanceof uc.BrowseResult);
  const media = (res as uc.BrowseResult).media!;

  t.is(media.subtitle, undefined);
  t.is(media.items?.length, 4);
  t.is(media.items![0]?.subtitle, "London, UK English");
  t.is(media.items![1]?.subtitle, undefined);
  t.is(media.items![2]?.subtitle, undefined);
  t.is(media.items![3]?.subtitle, undefined);
  t.false("subtitle" in JSON.parse(JSON.stringify(media.items![1])));
});

test("truncate: cuts at max length in code points without splitting surrogate pairs", (t) => {
  t.is(truncate("abc", 3), "abc");
  t.is(truncate("abcd", 3), "abc");
  // "🎵" is one code point but two UTF-16 code units
  t.is(truncate("🎵🎵🎵", 3), "🎵🎵🎵");
  t.is(truncate("🎵🎵🎵🎵", 3), "🎵🎵🎵");
  t.is(truncate("a🎵b", 2), "a🎵");
});

test("displayTitle and optionalText: enforce BrowseMediaItem length limits", (t) => {
  t.is(displayTitle(undefined), "-");
  t.is(displayTitle(null), "-");
  t.is(displayTitle(" "), "-");
  t.is(displayTitle("x".repeat(300)).length, 255);

  t.is(optionalText(undefined), undefined);
  t.is(optionalText(null), undefined);
  t.is(optionalText(" "), undefined);
  t.is(optionalText(" a "), "a");
  t.is(optionalText("x".repeat(300))!.length, 255);
  t.is(optionalText("x".repeat(40000), 32768)!.length, 32768);
});

test("browse: cuts long title and subtitle to 255 characters", async (t) => {
  const long = "Ludwig van Beethoven, ".repeat(20); // 440 chars
  const items: Item[] = [{ title: long, subtitle: long, item_key: "1:0", hint: "list" }];
  const list = { level: 1, title: long, subtitle: long, count: items.length };

  const player = createTestPlayer({
    browseAndLoad: async (): Promise<BrowseAndLoadResult> => ({ list, items })
  });

  const res = await player.browse({ media_id: "1", stable_ids: false, paging: new uc.Paging(1, 20) });
  t.true(res instanceof uc.BrowseResult);
  const media = (res as uc.BrowseResult).media!;

  t.is(media.title.length, 255);
  t.is(media.subtitle?.length, 255);
  t.is(media.items![0]?.title.length, 255);
  t.is(media.items![0]?.subtitle?.length, 255);
  t.true(long.startsWith(media.items![0]!.title));
});

// --- Path-based media IDs -------------------------------------------------------------------------------------------

test("media path: titles with special characters round-trip", (t) => {
  const titles = [
    "Pop/Rock",
    '12" Remixes',
    '"Heroes"',
    "AC\\DC",
    "  Leading and trailing spaces  ",
    "Ends with backslash\\",
    '\\/"mixed"/\\',
    "/",
    "Ünïcödé 🎵 / ♫"
  ];
  for (const title of titles) {
    t.deepEqual(splitMediaPath(createMediaPath("", title)), [title], title);
    t.deepEqual(splitMediaPath(createMediaPath("Library/Albums", title)), ["Library", "Albums", title], title);
  }

  // all titles in one path
  const path = titles.reduce((root, title) => createMediaPath(root, title), "");
  t.deepEqual(splitMediaPath(path), titles);
});

test("media path: escapes backslash, slash and double quote", (t) => {
  t.is(createMediaPath("", "Pop/Rock"), "Pop\\/Rock");
  t.is(createMediaPath("Genres", "Pop/Rock"), "Genres/Pop\\/Rock");
  t.is(createMediaPath("Library/Albums", '12" Remixes'), 'Library/Albums/12\\" Remixes');
  t.is(createMediaPath("Library/Artists", "AC\\DC"), "Library/Artists/AC\\\\DC");
  // titles without special characters are unchanged: the same IDs as before
  t.is(createMediaPath("Library/Albums", "Harvest"), "Library/Albums/Harvest");
});

test("media path: old quoted IDs still resolve", (t) => {
  t.deepEqual(splitMediaPath("Library/Albums/Harvest"), ["Library", "Albums", "Harvest"]);
  t.deepEqual(splitMediaPath("/Library/Albums/"), ["Library", "Albums"]);
  t.deepEqual(splitMediaPath('Genres/"Pop/Rock"'), ["Genres", "Pop/Rock"]);
  t.deepEqual(splitMediaPath('Genres/"Pop/Rock"/Artists'), ["Genres", "Pop/Rock", "Artists"]);
  t.deepEqual(splitMediaPath('"AC/DC"'), ["AC/DC"]);
  // An old ID with a backslash that doesn't precede an escaped character keeps the backslash.
  t.deepEqual(splitMediaPath("Library/Artists/AC\\DC"), ["Library", "Artists", "AC\\DC"]);
});

test("media path: leading and trailing separators", (t) => {
  t.deepEqual(splitMediaPath("/Genres/Pop\\/Rock/"), ["Genres", "Pop/Rock"]);
  // an escaped trailing slash is part of the title
  t.deepEqual(splitMediaPath("Genres/Rock\\/"), ["Genres", "Rock/"]);
  t.deepEqual(splitMediaPath("\\/Rock"), ["/Rock"]);
});

test("browse (path mode): escapes titles and marks paths over 255 characters as non-addressable", async (t) => {
  const parent = "Library/Albums";
  // parent (14) + "/" + title: 255 characters in total
  const maxTitle = "a".repeat(255 - parent.length - 1);
  // 254 characters, one is escaped: 255 characters in total
  const maxEscaped = "/" + "b".repeat(255 - parent.length - 3);
  const tooLong = "c".repeat(255 - parent.length);
  // each "🎵" is one character (code point) but two UTF-16 code units
  const emoji = "🎵".repeat(255 - parent.length - 1);
  const items: Item[] = [
    { title: maxTitle, item_key: "1", hint: "list" },
    { title: maxEscaped, item_key: "2", hint: "list" },
    { title: tooLong, item_key: "3", hint: "list" },
    { title: emoji, item_key: "4", hint: "action" },
    { title: '12" Remixes / B-Sides', item_key: "5", hint: "list" }
  ];
  const player = createTestPlayer({
    browsePathAndLoad: async (): Promise<BrowseAndLoadResult> => ({
      list: { level: 2, title: "Albums", count: items.length },
      items
    })
  });

  const res = await player.browse({ media_id: parent, stable_ids: true, paging: new uc.Paging(1, 10) });
  t.true(res instanceof uc.BrowseResult);
  const [max, escaped, long, emojiItem, special] = (res as uc.BrowseResult).media!.items!;

  t.is(max?.media_id, `${parent}/${maxTitle}`);
  t.is(max?.can_browse, true);
  t.is(max?.can_play, true);

  t.is(Array.from(escaped!.media_id).length, 255);
  t.is(escaped?.can_browse, true);
  t.deepEqual(splitMediaPath(escaped!.media_id), ["Library", "Albums", maxEscaped]);

  t.is(long?.media_id, "");
  t.is(long?.can_browse, false);
  t.is(long?.can_play, false);
  t.is(long?.title, tooLong);

  t.is(emojiItem?.media_id, `${parent}/${emoji}`);
  t.is(emojiItem?.can_play, true);

  t.is(special?.media_id, 'Library/Albums/12\\" Remixes \\/ B-Sides');
});

test("browse (path mode): children of a parent ID in the old quoted format resolve", async (t) => {
  const items: Item[] = [
    { title: "Artists", item_key: "1", hint: "list" },
    { title: "Alternative/Indie Rock", item_key: "2", hint: "list" }
  ];
  let requestedPath: string[] = [];
  const player = createTestPlayer({
    browsePathAndLoad: async (path): Promise<BrowseAndLoadResult> => {
      requestedPath = path;
      return { list: { level: 2, title: "Pop/Rock", count: items.length }, items };
    }
  });

  const oldId = 'Genres/"Pop/Rock"';
  const res = await player.browse({ media_id: oldId, stable_ids: true, paging: new uc.Paging(1, 10) });
  t.true(res instanceof uc.BrowseResult);
  t.deepEqual(requestedPath, ["Genres", "Pop/Rock"]);

  const media = (res as uc.BrowseResult).media!;
  // the requested ID is returned unchanged
  t.is(media.media_id, oldId);
  const [plain, escaped] = media.items!;
  t.deepEqual(splitMediaPath(plain!.media_id), ["Genres", "Pop/Rock", "Artists"]);
  t.deepEqual(splitMediaPath(escaped!.media_id), ["Genres", "Pop/Rock", "Alternative/Indie Rock"]);
});

// --- Browse and search result details -------------------------------------------------------------------------------

test("browse: header items and items without item_key are not addressable and don't log a warning", async (t) => {
  const items: Item[] = [
    { title: "Top Result", hint: "header" },
    { title: "No key", hint: null },
    { title: "Header with key", item_key: "1:0", hint: "header" },
    { title: "Album", item_key: "1:1", hint: "list" },
    { title: "Generic", item_key: "1:2", hint: null },
    { title: "Future hint", item_key: "1:3", hint: "something_new" as unknown as Item["hint"] }
  ];
  const list = { level: 1, title: "Artist", count: items.length };

  const warnings: unknown[] = [];
  const originalWarn = log.warn;
  log.warn = Object.assign((...args: unknown[]) => warnings.push(args), originalWarn);
  try {
    for (const stableIds of [false, true]) {
      const player = createTestPlayer({
        browseAndLoad: async (): Promise<BrowseAndLoadResult> => ({ list, items }),
        browsePathAndLoad: async (): Promise<BrowseAndLoadResult> => ({ list, items })
      });
      const res = await player.browse({ media_id: "Artists", stable_ids: stableIds, paging: new uc.Paging(1, 10) });
      t.true(res instanceof uc.BrowseResult);
      const result = (res as uc.BrowseResult).media!.items!;
      t.is(result.length, items.length);

      for (const item of result.slice(0, 3)) {
        t.is(item.media_id, "", item.title);
        t.is(item.can_browse, false, item.title);
        t.is(item.can_play, false, item.title);
      }
      for (const item of result.slice(3)) {
        t.not(item.media_id, "", item.title);
        t.is(item.can_browse, true, item.title);
        t.is(item.can_play, true, item.title);
      }
    }
  } finally {
    log.warn = originalWarn;
  }
  t.deepEqual(warnings, []);
});

test("browse: root navigation items are browsable but not playable", async (t) => {
  const rootItems: Item[] = [
    { title: "Library", item_key: "0:1", hint: "list" },
    { title: "Playlists", item_key: "0:2", hint: "list" },
    { title: "Settings", item_key: "0:3", hint: null }
  ];
  const playlists: Item[] = [
    { title: "Road Trip", item_key: "1:1", hint: "list" },
    { title: "Play Now", item_key: "1:2", hint: "action" },
    { title: "Play Playlist", item_key: "1:3", hint: "action_list" },
    { title: "BBC Radio 1", item_key: "1:4", hint: "action" },
    { title: "Artist Radio", item_key: "1:5", hint: "action_list" }
  ];

  for (const stableIds of [false, true]) {
    const player = createTestPlayer({
      browseAndLoad: async (opts): Promise<BrowseAndLoadResult> =>
        opts.pop_all
          ? { list: { level: 0, title: "Explore", count: rootItems.length }, items: rootItems }
          : { list: { level: 1, title: "Playlists", count: playlists.length }, items: playlists },
      browsePathAndLoad: async (path): Promise<BrowseAndLoadResult> =>
        path.length === 0
          ? { list: { level: 0, title: "Explore", count: rootItems.length }, items: rootItems }
          : { list: { level: 1, title: "Playlists", count: playlists.length }, items: playlists }
    });

    const root = (await player.browse({ stable_ids: stableIds, paging: new uc.Paging(1, 10) })) as uc.BrowseResult;
    for (const item of root.media!.items!) {
      t.is(item.can_browse, true, item.title);
      t.is(item.can_play, false, item.title);
    }

    const sub = (await player.browse({
      media_id: "Playlists",
      stable_ids: stableIds,
      paging: new uc.Paging(1, 10)
    })) as uc.BrowseResult;
    // "Play Now" and "Play Playlist" are filtered out
    t.deepEqual(
      sub.media!.items!.map((item) => [item.title, item.can_browse, item.can_play]),
      [
        ["Road Trip", true, true],
        ["BBC Radio 1", false, true],
        ["Artist Radio", false, true]
      ]
    );
  }
});

test("search: pagination reports the returned items and the total count", async (t) => {
  const items: Item[] = Array.from({ length: 3 }, (_, i) => ({
    title: `Result ${i + 1}`,
    item_key: `9:${i}`,
    hint: "list"
  }));
  const player = createTestPlayer({
    fullTextSearch: async (): Promise<BrowseAndLoadResult> => ({
      list: { level: 0, title: "Search", count: 13 },
      items
    })
  });

  const res = await player.search({ query: "foo", stable_ids: false, paging: new uc.Paging(2, 10) });
  t.true(res instanceof uc.SearchResult);
  const result = res as uc.SearchResult;
  t.is(result.media.length, 3);
  t.is(result.pagination.page, 2);
  t.is(result.pagination.limit, 3);
  t.is(result.pagination.count, 13);
  // search results at the top level of the search hierarchy stay playable
  t.true(result.media.every((item) => item.can_play && item.can_browse && item.media_type === "search"));
});

test("browse: Roon's own entries are hidden, but not music with the same title", async (t) => {
  const pages: Record<number, Item[]> = {
    0: [
      { title: "Library", item_key: "0:1", hint: "list" },
      { title: "Settings", item_key: "0:2", hint: "list" }
    ],
    1: [
      { title: "Search", item_key: "1:1", hint: "list", input_prompt: { prompt: "Search", action: "Go" } },
      { title: "Play Album", item_key: "1:2", hint: "action_list" },
      { title: "Queue", item_key: "1:3", hint: "action" },
      // the actions of a tag have no hint
      { title: "Start Radio", item_key: "1:4", hint: null },
      // an album or artist, and a track
      { title: "Queue", subtitle: "Artist", item_key: "1:5", hint: "list" },
      { title: "Settings", item_key: "1:6", hint: "list" },
      { title: "Search", subtitle: "3 Albums", item_key: "1:7", hint: "list" },
      { title: "Play Now", subtitle: "Artist", item_key: "1:8", hint: "action_list" }
    ]
  };
  const result = (level: number): BrowseAndLoadResult => ({
    list: { level, title: "List", count: pages[level]!.length },
    items: pages[level]!
  });
  const player = createTestPlayer({ browseAndLoad: async (opts) => result(opts.pop_all ? 0 : 1) });

  const ids = async (options: uc.BrowseOptions) =>
    ((await player.browse(options)) as uc.BrowseResult).media!.items!.map((item) => item.media_id);
  const paging = new uc.Paging(1, 10);
  // the play queue is added by the driver
  t.deepEqual(await ids({ paging }), ["queue", "0:1"]);
  t.deepEqual(await ids({ media_id: "0:1", media_type: "library", paging }), ["1:5", "1:6", "1:7", "1:8"]);
});
