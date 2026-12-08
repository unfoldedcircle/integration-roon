import test from "ava";
import * as uc from "@unfoldedcircle/integration-api";
import { displayTitle, optionalText, RoonMediaPlayer, truncate, type RoonDriver } from "../src/media-player.js";
import type { BrowseService } from "../src/roon-browse.js";
import type { Item, RoonApiBrowseLoadResponse, RoonApiBrowseResponse } from "node-roon-api-browse";

function createTestPlayer(browseServicePartial: Partial<BrowseService>): RoonMediaPlayer {
  const driver: RoonDriver = {
    roonPaired: true,
    roonTransport: null,
    browseService: {
      buildImageUrl: (imageKey: string) => `http://localhost/image/${imageKey}`,
      ...browseServicePartial
    } as BrowseService,
    getDefaultZoneOutput: () => undefined,
    setEntityState: () => {}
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
    browse: async (): Promise<RoonApiBrowseResponse> => ({
      action: "list",
      list: {
        level: 2,
        title: "",
        subtitle: "Unknown Artist",
        count: items.length
      }
    }),
    load: async (): Promise<RoonApiBrowseLoadResponse> => ({
      items,
      offset: 0,
      list: {
        level: 2,
        title: "",
        count: items.length
      }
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
    resolveMediaKeyFromPath: async () => "123:0",
    browse: async (): Promise<RoonApiBrowseResponse> => ({
      action: "list",
      list: {
        level: 2,
        title: "Albums",
        count: items.length
      }
    }),
    load: async (): Promise<RoonApiBrowseLoadResponse> => ({
      items,
      offset: 0,
      list: {
        level: 2,
        title: "Albums",
        count: items.length
      }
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
  t.is(subItems[0]?.media_id, "Library/Albums/");
  t.is(subItems[0]?.can_play, false);
  t.is(subItems[0]?.can_browse, false);

  t.is(subItems[2]?.title, "Untrimmed Album");
  t.is(subItems[2]?.media_id, "Library/Albums/  Untrimmed Album  ");
  t.is(subItems[2]?.can_play, true);
  t.is(subItems[2]?.can_browse, true);
});

test("search: handles items with empty title", async (t) => {
  const player = createTestPlayer({
    fullTextSearch: async (): Promise<Item[]> => [
      {
        title: "",
        subtitle: "Unknown Artist",
        item_key: "999:1",
        hint: "list"
      }
    ]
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
    browse: async (): Promise<RoonApiBrowseResponse> => ({ action: "list", list }),
    load: async (): Promise<RoonApiBrowseLoadResponse> => ({ items, offset: 0, list })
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
    browse: async (): Promise<RoonApiBrowseResponse> => ({ action: "list", list }),
    load: async (): Promise<RoonApiBrowseLoadResponse> => ({ items, offset: 0, list })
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
