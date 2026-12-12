/**
 * Tests for the volume request coalescer.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import { VolumeCoalescer, type VolumeRequest } from "../src/volume-coalescer.js";

const ROON_TICK_MS = 50;

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fake send function: records every request and completes it after `delayMs`, like Roon's volume tick.
 * Tracks the maximum number of requests in flight at the same time.
 */
function createFakeSend(options: { delayMs?: number; error?: string } = {}) {
  const requests: VolumeRequest[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const send = async (request: VolumeRequest) => {
    requests.push(request);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await delay(options.delayMs ?? ROON_TICK_MS);
      if (options.error) {
        throw new Error(options.error);
      }
    } finally {
      inFlight--;
    }
  };
  return { send, requests, maxInFlight: () => maxInFlight };
}

/** Wait until the coalescer has nothing in flight and nothing pending. */
async function idle(coalescer: VolumeCoalescer) {
  for (let i = 0; i < 100 && coalescer.busy; i++) {
    await delay(ROON_TICK_MS / 5);
  }
}

test("10 presses result in 2 requests summing to 10", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  for (let i = 0; i < 10; i++) {
    coalescer.step(1);
  }
  await idle(coalescer);

  t.deepEqual(fake.requests, [
    { kind: "steps", value: 1 },
    { kind: "steps", value: 9 }
  ]);
  t.is(fake.maxInFlight(), 1);
});

test("presses spread over several ticks: one request per tick, sum is preserved", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  for (let i = 0; i < 10; i++) {
    coalescer.step(1);
    await delay(ROON_TICK_MS / 4);
  }
  await idle(coalescer);

  const total = fake.requests.reduce((sum, r) => sum + r.value, 0);
  t.is(total, 10);
  t.true(fake.requests.length < 10);
  t.true(fake.requests.every((r) => r.kind === "steps"));
  t.is(fake.maxInFlight(), 1);
});

test("no second request while one is in flight", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.step(1);
  coalescer.step(1);
  coalescer.absolute(30);
  t.is(fake.requests.length, 1);
  t.true(coalescer.busy);

  await delay(ROON_TICK_MS / 2);
  t.is(fake.requests.length, 1);

  await idle(coalescer);
  t.is(fake.requests.length, 2);
  t.false(coalescer.busy);
});

test("up then down cancel out", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.step(1); // sent immediately
  coalescer.step(1);
  coalescer.step(-1);
  coalescer.step(1);
  coalescer.step(-1);
  await idle(coalescer);

  t.deepEqual(fake.requests, [{ kind: "steps", value: 1 }]);
});

test("down steps are summed", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  for (let i = 0; i < 4; i++) {
    coalescer.step(-1);
  }
  await idle(coalescer);

  t.deepEqual(fake.requests, [
    { kind: "steps", value: -1 },
    { kind: "steps", value: -3 }
  ]);
});

test("absolute: last value wins", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.absolute(10); // sent immediately
  coalescer.absolute(20);
  coalescer.absolute(30);
  coalescer.absolute(40);
  await idle(coalescer);

  t.deepEqual(fake.requests, [
    { kind: "absolute", value: 10 },
    { kind: "absolute", value: 40 }
  ]);
});

test("absolute clears pending steps", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.step(1); // sent immediately
  coalescer.step(1);
  coalescer.step(1);
  coalescer.absolute(50);
  await idle(coalescer);

  t.deepEqual(fake.requests, [
    { kind: "steps", value: 1 },
    { kind: "absolute", value: 50 }
  ]);
});

test("steps after a pending absolute are applied after it", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.step(1); // sent immediately
  coalescer.absolute(50);
  coalescer.step(1);
  coalescer.step(1);
  await idle(coalescer);

  t.deepEqual(fake.requests, [
    { kind: "steps", value: 1 },
    { kind: "absolute", value: 50 },
    { kind: "steps", value: 2 }
  ]);
});

test("error drops pending changes", async (t) => {
  const fake = createFakeSend({ error: "Timeout" });
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.step(1); // sent immediately, fails
  coalescer.step(1);
  coalescer.absolute(50);
  coalescer.step(1);
  await idle(coalescer);

  t.deepEqual(fake.requests, [{ kind: "steps", value: 1 }]);
  t.false(coalescer.busy);

  // the coalescer keeps working after an error
  coalescer.step(-1);
  await idle(coalescer);
  t.deepEqual(fake.requests[1], { kind: "steps", value: -1 });
});

test("a send function throwing synchronously is handled like an error", async (t) => {
  const requests: VolumeRequest[] = [];
  const coalescer = new VolumeCoalescer("test", (request) => {
    requests.push(request);
    throw new Error("ServiceUnavailable");
  });

  t.notThrows(() => coalescer.step(1));
  await idle(coalescer);
  t.false(coalescer.busy);

  coalescer.step(1);
  await idle(coalescer);
  t.is(requests.length, 2);
});

test("clear drops pending changes and ignores the completion of the request in flight", async (t) => {
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send);

  coalescer.step(1); // sent immediately
  coalescer.step(1);
  coalescer.step(1);
  coalescer.clear();
  t.false(coalescer.busy);

  await delay(ROON_TICK_MS * 2);
  t.deepEqual(fake.requests, [{ kind: "steps", value: 1 }]);
});

test("coalescers of different outputs are independent", async (t) => {
  const fake1 = createFakeSend();
  const fake2 = createFakeSend({ error: "NetworkError" });
  const output1 = new VolumeCoalescer("output 1", fake1.send);
  const output2 = new VolumeCoalescer("output 2", fake2.send);

  output1.step(1);
  output2.step(-1);
  output1.step(1);
  output2.step(-1);
  await Promise.all([idle(output1), idle(output2)]);

  t.deepEqual(fake1.requests, [
    { kind: "steps", value: 1 },
    { kind: "steps", value: 1 }
  ]);
  t.deepEqual(fake2.requests, [{ kind: "steps", value: -1 }]);
});

test("onIdle is called once when all changes are sent, also after an error", async (t) => {
  let idleCalls = 0;
  const fake = createFakeSend();
  const coalescer = new VolumeCoalescer("test", fake.send, () => idleCalls++);
  for (let i = 0; i < 10; i++) {
    coalescer.step(1);
  }
  t.is(idleCalls, 0);
  await idle(coalescer);
  await delay(ROON_TICK_MS / 5);
  t.is(fake.requests.length, 2);
  t.is(idleCalls, 1);

  let failedIdleCalls = 0;
  const failing = createFakeSend({ error: "NetworkError" });
  const failingCoalescer = new VolumeCoalescer("test", failing.send, () => failedIdleCalls++);
  failingCoalescer.step(1);
  failingCoalescer.step(1);
  await idle(failingCoalescer);
  await delay(ROON_TICK_MS / 5);
  t.is(failedIdleCalls, 1);
});
