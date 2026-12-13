/**
 * Read access to the play queue of a Roon zone.
 *
 * The Roon API offers the queue as a subscription and "play from here" to jump to a queue item. The queue can't be
 * modified. The driver reads the queue on demand, when the user opens it in the media browser: a permanent
 * subscription would send every queue change of every zone, also if nobody looks at it.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import type RoonApiTransport from "node-roon-api-transport";
import log from "./loggers.js";
import { ROON_CALL_TIMEOUT_MS } from "./util.js";

/** Maximum number of queue items requested from Roon. */
export const MAX_QUEUE_ITEMS = 500;

/** An item of the Roon play queue. The first item of a queue is the item which is playing. */
export interface QueueItem {
  queue_item_id: number;
  /** Length in seconds. */
  length?: number;
  image_key?: string;
  one_line?: { line1?: string };
  two_line?: { line1?: string; line2?: string };
  three_line?: { line1?: string; line2?: string; line3?: string };
}

/**
 * Get the current play queue of a zone.
 *
 * @param transport The Roon transport service.
 * @param zoneOrOutputId The zone, or an output of the zone.
 * @param maxItems Maximum number of items to return.
 * @param timeoutMs Timeout in milliseconds.
 * @return The queue items, starting with the item which is playing.
 * @throws Error with the Roon error name (e.g. `ZoneNotFound`, `NetworkError`), or `Timeout`.
 */
export function fetchQueue(
  transport: RoonApiTransport,
  zoneOrOutputId: string,
  maxItems: number = MAX_QUEUE_ITEMS,
  timeoutMs: number = ROON_CALL_TIMEOUT_MS
): Promise<QueueItem[]> {
  return new Promise<QueueItem[]>((resolve, reject) => {
    let settled = false;
    let subscription: { unsubscribe(cb?: () => void): void } | undefined;
    // The subscription is only needed for its first message.
    const unsubscribe = () => {
      try {
        subscription?.unsubscribe();
      } catch (e) {
        log.debug("Failed to unsubscribe from the Roon queue: %s", e);
      }
      subscription = undefined;
    };
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        unsubscribe();
        reject(new Error("Timeout"));
      }
    }, timeoutMs);

    try {
      subscription = transport.subscribe_queue(zoneOrOutputId, maxItems, (response, msg) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (response !== "Subscribed") {
          // not subscribed: Roon completed the request with an error
          reject(new Error(String(response || "NetworkError")));
          return;
        }
        // deferred: the callback can be called before subscribe_queue has returned the subscription
        setImmediate(unsubscribe);
        const items: unknown = msg?.items;
        resolve(Array.isArray(items) ? items.filter(isQueueItem) : []);
      });
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
  });
}

function isQueueItem(item: unknown): item is QueueItem {
  return !!item && typeof item === "object" && typeof (item as QueueItem).queue_item_id === "number";
}

/**
 * Time to wait for an error answer to a "play from here" request.
 *
 * A Roon Core (2.75) starts playback but never answers the request, neither for a valid nor for an unknown queue item.
 * The request therefore counts as accepted if there is no error within this time.
 */
export const PLAY_FROM_HERE_GRACE_MS = 300;

/**
 * Start playback at a queue item.
 *
 * Roon doesn't confirm the request, see {@link PLAY_FROM_HERE_GRACE_MS}: check that the item is in the queue before.
 *
 * @param transport The Roon transport service.
 * @param zoneOrOutputId The zone, or an output of the zone.
 * @param queueItemId The ID of the queue item.
 * @param graceMs Time to wait for an answer in milliseconds.
 * @throws Error with the Roon error name (e.g. `ZoneNotFound`, `NetworkError`) if Roon answers with an error.
 */
export function playFromHere(
  transport: RoonApiTransport,
  zoneOrOutputId: string,
  queueItemId: number,
  graceMs: number = PLAY_FROM_HERE_GRACE_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (error?: Error) => {
      if (settled) {
        if (error) {
          log.warn("Roon play from here failed for queue item %d: %s", queueItemId, error.message);
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const timer = setTimeout(() => done(), graceMs);
    try {
      // unlike the other transport requests, the callback gets the response message: not set on a network error
      transport.play_from_here(zoneOrOutputId, queueItemId, (msg) => {
        done(msg?.name === "Success" ? undefined : new Error(msg?.name || "NetworkError"));
      });
    } catch (e) {
      done(e instanceof Error ? e : new Error(String(e)));
    }
  });
}
