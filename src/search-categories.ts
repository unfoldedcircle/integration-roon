/**
 * Media classes of a Roon search, and the browse sessions of the entities.
 *
 * Kept in a module without imports: it is used by the browse service and for the entity attributes.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

/**
 * Media classes a search can be limited to, and the title of the corresponding category in a Roon search result.
 *
 * A Roon search returns the top result followed by one list per category. The categories have no type, they can only
 * be recognized by their title.
 */
export const SEARCH_CATEGORIES: Readonly<Record<string, string>> = {
  artist: "Artists",
  album: "Albums",
  track: "Tracks",
  composer: "Composers",
  playlist: "Playlists"
};

/**
 * The key of the Roon browse session (`multi_session_key`) for the items returned to a media-player entity.
 *
 * Item keys are only valid as long as their list is open, and opening the root or another list closes lists of the
 * same session. With its own session, an entity can't close the lists which are shown for another entity. Roon
 * separates the hierarchies, so the same key can be used for browsing and searching.
 *
 * @param entityId The media-player entity.
 * @param mediaClass The media class of a search limited to a media class. Each class has its own session, so the
 *                   results of several classes stay usable for browsing and playback.
 */
export function browseSessionKey(entityId: string, mediaClass?: string): string {
  return mediaClass ? `uc-${entityId}-${mediaClass}` : `uc-${entityId}`;
}
