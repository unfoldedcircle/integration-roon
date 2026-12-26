/**
 * Utility functions of the Roon integration driver for Remote Two/3.
 *
 * @copyright (c) 2024 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "fs";
import log from "./loggers.js";
import * as uc from "@unfoldedcircle/integration-api";
import { StatusCodes } from "@unfoldedcircle/integration-api";
import type { Volume, Zone } from "node-roon-api";
import { type RoonDriver, RoonMediaPlayer, SimpleCommands } from "./media-player.js";
import { calculateVolumeToPercentage } from "./volume.js";
import { findZoneOutput } from "./zone-mapping.js";
import { SEARCH_CATEGORIES } from "./search-categories.js";

export const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const convertImageToBase64 = (file: fs.PathOrFileDescriptor) => {
  let data: string | null = null;

  try {
    data = fs.readFileSync(file, "base64");
  } catch (e) {
    log.error(e);
  }

  return data;
};

/**
 * Media classes a search can be limited to. Sent once at entity creation in the `search_media_classes` attribute.
 */
export const SEARCH_MEDIA_CLASSES: uc.MediaClass[] = Object.keys(SEARCH_CATEGORIES);

/**
 * Media play actions supported by the Roon media-player entity.
 *
 * This is a constant attribute: it is set once at entity creation and not part of the zone attribute updates.
 */
// Note: play actions might not work for all media items. This requires further investigation.
// Maybe we can also add "Play From Here" and "Start Radio"
export const PLAY_MEDIA_ACTIONS = [
  uc.KnownMediaPlayAction.PlayNow,
  uc.KnownMediaPlayAction.PlayNext,
  uc.KnownMediaPlayAction.AddToQueue
];

/**
 * Resolve a Roon image key to an image URL.
 *
 * Returns `undefined` or an empty string if no URL can be built, for example when the Roon Core is not available.
 */
export type ImageUrlResolver = (imageKey: string) => string | undefined | null;

/**
 * Check if a zone is playing a live stream, e.g. a live radio station.
 *
 * Roon doesn't mark live streams. They are recognized by the missing media length: a stream has no end, no seekable
 * position and no next / previous item. The seek position reported by Roon is the time since playback started.
 *
 * @param zone The Roon zone.
 * @return true if the zone has a now-playing item without a length.
 */
export function isLiveStream(zone: Zone | null | undefined): boolean {
  const nowPlaying = zone?.now_playing;
  return !!nowPlaying && !nowPlaying.length;
}

/**
 * Build the complete media-player attribute set for a Roon zone.
 *
 * All zone-dependent attributes are always included, so the result can be compared with the entity's current
 * attributes. `media_image_url` is an empty string if there is no `now_playing` item, no image key or no image URL.
 * The constant `play_media_action` attribute is not included, see {@link PLAY_MEDIA_ACTIONS}.
 *
 * @param zone the Roon zone.
 * @param imageUrl optional resolver for the now-playing image key.
 * @param outputId the output of the entity: volume, mute and power state are taken from this output of the zone.
 */
export const mediaPlayerAttributesFromZone = (zone: Zone, imageUrl?: ImageUrlResolver, outputId?: string) => {
  const attr: uc.EntityAttributes = {};

  if (!zone) {
    return attr;
  }

  // state
  let state = uc.MediaPlayerStates.Unknown;

  // Logic from Home Assistant: power state from source control (if supported)
  let powerOff = false;
  let standbyFound = false;
  // Power state, volume and mute belong to an output. In a grouped zone, use the output of the entity.
  const entityOutput = outputId ? findZoneOutput(zone, outputId) : undefined;
  const powerOutputs = entityOutput ? [entityOutput] : zone.outputs;
  if (powerOutputs) {
    for (const output of powerOutputs) {
      if (output.source_controls) {
        for (const source of output.source_controls) {
          if (source.supports_standby && source.status !== "indeterminate") {
            standbyFound = true;
            if (source.status === "standby" || source.status === "deselected") {
              powerOff = true;
            }
            break;
          }
        }
      }
      if (standbyFound) {
        break;
      }
    }
  }

  if (powerOff) {
    state = uc.MediaPlayerStates.Off;
  } else {
    switch (zone.state) {
      case "playing":
        state = uc.MediaPlayerStates.Playing;
        break;
      case "stopped":
        // HA maps stopped to idle, but we don't have this state. Standby should work instead.
        state = uc.MediaPlayerStates.Standby;
        break;
      case "paused":
        state = uc.MediaPlayerStates.Paused;
        break;
      case "loading":
        state = uc.MediaPlayerStates.Buffering;
        break;
    }
  }
  attr[uc.MediaPlayerAttributes.State] = state;

  const volume = (entityOutput ?? zone.outputs?.[0])?.volume;
  if (volume) {
    // volume
    if (volume.type !== "incremental") {
      attr[uc.MediaPlayerAttributes.Volume] = calculateVolumeToPercentage(volume);
    }

    // muted
    attr[uc.MediaPlayerAttributes.Muted] = volume.is_muted ?? false;
  }

  let mediaDuration = 0;
  let mediaPosition = 0;
  let mediaTitle = "";
  let mediaArtist = "";
  let mediaAlbum = "";
  let mediaImageUrl = "";

  const nowPlaying = zone.now_playing;
  if (nowPlaying) {
    // Use the most detailed display lines available. Never send `undefined`: it is dropped from the JSON message and
    // the Remote would keep showing the previous value.
    const line1 = nowPlaying.three_line?.line1 ?? nowPlaying.two_line?.line1 ?? nowPlaying.one_line?.line1 ?? "";
    const line2 = nowPlaying.three_line?.line2 ?? nowPlaying.two_line?.line2 ?? "";
    const line3 = nowPlaying.three_line?.line3 ?? "";
    if (isLiveStream(zone) && line2) {
      // Live radio: station, title, artist. The title is empty if the station doesn't send it.
      mediaTitle = line2;
      mediaArtist = line3;
      mediaAlbum = line1;
    } else {
      mediaTitle = line1;
      mediaArtist = line2;
      mediaAlbum = line3;
    }

    if (nowPlaying.length) {
      mediaDuration = nowPlaying.length;
    }
    // A live stream has no position within the media: Roon reports the time since playback started.
    if (nowPlaying.seek_position && !isLiveStream(zone)) {
      mediaPosition = nowPlaying.seek_position;
    }
    if (nowPlaying.image_key && imageUrl) {
      mediaImageUrl = imageUrl(nowPlaying.image_key) || "";
    }
  }

  attr[uc.MediaPlayerAttributes.MediaTitle] = mediaTitle;
  attr[uc.MediaPlayerAttributes.MediaArtist] = mediaArtist;
  attr[uc.MediaPlayerAttributes.MediaAlbum] = mediaAlbum;
  attr[uc.MediaPlayerAttributes.MediaDuration] = mediaDuration;
  attr[uc.MediaPlayerAttributes.MediaPosition] = mediaPosition;
  attr[uc.MediaPlayerAttributes.MediaImageUrl] = mediaImageUrl;
  // empty if nothing is playing: never `undefined`, the Remote would keep showing the previous value
  attr[uc.MediaPlayerAttributes.MediaType] = !nowPlaying
    ? ""
    : isLiveStream(zone)
      ? uc.KnownMediaContentType.Radio
      : uc.KnownMediaContentType.Music;

  attr[uc.MediaPlayerAttributes.Shuffle] = !!zone.settings?.shuffle;
  attr[uc.MediaPlayerAttributes.Repeat] = getRepeatMode(zone);

  return attr;
};

/**
 * Deep equality check for entity attribute values (primitives, arrays and plain objects).
 */
export function attributeValueEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => attributeValueEquals(value, b[index]));
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    if (aKeys.length !== Object.keys(bRecord).length) {
      return false;
    }
    return aKeys.every((key) => Object.hasOwn(bRecord, key) && attributeValueEquals(aRecord[key], bRecord[key]));
  }
  return false;
}

/**
 * Return the attributes of `next` whose value differs from `current`.
 *
 * Keys that only exist in `current` are ignored. Returns an empty object if nothing changed.
 *
 * @param current the entity's current attributes.
 * @param next the new attributes.
 */
export function changedAttributes(
  current: uc.EntityAttributes | undefined | null,
  next: uc.EntityAttributes
): uc.EntityAttributes {
  const changed: uc.EntityAttributes = {};
  for (const [key, value] of Object.entries(next)) {
    if (!current || !Object.hasOwn(current, key) || !attributeValueEquals(current[key], value)) {
      changed[key] = value;
    }
  }
  return changed;
}

/**
 * Checks if a zone supports standby based on its source controls.
 *
 * @param {Zone} zone The Roon zone to check.
 * @returns {boolean} true if standby is supported.
 */
export function getStandbySupport(zone: Zone, outputId?: string): boolean {
  const entityOutput = outputId ? findZoneOutput(zone, outputId) : undefined;
  const outputs = entityOutput ? [entityOutput] : zone.outputs;
  if (outputs) {
    for (const output of outputs) {
      if (output.source_controls) {
        for (const source of output.source_controls) {
          if (source.supports_standby && source.status !== "indeterminate") {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function getRepeatMode(zone: Zone): uc.RepeatMode {
  switch (zone.settings?.loop) {
    case "loop":
      return uc.RepeatMode.All;
    case "loop_one":
      return uc.RepeatMode.One;
    default:
      return uc.RepeatMode.Off;
  }
}

/**
 * The volume features of a media-player entity: not all Roon outputs have a volume control (#25), e.g. with the setting
 * "Fixed volume", and some only have + and - buttons.
 */
export function volumeFeatures(volume: Volume | null | undefined): uc.MediaPlayerFeatures[] {
  if (!volume) {
    return [];
  }
  return volume.type === "incremental"
    ? [uc.MediaPlayerFeatures.VolumeUpDown]
    : [uc.MediaPlayerFeatures.Volume, uc.MediaPlayerFeatures.VolumeUpDown];
}

/** True if both volume controls result in the same features of the media-player entity. */
export function sameVolumeFeatures(a: Volume | null | undefined, b: Volume | null | undefined): boolean {
  return volumeFeatures(a).join() === volumeFeatures(b).join();
}

/**
 * Create the media-player entity of a configuration record.
 *
 * @param zone The configuration record: the entity ID, name and the output the entity is bound to, see
 *             `zone-selection.ts`.
 * @param driver The driver.
 * @param liveZone The current Roon zone containing the output, if known. Without it, the entity starts as unavailable
 *                 until the Roon zone subscription reports the zone.
 */
export function newEntityFromZone(zone: Zone, driver: RoonDriver, liveZone?: Zone) {
  const features = [
    uc.MediaPlayerFeatures.MuteToggle,
    uc.MediaPlayerFeatures.Mute,
    uc.MediaPlayerFeatures.Unmute,
    uc.MediaPlayerFeatures.PlayPause,
    uc.MediaPlayerFeatures.Next,
    uc.MediaPlayerFeatures.Previous,
    uc.MediaPlayerFeatures.Seek,
    uc.MediaPlayerFeatures.MediaDuration,
    uc.MediaPlayerFeatures.MediaPosition,
    uc.MediaPlayerFeatures.MediaTitle,
    uc.MediaPlayerFeatures.MediaArtist,
    uc.MediaPlayerFeatures.MediaAlbum,
    uc.MediaPlayerFeatures.MediaImageUrl,
    uc.MediaPlayerFeatures.MediaType,
    uc.MediaPlayerFeatures.Shuffle,
    uc.MediaPlayerFeatures.Repeat,
    uc.MediaPlayerFeatures.BrowseMedia,
    uc.MediaPlayerFeatures.PlayMedia,
    uc.MediaPlayerFeatures.PlayMediaAction,
    uc.MediaPlayerFeatures.SearchMedia,
    uc.MediaPlayerFeatures.SearchMediaClasses,
    uc.MediaPlayerFeatures.OnOff,
    uc.MediaPlayerFeatures.Toggle,
    uc.MediaPlayerFeatures.Stop
  ];

  features.push(...volumeFeatures(zone.outputs?.[0]?.volume));

  const outputId = zone.outputs?.[0]?.output_id;
  if (outputId) {
    // independent of the volume control of the output: the commands act on the group
    features.push(
      uc.MediaPlayerFeatures.Grouping,
      uc.MediaPlayerFeatures.GroupVolume,
      uc.MediaPlayerFeatures.GroupMute,
      uc.MediaPlayerFeatures.TransferPlayback
    );
  }
  const attributes: uc.EntityAttributes = liveZone
    ? mediaPlayerAttributesFromZone(liveZone, (imageKey) => driver.browseService?.buildImageUrl(imageKey), outputId)
    : { [uc.MediaPlayerAttributes.State]: uc.MediaPlayerStates.Unavailable };
  attributes[uc.MediaPlayerAttributes.PlayMediaAction] = [...PLAY_MEDIA_ACTIONS];
  attributes[uc.MediaPlayerAttributes.SearchMediaClasses] = [...SEARCH_MEDIA_CLASSES];
  const options = {
    [uc.MediaPlayerOptions.StableIdSupport]: uc.StableIdSupport.BrowseSupportsStableIdsParam,
    [uc.MediaPlayerOptions.SimpleCommands]: Object.values(SimpleCommands)
  };
  const entity = new RoonMediaPlayer(
    zone.zone_id,
    { en: zone.display_name },
    {
      features,
      attributes,
      options
    },
    driver
  );

  if (liveZone) {
    entity.updateStandbySupport(getStandbySupport(liveZone, outputId));
  }

  return entity;
}

/** Maximum length of a `media_id` in the Integration API, in characters (code points). */
export const MAX_MEDIA_ID_LENGTH = 255;

/** Characters that are escaped with a backslash in a path element of a path-based media ID. */
const MEDIA_PATH_ESCAPED_CHARS = ["\\", "/", '"'];

/**
 * Escape a title for use as an element of a path-based media ID.
 *
 * `\` is encoded as `\\`, `/` as `\/` and `"` as `\"`. Escaping `"` keeps new IDs distinguishable from the old quoted form,
 * see {@link splitMediaPath}.
 *
 * @param title The item title.
 * @return The escaped path element.
 */
export function escapeMediaPathElement(title: string): string {
  return title.replace(/[\\/"]/g, (c) => `\\${c}`);
}

/**
 * Append a title to a path-based media ID.
 *
 * @param rootPath The media ID of the parent, empty for the root.
 * @param title The title of the item to append.
 * @return The media ID of the item.
 */
export function createMediaPath(rootPath: string, title = ""): string {
  const root = rootPath ? `${rootPath}/` : "";
  return `${root}${escapeMediaPathElement(title)}`;
}

/**
 * Splits a path-based media ID into the item titles of each level.
 *
 * Two formats are supported:
 * - Current format, created by {@link createMediaPath}: levels are separated by `/`, a backslash escapes the next
 *   character (`\\`, `\/`, `\"`). A backslash followed by any other character is kept as is.
 * - Old format, used if the path contains no backslash: a title containing `/` is enclosed in double quotes. The
 *   quotes are removed. Kept for media IDs stored in existing configurations, e.g. button mappings.
 *
 * One leading and one trailing (unescaped) slash are removed from the path.
 *
 * @param {string} path - The media path string to be split.
 * @return {string[]} The titles of each level.
 */
export function splitMediaPath(path: string): string[] {
  if (!path.includes("\\")) {
    return splitQuotedMediaPath(path);
  }

  const result: string[] = [];
  let current = "";
  for (let i = 0; i < path.length; i++) {
    const char = path[i];
    const next = path[i + 1];
    if (char === "\\" && next !== undefined && MEDIA_PATH_ESCAPED_CHARS.includes(next)) {
      current += next;
      i++;
    } else if (char === "/") {
      result.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current);

  // An empty element can only come from a leading or trailing separator: titles of path elements are never empty.
  if (result.length > 1 && result[0] === "") {
    result.shift();
  }
  if (result.length > 1 && result[result.length - 1] === "") {
    result.pop();
  }
  return result;
}

/**
 * Split a media path in the old format: "/" as the delimiter, while respecting quoted substrings (double quotes).
 */
function splitQuotedMediaPath(path: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  if (path.startsWith("/")) {
    path = path.substring(1);
  }
  if (path.endsWith("/")) {
    path = path.substring(0, path.length - 1);
  }

  for (let i = 0; i < path.length; i++) {
    const char = path[i];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "/" && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

/** Default timeout for a single Roon request in milliseconds. */
export const ROON_CALL_TIMEOUT_MS = 5000;

/** Result callback of the Roon API: `false` on success, otherwise the Roon error name. */
export type RoonCallback = (error: string | false) => void;

/**
 * Wraps a callback-based Roon API call in a promise with a timeout.
 *
 * The promise settles exactly once:
 * - resolves when the Roon callback reports success,
 * - rejects with `Error(<Roon error name>)` when the callback reports an error (e.g. `ZoneNotFound`, `NetworkError`),
 * - rejects with `Error("Timeout")` when the callback isn't called within `timeoutMs`,
 * - rejects with the thrown error if `invoke` throws synchronously.
 *
 * Use {@link mapRoonErrorToStatusCode} to convert the rejection into a status code.
 *
 * @param invoke Function performing the Roon call. It must pass the given callback to the Roon API.
 * @param timeoutMs Timeout in milliseconds.
 */
export function roonCall(invoke: (cb: RoonCallback) => void, timeoutMs: number = ROON_CALL_TIMEOUT_MS): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("Timeout"));
      }
    }, timeoutMs);

    const done = (error: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } else {
        resolve();
      }
    };

    try {
      invoke((error) => done(error));
    } catch (e: unknown) {
      done(e ?? new Error("Unknown error"));
    }
  });
}

/**
 * Maps a Roon error (either an Error object or a string) to a UC StatusCodes.
 *
 * @param {unknown} e - The error to map.
 * @returns {StatusCodes} The corresponding UC status code.
 */
export function mapRoonErrorToStatusCode(e: unknown): StatusCodes {
  const message = e instanceof Error ? e.message : String(e);

  switch (message) {
    case "ZoneNotFound":
    case "OutputNotFound":
    case "ServiceUnavailable":
    case "Timeout":
    case "NetworkError":
      return StatusCodes.ServiceUnavailable;
    case "InvalidItemKey":
    case "NotSupported": // e.g. outputs which can't be grouped
      return StatusCodes.BadRequest;
    default:
      return StatusCodes.ServerError;
  }
}
