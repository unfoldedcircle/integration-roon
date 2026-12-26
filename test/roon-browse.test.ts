import test from "ava";
import * as uc from "@unfoldedcircle/integration-api";
import type RoonApiBrowse from "node-roon-api-browse";
import type {
  Item,
  List,
  RoonApiBrowseLoadOptions,
  RoonApiBrowseLoadResponse,
  RoonApiBrowseOptions,
  RoonApiBrowseResponse,
  RoonBrowseCallback,
  RoonLoadCallback
} from "node-roon-api-browse";
import { type BrowseAndLoadResult, BrowseService, BrowseState, PATH_SESSION_KEY } from "../src/roon-browse.js";
import { parseSearchMediaType, RoonMediaPlayer, searchMediaType, type RoonDriver } from "../src/media-player.js";
import { browseSessionKey } from "../src/search-categories.js";
import { splitMediaPath } from "../src/util.js";
import { OutputVolumes } from "../src/output-volume.js";

const NO_ERROR: string | false = false;
const INVALID_ITEM_KEY: string | false = "InvalidItemKey";
const INVALID_LEVEL: string | false = "InvalidLevel";
const SESSION_NOT_FOUND: string | false = "SessionNotFound";

// --- Fake stateful Roon browse API ----------------------------------------------------------------------------------

interface Node {
  title: string;
  hint?: "list" | "action" | "action_list";
  children?: Node[];
  /** Executing the action returns to the root list, as a Roon Core does for a live radio station. */
  returnsToRoot?: boolean;
  /** Browsing the item doesn't open a list: Roon returns a message or nothing, and the open lists stay as they are. */
  answer?: Pick<RoonApiBrowseResponse, "action" | "message" | "is_error">;
}

const list = (title: string, children: Node[], hint: "list" | "action_list" = "list"): Node => ({
  title,
  hint,
  children
});
const action = (title: string): Node => ({ title, hint: "action" });
const station = (title: string): Node => ({ title, hint: "action", returnsToRoot: true });
const playable = (title: string): Node =>
  list(title, [list(`Play ${title}`, [action("Play Now"), action("Queue")], "action_list")]);

const TREE: Node = list("Explore", [
  list("Library", [list("Albums", [playable("Harvest"), playable("Animals")]), list("Artists", [])]),
  list("Playlists", [playable("Road Trip"), playable("Chill")]),
  list("My Live Radio", [station("BBC Radio 1"), station("Radio Swiss Jazz")]),
  list("Genres", [list("Electronic", []), list("Pop/Rock", []), list("Jazz", [])])
]);

const listOf = (node: Node, level: number): List => ({
  title: node.title,
  count: node.children?.length ?? 0,
  level,
  hint: node.hint === "action_list" ? "action_list" : undefined
});

/** An open list of a browse session. */
interface Level {
  node: Node;
}

interface Session {
  stack: Level[];
  keys: Map<string, { node: Node; level: Level }>;
}

interface ExecutedAction {
  session: string;
  zone?: string;
  title: string;
}

/**
 * Minimal model of the Roon browse API: a browse session per hierarchy and `multi_session_key`, `browse` moves the
 * session cursor, `load` reads the items at the cursor. Item keys are only valid in the session that returned them,
 * and only as long as the list they were loaded from is open: opening a list again invalidates its previous keys.
 *
 * Every request completes after `delayMs`, state changes are applied when the request completes. Requests for item
 * keys in `hangOn` never call back.
 */
class FakeRoonBrowse {
  readonly sessions = new Map<string, Session>();
  readonly executed: ExecutedAction[] = [];
  readonly executedNodes: Node[] = [];
  readonly requests: { type: "browse" | "load"; session: string }[] = [];
  readonly hangOn = new Set<string>();
  /** Optional search result: the items of the first level for a query. Default: three playable items. */
  searchResult?: (query: string) => Node[];
  private keyCounter = 0;

  constructor(
    private delayMs = 5,
    private tree: Node = TREE
  ) {}

  private session(hierarchy: string, multiSessionKey?: string): [string, Session] {
    const name = `${hierarchy}|${multiSessionKey ?? ""}`;
    let session = this.sessions.get(name);
    if (!session) {
      session = { stack: [{ node: hierarchy === "search" ? list("Search", []) : this.tree }], keys: new Map() };
      this.sessions.set(name, session);
    }
    return [name, session];
  }

  browse(opts: RoonApiBrowseOptions, cb: RoonBrowseCallback) {
    const isNew = !this.sessions.has(`${opts.hierarchy}|${opts.multi_session_key ?? ""}`);
    const [name, session] = this.session(opts.hierarchy, opts.multi_session_key);
    this.requests.push({ type: "browse", session: name });
    if (opts.item_key && this.hangOn.has(opts.item_key)) {
      return;
    }
    setTimeout(() => {
      if (opts.pop_all) {
        // a new root level: item keys of the previous one are no longer valid
        session.stack = [{ node: session.stack[0]!.node }];
        if (opts.input !== undefined) {
          session.stack[0]!.node = list(
            `Search: ${opts.input}`,
            this.searchResult ? this.searchResult(opts.input) : [1, 2, 3].map((i) => playable(`${opts.input} ${i}`))
          );
        }
      } else if (opts.item_key && !isNew) {
        // observed with Roon Core 2.76: the item key is ignored if the session doesn't exist, the root list is returned
        const entry = session.keys.get(opts.item_key);
        const levelIndex = entry ? session.stack.indexOf(entry.level) : -1;
        if (!entry || levelIndex < 0) {
          cb(INVALID_ITEM_KEY, undefined as unknown as RoonApiBrowseResponse);
          return;
        }
        const node = entry.node;
        if (node.answer) {
          cb(NO_ERROR, node.answer);
          return;
        }
        // selecting an item closes the lists below its own list
        session.stack.length = levelIndex + 1;
        // the play actions of a tag have no hint
        if (node.hint === "action" || (!node.hint && entry.level.node.hint === "action_list")) {
          this.executed.push({ session: name, zone: opts.zone_or_output_id, title: node.title });
          this.executedNodes.push(node);
          // observed with Roon Core 2.75 and 2.76: a station returns to the root list, a play action closes its action
          // list and returns to the list below. That list stays open: its item keys are still valid.
          session.stack.length = node.returnsToRoot ? 1 : Math.max(1, session.stack.length - 1);
          const open = session.stack[session.stack.length - 1]!.node;
          cb(NO_ERROR, {
            action: "list",
            list: listOf(open, session.stack.length - 1)
          });
          return;
        }
        session.stack.push({ node });
      }
      const top = session.stack[session.stack.length - 1]!.node;
      cb(NO_ERROR, {
        action: "list",
        list: listOf(top, session.stack.length - 1)
      });
    }, this.delayMs);
  }

  load(opts: RoonApiBrowseLoadOptions, cb: RoonLoadCallback) {
    const requested = `${opts.hierarchy}|${opts.multi_session_key ?? ""}`;
    if (!this.sessions.has(requested)) {
      this.requests.push({ type: "load", session: requested });
      setTimeout(() => cb(SESSION_NOT_FOUND, undefined as unknown as RoonApiBrowseLoadResponse), this.delayMs);
      return;
    }
    const [name, session] = this.session(opts.hierarchy, opts.multi_session_key);
    this.requests.push({ type: "load", session: name });
    setTimeout(() => {
      const level = opts.level ?? session.stack.length - 1;
      const openLevel = session.stack[level];
      if (!openLevel) {
        cb(INVALID_LEVEL, undefined as unknown as RoonApiBrowseLoadResponse);
        return;
      }
      const node = openLevel.node;
      const offset = opts.offset ?? 0;
      const count = opts.count ?? 100;
      const items: Item[] = (node.children ?? []).slice(offset, offset + count).map((child) => {
        const key = `${++this.keyCounter}`;
        session.keys.set(key, { node: child, level: openLevel });
        return { title: child.title, item_key: key, hint: child.hint };
      });
      cb(NO_ERROR, {
        items,
        offset,
        list: { title: node.title, count: node.children?.length ?? 0, level }
      });
    }, this.delayMs);
  }

  /** Item keys of the root level in the default `browse` session, without any locking. */
  rootKeys(): Promise<Map<string, string>> {
    return new Promise((resolve) => {
      this.browse({ hierarchy: "browse", pop_all: true }, () => {
        this.load({ hierarchy: "browse", offset: 0, count: 100 }, (_err, result) => {
          resolve(new Map((result.items ?? []).map((i) => [i.title, i.item_key!])));
        });
      });
    });
  }
}

function createService(fake: FakeRoonBrowse, timeoutMs?: number, state?: BrowseState): BrowseService {
  return new BrowseService(fake as unknown as RoonApiBrowse, { scale: "fit" }, "127.0.0.1", 9330, timeoutMs, state);
}

function createPlayer(browseService: BrowseService, entityId = "zone-1"): RoonMediaPlayer {
  const driver: RoonDriver = {
    roonPaired: true,
    speakerGroups: { waitForChange: () => undefined } as never,
    outputIdOfPlayer: () => undefined,
    roonTransport: null,
    browseService,
    getDefaultZoneOutput: () => undefined,
    getGroupedOutputs: () => [],
    getZoneOrOutputId: (entityId: string) => entityId,
    setEntityState: () => {},
    outputVolumes: new OutputVolumes({ roonTransport: null, outputVolumeChanged: () => {} })
  };
  return new RoonMediaPlayer(entityId, "Living Room", {}, driver);
}

/** Play an item which was returned to the player of {@link createPlayer} by browsing. */
const playShown = (service: BrowseService, mediaId: string) =>
  service.playItemById("zone-1", mediaId, "browse", browseSessionKey("zone-1"));

const CHILDREN: Record<string, string[]> = {
  Library: ["Albums", "Artists"],
  Playlists: ["Road Trip", "Chill"],
  "My Live Radio": ["BBC Radio 1", "Radio Swiss Jazz"],
  Genres: ["Electronic", "Pop/Rock", "Jazz"]
};

// --- Tests ----------------------------------------------------------------------------------------------------------

test("fake browse API: unserialized parallel browse + load returns the wrong children", async (t) => {
  // Validates the fake: without serialization the requests interleave, like reproduced with a real Roon Core.
  const fake = new FakeRoonBrowse();
  const keys = await fake.rootKeys();

  const raw = (key: string) =>
    new Promise<string[]>((resolve) => {
      fake.browse({ hierarchy: "browse", item_key: key }, () => {
        fake.load({ hierarchy: "browse", offset: 0, count: 100 }, (_err, result) =>
          resolve((result.items ?? []).map((i) => i.title))
        );
      });
    });

  const titles = Object.keys(CHILDREN);
  const results = await Promise.all(titles.map((title) => raw(keys.get(title)!)));
  const correct = results.filter((children, i) => children.join() === CHILDREN[titles[i]!]!.join()).length;
  t.true(correct < titles.length);
});

test("browseAndLoad: parallel requests each get their own children", async (t) => {
  const fake = new FakeRoonBrowse();
  const service = createService(fake);
  const keys = await fake.rootKeys();

  const titles = [...Object.keys(CHILDREN), ...Object.keys(CHILDREN)];
  // the same key twice: after the first browse the cursor is one level deeper, but item keys stay valid
  const results = await Promise.all(
    titles.map((title) => service.browseAndLoad({ hierarchy: "browse", item_key: keys.get(title)! }, 0, 100))
  );

  results.forEach((result, i) => {
    const title = titles[i]!;
    t.is(result.list.title, title);
    t.deepEqual(
      result.items.map((item) => item.title),
      CHILDREN[title]
    );
  });
});

test("RoonMediaPlayer.browse: parallel requests each get their own children", async (t) => {
  const fake = new FakeRoonBrowse();
  const player = createPlayer(createService(fake));

  const root = await player.browse({ stable_ids: false, paging: new uc.Paging(1, 100) });
  t.true(root instanceof uc.BrowseResult);
  // without the play queue, which is not part of the Roon browse hierarchy
  const rootItems = (root as uc.BrowseResult).media!.items!.filter((item) => item.media_type !== "queue");

  const results = await Promise.all(
    rootItems.map((item) =>
      player.browse({ media_id: item.media_id, stable_ids: false, paging: new uc.Paging(1, 100) })
    )
  );

  results.forEach((res, i) => {
    t.true(res instanceof uc.BrowseResult);
    const media = (res as uc.BrowseResult).media!;
    t.is(media.title, rootItems[i]!.title);
    t.deepEqual(
      media.items!.map((item) => item.title),
      CHILDREN[rootItems[i]!.title]
    );
  });
});

// --- Paging: items of all loaded pages must stay usable ---

const ARTISTS = Array.from({ length: 62 }, (_, i) => `Artist ${i + 1}`);
const PAGED_TREE: Node = list("Explore", [
  list("Library", [
    list(
      "Artists",
      ARTISTS.map((name) => list(name, [playable(`Album of ${name}`)]))
    ),
    list(
      "Albums",
      ARTISTS.map((name) => playable(`Album of ${name}`))
    ),
    // a track opens its play actions directly, without a list in between
    list(
      "Tracks",
      ARTISTS.map((name) => list(`Track of ${name}`, [action("Play Now"), action("Queue")], "action_list"))
    )
  ]),
  list(
    "My Live Radio",
    ARTISTS.map((name) => station(`Radio ${name}`))
  )
]);

/** Browse like the media browser of the Remote: 20 items per page. */
const browsePage = async (player: RoonMediaPlayer, mediaId: string | undefined, page = 1) => {
  const result = await player.browse({ media_id: mediaId, stable_ids: false, paging: new uc.Paging(page, 20) });
  if (!(result instanceof uc.BrowseResult)) {
    throw new Error(`Browse failed with status ${result}`);
  }
  return result.media!;
};
const childId = (media: uc.BrowseMediaItem, title: string) => media.items!.find((i) => i.title === title)!.media_id;
const titlesOf = (media: uc.BrowseMediaItem) => media.items!.map((i) => i.title);

async function openLibraryList(title: "Artists" | "Albums" | "Tracks") {
  const fake = new FakeRoonBrowse(1, PAGED_TREE);
  const service = createService(fake);
  const player = createPlayer(service);
  const library = await browsePage(player, childId(await browsePage(player, undefined), "Library"));
  return { fake, service, player, library, listId: childId(library, title) };
}

test("paging: items of a previous page can be browsed after loading the next page", async (t) => {
  const { player, listId } = await openLibraryList("Artists");
  const pages = [];
  for (const page of [1, 2, 3, 4]) {
    pages.push(await browsePage(player, listId, page));
  }
  t.deepEqual(pages.flatMap(titlesOf), ARTISTS);

  for (const [page, artist] of [
    [1, "Artist 38"],
    [0, "Artist 1"],
    [3, "Artist 62"]
  ] as const) {
    t.deepEqual(titlesOf(await browsePage(player, childId(pages[page]!, artist))), [`Album of ${artist}`]);
  }
});

test("paging: an item of a previous page can be played after loading the next page", async (t) => {
  const { fake, service, player, listId } = await openLibraryList("Albums");
  const page1 = await browsePage(player, listId, 1);
  await browsePage(player, listId, 2);

  t.is(await playShown(service, childId(page1, "Album of Artist 5")!), uc.StatusCodes.Ok);
  t.is(fake.executed.length, 1);

  // and the list can be continued after playing
  t.deepEqual(
    titlesOf(await browsePage(player, listId, 3)),
    ARTISTS.slice(40, 60).map((a) => `Album of ${a}`)
  );
});

test("paging: items of all pages stay usable after playing a track of the list", async (t) => {
  const { fake, service, player, listId } = await openLibraryList("Tracks");
  const page1 = await browsePage(player, listId, 1);
  const page2 = await browsePage(player, listId, 2);
  const play = (media: uc.BrowseMediaItem, artist: string) => playShown(service, childId(media, `Track of ${artist}`)!);

  // the play action returns to the track list, which is still open
  t.is(await play(page1, "Artist 5"), uc.StatusCodes.Ok);
  const before = fake.requests.length;
  const page3 = await browsePage(player, listId, 3);
  t.deepEqual(
    fake.requests.slice(before).map((r) => r.type),
    ["load"]
  );
  t.is(await play(page1, "Artist 6"), uc.StatusCodes.Ok);
  t.is(await play(page2, "Artist 25"), uc.StatusCodes.Ok);
  t.is(await play(page3, "Artist 45"), uc.StatusCodes.Ok);
  t.is(fake.executed.length, 4);
});

test("paging: the list below the root is opened again after playing a live radio station", async (t) => {
  const player = createPlayer(createService(new FakeRoonBrowse(1, PAGED_TREE)));
  const listId = childId(await browsePage(player, undefined), "My Live Radio");
  const page1 = await browsePage(player, listId, 1);
  t.is(await playShown(player["roonDriver"].browseService!, childId(page1, "Radio Artist 5")!), uc.StatusCodes.Ok);
  // playing a station closes the station list
  const page2 = await browsePage(player, listId, 2);
  t.deepEqual(
    titlesOf(page2),
    ARTISTS.slice(20, 40).map((a) => `Radio ${a}`)
  );
});

async function openStations(tree = PAGED_TREE) {
  const fake = new FakeRoonBrowse(1, tree);
  const service = createService(fake);
  const player = createPlayer(service);
  const listId = childId(await browsePage(player, undefined), "My Live Radio");
  return { fake, service, player, listId };
}

test("reconnect: items of all pages and stations stay usable", async (t) => {
  const fake = new FakeRoonBrowse(1, PAGED_TREE);
  const state = new BrowseState();
  const connect = () => {
    const service = createService(fake, undefined, state);
    return { service, player: createPlayer(service) };
  };
  let { service, player } = connect();
  const root = await browsePage(player, undefined);
  const artists = childId(await browsePage(player, childId(root, "Library")), "Artists");
  const page1 = await browsePage(player, artists, 1);

  ({ service, player } = connect());
  const page2 = await browsePage(player, artists, 2);
  t.deepEqual(titlesOf(page2), ARTISTS.slice(20, 40));
  t.deepEqual(titlesOf(await browsePage(player, childId(page1, "Artist 3"))), ["Album of Artist 3"]);

  const stations = await browsePage(player, childId(root, "My Live Radio"));
  t.is(await playShown(service, childId(stations, "Radio Artist 1")!), uc.StatusCodes.Ok);
  ({ service, player } = connect());
  t.is(await playShown(service, childId(stations, "Radio Artist 2")!), uc.StatusCodes.Ok);
  t.deepEqual(
    fake.executed.map((e) => e.title),
    ["Radio Artist 1", "Radio Artist 2"]
  );
});

test("reconnect: the browse session is only checked once, and not if it was opened in this connection", async (t) => {
  const fake = new FakeRoonBrowse(1, PAGED_TREE);
  const root = await browsePage(createPlayer(createService(fake)), undefined);
  const requests = async (action: () => Promise<unknown>) => {
    const before = fake.requests.length;
    await action();
    return fake.requests.slice(before).map((r) => r.type);
  };
  const player = createPlayer(createService(fake));
  const library = childId(root, "Library");
  t.deepEqual(await requests(() => browsePage(player, library)), ["load", "browse", "load"]);
  t.deepEqual(await requests(() => browsePage(player, library)), ["browse", "load"]);
  const other = createPlayer(createService(fake));
  t.deepEqual(await requests(() => browsePage(other, undefined)), ["browse", "load"]);
});

test("a lost browse session, e.g. after a restart of the Core: item keys are rejected", async (t) => {
  const fake = new FakeRoonBrowse(1, PAGED_TREE);
  const state = new BrowseState();
  const before = createPlayer(createService(fake, undefined, state));
  const root = await browsePage(before, undefined);
  const stationsId = childId(root, "My Live Radio");
  const stations = await browsePage(before, stationsId);

  fake.sessions.clear();
  const service = createService(fake, undefined, state);
  const player = createPlayer(service);
  // Roon would return the root list, like for a started radio station
  t.is(await playShown(service, childId(stations, "Radio Artist 1")!), uc.StatusCodes.BadRequest);
  t.is(
    await player.browse({ media_id: stationsId, stable_ids: false, paging: new uc.Paging(1, 20) }),
    uc.StatusCodes.BadRequest
  );
  t.is(
    await player.browse({ media_id: stationsId, stable_ids: false, paging: new uc.Paging(2, 20) }),
    uc.StatusCodes.BadRequest
  );
  t.is(fake.executed.length, 0);

  // browsing from the root works again
  const again = await browsePage(player, childId(await browsePage(player, undefined), "My Live Radio"));
  t.is(await playShown(service, childId(again, "Radio Artist 1")!), uc.StatusCodes.Ok);
  t.is(fake.executed.length, 1);
});

test("entities: browsing with one entity keeps the lists of another entity open", async (t) => {
  const { service, player, listId } = await openLibraryList("Artists");
  const page1 = await browsePage(player, listId, 1);

  const other = createPlayer(service, "zone-2");
  const otherRoot = await browsePage(other, undefined);
  const otherPage = await browsePage(other, childId(otherRoot, "My Live Radio"));

  const page2 = await browsePage(player, listId, 2);
  t.deepEqual(titlesOf(page2), ARTISTS.slice(20, 40));
  t.deepEqual(titlesOf(await browsePage(player, childId(page1, "Artist 3"))), ["Album of Artist 3"]);
  t.is(
    await service.playItemById("zone-2", childId(otherPage, "Radio Artist 3")!, "browse", browseSessionKey("zone-2")),
    uc.StatusCodes.Ok
  );
  t.deepEqual(titlesOf(await browsePage(player, childId(page2, "Artist 25"))), ["Album of Artist 25"]);
});

test("entities: searching with one entity keeps the search results of another entity", async (t) => {
  const service = createService(new FakeRoonBrowse(1));
  const player = createPlayer(service);
  const query = (p: RoonMediaPlayer, text: string) =>
    p.search({ query: text, paging: new uc.Paging(1, 10) }) as Promise<uc.SearchResult>;
  const first = (await query(player, "love")).media[1]!;
  await query(createPlayer(service, "zone-2"), "blue");
  const opened = await player.browse({
    media_id: first.media_id,
    media_type: first.media_type,
    paging: new uc.Paging(1, 10)
  });
  t.is((opened as uc.BrowseResult).media?.title, "love 2");
});

test("entities: an item of another entity is rejected, also if the entity was never used for browsing", async (t) => {
  const { fake, service, player } = await openStations();
  const stations = await browsePage(player, childId(await browsePage(player, undefined), "My Live Radio"));
  const station = childId(stations, "Radio Artist 1")!;
  const play = () => service.playItemById("zone-2", station, "browse", browseSessionKey("zone-2"));
  // Roon would return the root list, like for a started radio station
  t.is(await play(), uc.StatusCodes.BadRequest);
  const other = createPlayer(service, "zone-2");
  t.is(
    await other.browse({ media_id: station, stable_ids: false, paging: new uc.Paging(1, 20) }),
    uc.StatusCodes.BadRequest
  );
  await browsePage(other, undefined);
  t.is(await play(), uc.StatusCodes.BadRequest);
  t.is(fake.executed.length, 0);
});

test("playItemById: the play actions of a tag have no hint", async (t) => {
  const playTag = list("Play Tag", [{ title: "Shuffle" }, { title: "Start Radio" }], "action_list");
  const fake = new FakeRoonBrowse(1, list("Explore", [list("Favorites", [playTag, playable("Harvest")])]));
  const service = createService(fake);
  const { items } = await service.browseAndLoad({ hierarchy: "browse", pop_all: true }, 0, 20);
  const tagKey = items[0]!.item_key!;
  t.is(await service.playItemById("zone-1", tagKey), uc.StatusCodes.Ok);

  // the item to play the tag, as shown by a previous driver version
  const tag = await service.browseAndLoad({ hierarchy: "browse", item_key: tagKey }, 0, 20);
  t.is(await service.playItemById("zone-1", tag.items[0]!.item_key!), uc.StatusCodes.Ok);
  t.deepEqual(
    fake.executed.map((e) => e.title),
    ["Shuffle", "Shuffle"]
  );
});

test("playItemById: an item without a hint in a regular list is not executed", async (t) => {
  // unlike the message of a smart playlist, there are other items in the list
  const fake = new FakeRoonBrowse(1, list("Explore", [list("Settings", [{ title: "Sort By" }, { title: "Other" }])]));
  const service = createService(fake);
  const { items } = await service.browseAndLoad({ hierarchy: "browse", pop_all: true }, 0, 20);
  t.not(await service.playItemById("zone-1", items[0]!.item_key!), uc.StatusCodes.Ok);
  t.is(fake.executed.length, 0);
  // only opened to look for a play action
  t.is(fake.requests.filter((r) => r.type === "browse").length, 2);
});

test("playItemById: play action of tracks, albums and search results", async (t) => {
  const track = list("Track", [action("Play Now"), action("Add Next"), action("Queue")], "action_list");
  const fake = new FakeRoonBrowse(0, list("Explore", [track, playable("Album"), action("Station")]));
  // an album of a search result is a list with the album as its only item
  fake.searchResult = () => [list("Album", [playable("Album")])];
  const service = createService(fake);
  const root = await browsePage(createPlayer(service), undefined);
  const play = (title: string, playAction?: string) =>
    service.playItemById("zone-1", childId(root, title)!, "browse", browseSessionKey("zone-1"), playAction);

  for (const playAction of ["Queue", "Add Next", "Play Now", undefined]) {
    t.is(await play("Track", playAction), uc.StatusCodes.Ok);
    t.is(fake.executed.at(-1)?.title, playAction ?? "Play Now");
  }
  t.is(await play("Album", "Queue"), uc.StatusCodes.Ok);
  t.is(fake.executed.at(-1)?.title, "Queue");

  // not offered by Roon: nothing is played
  const executed = fake.executed.length;
  t.is(await play("Album", "Add Next"), uc.StatusCodes.NotFound);
  t.is(fake.executed.length, executed);
  // and the shown list is still usable
  t.is(await play("Album"), uc.StatusCodes.Ok);
  t.is(fake.executed.at(-1)?.title, "Play Now");

  // a live radio station is an action itself
  t.is(await play("Station", "Queue"), uc.StatusCodes.Ok);
  t.is(fake.executed.at(-1)?.title, "Station");

  const result = (await service.fullTextSearch("a", 0, 10)) as BrowseAndLoadResult;
  const found = result.items[0]!.item_key!;
  t.is(await service.playItemById("zone-1", found, "search", undefined, "Queue"), uc.StatusCodes.Ok);
  t.is(fake.executed.at(-1)?.title, "Queue");
});

test("smart playlist: the message returned by Roon can't be browsed or played", async (t) => {
  const fake = new FakeRoonBrowse(
    1,
    list("Explore", [list("Playlists", [list("Smart", [{ title: "Not Found" }]), playable("Regular")])])
  );
  const service = createService(fake);
  const player = createPlayer(service);
  const playlists = await browsePage(player, childId(await browsePage(player, undefined), "Playlists"));

  const smart = await browsePage(player, childId(playlists, "Smart"));
  t.deepEqual(
    smart.items!.map((i) => [i.title, i.media_id, i.can_play, i.can_browse]),
    [["Not Found", "", false, false]]
  );
  const byPath = await player.browse({
    media_id: "Playlists/Smart",
    stable_ids: true,
    paging: new uc.Paging(1, 20)
  });
  t.deepEqual(
    (byPath as uc.BrowseResult).media!.items!.map((i) => [i.title, i.can_play, i.can_browse]),
    [["Not Found", false, false]]
  );

  t.is(await playShown(service, childId(playlists, "Smart")!), uc.StatusCodes.NotFound);
  t.is(await service.playItemByPath("zone-1", ["Playlists", "Smart"]), uc.StatusCodes.NotFound);
  t.is(fake.executed.length, 0);
  t.is(await playShown(service, childId(playlists, "Regular")!), uc.StatusCodes.Ok);
});

test("live radio: other stations of all loaded pages can be played after playing a station", async (t) => {
  const { fake, service, player, listId } = await openStations();
  const page1 = await browsePage(player, listId, 1);
  const page2 = await browsePage(player, listId, 2);
  const play = (media: uc.BrowseMediaItem, artist: string) => playShown(service, childId(media, `Radio ${artist}`)!);

  t.is(await play(page1, "Artist 5"), uc.StatusCodes.Ok);
  // playing a station closed the list: the item keys shown on the Remote are no longer valid
  t.is(await play(page1, "Artist 6"), uc.StatusCodes.Ok);
  t.is(await play(page2, "Artist 25"), uc.StatusCodes.Ok);
  // the list is opened again for the next page, the stations of the earlier pages stay usable
  const page3 = await browsePage(player, listId, 3);
  t.is(await play(page3, "Artist 45"), uc.StatusCodes.Ok);
  t.is(await play(page1, "Artist 5"), uc.StatusCodes.Ok);

  t.deepEqual(
    fake.executed.map((e) => [e.title, e.zone]),
    [5, 6, 25, 45, 5].map((n) => [`Radio Artist ${n}`, "zone-1"])
  );
});

test("live radio: a station which moved in the list is found by its title, a removed one isn't replaced", async (t) => {
  const stations = ["A", "B", "C"].map((name) => station(`Radio ${name}`));
  const { fake, service, player, listId } = await openStations(list("Explore", [list("My Live Radio", stations)]));
  const page = await browsePage(player, listId);
  t.is(await playShown(service, childId(page, "Radio A")!), uc.StatusCodes.Ok);

  // station B is removed in Roon
  stations.splice(1, 1);
  t.is(await playShown(service, childId(page, "Radio C")!), uc.StatusCodes.Ok);
  t.is(await playShown(service, childId(page, "Radio B")!), uc.StatusCodes.BadRequest);
  t.deepEqual(
    fake.executed.map((e) => e.title),
    ["Radio A", "Radio C"]
  );
});

test("live radio: stations with the same title are told apart by their position", async (t) => {
  const stations = ["Radio X", "Radio A", "Radio A"].map((title) => station(title));
  const { fake, service, player, listId } = await openStations(list("Explore", [list("My Live Radio", stations)]));
  const { items } = await browsePage(player, listId);
  t.is(await playShown(service, items![0]!.media_id!), uc.StatusCodes.Ok);
  t.is(await playShown(service, items![2]!.media_id!), uc.StatusCodes.Ok);
  t.is(fake.executedNodes.at(-1), stations[2]);
});

test("live radio: a station can't be played after the root was opened again", async (t) => {
  const { fake, service, player, listId } = await openStations();
  const page = await browsePage(player, listId);
  await browsePage(player, undefined);
  t.is(await playShown(service, childId(page, "Radio Artist 1")!), uc.StatusCodes.BadRequest);
  t.is(fake.executed.length, 0);
});

test("paging: a list with the same title and size in its place is not mistaken for the requested one", async (t) => {
  const tree = list("Explore", [
    list("Genres", [
      list("Jazz", [
        list(
          "Artists",
          ARTISTS.map((a) => playable(`Jazz ${a}`))
        )
      ]),
      list("Rock", [
        list(
          "Artists",
          ARTISTS.map((a) => playable(`Rock ${a}`))
        )
      ])
    ])
  ]);
  const player = createPlayer(createService(new FakeRoonBrowse(1, tree)));
  const genres = await browsePage(player, childId(await browsePage(player, undefined), "Genres"));
  const jazz = await browsePage(player, childId(genres, "Jazz"));
  const jazzArtists = childId(jazz, "Artists");
  await browsePage(player, jazzArtists, 1);
  const rock = await browsePage(player, childId(genres, "Rock"));
  await browsePage(player, childId(rock, "Artists"), 1);
  // the Jazz list was closed, and can't be opened again with its old key: an error, but never the Rock artists
  await t.throwsAsync(browsePage(player, jazzArtists, 2), { message: /400/ });
});

test("paging: the next page can be loaded after returning from an item", async (t) => {
  const { player, listId } = await openLibraryList("Artists");
  const page1 = await browsePage(player, listId, 1);
  await browsePage(player, childId(page1, "Artist 3"));

  const page2 = await browsePage(player, listId, 2);
  t.deepEqual(titlesOf(page2), ARTISTS.slice(20, 40));
  t.deepEqual(titlesOf(await browsePage(player, childId(page1, "Artist 4"))), ["Album of Artist 4"]);
  t.deepEqual(titlesOf(await browsePage(player, childId(page2, "Artist 25"))), ["Album of Artist 25"]);
});

test("paging: a list which is no longer open is opened again", async (t) => {
  const { player, library, listId } = await openLibraryList("Artists");
  await browsePage(player, listId, 1);
  // another list takes the place of the artists
  await browsePage(player, childId(library, "Albums"), 1);
  t.deepEqual(titlesOf(await browsePage(player, listId, 2)), ARTISTS.slice(20, 40));
});

test("paging: the first page always opens the list again to show its current content", async (t) => {
  const { fake, player, listId } = await openLibraryList("Artists");
  await browsePage(player, listId, 1);
  const before = fake.requests.length;
  await browsePage(player, listId, 1);
  t.deepEqual(
    fake.requests.slice(before).map((r) => r.type),
    ["browse", "load"]
  );
});

test("path operations use a dedicated session and keep the session of the entity intact", async (t) => {
  const fake = new FakeRoonBrowse();
  const service = createService(fake);
  const player = createPlayer(service);

  // interactive browsing in the default session: Library
  const root = (await player.browse({ stable_ids: false, paging: new uc.Paging(1, 100) })) as uc.BrowseResult;
  const library = root.media!.items!.find((item) => item.title === "Library")!;
  const libraryRes = (await player.browse({
    media_id: library.media_id,
    stable_ids: false,
    paging: new uc.Paging(1, 100)
  })) as uc.BrowseResult;
  const albums = libraryRes.media!.items!.find((item) => item.title === "Albums")!;

  // path based operations in between
  const pathRes = await player.browse({ media_id: "Playlists", stable_ids: true, paging: new uc.Paging(1, 100) });
  t.true(pathRes instanceof uc.BrowseResult);
  t.deepEqual(
    (pathRes as uc.BrowseResult).media!.items!.map((item) => item.media_id),
    ["Playlists/Road Trip", "Playlists/Chill"]
  );
  t.is(await service.playItemByPath("zone-1", ["Library", "Albums", "Harvest"], "Queue"), uc.StatusCodes.Ok);
  t.is(typeof (await service.resolveMediaKeyFromPath(["Genres", "Jazz"], "browse")), "string");

  // the item key from the interactive session is still valid
  const albumsRes = await player.browse({
    media_id: albums.media_id,
    stable_ids: false,
    paging: new uc.Paging(1, 100)
  });
  t.true(albumsRes instanceof uc.BrowseResult);
  t.deepEqual(
    (albumsRes as uc.BrowseResult).media!.items!.map((item) => item.title),
    ["Harvest", "Animals"]
  );

  const pathSession = `browse|${PATH_SESSION_KEY}`;
  t.deepEqual(fake.executed, [{ session: pathSession, zone: "zone-1", title: "Queue" }]);
  // the default session never received a path request
  const entityRequests = fake.requests.filter((r) => r.session === "browse|uc-zone-1").length;
  t.is(entityRequests, 3 * 2); // browse + load for: root, Library, Albums
});

test("playItemByPath: a path ending at an action (live radio station) starts playback and returns Ok", async (t) => {
  const fake = new FakeRoonBrowse();
  const service = createService(fake);

  t.is(await service.playItemByPath("zone-1", ["My Live Radio", "Radio Swiss Jazz"]), uc.StatusCodes.Ok);
  t.deepEqual(fake.executed, [{ session: "browse|uc-path", zone: "zone-1", title: "Radio Swiss Jazz" }]);
  // browsing into the station executed it: no further list is loaded to look for play actions
  t.is(fake.requests.at(-1)?.type, "browse");

  // a requested play action can't be applied to a direct action: playback starts, the result is still Ok
  t.is(await service.playItemByPath("zone-1", ["My Live Radio", "BBC Radio 1"], "Queue"), uc.StatusCodes.Ok);
  t.is(fake.executed.length, 2);

  // other paths are not affected
  t.is(await service.playItemByPath("zone-1", ["Library", "Albums", "Harvest"]), uc.StatusCodes.Ok);
  t.is(fake.executed.at(-1)?.title, "Play Now");
  t.is(await service.playItemByPath("zone-1", ["My Live Radio", "Unknown Station"]), uc.StatusCodes.NotFound);
});

test("path resolution: scans large lists in big pages and remembers the position of an element", async (t) => {
  const albums = Array.from({ length: 2500 }, (_, i) => playable(`Album ${i}`));
  const tree = list("Explore", [list("Library", [list("Albums", albums)])]);
  const fake = new FakeRoonBrowse(0, tree);
  const service = createService(fake);
  const loads = () => fake.requests.filter((r) => r.type === "load").length;

  // first resolution: Library (1 load), Albums (1 load), Album 2400 is on the third page of 1000 (3 loads)
  let before = loads();
  t.is(typeof (await service.resolveMediaKeyFromPath(["Library", "Albums", "Album 2400"], "browse")), "string");
  t.is(loads() - before, 5);

  // second resolution: one load per level at the remembered position
  before = loads();
  t.is(typeof (await service.resolveMediaKeyFromPath(["Library", "Albums", "Album 2400"], "browse")), "string");
  t.is(loads() - before, 3);

  // the library changed: the element is no longer at the remembered position, it is found by scanning again
  albums.unshift(playable("New Album"));
  before = loads();
  t.is(typeof (await service.resolveMediaKeyFromPath(["Library", "Albums", "Album 2400"], "browse")), "string");
  t.is(loads() - before, 2 + 1 + 3);
  t.is(await service.playItemByPath("zone-1", ["Library", "Albums", "Album 2400"]), uc.StatusCodes.Ok);
  t.is(fake.executed.at(-1)?.title, "Play Now");

  // an element which no longer exists
  albums.splice(
    albums.findIndex((a) => a.title === "Album 2400"),
    1
  );
  t.is(await service.resolveMediaKeyFromPath(["Library", "Albums", "Album 2400"], "browse"), uc.StatusCodes.NotFound);
  // and other elements are still found
  t.is(typeof (await service.resolveMediaKeyFromPath(["Library", "Albums", "Album 7"], "browse")), "string");
});

test("path resolution: with equal titles the first item is used", async (t) => {
  const tree = list("Explore", [list("Playlists", [list("Mix", [action("first")]), list("Mix", [action("second")])])]);
  const fake = new FakeRoonBrowse(0, tree);
  const service = createService(fake);
  for (let i = 0; i < 2; i++) {
    const result = await service.browsePathAndLoad(["Playlists", "Mix"], 0, 10);
    t.not(typeof result, "number");
    t.is((result as BrowseAndLoadResult).items[0]?.title, "first");
  }
});

test("mixed parallel browse, search and play requests don't interfere", async (t) => {
  const fake = new FakeRoonBrowse();
  const service = createService(fake);
  const player = createPlayer(service);
  const keys = await fake.rootKeys();

  const [genres, playPath, search, playlists, pathBrowse] = await Promise.all([
    service.browseAndLoad({ hierarchy: "browse", item_key: keys.get("Genres")! }, 0, 100),
    // playItemByPath calls the path resolution internally: must not deadlock
    service.playItemByPath("zone-1", ["Playlists", "Chill"]),
    player.search({ query: "foo", stable_ids: false, paging: new uc.Paging(1, 10) }),
    service.browseAndLoad({ hierarchy: "browse", item_key: keys.get("Playlists")! }, 0, 100),
    service.browsePathAndLoad(["Library", "Albums"], 0, 100)
  ]);

  t.deepEqual(
    genres.items.map((i) => i.title),
    CHILDREN.Genres
  );
  t.is(playPath, uc.StatusCodes.Ok);
  t.deepEqual(fake.executed, [{ session: `browse|${PATH_SESSION_KEY}`, zone: "zone-1", title: "Play Now" }]);
  t.true(search instanceof uc.SearchResult);
  t.deepEqual(
    (search as uc.SearchResult).media.map((i) => i.title),
    ["foo 1", "foo 2", "foo 3"]
  );
  t.deepEqual(
    playlists.items.map((i) => i.title),
    CHILDREN.Playlists
  );
  t.false(typeof pathBrowse === "number");
  if (typeof pathBrowse !== "number") {
    t.deepEqual(
      pathBrowse.items.map((i) => i.title),
      ["Harvest", "Animals"]
    );
  }
});

test("playItemById plays a search result in the default session", async (t) => {
  const fake = new FakeRoonBrowse();
  const service = createService(fake);
  const results = await service.fullTextSearch("bar", 0, 10);
  t.false(typeof results === "number");
  const first = (results as BrowseAndLoadResult).items[0]!;

  t.is(await service.playItemById("zone-1", first.item_key!, "search"), uc.StatusCodes.Ok);
  t.deepEqual(fake.executed, [{ session: "search|", zone: "zone-1", title: "Play Now" }]);
});

test("a hung request times out and releases the lock", async (t) => {
  const fake = new FakeRoonBrowse(1);
  const service = createService(fake, 100);
  const player = createPlayer(service);
  const keys = await fake.rootKeys();
  fake.hangOn.add(keys.get("Library")!);

  const start = Date.now();
  const [hung, next, browseRes] = await Promise.allSettled([
    service.browseAndLoad({ hierarchy: "browse", item_key: keys.get("Library")! }, 0, 100),
    service.browseAndLoad({ hierarchy: "browse", item_key: keys.get("Genres")! }, 0, 100),
    player.browse({ media_id: keys.get("Library")!, stable_ids: false, paging: new uc.Paging(1, 100) })
  ]);
  const elapsed = Date.now() - start;

  t.is(hung.status, "rejected");
  t.is((hung as PromiseRejectedResult).reason.message, "Timeout");
  t.is(next.status, "fulfilled");
  t.deepEqual(
    (next as PromiseFulfilledResult<{ items: Item[] }>).value.items.map((i) => i.title),
    CHILDREN.Genres
  );
  // the media player maps the timeout to an error status instead of throwing
  t.is(browseRes.status, "fulfilled");
  t.is(typeof (browseRes as PromiseFulfilledResult<unknown>).value, "number");
  t.true(elapsed < 2000, `took ${elapsed} ms`);

  // the queue keeps working afterwards
  fake.hangOn.clear();
  const after = await service.browseAndLoad({ hierarchy: "browse", item_key: keys.get("Playlists")! }, 0, 100);
  t.deepEqual(
    after.items.map((i) => i.title),
    CHILDREN.Playlists
  );
});

test("a failing request releases the lock", async (t) => {
  const fake = new FakeRoonBrowse(1);
  const service = createService(fake);
  const keys = await fake.rootKeys();

  const [failed, ok] = await Promise.allSettled([
    service.browseAndLoad({ hierarchy: "browse", item_key: "does-not-exist" }, 0, 100),
    service.browseAndLoad({ hierarchy: "browse", item_key: keys.get("Genres")! }, 0, 100)
  ]);
  t.is(failed.status, "rejected");
  t.is((failed as PromiseRejectedResult).reason.message, "InvalidItemKey");
  t.is(ok.status, "fulfilled");
});

test("RoonMediaPlayer.browse and search: reject a non-string media_id without throwing", async (t) => {
  const player = createPlayer(createService(new FakeRoonBrowse(1)));

  for (const stableIds of [true, false]) {
    const res = await player.browse({
      media_id: 42 as unknown as string,
      stable_ids: stableIds,
      paging: new uc.Paging(1, 10)
    });
    t.is(res, uc.StatusCodes.BadRequest);
  }

  const searchRes = await player.search({
    query: "foo",
    media_id: { foo: 1 } as unknown as string,
    paging: new uc.Paging(1, 10)
  });
  t.is(searchRes, uc.StatusCodes.BadRequest);

  const noQuery = await player.search({ query: undefined as unknown as string, paging: new uc.Paging(1, 10) });
  t.is(noQuery, uc.StatusCodes.BadRequest);
});

test("RoonMediaPlayer.browse and search: never throw on invalid options", async (t) => {
  const player = createPlayer(createService(new FakeRoonBrowse(1)));

  // missing paging object
  await t.notThrowsAsync(async () => {
    const res = await player.browse({ media_id: "1" } as unknown as uc.BrowseOptions);
    t.is(typeof res, "number");
  });
  await t.notThrowsAsync(async () => {
    const res = await player.search({ query: "foo" } as unknown as uc.SearchOptions);
    t.is(typeof res, "number");
  });
  await t.notThrowsAsync(async () => {
    const res = await player.search({ query: "foo", stable_ids: true } as unknown as uc.SearchOptions);
    t.is(typeof res, "number");
  });
});

// --- Path-based media IDs and result details ------------------------------------------------------------------------

test("path-based media IDs with special characters can be browsed and played", async (t) => {
  const titles = ["Pop/Rock", '12" Remixes', '"Heroes"', "AC\\DC", " Spaces ", 'A/"B"\\C/'];
  const tree = list("Explore", [list("Playlists", titles.map(playable))]);
  const fake = new FakeRoonBrowse(1, tree);
  const service = createService(fake);
  const player = createPlayer(service);

  const res = (await player.browse({
    media_id: "Playlists",
    stable_ids: true,
    paging: new uc.Paging(1, 100)
  })) as uc.BrowseResult;
  const items = res.media!.items!;
  t.is(items.length, titles.length);

  for (const [i, item] of items.entries()) {
    const title = titles[i]!;
    t.deepEqual(splitMediaPath(item.media_id), ["Playlists", title], title);

    const sub = await player.browse({ media_id: item.media_id, stable_ids: true, paging: new uc.Paging(1, 100) });
    t.true(sub instanceof uc.BrowseResult, title);
    t.is((sub as uc.BrowseResult).media?.title, title.trim());

    t.is(await service.playItemByPath("zone-1", splitMediaPath(item.media_id)), uc.StatusCodes.Ok, title);
  }
  t.is(fake.executed.length, titles.length);
});

/** Browse API stub with fixed responses. */
function stubService(
  browseList: List,
  loadResponse: (opts: RoonApiBrowseLoadOptions) => Partial<RoonApiBrowseLoadResponse>
): BrowseService {
  const api = {
    browse: (_opts: RoonApiBrowseOptions, cb: RoonBrowseCallback) =>
      setImmediate(() => cb(NO_ERROR, { action: "list", list: browseList })),
    load: (opts: RoonApiBrowseLoadOptions, cb: RoonLoadCallback) =>
      setImmediate(() =>
        cb(NO_ERROR, { offset: opts.offset ?? 0, list: browseList, ...loadResponse(opts) } as RoonApiBrowseLoadResponse)
      )
  };
  return new BrowseService(api as unknown as RoonApiBrowse, { scale: "fit" }, "127.0.0.1", 9330);
}

test("missing items in a load response are handled as an empty list", async (t) => {
  const service = stubService({ level: 1, title: "Empty", count: 0 }, () => ({}));
  const player = createPlayer(service);

  const res = await player.browse({ media_id: "1:0", stable_ids: false, paging: new uc.Paging(1, 10) });
  t.true(res instanceof uc.BrowseResult);
  t.deepEqual((res as uc.BrowseResult).media?.items, []);

  const pathRes = await player.browse({ stable_ids: true, paging: new uc.Paging(1, 10) });
  t.true(pathRes instanceof uc.BrowseResult);
  t.deepEqual((pathRes as uc.BrowseResult).media?.items, []);

  const searchRes = await player.search({ query: "foo", stable_ids: false, paging: new uc.Paging(1, 10) });
  t.true(searchRes instanceof uc.SearchResult);
  t.deepEqual((searchRes as uc.SearchResult).media, []);

  t.is(await service.resolveMediaKeyFromPath(["Library"], "browse"), uc.StatusCodes.NotFound);
  t.is(await service.playItemByPath("zone-1", ["Library"]), uc.StatusCodes.NotFound);
  t.is(await service.playItemById("zone-1", "1:0"), uc.StatusCodes.NotFound);
});

test("search without hits returns an empty result", async (t) => {
  // Roon returns a single display-only item
  for (const noResults of [
    { title: "No Results" },
    { title: "No Results", hint: null },
    { title: "No Results", hint: "header" }
  ]) {
    const service = stubService({ level: 0, title: "Search", count: 1 }, () => ({ items: [noResults as Item] }));
    const player = createPlayer(service);

    const res = await player.search({ query: "xyzzy", stable_ids: false, paging: new uc.Paging(1, 10) });
    t.true(res instanceof uc.SearchResult);
    const result = res as uc.SearchResult;
    t.deepEqual(result.media, []);
    t.is(result.pagination.limit, 0);
    t.is(result.pagination.count, 0);
  }
});

test("search with a single hit returns it", async (t) => {
  const hit: Item = { title: "Harvest", item_key: "5:0", hint: "list" };
  const service = stubService({ level: 0, title: "Search", count: 1 }, () => ({ items: [hit] }));
  const player = createPlayer(service);

  const res = (await player.search({
    query: "harvest",
    stable_ids: false,
    paging: new uc.Paging(1, 10)
  })) as uc.SearchResult;
  t.is(res.media.length, 1);
  t.is(res.media[0]?.media_id, "5:0");
  t.is(res.media[0]?.can_play, true);
  t.is(res.pagination.count, 1);
});

test("search pagination: returned items and total count from the search list header", async (t) => {
  const total = 25;
  const service = stubService({ level: 0, title: "Search", count: total }, (opts) => ({
    items: Array.from({ length: Math.max(0, Math.min(opts.count ?? 100, total - (opts.offset ?? 0))) }, (_, i) => ({
      title: `Result ${(opts.offset ?? 0) + i}`,
      item_key: `${(opts.offset ?? 0) + i}`,
      hint: "list" as const
    }))
  }));
  const player = createPlayer(service);

  const page1 = (await player.search({ query: "r", paging: new uc.Paging(1, 10) })) as uc.SearchResult;
  t.is(page1.media.length, 10);
  t.is(page1.media[0]?.title, "Result 0");
  t.deepEqual([page1.pagination.page, page1.pagination.limit, page1.pagination.count], [1, 10, total]);

  const page3 = (await player.search({ query: "r", paging: new uc.Paging(3, 10) })) as uc.SearchResult;
  t.is(page3.media.length, 5);
  t.is(page3.media[0]?.title, "Result 20");
  t.deepEqual([page3.pagination.page, page3.pagination.limit, page3.pagination.count], [3, 5, total]);
});

// --- Search limited to media classes --------------------------------------------------------------------------------

/** Search result as returned by a Roon Core: the top result, followed by one list per category. */
function categorizedSearch(query: string): Node[] {
  return [
    playable(`${query} (top result)`),
    list(
      "Artists",
      [1, 2].map((i) => list(`${query} artist ${i}`, []))
    ),
    list(
      "Albums",
      [1, 2, 3].map((i) => playable(`${query} album ${i}`))
    ),
    list(
      "Tracks",
      [1, 2, 3, 4].map((i) => list(`${query} track ${i}`, [action("Play Now"), action("Queue")], "action_list"))
    )
  ];
}

function createSearchPlayer() {
  const fake = new FakeRoonBrowse(0);
  fake.searchResult = categorizedSearch;
  const service = createService(fake);
  return { fake, service, player: createPlayer(service) };
}

const search = async (player: RoonMediaPlayer, mediaClasses: string[] | undefined, page = 1, limit = 10) =>
  (await player.search({
    query: "love",
    stable_ids: false,
    filter: mediaClasses ? { media_classes: mediaClasses } : undefined,
    paging: new uc.Paging(page, limit)
  })) as uc.SearchResult;

/** A search result with 45 albums, 25 tracks, and 45 more entries at the top level. */
function createLongSearch() {
  const fake = new FakeRoonBrowse(0);
  const items = (title: string, count: number) =>
    Array.from({ length: count }, (_, i) => playable(`${title} ${i + 1}`));
  fake.searchResult = (query) => [
    list("Albums", items(`${query} album`, 45)),
    list("Tracks", items(`${query} track`, 25)),
    ...items(`${query} top`, 45)
  ];
  const player = createPlayer(createService(fake));
  const open = async (item: uc.BrowseMediaItem) => {
    const result = await player.browse({
      media_id: item.media_id,
      media_type: item.media_type,
      paging: new uc.Paging(1, 20)
    });
    return result instanceof uc.BrowseResult ? result.media?.title : result;
  };
  const requests = async (action: () => Promise<unknown>) => {
    const before = fake.requests.length;
    await action();
    return fake.requests.slice(before).map((r) => r.type);
  };
  return { fake, player, open, requests };
}

for (const [name, mediaClasses, prefix] of [
  ["limited to a media class", ["album"], "love album"],
  ["without a media class", undefined, "love top"]
] as const) {
  test(`search paging ${name}: items of all pages stay usable`, async (t) => {
    const { player, open, requests } = createLongSearch();
    const page1 = await search(player, mediaClasses && [...mediaClasses], 1, 20);
    let page2: uc.SearchResult | undefined;
    t.deepEqual(await requests(async () => (page2 = await search(player, mediaClasses && [...mediaClasses], 2, 20))), [
      "load"
    ]);
    t.is(page2!.pagination.count, page1.pagination.count);
    const first = page1.media.at(-1)!;
    const second = page2!.media.at(-1)!;
    t.true(first.title.startsWith(prefix));
    t.not(first.title, second.title);
    t.is(await open(first), first.title);
    t.is(await open(second), second.title);

    // and the search can be continued after opening an item
    const page3 = await search(player, mediaClasses && [...mediaClasses], 3, 20);
    t.is(await open(page1.media.at(-2)!), page1.media.at(-2)!.title);
    t.is(await open(page3.media.at(-1)!), page3.media.at(-1)!.title);
  });
}

test("search paging with several media classes: items of all pages stay usable", async (t) => {
  const { player, open } = createLongSearch();
  const pages = [];
  for (const page of [1, 2, 3, 4]) {
    pages.push(await search(player, ["album", "track"], page, 20));
  }
  const all = pages.flatMap((p) => p.media);
  t.is(all.length, 70);
  t.is(new Set(all.map((i) => i.title)).size, 70);
  t.true(pages.every((p) => p.pagination.count === 70));
  for (const index of [0, 25, 44, 45, 59, 69]) {
    t.is(await open(all[index]!), all[index]!.title);
  }
});

test("search paging: another query, and a first page, search again", async (t) => {
  const { player, requests } = createLongSearch();
  const query = (text: string, page: number) =>
    player.search({
      query: text,
      filter: { media_classes: ["album"] },
      paging: new uc.Paging(page, 20)
    }) as Promise<uc.SearchResult>;
  await query("love", 1);
  const other = await query("blue", 2);
  t.is(other.media[0]?.title, "blue album 21");
  t.deepEqual(await requests(() => query("blue", 1)), ["browse", "load", "browse", "load"]);
});

test("search paging: a lost browse session is searched again", async (t) => {
  const { fake, player, open } = createLongSearch();
  await search(player, ["album"], 1, 20);
  fake.sessions.clear();
  const page2 = await search(player, ["album"], 2, 20);
  t.is(page2.media[0]?.title, "love album 21");
  t.is(await open(page2.media[0]!), "love album 21");
});

test("parseSearchMediaType: search items carry the media class of the search in the media type", (t) => {
  t.deepEqual(parseSearchMediaType("search"), { mediaType: "search", mediaClass: undefined });
  t.deepEqual(parseSearchMediaType(searchMediaType("album")), {
    mediaType: "search:album",
    mediaClass: "album"
  });
  for (const other of ["library", "track", "path", "search:unknown", "search:", "", undefined, null, 5]) {
    t.is(parseSearchMediaType(other), undefined, String(other));
  }
});

test("search without a media class filter is unchanged: top result and categories", async (t) => {
  const { player } = createSearchPlayer();
  for (const filter of [undefined, []]) {
    const res = await search(player, filter);
    t.deepEqual(
      res.media.map((m) => m.title),
      ["love (top result)", "Artists", "Albums", "Tracks"]
    );
    t.true(res.media.every((m) => m.media_type === "search"));
  }
});

test("search limited to one media class returns the items of that category", async (t) => {
  const { player } = createSearchPlayer();
  const res = await search(player, ["album"]);
  t.deepEqual(
    res.media.map((m) => m.title),
    ["love album 1", "love album 2", "love album 3"]
  );
  t.true(res.media.every((m) => m.media_class === "album" && m.media_type === "search:album"));
  t.is(res.pagination.limit, 3);
  t.is(res.pagination.count, 3);

  // a category without results, and classes which are not supported
  t.deepEqual((await search(player, ["composer"])).media, []);
  t.is((await search(player, ["composer"])).pagination.count, 0);
  t.deepEqual((await search(player, ["video"])).media, []);
  t.deepEqual(
    (await search(player, ["video", "artist"])).media.map((m) => m.title),
    ["love artist 1", "love artist 2"]
  );
});

test("search limited to several media classes: combined list in the requested order with paging", async (t) => {
  const { player } = createSearchPlayer();
  const all = await search(player, ["track", "artist", "album", "track"]);
  t.deepEqual(
    all.media.map((m) => m.media_class),
    ["track", "track", "track", "track", "artist", "artist", "album", "album", "album"]
  );
  t.is(all.pagination.count, 9);

  const titles = all.media.map((m) => m.title);
  const page1 = await search(player, ["track", "artist", "album"], 1, 5);
  const page2 = await search(player, ["track", "artist", "album"], 2, 5);
  t.deepEqual(
    page1.media.map((m) => m.title),
    titles.slice(0, 5)
  );
  t.deepEqual(
    page2.media.map((m) => m.title),
    titles.slice(5)
  );
  t.is(page1.pagination.count, 9);
  t.is(page2.pagination.limit, 4);
  t.is((await search(player, ["track", "artist", "album"], 3, 5)).media.length, 0);
});

test("results of several media classes stay usable: each class has its own browse session", async (t) => {
  const { fake, service, player } = createSearchPlayer();
  const res = await search(player, ["album", "track"]);
  const album = res.media.find((m) => m.title === "love album 2")!;
  const track = res.media.find((m) => m.title === "love track 3")!;

  // browse into an album found before the tracks were searched
  const browsed = (await player.browse({
    media_id: album.media_id,
    media_type: album.media_type,
    paging: new uc.Paging(1, 10)
  })) as uc.BrowseResult;
  t.true(browsed instanceof uc.BrowseResult);
  t.is(browsed.media?.title, "love album 2");
  // child items keep the media type, so they are browsed and played in the same session
  t.true((browsed.media?.items ?? []).every((m) => m.media_type === "search:album"));

  // play a track, then an album of the category searched first: both item keys are still valid
  for (const item of [track, res.media.find((m) => m.title === "love album 3")!]) {
    const session = parseSearchMediaType(item.media_type)!;
    t.is(
      await service.playItemById("zone-1", item.media_id, "search", browseSessionKey("zone-1", session.mediaClass)),
      uc.StatusCodes.Ok,
      item.title
    );
  }
  t.deepEqual(
    fake.executed.map((e) => `${e.session} ${e.title}`),
    ["search|uc-zone-1-track Play Now", "search|uc-zone-1-album Play Now"]
  );

  // without the session of the media class the item key is not valid
  t.is(await service.playItemById("zone-1", track.media_id, "search"), uc.StatusCodes.BadRequest);
});

test("playItemById: an album of a search result is wrapped in a list with a single item", async (t) => {
  const fake = new FakeRoonBrowse(0);
  // as returned by a Roon Core: Albums → album (list) → album (list) → Play Album (action_list)
  fake.searchResult = (query) => [
    list("Albums", [
      list(`${query} album`, [playable(`${query} album`)]),
      list("Other", [list("a", []), list("b", [])])
    ])
  ];
  const service = createService(fake);
  const player = createPlayer(service);
  const res = await search(player, ["album"]);
  const [album, other] = res.media;
  const session = parseSearchMediaType(album!.media_type)!;

  t.is(
    await service.playItemById("zone-1", album!.media_id, "search", browseSessionKey("zone-1", session.mediaClass)),
    uc.StatusCodes.Ok
  );
  t.deepEqual(
    fake.executed.map((e) => e.title),
    ["Play Now"]
  );
  // a list with several lists is still not playable
  const again = await search(player, ["album"]);
  t.is(other?.title, "Other");
  t.is(
    await service.playItemById(
      "zone-1",
      again.media[1]!.media_id,
      "search",
      browseSessionKey("zone-1", session.mediaClass)
    ),
    uc.StatusCodes.ServerError
  );
});

test("playing an item for which Roon returns a message or nothing doesn't play another item", async (t) => {
  // the response for an unavailable item, and the recorded one for an item without a function
  const message = { action: "message", message: "Track is not available", is_error: true } as const;
  for (const answer of [message, { action: "none" } as const]) {
    // the first item of the open list could be played
    const unavailable = { ...playable("Unavailable"), answer };
    const brokenActions = list("Broken Actions", [{ ...list("Play Album", [], "action_list"), answer }]);
    const fake = new FakeRoonBrowse(1, list("Explore", [playable("Harvest"), unavailable, brokenActions]));
    const service = createService(fake);
    const { items } = (await service.browseAndLoad(
      { hierarchy: "browse", pop_all: true },
      0,
      100
    )) as BrowseAndLoadResult;
    for (const title of ["Unavailable", "Broken Actions"]) {
      const key = items.find((item) => item.title === title)!.item_key!;
      t.is(await service.playItemById("zone-1", key), uc.StatusCodes.ServerError, `${title} ${answer.action}`);
      t.is(await service.playItemByPath("zone-1", [title]), uc.StatusCodes.ServerError, `${title} ${answer.action}`);
    }
    t.deepEqual(fake.executed, []);
  }
});

test("a play action which fails with a message is reported as an error", async (t) => {
  const failing: Node = {
    ...action("Play Now"),
    answer: { action: "message", message: "Playback failed", is_error: true }
  };
  const info: Node = { ...action("Play Now"), answer: { action: "message", message: "Added", is_error: false } };
  const album = (title: string, play: Node) => list(title, [list("Play Album", [play], "action_list")]);
  const service = createService(
    new FakeRoonBrowse(1, list("Explore", [album("Failing", failing), album("Info", info)]))
  );
  for (const [title, status] of [
    ["Failing", uc.StatusCodes.ServerError],
    ["Info", uc.StatusCodes.Ok]
  ] as const) {
    const { items } = (await service.browseAndLoad(
      { hierarchy: "browse", pop_all: true },
      0,
      100
    )) as BrowseAndLoadResult;
    const key = items.find((item) => item.title === title)!.item_key!;
    t.is(await service.playItemById("zone-1", key), status, title);
    t.is(await service.playItemByPath("zone-1", [title]), status, title);
  }
});
