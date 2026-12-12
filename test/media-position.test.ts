/**
 * Tests for the media position reporting logic.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import { MediaPositionTracker, POSITION_UPDATE_INTERVAL_MS, type PositionSample } from "../src/media-position.js";

const T0 = 1_000_000;
const playing = (position: number, mediaKey = "a"): PositionSample => ({ position, playing: true, mediaKey });
const paused = (position: number, mediaKey = "a"): PositionSample => ({ position, playing: false, mediaKey });

test("the first position is reported", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(0), T0));
});

test("during playback the position is reported every 10 seconds", (t) => {
  const tracker = new MediaPositionTracker();
  const reported: number[] = [];
  // Roon reports the position once per second
  for (let second = 0; second <= 35; second++) {
    if (tracker.update(playing(second), T0 + second * 1000)) {
      reported.push(second);
    }
  }
  t.deepEqual(reported, [0, 10, 20, 30]);
  t.is(POSITION_UPDATE_INTERVAL_MS, 10_000);
});

test("late or early Roon updates are not a jump", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(100), T0));
  // whole seconds, delivered with jitter
  t.false(tracker.update(playing(101), T0 + 600));
  t.false(tracker.update(playing(102), T0 + 2900));
  t.false(tracker.update(playing(104), T0 + 3200));
});

test("a seek is reported at once", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(100), T0));
  t.false(tracker.update(playing(101), T0 + 1000));
  t.true(tracker.update(playing(30), T0 + 2000), "backward");
  t.false(tracker.update(playing(31), T0 + 3000));
  t.true(tracker.update(playing(90), T0 + 4000), "forward");
  // the interval starts again with the reported position
  t.false(tracker.update(playing(99), T0 + 13_000));
  t.true(tracker.update(playing(100), T0 + 14_000));
});

test("pause and resume are reported, nothing while paused", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(50), T0));
  t.true(tracker.update(paused(52), T0 + 2000));
  t.false(tracker.update(paused(52), T0 + 60_000));
  t.false(tracker.update(paused(52), T0 + 600_000));
  t.true(tracker.update(paused(10), T0 + 601_000), "seek while paused");
  t.true(tracker.update(paused(11), T0 + 602_000), "a small seek while paused");
  t.true(tracker.update(paused(10), T0 + 603_000));
  t.true(tracker.update(playing(10), T0 + 700_000));
  t.false(tracker.update(playing(11), T0 + 701_000));
});

test("another item is reported, also at the same position", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(0, "a"), T0));
  t.false(tracker.update(playing(1, "a"), T0 + 1000));
  t.true(tracker.update(playing(2, "b"), T0 + 2000));
  // the same item starting again, e.g. repeat one
  t.false(tracker.update(playing(5, "b"), T0 + 5000));
  t.true(tracker.update(playing(0, "b"), T0 + 6000));
});

test("after a reset the next position is reported", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(0), T0));
  t.false(tracker.update(playing(1), T0 + 1000));
  tracker.reset();
  t.true(tracker.update(playing(2), T0 + 2000));
});

test("a recorded position counts as reported", (t) => {
  const tracker = new MediaPositionTracker();
  tracker.record(playing(20), T0);
  t.false(tracker.update(playing(21), T0 + 1000));
  t.true(tracker.update(playing(30), T0 + 10_000));
});

test("a clock change doesn't suppress the reports", (t) => {
  const tracker = new MediaPositionTracker();
  t.true(tracker.update(playing(20), T0));
  // clock set back by an hour
  t.true(tracker.update(playing(21), T0 - 3_600_000));
  t.false(tracker.update(playing(22), T0 - 3_599_000));
});
