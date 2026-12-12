/**
 * Tests for the Roon play queue access.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import type RoonApiTransport from "node-roon-api-transport";
import { fetchQueue, playFromHere } from "../src/roon-queue.js";

type QueueCallback = (response: string, msg: unknown) => void;

/** Fake transport: `respond` is called with the subscription callback, or never answers if not set. */
function createTransport(respond?: (send: QueueCallback) => void) {
  const calls = { subscribe: [] as unknown[][], unsubscribe: 0, play: [] as unknown[][] };
  const transport = {
    subscribe_queue: (zone: string, max: number, send: QueueCallback) => {
      calls.subscribe.push([zone, max]);
      respond?.(send);
      return { unsubscribe: () => calls.unsubscribe++ };
    }
  } as unknown as RoonApiTransport;
  return { transport, calls };
}

const item = (id: number) => ({ queue_item_id: id, length: 100, one_line: { line1: `Track ${id}` } });
const nextTick = () => new Promise((resolve) => setImmediate(resolve));

test("fetchQueue: returns the items of the first message and unsubscribes", async (t) => {
  const { transport, calls } = createTransport((send) =>
    setImmediate(() => send("Subscribed", { items: [item(1), item(2)] }))
  );

  const queue = await fetchQueue(transport, "zone-1", 50);
  t.deepEqual(
    queue.map((i) => i.queue_item_id),
    [1, 2]
  );
  t.deepEqual(calls.subscribe, [["zone-1", 50]]);
  await nextTick();
  t.is(calls.unsubscribe, 1);
});

test("fetchQueue: a callback during the subscribe call is handled", async (t) => {
  const { transport, calls } = createTransport((send) => send("Subscribed", { items: [item(1)] }));

  t.is((await fetchQueue(transport, "zone-1")).length, 1);
  await nextTick();
  t.is(calls.unsubscribe, 1);
});

test("fetchQueue: later messages of the subscription are ignored", async (t) => {
  let later: QueueCallback | undefined;
  const { transport } = createTransport((send) => {
    later = send;
    send("Subscribed", { items: [item(1)] });
  });

  const queue = await fetchQueue(transport, "zone-1");
  later?.("Changed", { changes: [{ operation: "insert", index: 0, items: [item(2)] }] });
  later?.("NetworkError", undefined);
  t.is(queue.length, 1);
});

test("fetchQueue: an empty or invalid queue is an empty list", async (t) => {
  for (const msg of [{ items: [] }, {}, undefined, { items: "x" }, { items: [null, {}, { queue_item_id: "1" }] }]) {
    const { transport } = createTransport((send) => send("Subscribed", msg));
    t.deepEqual(await fetchQueue(transport, "zone-1"), [], JSON.stringify(msg));
  }
});

test("fetchQueue: a Roon error rejects with the error name, without unsubscribing", async (t) => {
  const { transport, calls } = createTransport((send) => send("ZoneNotFound", undefined));

  await t.throwsAsync(fetchQueue(transport, "zone-1"), { message: "ZoneNotFound" });
  await nextTick();
  t.is(calls.unsubscribe, 0);
});

test("fetchQueue: times out if Roon doesn't answer, and unsubscribes", async (t) => {
  const { transport, calls } = createTransport();

  await t.throwsAsync(fetchQueue(transport, "zone-1", 10, 20), { message: "Timeout" });
  t.is(calls.unsubscribe, 1);
});

test("fetchQueue: an exception of the Roon API rejects", async (t) => {
  const transport = {
    subscribe_queue: () => {
      throw new Error("boom");
    }
  } as unknown as RoonApiTransport;

  await t.throwsAsync(fetchQueue(transport, "zone-1"), { message: "boom" });
});

test("playFromHere: Roon doesn't answer the request: accepted without an error answer", async (t) => {
  const transport = (answer?: { name: string } | null, delayMs = 0) =>
    ({
      play_from_here: (zone: string, id: number, done: (msg: { name: string } | null | undefined) => void) => {
        if (answer !== undefined) {
          setTimeout(() => done(answer), delayMs);
        }
      }
    }) as unknown as RoonApiTransport;

  // no answer, as a real Core
  const started = Date.now();
  await t.notThrowsAsync(playFromHere(transport(), "zone-1", 5, 30));
  t.true(Date.now() - started >= 25);

  await t.notThrowsAsync(playFromHere(transport({ name: "Success" }), "zone-1", 5));
  await t.throwsAsync(playFromHere(transport({ name: "ZoneNotFound" }), "zone-1", 5), { message: "ZoneNotFound" });
  await t.throwsAsync(playFromHere(transport(null), "zone-1", 5), { message: "NetworkError" });
  // an error after the grace period is only logged
  await t.notThrowsAsync(playFromHere(transport({ name: "ZoneNotFound" }, 40), "zone-1", 5, 10));
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("playFromHere: an exception of the Roon API rejects", async (t) => {
  const transport = {
    play_from_here: () => {
      throw new Error("boom");
    }
  } as unknown as RoonApiTransport;

  await t.throwsAsync(playFromHere(transport, "zone-1", 5), { message: "boom" });
});
