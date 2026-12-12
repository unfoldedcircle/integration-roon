import test from "ava";
import * as uc from "@unfoldedcircle/integration-api";
import type RoonApiBrowse from "node-roon-api-browse";
import type {
  Item,
  RoonApiBrowseLoadOptions,
  RoonApiBrowseOptions,
  RoonApiBrowseResponse,
  RoonBrowseCallback,
  RoonLoadCallback
} from "node-roon-api-browse";
import { BrowseService, PATH_SESSION_KEY } from "../src/roon-browse.js";
import { RoonMediaPlayer, type RoonDriver } from "../src/media-player.js";

const NO_ERROR: string | false = false;
const INVALID_ITEM_KEY: string | false = "InvalidItemKey";

// --- Fake stateful Roon browse API ----------------------------------------------------------------------------------

interface Node {
  title: string;
  hint: "list" | "action" | "action_list";
  children?: Node[];
}

const list = (title: string, children: Node[], hint: "list" | "action_list" = "list"): Node => ({
  title,
  hint,
  children
});
const action = (title: string): Node => ({ title, hint: "action" });
const playable = (title: string): Node =>
  list(title, [list(`Play ${title}`, [action("Play Now"), action("Queue")], "action_list")]);

const TREE: Node = list("Explore", [
  list("Library", [list("Albums", [playable("Harvest"), playable("Animals")]), list("Artists", [])]),
  list("Playlists", [playable("Road Trip"), playable("Chill")]),
  list("My Live Radio", [action("BBC Radio 1"), action("Radio Swiss Jazz")]),
  list("Genres", [list("Electronic", []), list("Pop/Rock", []), list("Jazz", [])])
]);

interface Session {
  stack: Node[];
  keys: Map<string, Node>;
}

interface ExecutedAction {
  session: string;
  zone?: string;
  title: string;
}

/**
 * Minimal model of the Roon browse API: a browse session per hierarchy and `multi_session_key`, `browse` moves the
 * session cursor, `load` reads the items at the cursor. Item keys are only valid in the session that returned them.
 *
 * Every request completes after `delayMs`, state changes are applied when the request completes. Requests for item
 * keys in `hangOn` never call back.
 */
class FakeRoonBrowse {
  readonly sessions = new Map<string, Session>();
  readonly executed: ExecutedAction[] = [];
  readonly requests: { type: "browse" | "load"; session: string }[] = [];
  readonly hangOn = new Set<string>();
  private keyCounter = 0;

  constructor(private delayMs = 5) {}

  private session(hierarchy: string, multiSessionKey?: string): [string, Session] {
    const name = `${hierarchy}|${multiSessionKey ?? ""}`;
    let session = this.sessions.get(name);
    if (!session) {
      session = { stack: [hierarchy === "search" ? list("Search", []) : TREE], keys: new Map() };
      this.sessions.set(name, session);
    }
    return [name, session];
  }

  browse(opts: RoonApiBrowseOptions, cb: RoonBrowseCallback) {
    const [name, session] = this.session(opts.hierarchy, opts.multi_session_key);
    this.requests.push({ type: "browse", session: name });
    if (opts.item_key && this.hangOn.has(opts.item_key)) {
      return;
    }
    setTimeout(() => {
      if (opts.pop_all) {
        session.stack = [session.stack[0]!];
        if (opts.input !== undefined) {
          session.stack[0] = list(
            `Search: ${opts.input}`,
            [1, 2, 3].map((i) => playable(`${opts.input} ${i}`))
          );
        }
      } else if (opts.item_key) {
        const node = session.keys.get(opts.item_key);
        if (!node) {
          cb(INVALID_ITEM_KEY, undefined as unknown as RoonApiBrowseResponse);
          return;
        }
        if (node.hint === "action") {
          this.executed.push({ session: name, zone: opts.zone_or_output_id, title: node.title });
          cb(NO_ERROR, { action: "none" });
          return;
        }
        session.stack.push(node);
      }
      const top = session.stack[session.stack.length - 1]!;
      cb(NO_ERROR, {
        action: "list",
        list: { title: top.title, count: top.children?.length ?? 0, level: session.stack.length - 1 }
      });
    }, this.delayMs);
  }

  load(opts: RoonApiBrowseLoadOptions, cb: RoonLoadCallback) {
    const [name, session] = this.session(opts.hierarchy, opts.multi_session_key);
    this.requests.push({ type: "load", session: name });
    setTimeout(() => {
      const level = opts.level ?? session.stack.length - 1;
      const node = session.stack[level]!;
      const offset = opts.offset ?? 0;
      const count = opts.count ?? 100;
      const items: Item[] = (node.children ?? []).slice(offset, offset + count).map((child) => {
        const key = `${++this.keyCounter}`;
        session.keys.set(key, child);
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
          resolve(new Map(result.items.map((i) => [i.title, i.item_key!])));
        });
      });
    });
  }
}

function createService(fake: FakeRoonBrowse, timeoutMs?: number): BrowseService {
  return new BrowseService(fake as unknown as RoonApiBrowse, { scale: "fit" }, "127.0.0.1", 9330, timeoutMs);
}

function createPlayer(browseService: BrowseService): RoonMediaPlayer {
  const driver: RoonDriver = {
    roonPaired: true,
    roonTransport: null,
    browseService,
    getDefaultZoneOutput: () => undefined,
    setEntityState: () => {}
  };
  return new RoonMediaPlayer("zone-1", "Living Room", {}, driver);
}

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
          resolve(result.items.map((i) => i.title))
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
  const rootItems = (root as uc.BrowseResult).media!.items!;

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

test("path operations use a dedicated session and keep the default session intact", async (t) => {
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
  const defaultRequests = fake.requests.filter((r) => r.session === "browse|").length;
  t.is(defaultRequests, 3 * 2); // browse + load for: root, Library, Albums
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
  t.true(Array.isArray(results));
  const first = (results as Item[])[0]!;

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
