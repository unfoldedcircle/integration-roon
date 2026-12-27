/**
 * Media player entity for the Roon integration.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import * as uc from "@unfoldedcircle/integration-api";
import { KnownMediaClass, KnownMediaContentType, SearchResult } from "@unfoldedcircle/integration-api";
import { type MediaContentType } from "@unfoldedcircle/integration-api";
import log from "./loggers.js";

import type { ControlAction, LoopSetting, Output, SourceControl } from "node-roon-api";
import RoonApiTransport from "node-roon-api-transport";
import type { Item, RoonApiBrowseHierarchy, RoonApiBrowseOptions } from "node-roon-api-browse";
import { type BrowseAndLoadResult, type BrowseService, isMessageList } from "./roon-browse.js";
import { browseSessionKey, SEARCH_CATEGORIES } from "./search-categories.js";
import {
  createMediaPath,
  mapRoonErrorToStatusCode,
  MAX_MEDIA_ID_LENGTH,
  roonCall,
  type RoonCallback,
  splitMediaPath
} from "./util.js";
import type { OutputVolumes } from "./output-volume.js";
import { volumeRange } from "./volume.js";
import { MediaPositionTracker } from "./media-position.js";
import { isGroupCommand, type SpeakerGroups } from "./speaker-groups.js";
import { fetchQueue, MAX_QUEUE_ITEMS, playFromHere, type QueueItem } from "./roon-queue.js";

/** Play entries and actions of Roon: the Remote has its own play function. */
const ACTION_TITLES: ReadonlySet<string> = new Set([
  "Play Album",
  "Play Artist",
  "Play Playlist",
  "Play Composer",
  "Play Genre",
  "Play Now",
  "Play From Here",
  "Queue",
  "Start Radio",
  "Add Next",
  "Play Radio",
  "Play Work",
  "Play Tag"
]);

/** Search entries: the Remote has its own search function. */
const SEARCH_TITLES: ReadonlySet<string> = new Set(["Search", "Search Tidal", "Search Qobuz"]);

/**
 * Roon entries which are not shown on the Remote.
 *
 * The title alone is not enough, music can have the same one: an album or artist is a list, a track has a subtitle with
 * its artist. Search entries always have an input prompt, and the settings are at the top level only.
 */
function isHiddenItem(item: Item, isRootNavigation: boolean): boolean {
  if (ACTION_TITLES.has(item.title)) {
    return item.hint !== "list" && !item.subtitle;
  }
  if (SEARCH_TITLES.has(item.title)) {
    return !!item.input_prompt;
  }
  return isRootNavigation && item.title === "Settings";
}

/** Media type of items returned by a search: their item keys belong to the Roon `search` hierarchy. */
const SEARCH_MEDIA_TYPE = "search";
/** Prefix of the media type of items returned by a search limited to a media class, e.g. `search:album`. */
const SEARCH_CLASS_MEDIA_TYPE_PREFIX = `${SEARCH_MEDIA_TYPE}:`;

/** Media type of the play queue and its items: the media ID of an item is its Roon queue item ID. */
export const QUEUE_MEDIA_TYPE = "queue";
/** Media ID of the play queue in the root of the media browser. */
export const QUEUE_MEDIA_ID = "queue";
/** Title of the play queue in the media browser. Like the Roon browse titles, it is not translated. */
const QUEUE_TITLE = "Queue";

/**
 * Media type for the items of a search limited to a media class.
 *
 * The media class is part of the media type, because the item keys are only valid in the browse session of that class.
 */
export function searchMediaType(mediaClass: string): MediaContentType {
  return `${SEARCH_CLASS_MEDIA_TYPE_PREFIX}${mediaClass}`;
}

/**
 * Get the search a media item was returned from, from its media type.
 *
 * @param mediaType The media type of the item, as returned in a browse or search result.
 * @return `undefined` if the item doesn't come from a search. Otherwise, the media type to use for child items, and
 *         the media class of the search, which is `undefined` for a search without a media class. Both are required
 *         for the browse session, see {@link browseSessionKey}.
 */
export function parseSearchMediaType(
  mediaType: unknown
): { mediaType: MediaContentType; mediaClass: string | undefined } | undefined {
  if (mediaType === SEARCH_MEDIA_TYPE) {
    return { mediaType: SEARCH_MEDIA_TYPE, mediaClass: undefined };
  }
  if (typeof mediaType === "string" && mediaType.startsWith(SEARCH_CLASS_MEDIA_TYPE_PREFIX)) {
    const mediaClass = mediaType.substring(SEARCH_CLASS_MEDIA_TYPE_PREFIX.length);
    if (mediaClass in SEARCH_CATEGORIES) {
      return { mediaType, mediaClass };
    }
  }
  return undefined;
}

/**
 * Additional media-player commands, announced in the `simple_commands` entity option.
 *
 * Simple commands have no parameters and a defined result, which makes them usable in activity sequences and macros
 * where a toggle command isn't. Names: upper case, max 20 characters, see the media-player entity documentation.
 */
export enum SimpleCommands {
  /** Start playback. Unlike `play_pause` this never pauses. */
  Play = "PLAY",
  /** Pause playback. Unlike `play_pause` this never starts playback. */
  Pause = "PAUSE",
  /** Enable Roon Radio for the zone: Roon continues with similar music when the queue ends. */
  RoonRadioOn = "ROON_RADIO_ON",
  /** Disable Roon Radio for the zone: playback stops when the queue ends. */
  RoonRadioOff = "ROON_RADIO_OFF",
  /** Pause all zones of the Roon Core. */
  PauseAll = "PAUSE_ALL",
  /** Mute all outputs of the Roon Core. */
  MuteAll = "MUTE_ALL",
  /** Unmute all outputs of the Roon Core. */
  UnmuteAll = "UNMUTE_ALL"
}

/**
 * Interface for the Roon driver that the MediaPlayer needs to interact with.
 * This avoids circular dependencies.
 */
export interface RoonDriver {
  readonly roonPaired: boolean;
  readonly roonTransport: RoonApiTransport | null;
  readonly browseService: BrowseService | null;
  /** Speaker groups and playback transfer. */
  readonly speakerGroups: SpeakerGroups;
  /** The output of a media player, or undefined if it isn't bound to an output. */
  outputIdOfPlayer(entityId: string): string | undefined;
  getDefaultZoneOutput(zoneId: string): Output | undefined;
  /**
   * The other outputs in the zone of an entity, if its output is currently grouped with other outputs.
   */
  getGroupedOutputs(entityId: string): Output[];
  /**
   * Volume up / down and mute change all outputs of a grouped zone, like the volume keyboard shortcuts in the Roon apps.
   * false or not set: only the output of the entity, as configured in the setup.
   */
  readonly groupVolume?: boolean;
  /**
   * The Roon `zone_or_output_id` to address the zone of an entity in transport and browse requests.
   *
   * This is the output the entity is bound to: Roon resolves it to the zone currently containing the output, which
   * keeps working if the output is grouped with other outputs. Falls back to the entity ID (the configured zone ID).
   */
  getZoneOrOutputId(entityId: string): string;
  /** The number of items in the play queue of an entity, as reported by Roon. */
  getQueueLength?(entityId: string): number | undefined;
  setEntityState(entityId: string, state: uc.MediaPlayerStates): void;
  /** Volume changes of all outputs. */
  readonly outputVolumes: OutputVolumes;
}

/**
 * Convert Remote Two/3 repeat mode to Roon loop setting.
 *
 * @param repeat The repeat mode from Remote Two/3.
 * @returns The corresponding Roon loop setting, or `undefined` if the repeat mode is not supported.
 */
export function getLoopMode(repeat: unknown): LoopSetting | undefined {
  switch (repeat) {
    case uc.RepeatMode.Off:
      return "disabled";
    case uc.RepeatMode.All:
      return "loop";
    case uc.RepeatMode.One:
      return "loop_one";
    default:
      return undefined;
  }
}

/** Maximum time until a device has to report that it is switched on, if Roon answers with an error. */
const SWITCH_ON_TIMEOUT_MS = 2000;

/**
 * Find the source control of an output that can be used for power on / standby.
 *
 * Same condition as the power state logic in `mediaPlayerAttributesFromZone`: the control must support standby
 * and its status must not be `indeterminate`.
 *
 * @param output The Roon output.
 * @returns The first usable source control, or `undefined` if there is none.
 */
export function findStandbyControl(output: Output | undefined): SourceControl | undefined {
  return output?.source_controls?.find((source) => source.supports_standby && source.status !== "indeterminate");
}

/**
 * Parse the `media_position` parameter of the seek command.
 *
 * @returns The position in seconds, or `undefined` if the parameter is missing or not a finite number >= 0.
 */
export function parseSeekPosition(value: unknown): number | undefined {
  let position: number;
  if (typeof value === "number") {
    position = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    position = Number(value);
  } else {
    return undefined;
  }
  return Number.isFinite(position) && position >= 0 ? position : undefined;
}

/** Max length of the BrowseMediaItem `title`, `subtitle`, `artist` and `album` fields. */
const MAX_TEXT_LENGTH = 255;
/** Max length of the BrowseMediaItem `thumbnail` field. */
const MAX_THUMBNAIL_LENGTH = 32768;

/**
 * Cut a string to the given max length in Unicode code points (JSON schema `maxLength` semantics).
 * Unlike `String.slice`, this never splits a surrogate pair.
 */
export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text; // UTF-16 length is >= code point count
  }
  return Array.from(text).slice(0, maxLength).join("");
}

/**
 * BrowseMediaItem requires a non-empty title, but Roon returns empty titles for e.g. albums without an album tag.
 * Without a fallback, a single such item fails the whole browse page.
 */
export function displayTitle(title: string | null | undefined): string {
  return truncate(title?.trim() || "-", MAX_TEXT_LENGTH);
}

/**
 * Optional BrowseMediaItem text fields must be omitted or contain at least one character.
 * Roon returns empty strings for e.g. live radio stations without a location (subtitle: "") or `null`.
 */
export function optionalText(text: string | null | undefined, maxLength: number = MAX_TEXT_LENGTH): string | undefined {
  const trimmed = text?.trim();
  return trimmed ? truncate(trimmed, maxLength) : undefined;
}

/**
 * Title of the Roon play action for the `action` parameter of the play media command.
 *
 * Roon doesn't offer all actions for every item: artists, composers, genres and tags only have "Shuffle" and
 * "Start Radio".
 *
 * @return undefined for the default action of the item, which is also used for an unknown action.
 */
function roonPlayAction(action: unknown): string | undefined {
  switch (action) {
    case uc.KnownMediaPlayAction.PlayNext:
      return "Add Next";
    case uc.KnownMediaPlayAction.AddToQueue:
      return "Queue";
    case uc.KnownMediaPlayAction.PlayNow:
    case undefined:
    case null:
    case "":
      return undefined;
    default:
      log.warn(`Ignoring unsupported play action: ${action}`);
      return undefined;
  }
}

/** Commands which have no effect while Roon changes the group of the player. */
const PLAYBACK_COMMANDS: ReadonlySet<string> = new Set([
  uc.MediaPlayerCommands.On,
  uc.MediaPlayerCommands.Off,
  uc.MediaPlayerCommands.Toggle,
  uc.MediaPlayerCommands.PlayPause,
  uc.MediaPlayerCommands.Stop,
  uc.MediaPlayerCommands.Next,
  uc.MediaPlayerCommands.Previous,
  uc.MediaPlayerCommands.Seek,
  uc.MediaPlayerCommands.PlayMedia,
  SimpleCommands.Play,
  SimpleCommands.Pause
]);

export class RoonMediaPlayer extends uc.MediaPlayer {
  /** Playback commands which wait for a running group change. */
  private readonly waitingCommands: { cmdId: string; params: uc.EntityCommandParams | undefined }[] = [];
  /** Decides when the media position is reported to the Remote. */
  readonly positionTracker = new MediaPositionTracker();
  private _supportsStandby = false;

  constructor(
    zoneId: string,
    name: uc.EntityName,
    params: uc.MediaPlayerParams,
    private readonly roonDriver: RoonDriver
  ) {
    super(zoneId, name, params);
  }

  /** The Roon `zone_or_output_id` addressing the zone this entity currently belongs to. */
  private get zoneOrOutputId(): string {
    return this.roonDriver.getZoneOrOutputId(this.id);
  }

  /**
   * Updates the standby support flag based on Roon zone data.
   *
   * Only used for logging: `on` / `off` look up the source control on the current default output.
   *
   * @param supportsStandby true if the media player supports standby.
   */
  updateStandbySupport(supportsStandby: boolean) {
    this._supportsStandby = supportsStandby;
  }

  async command(cmdId: string, params?: uc.EntityCommandParams): Promise<uc.StatusCodes> {
    if (!this.roonDriver.roonPaired) {
      log.error(`Roon is not paired. Not executing command ${cmdId}`);
      this.roonDriver.outputVolumes.clear();
      this.roonDriver.setEntityState(this.id, uc.MediaPlayerStates.Unavailable);
      return uc.StatusCodes.ServiceUnavailable;
    }

    if (!this.roonDriver.roonTransport) {
      log.error(`RoonTransport is not initialized. Not executing command ${cmdId}`);
      this.roonDriver.outputVolumes.clear();
      this.roonDriver.setEntityState(this.id, uc.MediaPlayerStates.Unavailable);
      return uc.StatusCodes.ServiceUnavailable;
    }

    log.info("Command: %s %s", cmdId, params ? JSON.stringify(params) : "");

    if (isGroupCommand(cmdId)) {
      return await this.roonDriver.speakerGroups.command(this.roonDriver.outputIdOfPlayer(this.id), cmdId, params);
    }
    if (PLAYBACK_COMMANDS.has(cmdId) && this.waitForGroupChange(cmdId, params)) {
      return uc.StatusCodes.Ok;
    }
    return await this.execute(cmdId, params);
  }

  /**
   * Hold back a playback command while the group of this player is being changed, see `SpeakerGroups.waitForChange`.
   *
   * The command is acknowledged right away, otherwise the Remote could report a timeout.
   *
   * @return false if the command can be executed now.
   */
  private waitForGroupChange(cmdId: string, params: uc.EntityCommandParams | undefined): boolean {
    const last = this.waitingCommands.at(-1);
    if (!last) {
      const changed = this.roonDriver.speakerGroups.waitForChange(this.roonDriver.outputIdOfPlayer(this.id));
      if (!changed) {
        return false;
      }
      changed.then(() => this.executeWaitingCommands());
    } else if (
      last.cmdId === cmdId &&
      cmdId !== uc.MediaPlayerCommands.Next &&
      cmdId !== uc.MediaPlayerCommands.Previous &&
      JSON.stringify(last.params) === JSON.stringify(params)
    ) {
      // the button was pressed again because nothing happened yet: play / pause twice would do nothing
      return true;
    }
    log.info("Command %s waits for the running group change", cmdId);
    this.waitingCommands.push({ cmdId, params });
    return true;
  }

  private async executeWaitingCommands() {
    // a command is removed after its execution: new ones must not overtake it
    for (let next = this.waitingCommands[0]; next; next = this.waitingCommands[0]) {
      const status =
        this.roonDriver.roonPaired && this.roonDriver.roonTransport
          ? await this.execute(next.cmdId, next.params)
          : uc.StatusCodes.ServiceUnavailable;
      if (status !== uc.StatusCodes.Ok) {
        log.warn("Command %s failed after a group change: %s", next.cmdId, status);
      }
      this.waitingCommands.shift();
    }
  }

  private async execute(cmdId: string, params?: uc.EntityCommandParams): Promise<uc.StatusCodes> {
    try {
      switch (cmdId) {
        case uc.MediaPlayerCommands.On:
          return await this.powerOn();

        case uc.MediaPlayerCommands.Off:
          return await this.powerOff();

        case uc.MediaPlayerCommands.Toggle: {
          return await this.execute(this.isSwitchedOff() ? uc.MediaPlayerCommands.On : uc.MediaPlayerCommands.Off);
        }
        case uc.MediaPlayerCommands.Stop:
          return await this.roonControl("stop");

        case uc.MediaPlayerCommands.PlayPause:
          // Let Roon decide: the cached entity state might be stale
          return await this.roonControl("playpause");

        case uc.MediaPlayerCommands.Next:
          return await this.roonControl("next");

        case uc.MediaPlayerCommands.Previous:
          return await this.roonControl("previous");

        case uc.MediaPlayerCommands.Volume: {
          if (typeof params?.volume !== "number" || params.volume < 0 || params.volume > 100) {
            log.warn(`Volume parameter is not a valid number: ${params?.volume}`);
            return uc.StatusCodes.BadRequest;
          }
          return this.setVolume(params.volume);
        }
        case uc.MediaPlayerCommands.VolumeUp:
          return this.stepVolume(1);

        case uc.MediaPlayerCommands.VolumeDown:
          return this.stepVolume(-1);

        case uc.MediaPlayerCommands.MuteToggle:
          return await this.mute(this.isMuted() ? "unmute" : "mute");

        case uc.MediaPlayerCommands.Mute:
          return await this.mute("mute");

        case uc.MediaPlayerCommands.Unmute:
          return await this.mute("unmute");

        case uc.MediaPlayerCommands.Seek: {
          const position = parseSeekPosition(params?.media_position);
          if (position === undefined) {
            log.warn(`Seek parameter media_position is not a valid position: ${params?.media_position}`);
            return uc.StatusCodes.BadRequest;
          }
          if (this.attributes?.[uc.MediaPlayerAttributes.MediaType] === uc.KnownMediaContentType.Radio) {
            // Roon rejects the request with an error: answer right away
            log.info("Seek is not possible in a live stream: %s", this.id);
            return uc.StatusCodes.BadRequest;
          }
          return await this.transportCall("seek", (transport, cb) =>
            transport.seek(this.zoneOrOutputId, "absolute", position, cb)
          );
        }
        case uc.MediaPlayerCommands.Shuffle: {
          const shuffle = !!params?.shuffle;
          return await this.transportCall("shuffle", (transport, cb) =>
            transport.change_settings(this.zoneOrOutputId, { shuffle }, cb)
          );
        }
        case uc.MediaPlayerCommands.Repeat: {
          const loop = getLoopMode(params?.repeat);
          if (!loop) {
            log.warn(`Repeat parameter is not a valid repeat mode: ${params?.repeat}`);
            return uc.StatusCodes.BadRequest;
          }
          return await this.transportCall("repeat", (transport, cb) =>
            transport.change_settings(this.zoneOrOutputId, { loop }, cb)
          );
        }
        case uc.MediaPlayerCommands.PlayMedia: {
          if (typeof params?.media_id !== "string" || params.media_id === "") {
            log.warn(`Play media parameter media_id is missing or not a string: ${params?.media_id}`);
            return uc.StatusCodes.BadRequest;
          }
          const itemKey = params.media_id;
          const mediaType = params?.media_type as string;
          const playAction = roonPlayAction(params?.action);

          if (!this.roonDriver.browseService) {
            return uc.StatusCodes.ServiceUnavailable;
          }

          if (mediaType === QUEUE_MEDIA_TYPE) {
            return await this.playQueueItem(itemKey);
          }

          const searchItem = parseSearchMediaType(mediaType);
          if (mediaType === "library" || mediaType === "track" || searchItem) {
            // media_id is a roon browser id
            // Roon quirk: a media_id returned from a search requires matching hierarchy and browse session.
            const hierarchy: RoonApiBrowseHierarchy = searchItem ? "search" : "browse";

            return await this.roonDriver.browseService.playItemById(
              this.zoneOrOutputId,
              itemKey,
              hierarchy,
              browseSessionKey(this.id, searchItem?.mediaClass),
              playAction
            );
          } else {
            // media_id is a path matching the Roon menu structure
            const pathList = splitMediaPath(itemKey);
            return await this.roonDriver.browseService.playItemByPath(this.zoneOrOutputId, pathList, playAction);
          }
        }
        case SimpleCommands.Play:
          return await this.roonControl("play");

        case SimpleCommands.Pause:
          return await this.roonControl("pause");

        case SimpleCommands.RoonRadioOn:
        case SimpleCommands.RoonRadioOff: {
          const autoRadio = cmdId === SimpleCommands.RoonRadioOn;
          return await this.transportCall(cmdId, (transport, cb) =>
            transport.change_settings(this.zoneOrOutputId, { auto_radio: autoRadio }, cb)
          );
        }
        case SimpleCommands.PauseAll:
          return await this.transportCall(cmdId, (transport, cb) => transport.pause_all(cb));

        case SimpleCommands.MuteAll:
          return await this.transportCall(cmdId, (transport, cb) => transport.mute_all("mute", cb));

        case SimpleCommands.UnmuteAll:
          return await this.transportCall(cmdId, (transport, cb) => transport.mute_all("unmute", cb));

        default:
          log.warn(`Unknown entity command: ${cmdId}`);
          return uc.StatusCodes.BadRequest;
      }
    } catch (e: unknown) {
      log.error("Error executing command %s: %s", cmdId, e);
      return mapRoonErrorToStatusCode(e);
    }
  }

  async search(search: uc.SearchOptions): Promise<uc.StatusCodes | uc.SearchResult> {
    // Must never throw: an exception would become an unhandled promise rejection in the integration library.
    try {
      log.debug("Media search: %j", search);

      if (search.media_id !== undefined && search.media_id !== null && typeof search.media_id !== "string") {
        log.warn(`Invalid media_id in search request: ${typeof search.media_id}`);
        return uc.StatusCodes.BadRequest;
      }

      // Roon searching is a PITA. Anyone know how to get an item path back?
      if (search.stable_ids === true) {
        log.warn(`Stable IDs are not supported for media search: returning empty result`);
        return new SearchResult([], new uc.Pagination(search.paging.page, search.paging.limit, 0));
      }
      if (search.media_id || search.media_type) {
        log.warn(`Media ID and type are not supported for media search`);
      }

      if (typeof search.query !== "string") {
        log.warn(`Invalid query in search request: ${typeof search.query}`);
        return uc.StatusCodes.BadRequest;
      }

      if (!this.roonDriver.browseService) {
        return uc.StatusCodes.ServiceUnavailable;
      }

      const mediaClasses = this.searchFilterClasses(search.filter);
      if (mediaClasses) {
        return await this.searchMediaClasses(search, mediaClasses);
      }

      const result = await this.roonDriver.browseService.fullTextSearch(
        search.query,
        search.paging.offset,
        search.paging.limit,
        { multiSessionKey: browseSessionKey(this.id) }
      );
      if (typeof result === "number") {
        return result;
      }

      log.debug("Search results: %j", result);

      // The search hierarchy key has to be propagated, otherwise the result items can't be used for play or browse actions!
      const items = this.convertItems(result.items, {
        mediaType: "search",
        hierarchy: "search",
        listLevel: result.list.level
      });
      // Pagination: number of returned items and the total number of items in the search result list.
      return new SearchResult(items, new uc.Pagination(search.paging.page, items.length, result.list.count));
    } catch (e: unknown) {
      log.error(`Error searching: ${e}`);
      return mapRoonErrorToStatusCode(e);
    }
  }

  /**
   * The media classes of a search filter the search can be limited to.
   *
   * @return `undefined` if the search is not limited to media classes. Unsupported classes are ignored: the list is
   *         empty if only unsupported classes are requested.
   */
  private searchFilterClasses(filter: uc.SearchMediaFilter | undefined): string[] | undefined {
    const requested = filter?.media_classes;
    if (!Array.isArray(requested) || requested.length === 0) {
      return undefined;
    }
    const classes: string[] = [];
    for (const mediaClass of requested) {
      if (typeof mediaClass === "string" && mediaClass in SEARCH_CATEGORIES) {
        if (!classes.includes(mediaClass)) {
          classes.push(mediaClass);
        }
      } else {
        log.warn("Ignoring unsupported media class in search filter: %s", mediaClass);
      }
    }
    return classes;
  }

  /**
   * Search limited to media classes: the results of the corresponding Roon search categories, one after the other in
   * the order of the requested classes. Paging applies to the combined list.
   */
  private async searchMediaClasses(
    search: uc.SearchOptions,
    mediaClasses: string[]
  ): Promise<uc.StatusCodes | uc.SearchResult> {
    const browseService = this.roonDriver.browseService;
    if (!browseService) {
      return uc.StatusCodes.ServiceUnavailable;
    }

    const items: uc.BrowseMediaItem[] = [];
    let total = 0;
    let offset = search.paging.offset;
    let remaining = search.paging.limit;

    for (const mediaClass of mediaClasses) {
      // also query a category if the page is already complete: its number of results is part of the total count
      const result = await browseService.searchCategory(search.query, mediaClass, offset, remaining, {
        multiSessionKey: browseSessionKey(this.id, mediaClass)
      });
      if (typeof result === "number") {
        return result;
      }
      const converted = this.convertItems(result.items, {
        mediaType: searchMediaType(mediaClass),
        hierarchy: "search",
        listLevel: result.list.level,
        mediaClass
      });
      items.push(...converted);
      total += result.list.count;
      remaining = Math.max(0, remaining - result.items.length);
      offset = Math.max(0, offset - result.list.count);
    }

    return new SearchResult(items, new uc.Pagination(search.paging.page, items.length, total));
  }

  async browse(options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    // Must never throw: an exception would become an unhandled promise rejection in the integration library.
    try {
      log.debug("browse: %j", options);

      if (options.media_id !== undefined && options.media_id !== null && typeof options.media_id !== "string") {
        log.warn(`Invalid media_id in browse request: ${typeof options.media_id}`);
        return uc.StatusCodes.BadRequest;
      }

      // also without the media type: a Roon item key or a root path element is never "queue"
      if (options.media_type === QUEUE_MEDIA_TYPE || (options.media_id === QUEUE_MEDIA_ID && !options.stable_ids)) {
        return await this.browseQueue(options);
      }

      // Roon search does not support stable IDs
      if (options.stable_ids === true && options.media_type !== "search") {
        return await this.browseByPath(options);
      } else {
        return await this.browseByItemKey(options);
      }
    } catch (e: unknown) {
      log.error(`Error browsing: ${e}`);
      return mapRoonErrorToStatusCode(e);
    }
  }

  /**
   * Browse with the native Roon media key. This is the preferred way to browse Roon media.
   *
   * - The `media_id` is the native Roon media key.
   * - The `media_type` is a hint for the Roon hierarchy to use:
   *   - `search`: for the `search` hierarchy, e.g., browsing from a search result.
   *   - all other values: use `browse` hierarchy.
   */
  private async browseByItemKey(options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    if (!this.roonDriver.browseService) {
      log.warn(`Browse service not available`);
      return uc.StatusCodes.ServiceUnavailable;
    }

    let contentId;
    let browseOptions: RoonApiBrowseOptions;

    // Roon quirk: a media_id returned from a search requires matching hierarchy.
    // We only have two entry points for now: media browsing and searching.
    // Note: we also store other special media types in `media_type`, not only RoonApiBrowseHierarchy values!
    const searchItem = parseSearchMediaType(options.media_type);
    const hierarchy: RoonApiBrowseHierarchy = searchItem ? "search" : "browse";
    const mediaTypeOverride = searchItem?.mediaType;
    const multiSessionKey = browseSessionKey(this.id, searchItem?.mediaClass);

    if (!options.media_id) {
      // Reset browse stack to root
      browseOptions = {
        hierarchy,
        multi_session_key: multiSessionKey,
        pop_all: true
        // zone_or_output_id: this.id // zone is not required for browsing
      };
      contentId = "Explore"; // same as root title
    } else {
      browseOptions = {
        hierarchy,
        multi_session_key: multiSessionKey,
        item_key: options.media_id
      };
      contentId = options.media_id;
    }

    const browseService = this.roonDriver.browseService;
    const result = await this.executeBrowse(
      options,
      () => browseService.browseAndLoad(browseOptions, options.paging.offset, options.paging.limit),
      JSON.stringify(browseOptions),
      contentId,
      hierarchy,
      mediaTypeOverride
    );
    // The play queue is not part of the Roon browse hierarchy: offer it as the first entry of the root.
    if (
      !options.media_id &&
      hierarchy === "browse" &&
      options.paging.offset === 0 &&
      typeof result !== "number" &&
      result.media?.items
    ) {
      result.media.items.unshift(
        new uc.BrowseMediaItem(QUEUE_MEDIA_ID, QUEUE_TITLE, {
          media_class: KnownMediaClass.Playlist,
          media_type: QUEUE_MEDIA_TYPE,
          can_browse: true,
          can_play: false
        })
      );
      const count = result.pagination.count;
      return uc.BrowseResult.fromPaging(result.media, options.paging, typeof count === "number" ? count + 1 : count);
    }
    return result;
  }

  /**
   * Browse the play queue of the zone. The first item is the item which is playing.
   *
   * The queue is read-only: the Roon API has no requests to change it. An item can be played with `play_media`, which
   * continues playback from that item ("play from here").
   */
  private async browseQueue(options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    const transport = this.roonDriver.roonTransport;
    if (!transport) {
      return uc.StatusCodes.ServiceUnavailable;
    }
    // Roon always returns the queue from its start: a long queue takes more than a second
    const { offset, limit } = options.paging;
    const requested = Math.min(offset + limit, MAX_QUEUE_ITEMS);
    const queue = offset < MAX_QUEUE_ITEMS ? await fetchQueue(transport, this.zoneOrOutputId, requested) : [];
    const page = queue.slice(offset, offset + limit);
    // less than requested: this is the whole queue
    const count =
      offset < MAX_QUEUE_ITEMS && queue.length < requested
        ? queue.length
        : Math.min(Math.max(this.roonDriver.getQueueLength?.(this.id) ?? 0, queue.length), MAX_QUEUE_ITEMS);
    const items = page.map((item) => this.convertQueueItem(item));
    const browseItem = new uc.BrowseMediaItem(QUEUE_MEDIA_ID, QUEUE_TITLE, {
      media_class: KnownMediaClass.Playlist,
      media_type: QUEUE_MEDIA_TYPE,
      can_browse: true,
      can_play: false,
      items
    });
    return uc.BrowseResult.fromPaging(browseItem, options.paging, count);
  }

  private convertQueueItem(item: QueueItem): uc.BrowseMediaItem {
    const title = item.three_line?.line1 ?? item.two_line?.line1 ?? item.one_line?.line1;
    const artist = optionalText(item.three_line?.line2 ?? item.two_line?.line2);
    const thumbnail =
      item.image_key && this.roonDriver.browseService
        ? optionalText(this.roonDriver.browseService.buildImageUrl(item.image_key), MAX_THUMBNAIL_LENGTH)
        : undefined;
    return new uc.BrowseMediaItem(String(item.queue_item_id), displayTitle(title), {
      subtitle: artist,
      artist,
      album: optionalText(item.three_line?.line3),
      duration: typeof item.length === "number" && item.length > 0 ? item.length : undefined,
      media_class: KnownMediaClass.Track,
      media_type: QUEUE_MEDIA_TYPE,
      can_play: true,
      can_browse: false,
      thumbnail
    });
  }

  /**
   * Play a queue item: playback continues from that item.
   *
   * @param mediaId The media ID of a queue item returned by {@link browseQueue}.
   */
  private async playQueueItem(mediaId: string): Promise<uc.StatusCodes> {
    const queueItemId = Number(mediaId);
    if (!/^\d+$/.test(mediaId) || !Number.isSafeInteger(queueItemId)) {
      log.warn(`Play media parameter media_id is not a queue item: ${mediaId}`);
      return uc.StatusCodes.BadRequest;
    }
    const transport = this.roonDriver.roonTransport;
    if (!transport) {
      return uc.StatusCodes.ServiceUnavailable;
    }
    // Roon doesn't answer a request for an item which is no longer in the queue: check first
    const queue = await fetchQueue(transport, this.zoneOrOutputId);
    if (!queue.some((item) => item.queue_item_id === queueItemId)) {
      log.warn(`Queue item ${queueItemId} is no longer in the play queue of ${this.id}`);
      return uc.StatusCodes.NotFound;
    }
    await playFromHere(transport, this.zoneOrOutputId, queueItemId);
    return uc.StatusCodes.Ok;
  }

  /**
   * Browse with a path-based media key.
   *
   * This is a workaround to get stable media item identifiers for playback.
   * For example, mapping UI buttons to favorite albums, playlists, etc.
   *
   * Attention: this may lead to non-unique media IDs! The first match is used.
   *
   * - The `media_id` contains the media path. Each Roon level is represented by its title, levels separated by /
   * - The `media_type` is set to `path`.
   */
  private async browseByPath(options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    if (!this.roonDriver.browseService) {
      log.warn(`Browse service not available`);
      return uc.StatusCodes.ServiceUnavailable;
    }

    const browseService = this.roonDriver.browseService;
    const mediaTypeOverride = "path";

    if (!options.media_id) {
      options.media_id = ""; // empty path means root
    }
    // Empty path resets the browse stack to the root
    const path = options.media_id ? splitMediaPath(options.media_id) : [];
    // Child IDs are built on the parent path in the current format. A parent ID in the old quoted format can't be
    // extended as is: an escaped child title would switch the whole ID to the current format and break the quoted part.
    const parentPath = path.reduce((parent, title) => createMediaPath(parent, title), "");

    return this.executeBrowse(
      options,
      () => browseService.browsePathAndLoad(path, options.paging.offset, options.paging.limit),
      JSON.stringify(path),
      options.media_id,
      "browse",
      mediaTypeOverride,
      parentPath
    );
  }

  /**
   * Internal helper to execute a browse and load command and convert the result.
   *
   * @param options UC browse options.
   * @param browseAndLoad Function performing the Roon browse and load operation.
   * @param target Description of the browse target for logging.
   * @param contentId The content ID for the resulting browse item.
   * @param hierarchy The Roon browse hierarchy of the operation.
   * @param mediaType Optional media type override.
   * @param mediaPath Optional media path for path-based browsing.
   * @returns A browse result or an error status code.
   */
  private async executeBrowse(
    options: uc.BrowseOptions,
    browseAndLoad: () => Promise<BrowseAndLoadResult | uc.StatusCodes>,
    target: string,
    contentId: string,
    hierarchy: RoonApiBrowseHierarchy,
    mediaType?: MediaContentType,
    mediaPath?: string
  ): Promise<uc.StatusCodes | uc.BrowseResult> {
    const browseService = this.roonDriver.browseService;
    if (!browseService) {
      log.warn(`Browse service not available`);
      return uc.StatusCodes.ServiceUnavailable;
    }

    try {
      const result = await browseAndLoad();
      if (typeof result === "number") {
        return result;
      }

      const header = result.list;
      let totalCount = header.count;
      const title = displayTitle(header.title);

      const children = this.convertItems(result.items, {
        listImageId: header.image_key,
        mediaType,
        mediaPath,
        hierarchy,
        listLevel: header.level,
        displayOnly: isMessageList(header, result.items)
      });
      const browseItem = new uc.BrowseMediaItem(contentId, title, {
        subtitle: optionalText(header.subtitle),
        media_class: KnownMediaClass.Directory,
        media_type: mediaType,
        can_browse: children.length > 0,
        thumbnail: header.image_key
          ? optionalText(browseService.buildImageUrl(header.image_key), MAX_THUMBNAIL_LENGTH)
          : undefined,
        items: children
      });

      // best effort adjustment of the total count in containers where action items were filtered out in `convertItems`
      if (totalCount <= options.paging.limit && totalCount > children.length) {
        totalCount = children.length;
      }

      return uc.BrowseResult.fromPaging(browseItem, options.paging, totalCount);
    } catch (e: unknown) {
      log.error(`Error browsing ${target}: ${e}`);
      return mapRoonErrorToStatusCode(e);
    }
  }

  /**
   * Map Roon items to UC media items.
   *
   * - Items without an `item_key` and `header` items are display-only: not browsable, not playable, empty `media_id`.
   * - In path mode, items without a title or with a media path longer than the `media_id` limit can't be addressed.
   * - `can_play` is set for actions, action lists and list items, except for the root navigation level of the `browse`
   *   hierarchy (e.g. Library, Playlists, Genres, Settings): playing those fails because they are lists of lists.
   *
   * @param items Roon items to convert.
   * @param override Optional settings:
   *   - `listImageId`: image key of the containing list, used if an item has no image.
   *   - `mediaType`: media type to set for all items.
   *   - `mediaPath`: media path of the containing list. If set, path-based media IDs are created.
   *   - `hierarchy`: the Roon browse hierarchy of the items, default `browse`.
   *   - `listLevel`: the Roon browse level of the containing list.
   *   - `displayOnly`: the items have no click action, e.g. a message returned by Roon.
   *   - `mediaClass`: media class to set for all items, e.g. for the results of a search limited to a media class.
   */
  private convertItems(
    items: Item[],
    override?: {
      listImageId?: string;
      mediaType?: MediaContentType;
      mediaPath?: string;
      hierarchy?: RoonApiBrowseHierarchy;
      listLevel?: number;
      displayOnly?: boolean;
      mediaClass?: uc.MediaClass;
    }
  ): uc.BrowseMediaItem[] {
    const isRootNavigation = (override?.hierarchy ?? "browse") === "browse" && override?.listLevel === 0;
    return items
      .filter((item) => !isHiddenItem(item, isRootNavigation))
      .map((item) => {
        const title = displayTitle(item.title);
        const isPathBrowsing = typeof override?.mediaPath === "string";
        const hint = item.hint;
        const imageId = item.image_key || override?.listImageId;
        const thumbnail =
          imageId && this.roonDriver.browseService
            ? optionalText(this.roonDriver.browseService.buildImageUrl(imageId), MAX_THUMBNAIL_LENGTH)
            : undefined;

        // A header or an item without an item key has no click action.
        let addressable = !!item.item_key && hint !== "header" && !override?.displayOnly;
        let mediaContentId = "";
        if (addressable) {
          if (isPathBrowsing) {
            // A path-based media id is built from the title, so an item without a title can't be addressed by path.
            if (item.title?.trim()) {
              mediaContentId = createMediaPath(override.mediaPath!, item.title);
              // Never truncate a path: a truncated path resolves to nothing or to a different item.
              if (Array.from(mediaContentId).length > MAX_MEDIA_ID_LENGTH) {
                log.debug("Media path of '%s' exceeds %d characters: not addressable", item.title, MAX_MEDIA_ID_LENGTH);
                mediaContentId = "";
                addressable = false;
              }
            } else {
              addressable = false;
            }
          } else {
            mediaContentId = item.item_key!;
          }
        }

        // use a media type to indicate this is a native media id. If the client omits the media_type, the media_id is a path
        let mediaContentType: MediaContentType = "library";
        const mediaClass = override?.mediaClass ?? this.getMatchingMediaClass(item);
        let canBrowse = true;
        let canPlay = true;

        if (hint === "action_list") {
          canBrowse = false;
        } else if (hint === "action") {
          mediaContentType = KnownMediaContentType.Track;
          canBrowse = false;
        } else {
          // "list", null or an unknown hint. Roon API says to treat unknown hints as null.
          if (hint && hint !== "list" && hint !== "header") {
            log.debug("Unknown hint for item '%s': %s", item.title, hint);
          }
          canPlay = !isRootNavigation;
        }

        // override media_type
        if (override?.mediaType) {
          mediaContentType = override.mediaType;
        }

        return new uc.BrowseMediaItem(mediaContentId, title, {
          subtitle: optionalText(item.subtitle),
          media_class: mediaClass,
          media_type: mediaContentType,
          can_play: canPlay && addressable,
          can_browse: canBrowse && addressable,
          thumbnail
        });
      });
  }

  private getMatchingMediaClass(item: Item): uc.MediaClass {
    switch (item.hint) {
      case "list":
        // oh well, if Roon's API only returns a bit more metadata. Parsing strings is not fun and might break any time...
        switch (item.title) {
          case "Playlists":
            return KnownMediaClass.Playlist;
          case "Artists":
            return KnownMediaClass.Artist;
          case "Albums":
            return KnownMediaClass.Album;
          case "Genres":
            return KnownMediaClass.Genre;
          case "Composers":
            return KnownMediaClass.Composer;
          case "My Live Radio":
            return KnownMediaClass.Radio;
          case "Tracks":
            return KnownMediaClass.Track;
        }
        return KnownMediaClass.Directory;
      case "action_list":
        return KnownMediaClass.Playlist;
      case "action":
        return KnownMediaClass.Track;
      default:
        return KnownMediaClass.Directory;
    }
  }

  /**
   * Set the volume of the output of this entity, in percent. Returns as soon as the change is queued.
   */
  private setVolume(percentage: number): uc.StatusCodes {
    const output = this.ensureOutput();
    const v = output.volume;
    if (!v || v.type === "incremental") {
      return this.ignoreVolumeCommand(output, v ? "setting a volume level" : "volume control");
    }
    if (!volumeRange(v)) {
      log.error("Volume range (min/max) of output '%s' not provided by Roon", output.display_name);
      return uc.StatusCodes.ServiceUnavailable;
    }
    this.roonDriver.outputVolumes.setPercentage(output, percentage);
    return uc.StatusCodes.Ok;
  }

  /**
   * Volume up (1) or down (-1) for the output of this entity and, with the group volume setting, all outputs grouped
   * with it. Each output changes by its own step size. Returns as soon as the change is queued.
   */
  private stepVolume(delta: 1 | -1): uc.StatusCodes {
    const output = this.ensureOutput();
    const outputs = [output, ...this.groupedVolumeOutputs(output)].filter((o) => o.volume);
    if (outputs.length === 0) {
      return this.ignoreVolumeCommand(output, "volume control");
    }
    outputs.forEach((o) => this.roonDriver.outputVolumes.step(o, delta));
    return uc.StatusCodes.Ok;
  }

  /**
   * The other outputs of a grouped zone with a volume control, if the group volume setting is enabled.
   */
  private groupedVolumeOutputs(output: Output): Output[] {
    if (!this.roonDriver.groupVolume) {
      return [];
    }
    return this.roonDriver
      .getGroupedOutputs(this.id)
      .filter((grouped) => grouped.output_id !== output.output_id && grouped.volume);
  }

  private ensureOutput(): Output {
    const output = this.roonDriver.getDefaultZoneOutput(this.id);
    if (!output) {
      log.error(`No default output available`);
      throw new Error("ServiceUnavailable");
    }
    return output;
  }

  /**
   * Acknowledge a volume command which the output doesn't support, without doing anything.
   *
   * The volume control of an output can be removed at any time in the Roon audio settings. The volume features of the
   * entity are updated, but the Remote might still send volume commands, e.g. in the sequence of an activity: an error
   * would be shown to the user every time.
   */
  private ignoreVolumeCommand(output: Output, unsupported: string): uc.StatusCodes {
    log.info("Ignoring volume command: output '%s' doesn't support %s", output.display_name, unsupported);
    return uc.StatusCodes.Ok;
  }

  /**
   * Mute or unmute the output of this entity. In a grouped zone, all outputs of the group are muted or unmuted if the
   * group volume setting is enabled; otherwise only this output.
   *
   * @return Ok if all outputs were muted or unmuted, otherwise the first error.
   */
  private async mute(how: "mute" | "unmute"): Promise<uc.StatusCodes> {
    const output = this.roonDriver.getDefaultZoneOutput(this.id);
    if (!output) {
      return uc.StatusCodes.ServiceUnavailable;
    }
    const outputs = [output, ...this.groupedVolumeOutputs(output)];
    const results = await Promise.all(
      outputs.map((o) => this.transportCall(how, (transport, cb) => transport.mute(o.output_id, how, cb)))
    );
    const result = results.find((status) => status !== uc.StatusCodes.Ok) ?? uc.StatusCodes.Ok;
    if (result === uc.StatusCodes.Ok) {
      this.lastMute = how;
    }
    return result;
  }

  /** The last successful mute command. */
  private lastMute?: "mute" | "unmute";

  /**
   * Roon doesn't report the mute state of a volume control with +/- only, also if the device reports it to Roon. Then the
   * last command decides: otherwise the toggle could never unmute.
   */
  private isMuted(): boolean {
    const volume = this.roonDriver.getDefaultZoneOutput(this.id)?.volume;
    if (volume?.type === "incremental" && volume.is_muted === undefined) {
      return this.lastMute === "mute";
    }
    return this.attributes?.[uc.MediaPlayerAttributes.Muted] === true;
  }

  private async roonControl(control: ControlAction): Promise<uc.StatusCodes> {
    return await this.transportCall(control, (transport, cb) => transport.control(this.zoneOrOutputId, control, cb));
  }

  /**
   * True if a toggle command has to switch on.
   *
   * The device can be on while the zone is stopped: the entity state is also `STANDBY` in this case. The status of the
   * source control is used if the output can be switched on and off, as in the `on` and `off` commands.
   */
  private isSwitchedOff(): boolean {
    const source = findStandbyControl(this.roonDriver.getDefaultZoneOutput(this.id));
    if (source) {
      return source.status !== "selected";
    }
    const state = this.attributes?.[uc.MediaPlayerAttributes.State];
    return state === uc.MediaPlayerStates.Off || state === uc.MediaPlayerStates.Standby;
  }

  /**
   * Power on: take the output out of standby with its source control, or start playback if there is no usable source control.
   */
  private async powerOn(): Promise<uc.StatusCodes> {
    const output = this.roonDriver.getDefaultZoneOutput(this.id);
    const source = findStandbyControl(output);
    if (!output || !source) {
      this.logNoStandbyControl("on", "play");
      return await this.roonControl("play");
    }
    return await this.transportCall("convenience switch", (transport, cb) =>
      transport.convenience_switch(output.output_id, { control_key: source.control_key }, (error) => {
        if (error === "SourceControlNotFound") {
          // Roon (2.76) also answers this for a valid source control and switches the device on afterwards
          this.waitUntilSwitchedOn(source.control_key).then((on) => cb(on ? false : error));
        } else {
          cb(error);
        }
      })
    );
  }

  /** Wait until Roon reports that a source control is selected, i.e. switched on. */
  private async waitUntilSwitchedOn(controlKey: string | undefined): Promise<boolean> {
    const end = Date.now() + SWITCH_ON_TIMEOUT_MS;
    for (;;) {
      const status = this.roonDriver
        .getDefaultZoneOutput(this.id)
        ?.source_controls?.find((source) => source.control_key === controlKey)?.status;
      if (status === "selected") {
        return true;
      }
      if (Date.now() >= end) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * Power off: put the output in standby with its source control, or stop playback if there is no usable source control.
   */
  private async powerOff(): Promise<uc.StatusCodes> {
    const output = this.roonDriver.getDefaultZoneOutput(this.id);
    const source = findStandbyControl(output);
    if (!output || !source) {
      this.logNoStandbyControl("off", "stop");
      return await this.roonControl("stop");
    }
    return await this.transportCall("standby", (transport, cb) =>
      transport.standby(output.output_id, { control_key: source.control_key }, cb)
    );
  }

  private logNoStandbyControl(command: string, fallback: ControlAction) {
    if (this._supportsStandby) {
      log.info(
        "No usable standby source control on the default output of %s: sending %s for %s",
        this.id,
        fallback,
        command
      );
    }
  }

  /**
   * Execute a Roon transport call with a timeout and map the result to a status code.
   *
   * @param description Short description of the call for logging.
   * @param invoke Function performing the transport call. It must pass the given callback to the transport.
   */
  private async transportCall(
    description: string,
    invoke: (transport: RoonApiTransport, cb: RoonCallback) => void
  ): Promise<uc.StatusCodes> {
    const transport = this.roonDriver.roonTransport;
    if (!transport) {
      log.error("RoonTransport is not available. Not executing %s for %s", description, this.id);
      return uc.StatusCodes.ServiceUnavailable;
    }
    try {
      await roonCall((cb) => invoke(transport, cb));
      return uc.StatusCodes.Ok;
    } catch (e: unknown) {
      log.error("Media player %s error for %s: %s", description, this.id, e instanceof Error ? e.message : e);
      return mapRoonErrorToStatusCode(e);
    }
  }
}
