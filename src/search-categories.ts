/**
 * Media classes of a Roon search.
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
 * The browse session of a search limited to a media class.
 *
 * Item keys of a search result are only valid until another category of the search is opened. Each media class has its
 * own session, so the results of several classes stay usable for browsing and playback.
 */
export function searchSessionKey(mediaClass: string): string {
  return `uc-search-${mediaClass}`;
}
