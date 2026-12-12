/**
 * Crash guards: keep the driver running if an error escapes a callback or promise chain.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import log from "./loggers.js";

type ProcessEvents = Pick<NodeJS.Process, "on">;

/**
 * Install process-level handlers for unhandled promise rejections and uncaught exceptions.
 *
 * Node.js terminates the process on these by default. The driver state is rebuilt from the Roon subscriptions and
 * the Remote's requests, so logging the error and continuing is preferred over exiting.
 *
 * @param proc the process to install the handlers on. Only intended to be overridden in tests.
 */
export function installCrashGuards(proc: ProcessEvents = process) {
  proc.on("unhandledRejection", (reason: unknown) => {
    log.error("Unhandled promise rejection: %o", reason);
  });
  proc.on("uncaughtException", (err: Error) => {
    log.error("Uncaught exception: %o", err);
  });
}

/**
 * Call the given function for each item, isolating errors per item.
 *
 * An exception thrown for one item is logged and does not prevent the remaining items from being processed.
 *
 * @param items the items to process. Nothing is done if this is not an array.
 * @param fn the function to call for each item.
 * @param context short description of the operation, used in the error log.
 */
export function forEachSafe<T>(items: T[] | undefined | null, fn: (item: T) => void, context: string) {
  if (!Array.isArray(items)) {
    return;
  }
  for (const item of items) {
    try {
      fn(item);
    } catch (e) {
      log.error("%s: failed to process item: %o", context, e);
    }
  }
}
