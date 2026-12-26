import RoonApiBrowse from "node-roon-api-browse";
import type {
  Item,
  List,
  RoonApiBrowseHierarchy,
  RoonApiBrowseLoadOptions,
  RoonApiBrowseLoadResponse,
  RoonApiBrowseOptions,
  RoonApiBrowseResponse
} from "node-roon-api-browse";
import type { RoonImageOptions } from "node-roon-api-image";
import { StatusCodes } from "@unfoldedcircle/integration-api";
import log from "./loggers.js";
import { mapRoonErrorToStatusCode } from "./util.js";
import { SEARCH_CATEGORIES } from "./search-categories.js";

const PAGE_SIZE = 100;
/**
 * Page size for scanning a list for a path element. A Roon Core returns 1000 items about as fast as 100 (measured:
 * ~35 ms vs. ~15 ms), so a large list is resolved with a tenth of the requests.
 */
const PATH_SCAN_PAGE_SIZE = 1000;
/** Maximum number of remembered item positions for path resolution. */
const PATH_INDEX_CACHE_SIZE = 500;

/** Default timeout for a single Roon browse or load request. */
export const BROWSE_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Roon browse session used for path-based operations.
 *
 * Path resolution always starts with `pop_all`. Running it in its own session keeps the browse position and the item
 * keys of the interactive sessions intact, see `browseSessionKey`. Item keys are only valid in the session that
 * returned them, so key-based operations must stay in the session of the entity.
 */
export const PATH_SESSION_KEY = "uc-path";

/** Options of a search. */
export interface SearchSessionOptions {
  /** Zone or output ID to refine the search. */
  zoneId?: string;
  /** Roon browse session. The same session must be used to browse or play the returned items. */
  multiSessionKey?: string;
}

/** Result of a browse operation followed by loading the items of the resulting list. */
export interface BrowseAndLoadResult {
  list: List;
  items: Item[];
}

/** A list which is open in a Roon browse session. */
interface OpenList {
  /** Item key the list was opened with. Undefined for the root list. */
  itemKey: string | undefined;
  /** Search string of the root list of a search. */
  input?: string;
  list: List;
}

/** The actions of a list which were returned by a browse operation, e.g. live radio stations. */
interface ListActions {
  /** Item key the list was opened with. */
  itemKey: string;
  /** Title and position in the list by item key. */
  items: Map<string, { title: string; index: number }>;
}

/**
 * What is known about the browse sessions of a Roon Core.
 *
 * Roon keeps the browse sessions of an extension if the connection is lost: the state must be reused for the next
 * connection to the same Core, otherwise lists which are still open are opened again and get new item keys.
 */
export class BrowseState {
  /** Position of path elements in their list, as found by the last path resolution. Key: hierarchy and path. */
  readonly pathIndexCache = new Map<string, number>();
  /** Open lists of each Roon browse session, indexed by their level. Key: hierarchy and multi session key. */
  readonly openLists = new Map<string, (OpenList | undefined)[]>();
  /** Actions of the last list with actions in each Roon browse session. Key: hierarchy and multi session key. */
  readonly listActions = new Map<string, ListActions>();
}

/**
 * Wrap a callback based Roon request in a promise that is rejected if the callback is not called in time.
 *
 * A late callback after the timeout is ignored.
 */
function roonRequest<T>(invoke: (cb: (err: string | false, result: T) => void) => void, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timeout")), timeoutMs);
    try {
      invoke((err, result) => {
        clearTimeout(timer);
        if (err) {
          reject(new Error(err));
        } else {
          resolve(result);
        }
      });
    } catch (e: unknown) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

/**
 * Check the result of a play action.
 *
 * @throws {Error} If Roon returned an error message instead of executing the action.
 */
function checkMessage(result: RoonApiBrowseResponse) {
  if (result.action === "message") {
    if (result.is_error) {
      throw new Error(`Roon returned: ${result.message}`);
    }
    log.info("Roon returned: %s", result.message);
  }
}

/**
 * Check that browsing an item opened a list, e.g. with its play actions.
 *
 * Roon can also return a message, or nothing for an item without a function. The list which was open before stays open
 * in this case: loading it would return the items of another list, and something else would be played.
 *
 * @throws {Error} If no list was opened.
 */
function expectList(result: RoonApiBrowseResponse | undefined) {
  if (result && result.action !== "list") {
    throw new Error(`Roon returned ${result.message ? `'${result.message}'` : `'${result.action}'`} instead of a list`);
  }
}

/**
 * Wrapper around the Roon browse API.
 *
 * The Roon browse API is stateful: `browse` moves a cursor in a server-side session and `load` reads from wherever the
 * cursor is. All multi-step operations therefore run exclusively, one after the other, so that concurrent requests
 * can't move the cursor of each other.
 */
export class BrowseService {
  private queue: Promise<unknown> = Promise.resolve();
  /** Browse sessions which are known to exist on the Roon Core since this connection was established. */
  private readonly knownSessions = new Set<string>();

  constructor(
    private browseApi: RoonApiBrowse,
    private imageConfig: RoonImageOptions,
    private coreIp: string,
    private roonPort: number,
    private requestTimeoutMs: number = BROWSE_REQUEST_TIMEOUT_MS,
    private readonly state: BrowseState = new BrowseState()
  ) {}

  /**
   * Run the given operation after all previously queued operations have finished.
   *
   * Not re-entrant: an exclusive operation must not call another exclusive public method, use the internal helpers.
   */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Single Roon browse request. Not serialized: only use within an exclusive operation.
   *
   * @param opts Roon browse options.
   * @param isAction The item key is a play action: Roon executes it and returns to the list containing the played item.
   */
  private async browse(opts: RoonApiBrowseOptions, isAction = false): Promise<RoonApiBrowseResponse> {
    if (opts.item_key) {
      await this.verifySession(opts);
    }
    const response = await roonRequest<RoonApiBrowseResponse>(
      (cb) => this.browseApi.browse(opts, cb),
      this.requestTimeoutMs
    );
    const session = sessionId(opts);
    this.knownSessions.add(session);
    if (response?.action === "list" && response.list) {
      const level = response.list.level;
      // the lists below the returned one have been closed by Roon
      const lists = (this.state.openLists.get(session) ?? []).slice(0, level + 1);
      // An executed action returns to a list which is still open: it keeps the item key it was opened with. An item can
      // only open a list below the root, so the root list returned for an item is also the result of an action.
      if (!isAction && !(opts.item_key && level === 0)) {
        lists[level] = { itemKey: opts.item_key, input: opts.input, list: response.list };
      }
      this.state.openLists.set(session, lists);
    }
    return response;
  }

  /**
   * Make sure that the browse session of an item key exists on the Roon Core.
   *
   * The sessions are gone after a restart of the Core. Browsing an item key in a session which doesn't exist is not an
   * error: Roon creates the session and returns the root list, the same response as for a started radio station. Only a
   * load request reports a missing session. Once a session exists, unknown item keys are rejected.
   *
   * @throws Error `InvalidItemKey` if the session doesn't exist.
   */
  private async verifySession(opts: RoonApiBrowseOptions) {
    const session = sessionId(opts);
    if (this.knownSessions.has(session)) {
      return;
    }
    try {
      await this.load({
        hierarchy: opts.hierarchy,
        multi_session_key: opts.multi_session_key,
        level: 0,
        offset: 0,
        count: 1
      });
    } catch (e: unknown) {
      if (e instanceof Error && e.message === "SessionNotFound") {
        log.debug("Browse session '%s' doesn't exist anymore", session);
        this.state.openLists.delete(session);
        this.state.listActions.delete(session);
        throw new Error("InvalidItemKey");
      }
      throw e;
    }
    this.knownSessions.add(session);
  }

  /**
   * Single Roon load request. Not serialized: only use within an exclusive operation.
   */
  private load(opts: RoonApiBrowseLoadOptions): Promise<RoonApiBrowseLoadResponse> {
    return roonRequest((cb) => this.browseApi.load(opts, cb), this.requestTimeoutMs);
  }

  /**
   * Browse to a list and load a page of its items.
   *
   * The first page opens the list. Further pages are loaded from the open list: Roon creates new item keys every time
   * a list is opened, and the keys of the pages which were already returned would no longer be valid.
   *
   * @param opts Roon browse options, e.g. an `item_key` or `pop_all` to go to the root.
   * @param offset Offset of the first item to load, 0-based.
   * @param count Number of items to load.
   * @throws Error if Roon returns an error, the request times out or the browse operation doesn't return a list.
   */
  browseAndLoad(opts: RoonApiBrowseOptions, offset: number, count: number): Promise<BrowseAndLoadResult> {
    return this.exclusive(async () => {
      const result =
        (offset > 0 ? await this.loadFromOpenList(opts, offset, count) : undefined) ??
        (await this.browseAndLoadInternal(opts, offset, count));
      this.rememberActions(opts, offset, result.items);
      return result;
    });
  }

  /**
   * Remember the actions of a list, e.g. the stations of a live radio list.
   *
   * Playing a station closes its list, and the item keys which were already returned are no longer valid. See
   * {@link replayAction}.
   */
  private rememberActions(opts: RoonApiBrowseOptions, offset: number, items: Item[]) {
    if (!opts.item_key || !items.some((item) => item.hint === "action")) {
      return;
    }
    const session = sessionId(opts);
    let actions = this.state.listActions.get(session);
    if (actions?.itemKey !== opts.item_key) {
      actions = { itemKey: opts.item_key, items: new Map() };
      this.state.listActions.set(session, actions);
    }
    for (const [i, item] of items.entries()) {
      if (item.hint === "action" && item.item_key) {
        actions.items.set(item.item_key, { title: item.title, index: offset + i });
      }
    }
  }

  /**
   * Execute an action of a list which has been closed: open the list again and execute the action with the same title.
   *
   * Not serialized: only use within an exclusive operation.
   *
   * @param opts Roon browse options with the item key of the action, which is no longer valid.
   * @returns The browse response of the action, or undefined if the item key doesn't belong to a known action or the
   *          action is no longer in the list.
   */
  private async replayAction(opts: RoonApiBrowseOptions): Promise<RoonApiBrowseResponse | undefined> {
    const actions = this.state.listActions.get(sessionId(opts));
    const action = actions?.items.get(opts.item_key ?? "");
    if (!actions || !action) {
      return undefined;
    }
    log.debug("List of action '%s' is closed, opening it again", action.title);
    const { list, items } = await this.browseAndLoadInternal(
      { hierarchy: opts.hierarchy, multi_session_key: opts.multi_session_key, item_key: actions.itemKey },
      0,
      PATH_SCAN_PAGE_SIZE
    );
    // titles are not unique: prefer the item at the same position
    const matches = (item: Item | undefined) => item?.hint === "action" && item.title === action.title;
    const item = matches(items[action.index]) ? items[action.index] : items.find(matches);
    if (!item?.item_key) {
      log.warn("Action '%s' not found in list '%s'", action.title, list.title);
      return undefined;
    }
    return this.browse({ ...opts, item_key: item.item_key });
  }

  /**
   * Load a page of a list which is still open in the browse session, without opening it again.
   *
   * @returns The list and items, or undefined if the list is not open anymore and must be opened again.
   */
  private async loadFromOpenList(
    opts: RoonApiBrowseOptions,
    offset: number,
    count: number
  ): Promise<BrowseAndLoadResult | undefined> {
    const open = this.state.openLists.get(sessionId(opts))?.find((entry) => entry && entry.itemKey === opts.item_key);
    return open ? this.loadPage(opts, open, offset, count) : undefined;
  }

  /**
   * Load a page of a search result which is still open in the browse session, without searching again.
   *
   * Searching again creates new item keys, also for the same search string: the keys of the pages which were already
   * returned would no longer be valid.
   *
   * @param opts The browse session of the search.
   * @param query The search string.
   * @param category Title of the search category, or undefined for the top level of the search result.
   * @returns The list and items, or undefined if the search result is not open anymore.
   */
  private async loadFromOpenSearch(
    opts: RoonApiBrowseOptions,
    query: string,
    category: string | undefined,
    offset: number,
    count: number
  ): Promise<BrowseAndLoadResult | undefined> {
    const lists = this.state.openLists.get(sessionId(opts));
    const open = category === undefined ? lists?.[0] : lists?.[1];
    if (!open || lists?.[0]?.input !== query || (category !== undefined && open.list.title !== category)) {
      return undefined;
    }
    return this.loadPage(opts, open, offset, count);
  }

  /**
   * Load a page of an open list.
   *
   * @returns The list and items, or undefined if the list is not open anymore or has changed.
   */
  private async loadPage(
    opts: RoonApiBrowseOptions,
    open: OpenList,
    offset: number,
    count: number
  ): Promise<BrowseAndLoadResult | undefined> {
    const { level, title, count: total } = open.list;
    if (count <= 0 || offset >= total) {
      return { list: open.list, items: [] };
    }
    try {
      const result = await this.load({
        hierarchy: opts.hierarchy,
        multi_session_key: opts.multi_session_key,
        level,
        offset,
        count
      });
      // Roon can close a list on its own, e.g. after an action: make sure that it's still the same one
      if (result.list?.level === level && result.list.title === title && result.list.count === total) {
        log.debug("Browse result detail from open list: %j", result);
        return { list: result.list, items: result.items ?? [] };
      }
      log.debug("List '%s' has changed, opening it again", title);
    } catch (e: unknown) {
      log.debug("List '%s' can't be continued, opening it again: %s", title, e);
    }
    return undefined;
  }

  /**
   * Browse to a list identified by a path of item titles and load a page of its items.
   *
   * Runs in the dedicated path session.
   *
   * @param path The path to browse. An empty path is the root of the `browse` hierarchy.
   * @param offset Offset of the first item to load, 0-based.
   * @param count Number of items to load.
   * @returns The list and items, or a status code if the path could not be resolved.
   * @throws Error if Roon returns an error, the request times out or the browse operation doesn't return a list.
   */
  browsePathAndLoad(path: string[], offset: number, count: number): Promise<BrowseAndLoadResult | StatusCodes> {
    return this.exclusive(async () => {
      const hierarchy = "browse";
      let opts: RoonApiBrowseOptions;
      if (path.length === 0) {
        opts = { hierarchy, multi_session_key: PATH_SESSION_KEY, pop_all: true };
      } else {
        const resolved = await this.resolvePath(path, hierarchy, PATH_SESSION_KEY);
        if (typeof resolved !== "string") {
          return resolved;
        }
        opts = { hierarchy, multi_session_key: PATH_SESSION_KEY, item_key: resolved };
      }
      return this.browseAndLoadInternal(opts, offset, count);
    });
  }

  private async browseAndLoadInternal(
    opts: RoonApiBrowseOptions,
    offset: number,
    count: number
  ): Promise<BrowseAndLoadResult> {
    const header = await this.browse(opts);
    if (header.action !== "list" || !header.list) {
      throw new Error(`Unexpected browse response. Action: ${header.action}`);
    }
    log.debug("Browse result header: %j", header);

    const loadResult = await this.load({
      hierarchy: opts.hierarchy,
      multi_session_key: opts.multi_session_key,
      offset,
      count
    });
    log.debug("Browse result detail: %j", loadResult);

    return { list: header.list, items: loadResult.items ?? [] };
  }

  /**
   * Resolves a media key from a path.
   *
   * @param {string[]} path - The path to resolve. For example, ["Library", "Artists", "Pink Floyd"]
   * @param {RoonApiBrowseHierarchy} hierarchy - The hierarchy to search in.
   * @param {string} [zoneId] - Optional zone ID.
   * @returns {Promise<string | StatusCodes>} - The resolved media key or a status code.
   *          The media key is only valid in the path browse session (multi_session_key {@link PATH_SESSION_KEY}).
   */
  resolveMediaKeyFromPath(
    path: string[],
    hierarchy: RoonApiBrowseHierarchy,
    zoneId?: string
  ): Promise<string | StatusCodes> {
    return this.exclusive(() => this.resolvePath(path, hierarchy, PATH_SESSION_KEY, zoneId));
  }

  /**
   * Resolve a media key from a path. Not serialized: only use within an exclusive operation.
   *
   * The returned item key is only valid in the given browse session!
   */
  private async resolvePath(
    path: string[],
    hierarchy: RoonApiBrowseHierarchy,
    multiSessionKey: string | undefined,
    zoneId?: string
  ): Promise<string | StatusCodes> {
    const item = await this.resolvePathItem(path, hierarchy, multiSessionKey, zoneId);
    if (typeof item === "number") {
      return item;
    }
    if (!item.item_key) {
      return item.hint === "action" ? StatusCodes.Ok : StatusCodes.NotFound;
    }
    return item.item_key;
  }

  /**
   * Resolve the item at the end of a path. Not serialized: only use within an exclusive operation.
   *
   * Path traversal stops at the first item with hint `action`: an action can't be browsed further, browsing its item
   * key executes it (e.g. a live radio station starts playing).
   *
   * The item key of the returned item is only valid in the given browse session!
   */
  private async resolvePathItem(
    path: string[],
    hierarchy: RoonApiBrowseHierarchy,
    multiSessionKey: string | undefined,
    zoneId?: string
  ): Promise<Item | StatusCodes> {
    try {
      let totalCount = 0;
      let browseOptions: RoonApiBrowseOptions = {
        hierarchy,
        multi_session_key: multiSessionKey,
        pop_all: true,
        zone_or_output_id: zoneId
      };

      let browseResult = await this.browse(browseOptions);
      if (browseResult.list) {
        totalCount = browseResult.list.count;
      }

      let items: Item[] = [];
      let lastFoundItem: Item | undefined;

      for (const [level, element] of path.entries()) {
        let found: Item | undefined;
        let searched = 0;

        log.debug(`Looking for: ${element}`);

        // A path stored in a button mapping is resolved again and again: try the position where the element was found
        // the last time. The title is verified, so a changed library only costs the additional request.
        const cacheKey = JSON.stringify([hierarchy, ...path.slice(0, level + 1)]);
        const cachedIndex = this.state.pathIndexCache.get(cacheKey);
        if (cachedIndex !== undefined) {
          if (cachedIndex < totalCount) {
            const loadResult = await this.load({
              hierarchy,
              multi_session_key: multiSessionKey,
              offset: cachedIndex,
              count: 1
            });
            const item = loadResult.items?.[0];
            if (item?.title === element) {
              found = item;
            }
          }
          if (!found) {
            this.state.pathIndexCache.delete(cacheKey);
          }
        }

        while (searched < totalCount && !found) {
          const loadResult = await this.load({
            hierarchy,
            multi_session_key: multiSessionKey,
            offset: searched,
            count: PATH_SCAN_PAGE_SIZE
          });

          items = loadResult.items ?? [];
          for (const item of items) {
            if (item.title === element) {
              found = item;
              this.rememberPathIndex(cacheKey, searched);
              break;
            }
            searched++;
          }

          if (items.length === 0) {
            break;
          }
        }

        if (!found) {
          log.error(`Could not find media path element '${element}' in ${items.map((i) => i.title).join(", ")}`);
          return StatusCodes.NotFound;
        }

        lastFoundItem = found;

        if (found.hint === "action") {
          // If we found an action while traversing the path, we can't browse further.
          // In the context of playItemByPath, this is already a success.
          log.info(`Found action while traversing path: ${found.title}.`);
          return found;
        }

        if (!found.item_key) {
          log.error(`Found item '${element}' but it has no item_key`);
          return StatusCodes.ServerError;
        }

        // Browse into the found item
        browseOptions = {
          hierarchy,
          multi_session_key: multiSessionKey,
          item_key: found.item_key,
          zone_or_output_id: zoneId
        };

        browseResult = await this.browse(browseOptions);
        if (browseResult.list) {
          totalCount = browseResult.list.count;
        } else {
          log.error(`Exception trying to resolve media path: browse into '${element}' did not return a list`);
          return StatusCodes.ServerError;
        }
      }

      if (!lastFoundItem?.item_key) {
        return StatusCodes.NotFound;
      }

      return lastFoundItem;
    } catch (e: unknown) {
      log.error(`Error resolving path ${JSON.stringify(path)}: ${e}`);
      return mapRoonErrorToStatusCode(e);
    }
  }

  /**
   * Remember the position of a path element in its list. The oldest entry is dropped if the cache is full.
   */
  private rememberPathIndex(cacheKey: string, index: number) {
    this.state.pathIndexCache.delete(cacheKey);
    if (this.state.pathIndexCache.size >= PATH_INDEX_CACHE_SIZE) {
      const oldest = this.state.pathIndexCache.keys().next().value;
      if (oldest !== undefined) {
        this.state.pathIndexCache.delete(oldest);
      }
    }
    this.state.pathIndexCache.set(cacheKey, index);
  }

  buildImageUrl(imageKey: string): string {
    const { width, height, scale, format } = this.imageConfig;
    return `http://${this.coreIp}:${this.roonPort}/api/image/${imageKey}?scale=${scale}&width=${width}&height=${height}&format=${encodeURIComponent(format || "image/jpeg")}`;
  }

  /**
   * Plays a media item by its unique identifier.
   * This method interacts with the browse service to locate and initiate playback of the specified item.
   *
   * Logic from <https://github.com/pavoni/pyroon/blob/master/roonapi/roonapi.py>
   *
   * @param zoneId The zone ID to play the media in.
   * @param {string} mediaId - The unique identifier of the media item to play.
   * @param {RoonApiBrowseHierarchy} hierarchy - Optional hierarchy key if the item wasn't retrieved from a browse operation. Defaults to "browse".
   * @param multiSessionKey The browse session the item was returned from.
   * @param action The title of the Roon play action, e.g. "Queue". Leave blank for the first one, the Roon default.
   *               Ignored for an item which is an action itself, e.g. a live radio station.
   * @return {Promise<StatusCodes>} The status of the playback operation.
   * - `StatusCodes.Ok` if playback is successfully initiated.
   * - `StatusCodes.BadRequest` if the requested ID is unsupported or invalid.
   * - `StatusCodes.NotFound` if the requested ID could not be found, or if the item doesn't have the play action.
   * - `StatusCodes.ServiceUnavailable` if the browse service is not available.
   * - `StatusCodes.ServerError` if an unexpected error occurs during the operation.
   */
  playItemById(
    zoneId: string,
    mediaId: string,
    hierarchy: RoonApiBrowseHierarchy = "browse",
    multiSessionKey?: string,
    action?: string
  ): Promise<StatusCodes> {
    // Item keys are only valid in the session they were returned from
    return this.exclusive(() => this.playItemByIdInternal(zoneId, mediaId, hierarchy, multiSessionKey, action));
  }

  private async playItemByIdInternal(
    zoneId: string,
    mediaId: string,
    hierarchy: RoonApiBrowseHierarchy,
    multiSessionKey?: string,
    action?: string
  ): Promise<StatusCodes> {
    log.info(`Playing item by ID: ${mediaId}`);
    try {
      // Initial browse call
      const browseOptions: RoonApiBrowseOptions = {
        hierarchy,
        multi_session_key: multiSessionKey,
        item_key: mediaId,
        zone_or_output_id: zoneId
      };
      let browseResult: RoonApiBrowseResponse;
      try {
        browseResult = await this.browse(browseOptions);
      } catch (e: unknown) {
        // Playing a radio station closes the station list: the other stations shown on the Remote have old item keys
        const replayed =
          e instanceof Error && e.message === "InvalidItemKey" ? await this.replayAction(browseOptions) : undefined;
        if (!replayed) {
          throw e;
        }
        browseResult = replayed;
      }

      expectList(browseResult);

      // For Radio the above load starts play - so catch this and return
      if (browseResult?.list?.level === 0) {
        log.info("Initial load started playback");
        return StatusCodes.Ok;
      }

      if (!browseResult) {
        log.error(`Playback requested of unsupported id: ${mediaId}`);
        return StatusCodes.BadRequest;
      }

      // Load items at the current level
      let loadResult = await this.load({
        hierarchy,
        multi_session_key: multiSessionKey,
        offset: 0,
        count: 1
      });

      if (!loadResult.items || loadResult.items.length === 0) {
        log.error(`No items found for id: ${mediaId}`);
        return StatusCodes.NotFound;
      }

      let firstItem = loadResult.items[0];
      if (!firstItem) {
        log.error(`No items found for id: ${mediaId}`);
        return StatusCodes.NotFound;
      }
      if (isMessageList(browseResult.list, loadResult.items)) {
        log.warn(`Can't play '${browseResult.list?.title}', Roon returned: ${firstItem.title}`);
        return StatusCodes.NotFound;
      }
      let hint = effectiveHint(firstItem, browseResult.list);

      // An album of a search result is a list with the album as its only item: the play actions are one level deeper.
      if (hint === "list" && browseResult.list?.count === 1 && firstItem.item_key) {
        log.debug("Item %s contains a single list '%s': looking for the play action there", mediaId, firstItem.title);
        browseResult = await this.browse({
          hierarchy,
          multi_session_key: multiSessionKey,
          item_key: firstItem.item_key,
          zone_or_output_id: zoneId
        });
        expectList(browseResult);
        loadResult = await this.load({
          hierarchy,
          multi_session_key: multiSessionKey,
          offset: 0,
          count: 1
        });
        firstItem = loadResult.items?.[0];
        if (!firstItem) {
          log.error(`No items found for id: ${mediaId}`);
          return StatusCodes.NotFound;
        }
        hint = effectiveHint(firstItem, browseResult.list);
      }

      if (hint !== "action" && hint !== "action_list") {
        log.error(
          `Playback requested but item is a list, not a playable action or action_list id: ${mediaId} (hint: ${hint})`
        );
        return StatusCodes.ServerError;
      }

      if (hint === "action_list") {
        browseResult = await this.browse({
          hierarchy,
          multi_session_key: multiSessionKey,
          item_key: firstItem.item_key,
          zone_or_output_id: zoneId
        });
        expectList(browseResult);

        if (!browseResult) {
          log.error(`Playback requested of unsupported id: ${mediaId}`);
          return StatusCodes.BadRequest;
        }

        loadResult = await this.load({
          hierarchy,
          multi_session_key: multiSessionKey,
          offset: 0,
          count: 1
        });

        firstItem = loadResult.items?.[0];
        if (!firstItem) {
          log.error(`No items found for id: ${mediaId}`);
          return StatusCodes.NotFound;
        }
        hint = effectiveHint(firstItem, browseResult.list);
      }

      if (hint !== "action") {
        log.error(
          `Playback requested but item does not have a playable action id: ${mediaId}, ${JSON.stringify(browseResult)}`
        );
        return StatusCodes.BadRequest;
      }

      let playAction = loadResult.items?.[0];
      if (action && playAction?.title !== action) {
        // only the first action is loaded so far
        const { items = [] } = await this.load({
          hierarchy,
          multi_session_key: multiSessionKey,
          offset: 0,
          count: PAGE_SIZE
        });
        playAction = items.find((item) => item.title === action);
        if (!playAction) {
          // e.g. artists and tags: don't start playback if the item should be added to the queue
          log.warn(`Could not find play action '${action}' in ${items.map((i) => i.title).join(", ")}`);
          return StatusCodes.NotFound;
        }
      }
      if (!playAction) {
        log.error(`No play action found for id: ${mediaId}`);
        return StatusCodes.BadRequest;
      }
      log.info(`'${playAction.title}' for '${JSON.stringify(browseResult)}'`);

      const execResult = await this.browse(
        {
          hierarchy,
          multi_session_key: multiSessionKey,
          item_key: playAction.item_key,
          zone_or_output_id: zoneId
        },
        true
      );

      if (!execResult) {
        log.error(`Playback requested of unsupported id: ${mediaId}`);
        return StatusCodes.BadRequest;
      }
      checkMessage(execResult);

      return StatusCodes.Ok;
    } catch (e: unknown) {
      log.error(`Error playing id ${mediaId}: ${e}`);
      return mapRoonErrorToStatusCode(e);
    }
  }

  /**
   * Play the media specified by a path.
   *
   * Logic from <https://github.com/pavoni/pyroon/blob/master/roonapi/roonapi.py>
   *
   * @param zoneId The zone ID to play the media in.
   * @param path A list allowing Roon to find the media
   *             e.g. ["Library", "Artists", "Neil Young", "Harvest"] or ["My Live Radio", "BBC Radio 4"]
   * @param action The roon action to take to play the media - leave blank to choose the roon default
   *               e.g. "Play Now", "Queue" or "Start Radio"
   * @return {Promise<StatusCodes>} The status of the playback operation.
   * - `StatusCodes.Ok` if playback is successfully initiated.
   * - `StatusCodes.BadRequest` if the requested ID is unsupported or invalid.
   * - `StatusCodes.NotFound` if the requested media patch could not be found.
   * - `StatusCodes.ServiceUnavailable` if the browse service is not available.
   * - `StatusCodes.ServerError` if an unexpected error occurs during the operation.
   */
  playItemByPath(zoneId: string, path: string[], action?: string): Promise<StatusCodes> {
    return this.exclusive(() => this.playItemByPathInternal(zoneId, path, action));
  }

  private async playItemByPathInternal(zoneId: string, path: string[], action?: string): Promise<StatusCodes> {
    log.info(`Playing item by path: ${JSON.stringify(path)} (action: ${action ?? "default"})`);
    try {
      const hierarchy = "browse";
      const multiSessionKey = PATH_SESSION_KEY;
      // Must not call the exclusive resolveMediaKeyFromPath: we already hold the lock.
      const resolvedItem = await this.resolvePathItem(path, hierarchy, multiSessionKey, zoneId);

      if (typeof resolvedItem === "number") {
        return resolvedItem;
      }
      const resolved = resolvedItem.item_key;
      if (!resolved) {
        // same result as before for an action without an item key: nothing to execute
        return resolvedItem.hint === "action" ? StatusCodes.Ok : StatusCodes.NotFound;
      }

      const browseResult = await this.browse({
        hierarchy,
        multi_session_key: multiSessionKey,
        item_key: resolved,
        zone_or_output_id: zoneId
      });

      // The path ends at an action, e.g. a live radio station: browsing its item key already executed it and Roon
      // returns to the root list. There are no play actions to load (same as in playItemById).
      if (resolvedItem.hint === "action") {
        checkMessage(browseResult);
        if (action) {
          log.warn(`Play action '${action}' is not available for '${resolvedItem.title}': started playback`);
        }
        log.info(`Browsing into action '${resolvedItem.title}' started playback`);
        return StatusCodes.Ok;
      }

      if (!browseResult.list) {
        log.error("Exception trying to play media: browse into resolved item did not return a list");
        return StatusCodes.ServerError;
      }

      // Load items for the resolved level
      const loadResult = await this.load({
        hierarchy,
        multi_session_key: multiSessionKey,
        offset: 0,
        count: PAGE_SIZE
      });
      let items = loadResult.items ?? [];

      if (items.length === 0) {
        log.error("No items found at the end of the path");
        return StatusCodes.NotFound;
      }

      const firstItem = items[0];
      if (!firstItem) {
        log.error("First item is unexpectedly undefined");
        return StatusCodes.ServerError;
      }

      if (isMessageList(browseResult.list, items)) {
        log.warn(`Can't play '${browseResult.list.title}', Roon returned: ${firstItem.title}`);
        return StatusCodes.NotFound;
      }

      // First item should be the action/action_list for playing this item (eg Play Genre, Play Artist, Play Album)
      const firstHint = effectiveHint(firstItem, browseResult.list);
      if (firstHint !== "action_list" && firstHint !== "action") {
        log.error(
          `Found media does not have playable action_list hint='${firstItem.hint}' '${items.map((i) => i.title).join(", ")}'`
        );
        return StatusCodes.ServerError;
      }

      log.debug("Found playable item: %j", firstItem);

      const playHeader = firstItem.title;
      if (firstItem.hint === "action_list") {
        if (!firstItem.item_key) {
          log.error(`Action list item '${firstItem.title}' has no item_key`);
          return StatusCodes.ServerError;
        }

        expectList(
          await this.browse({
            hierarchy,
            multi_session_key: multiSessionKey,
            item_key: firstItem.item_key,
            zone_or_output_id: zoneId
          })
        );

        const loadResult = await this.load({
          hierarchy,
          multi_session_key: multiSessionKey,
          offset: 0,
          count: PAGE_SIZE
        });
        log.debug("Playable item load result: %j", loadResult);
        items = loadResult.items ?? [];
      }

      // We should now have play actions (eg Play Now, Add Next, Queue action, Start Radio)
      log.debug("Found %d play actions: %j", items.length, items);
      let takeAction: Item | undefined;
      if (!action) {
        takeAction = items[0];
      } else {
        takeAction = items.find((item) => item.title === action);
        if (!takeAction) {
          log.error(`Could not find play action '${action}' in ${items.map((i) => i.title).join(", ")}`);
          return StatusCodes.NotFound;
        }

        if (!takeAction.hint) {
          // pyroon logic:
          // "I think this is a roon API error - when playing a tag - there should be a hint here!
          //  so for now just ignore - and hope it's OK"
          log.debug(`No hint for action ${takeAction.title}`);
        } else if (takeAction.hint !== "action") {
          log.warn(`Found media does not have playable action ${takeAction.title} - ${takeAction.hint}`);
          return StatusCodes.NotFound;
        }
      }

      if (!takeAction || !takeAction.item_key) {
        log.error("No valid play action found");
        return StatusCodes.ServerError;
      }

      log.info(`Play action was '${playHeader}' / '${takeAction.title}'`);

      checkMessage(
        await this.browse({
          hierarchy,
          multi_session_key: multiSessionKey,
          item_key: takeAction.item_key,
          zone_or_output_id: zoneId
        })
      );

      return StatusCodes.Ok;
    } catch (e: unknown) {
      log.error(`Error playing path ${JSON.stringify(path)}: ${e}`);
      return mapRoonErrorToStatusCode(e);
    }
  }

  /**
   * Performs a full-text search based on the given query and parameters.
   *
   * A search without hits returns an empty result: Roon returns a single display-only item (e.g. "No Results") instead.
   *
   * @param {string} query - The search string to query.
   * @param {number} offset - The offset for pagination purposes, specifying the starting index of results. 0-based.
   * @param {number} count - The number of items to retrieve for each search.
   * @param {Object} options - Additional options to customize the search behavior.
   * @return A promise that resolves to the search result list header and the requested page of result items, or a
   *         status code indicating an error.
   */
  fullTextSearch(
    query: string,
    offset: number,
    count: number,
    options: SearchSessionOptions = {}
  ): Promise<BrowseAndLoadResult | StatusCodes> {
    return this.exclusive(() => this.fullTextSearchInternal(query, offset, count, options));
  }

  /**
   * Search and return the results of one category, e.g. all albums matching the query.
   *
   * Several classes can only be used at the same time if each search has its own browse session.
   *
   * @param query The search string.
   * @param mediaClass The media class, one of {@link SEARCH_CATEGORIES}.
   * @param offset Offset of the first item to load within the category, 0-based.
   * @param count Number of items to load. With 0 only the number of results is determined.
   * @param options Zone and browse session.
   * @return The category list with the total number of results in `list.count`, and the loaded items. An unknown media
   *         class or a search without results in the category returns an empty list.
   */
  searchCategory(
    query: string,
    mediaClass: string,
    offset: number,
    count: number,
    options: SearchSessionOptions = {}
  ): Promise<BrowseAndLoadResult | StatusCodes> {
    return this.exclusive(() => this.searchCategoryInternal(query, mediaClass, offset, count, options));
  }

  private async searchCategoryInternal(
    query: string,
    mediaClass: string,
    offset: number,
    count: number,
    { zoneId, multiSessionKey }: SearchSessionOptions
  ): Promise<BrowseAndLoadResult | StatusCodes> {
    const hierarchy = "search";
    const categoryTitle = SEARCH_CATEGORIES[mediaClass];
    const empty: BrowseAndLoadResult = { list: { title: categoryTitle ?? "", count: 0, level: 1 }, items: [] };
    if (!categoryTitle) {
      return empty;
    }
    log.info(`Hierarchy search: ${query} (${categoryTitle})`);
    if (offset > 0) {
      const session = { hierarchy, multi_session_key: multiSessionKey } as const;
      const page = await this.loadFromOpenSearch(session, query, categoryTitle, offset, count);
      if (page) {
        return page;
      }
    }

    const response = await this.browse({
      hierarchy,
      multi_session_key: multiSessionKey,
      zone_or_output_id: zoneId,
      pop_all: true,
      input: query
    });
    if (response.action !== "list" || !response.list) {
      log.warn("Unexpected search action:", response.action);
      return StatusCodes.ServerError;
    }

    // the categories are on the first level of the search result, after the top result
    const topLevel = await this.load({
      hierarchy,
      multi_session_key: multiSessionKey,
      level: 0,
      offset: 0,
      count: PAGE_SIZE
    });
    const category = (topLevel.items ?? []).find((item) => item.title === categoryTitle && item.hint === "list");
    if (!category?.item_key) {
      log.debug("No search results in category %s", categoryTitle);
      return empty;
    }

    const header = await this.browse({ hierarchy, multi_session_key: multiSessionKey, item_key: category.item_key });
    if (header.action !== "list" || !header.list) {
      log.warn("Unexpected response browsing search category %s: %s", categoryTitle, header.action);
      return StatusCodes.ServerError;
    }
    if (count <= 0 || offset >= header.list.count) {
      return { list: header.list, items: [] };
    }

    const loadResult = await this.load({ hierarchy, multi_session_key: multiSessionKey, offset, count });
    return { list: header.list, items: loadResult.items ?? [] };
  }

  private async fullTextSearchInternal(
    query: string,
    offset: number,
    count: number,
    { zoneId, multiSessionKey }: SearchSessionOptions
  ): Promise<BrowseAndLoadResult | StatusCodes> {
    const hierarchy = "search";
    log.info(`Hierarchy search: ${query}`);
    if (offset > 0) {
      const session = { hierarchy, multi_session_key: multiSessionKey } as const;
      const page = await this.loadFromOpenSearch(session, query, undefined, offset, count);
      if (page) {
        return page;
      }
    }
    // Start a fresh search session
    const response = await this.browse({
      hierarchy,
      multi_session_key: multiSessionKey,
      zone_or_output_id: zoneId,
      pop_all: true,
      input: query
    });

    // For a successful search, Roon responds with action "list"
    if (response.action !== "list" || !response.list) {
      log.warn("Unexpected search action:", response.action);
      return StatusCodes.ServerError;
    }
    log.debug("Search result header: %j", response.list);

    // Load top‑level search results
    const loadResponse = await this.load({
      hierarchy,
      multi_session_key: multiSessionKey,
      level: 0,
      offset,
      count
    });

    // Depending on Roon version, you may see sections like:
    // "Top Result", "Artists", "Albums", "Tracks", etc.
    const items = loadResponse.items ?? [];
    log.debug("Search result items: %j", items);

    const list = response.list;
    const first = items[0];
    if (offset === 0 && items.length === 1 && first && !isActionable(first)) {
      log.debug("Search without results: %s", first.title);
      return { list: { ...list, count: 0 }, items: [] };
    }

    return { list, items };
  }
}

/** Identifier of the Roon browse session used by a request. */
function sessionId(opts: RoonApiBrowseOptions): string {
  return `${opts.hierarchy}|${opts.multi_session_key ?? ""}`;
}

/**
 * True if a list only contains a message instead of items.
 *
 * Roon returns a single item "Not Found" without a hint for a smart playlist with tracks: the Roon API doesn't support
 * smart playlists. The item has an item key, but browsing it does nothing.
 */
export function isMessageList(list: List | undefined, items: Item[] | undefined): boolean {
  return list?.count === 1 && list.hint !== "action_list" && items?.length === 1 && !items[0]?.hint;
}

/**
 * The hint of an item in a list.
 *
 * Roon returns the play actions of a tag without a hint: an item with an item key in an action list is an action.
 */
function effectiveHint(item: Item, list: List | undefined): Item["hint"] {
  return item.hint || (list?.hint === "action_list" && item.item_key ? "action" : item.hint);
}

/** True if the item has an item key and a hint that allows browsing into it or playing it. */
function isActionable(item: Item): boolean {
  return !!item.item_key && (item.hint === "list" || item.hint === "action" || item.hint === "action_list");
}
