import test from "ava";
import { EventEmitter } from "node:events";
import { forEachSafe, installCrashGuards } from "../src/crash-guards.js";

test("forEachSafe: an error for one item does not stop processing of the others", (t) => {
  const processed: number[] = [];
  t.notThrows(() =>
    forEachSafe(
      [1, 2, 3],
      (item) => {
        if (item === 2) {
          throw new TypeError("malformed zone");
        }
        processed.push(item);
      },
      "test"
    )
  );
  t.deepEqual(processed, [1, 3]);
});

test("forEachSafe: ignores missing or non-array input", (t) => {
  let calls = 0;
  const fn = () => calls++;
  t.notThrows(() => forEachSafe(undefined, fn, "test"));
  t.notThrows(() => forEachSafe(null, fn, "test"));
  t.notThrows(() => forEachSafe({} as unknown as number[], fn, "test"));
  t.is(calls, 0);
});

test("installCrashGuards: registers unhandledRejection and uncaughtException handlers that do not throw", (t) => {
  const emitter = new EventEmitter();
  installCrashGuards(emitter as unknown as NodeJS.Process);

  t.is(emitter.listenerCount("unhandledRejection"), 1);
  t.is(emitter.listenerCount("uncaughtException"), 1);

  t.notThrows(() => emitter.emit("unhandledRejection", new RangeError("Invalid page number: 0"), Promise.resolve()));
  t.notThrows(() => emitter.emit("uncaughtException", new TypeError("boom")));
});
