import test from "ava";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  calculateVolumeUp,
  calculateVolumeDown,
  calculateVolumeNormalized,
  calculateVolumeAbsolute,
  calculateVolumeToPercentage,
  calculateVolumeAfterSteps,
  calculateValueToPercentage,
  clampVolume,
  volumeRange
} from "../src/volume.js";
import type { Volume } from "node-roon-api";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolve the path to the test data
// When running from dist, the path is relative to dist/test
const dataDir = path.resolve(__dirname, "../../test/data/volume-control");

function loadTestData(filename: string) {
  const filePath = path.join(dataDir, filename);
  const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  return data.outputs[0].volume as Volume;
}

/** Rounds a value to a multiple of the step size, starting at the minimum. */
function onStep(value: number, min: number, step = 1) {
  return Number((min + Math.round((value - min) / step) * step).toFixed(6));
}

const jsonFiles = fs.readdirSync(dataDir).filter((f) => f.endsWith(".json"));

test("incremental volume: up and down", (t) => {
  const v: Volume = {
    type: "incremental",
    is_muted: false
  };

  t.deepEqual(calculateVolumeUp(v), { how: "relative", value: 1 });
  t.deepEqual(calculateVolumeDown(v), { how: "relative", value: -1 });

  t.throws(() => calculateVolumeNormalized(v, 0.5), {
    message: "Incremental volume does not support absolute volume setting"
  });
  t.throws(() => calculateVolumeAbsolute(v, 50), {
    message: "Incremental volume does not support absolute volume setting"
  });
});

test("volume without range: should throw for normalized", (t) => {
  const v: Volume = {
    type: "number",
    value: 50,
    is_muted: false
  };

  t.throws(() => calculateVolumeNormalized(v, 0.5), {
    message: "Volume range (min/max) not provided by Roon"
  });

  v.min = 1;
  t.throws(() => calculateVolumeNormalized(v, 0.5), {
    message: "Volume range (min/max) not provided by Roon"
  });

  v.min = undefined;
  v.max = 100;
  t.throws(() => calculateVolumeNormalized(v, 0.5), {
    message: "Volume range (min/max) not provided by Roon"
  });
});

test("custom volume ranges: up/down/normalized/absolute", (t) => {
  const ranges: { type: "db" | "number"; min: number; max: number; step?: number }[] = [
    { type: "number", min: 0, max: 100, step: 1 },
    { type: "number", min: 1, max: 100, step: 0.5 },
    { type: "db", min: -100, max: 0, step: 1 },
    { type: "db", min: -80, max: -10, step: 0.5 },
    { type: "db", min: -80, max: 18, step: 2 },
    { type: "number", min: 0, max: 80, step: 1 },
    { type: "db", min: -144, max: 0, step: 0.1 },
    { type: "number", min: 0, max: 127, step: 1 },
    { type: "number", min: 0, max: 100 } // Missing step
  ];

  for (const range of ranges) {
    const v: Volume = {
      type: range.type,
      min: range.min,
      max: range.max,
      step: range.step,
      is_muted: false
    };

    // make sure relative_step is using the fixed step size and not the provided Volume.step value!
    const expectedStep = 1;

    // Test Volume Up
    t.deepEqual(
      calculateVolumeUp(v),
      { how: "relative_step", value: expectedStep },
      `Up for range ${range.min}..${range.max} (${range.type})`
    );

    // Test Volume Down
    t.deepEqual(
      calculateVolumeDown(v),
      { how: "relative_step", value: -expectedStep },
      `Down for range ${range.min}..${range.max} (${range.type})`
    );

    // Test Volume Normalized (0.5)
    const midValue = onStep(range.min + (range.max - range.min) * 0.5, range.min, range.step);
    t.deepEqual(
      calculateVolumeNormalized(v, 0.5),
      { how: "absolute", value: midValue },
      `Normalized 0.5 for range ${range.min}..${range.max}`
    );

    // Test Volume Normalized (0.0 - min)
    t.deepEqual(
      calculateVolumeNormalized(v, 0),
      { how: "absolute", value: range.min },
      `Normalized 0.0 for range ${range.min}..${range.max}`
    );

    // Test Volume Normalized (1.0 - max)
    t.deepEqual(
      calculateVolumeNormalized(v, 1),
      { how: "absolute", value: range.max },
      `Normalized 1.0 for range ${range.min}..${range.max}`
    );

    // Test Volume Normalized (out of bounds)
    t.deepEqual(
      calculateVolumeNormalized(v, -10),
      { how: "absolute", value: range.min },
      `Normalized -10 (clamped) for range ${range.min}..${range.max}`
    );
    t.deepEqual(
      calculateVolumeNormalized(v, 10),
      { how: "absolute", value: range.max },
      `Normalized 10 (clamped) for range ${range.min}..${range.max}`
    );

    // Test Volume Absolute (midValue)
    t.deepEqual(
      calculateVolumeAbsolute(v, midValue),
      { how: "absolute", value: midValue },
      `Absolute midValue for range ${range.min}..${range.max}`
    );

    // Test Volume Absolute (clamped min)
    t.deepEqual(
      calculateVolumeAbsolute(v, range.min - 10),
      { how: "absolute", value: range.min },
      `Absolute min-10 for range ${range.min}..${range.max}`
    );

    // Test Volume Absolute (clamped max)
    t.deepEqual(
      calculateVolumeAbsolute(v, range.max + 10),
      { how: "absolute", value: range.max },
      `Absolute max+10 for range ${range.min}..${range.max}`
    );
  }
});

test("unknown volume type: should default to relative_step", (t) => {
  const v = {
    type: "unknown",
    step: 2,
    is_muted: false
  } as unknown as Volume;

  t.deepEqual(calculateVolumeUp(v), { how: "relative_step", value: 1 });
  t.deepEqual(calculateVolumeDown(v), { how: "relative_step", value: -1 });
});

test("volume absolute without range: should not clamp", (t) => {
  const v: Volume = {
    type: "number",
    value: 50,
    is_muted: false
  };

  t.deepEqual(calculateVolumeAbsolute(v, 75), { how: "absolute", value: 75 });
  t.deepEqual(calculateVolumeAbsolute(v, 25), { how: "absolute", value: 25 });
});

test("calculateVolumeToPercentage", (t) => {
  const cases: { v: Partial<Volume>; expected: number }[] = [
    { v: { type: "number", min: 0, max: 100, value: 50 }, expected: 50 },
    { v: { type: "number", min: 0, max: 100, value: 0 }, expected: 0 },
    { v: { type: "number", min: 0, max: 100, value: 100 }, expected: 100 },
    { v: { type: "db", min: -80, max: 0, value: -40 }, expected: 50 },
    { v: { type: "db", min: -80, max: 0, value: -80 }, expected: 0 },
    { v: { type: "db", min: -80, max: 0, value: 0 }, expected: 100 },
    { v: { type: "db", min: -80, max: 20, value: 0 }, expected: 80 },
    { v: { type: "incremental", value: 50 }, expected: 0 },
    { v: { type: "number", min: 0, max: 100, value: 33.3 }, expected: 33 },
    { v: { type: "number", min: 0, max: 100, value: 33.6 }, expected: 34 }
  ];

  for (const c of cases) {
    t.is(calculateVolumeToPercentage(c.v as Volume), c.expected, `Case ${JSON.stringify(c.v)}`);
  }
});

for (const file of jsonFiles) {
  test(`Volume control: ${file}`, (t) => {
    const v = loadTestData(file);
    // make sure relative_step is using the fixed step size and not the provided Volume.step value!
    const step = 1;

    // Test Volume Up
    t.deepEqual(calculateVolumeUp(v), { how: "relative_step", value: step });

    // Test Volume Down
    t.deepEqual(calculateVolumeDown(v), { how: "relative_step", value: -step });

    if (v.min !== undefined && v.max !== undefined) {
      // 0..100 % is the range between the volume limits set in Roon
      const min = v.hard_limit_min ?? v.min;
      const max = v.hard_limit_max ?? v.max;
      const midValue = onStep(min + (max - min) * 0.5, v.min, v.step);
      t.deepEqual(calculateVolumeNormalized(v, 0.5), { how: "absolute", value: midValue });
      t.deepEqual(calculateVolumeNormalized(v, 0), { how: "absolute", value: min });
      t.deepEqual(calculateVolumeNormalized(v, 1), { how: "absolute", value: max });

      t.deepEqual(calculateVolumeAbsolute(v, midValue), { how: "absolute", value: midValue });
      t.deepEqual(calculateVolumeAbsolute(v, min - 10), { how: "absolute", value: min });
      t.deepEqual(calculateVolumeAbsolute(v, max + 10), { how: "absolute", value: max });

      // every slider position is a valid value, and shown as the same percentage if there are enough steps
      for (let percent = 0; percent <= 100; percent++) {
        const { value } = calculateVolumeNormalized(v, percent / 100);
        const steps = (value - v.min) / (v.step ?? 1);
        t.true(value >= min && value <= max, `${percent} % is within the limits: ${value}`);
        t.true(Math.abs(steps - Math.round(steps)) < 1e-6, `${percent} % is a multiple of the step size: ${value}`);
        t.true(Math.abs(calculateValueToPercentage(v, value) - percent) <= 1, `${percent} % is shown for ${value}`);
      }
    }
  });
}

// --- volume limits set in Roon --------------------------------------------------------------------------------------

/** Volume control with a maximum of 8 and a comfort limit of 6, as reported by a Roon Core 2.76. */
const LIMITED: Volume = {
  type: "number",
  min: 0,
  max: 100,
  value: 5,
  step: 1,
  is_muted: false,
  hard_limit_min: 0,
  hard_limit_max: 8,
  soft_limit: 6
};

test("volume limits: 0..100 % is the range between the limits, the comfort limit can be exceeded", (t) => {
  t.deepEqual(volumeRange(LIMITED), { min: 0, max: 8 });
  t.deepEqual(calculateVolumeNormalized(LIMITED, 1), { how: "absolute", value: 8 });
  t.deepEqual(calculateVolumeNormalized(LIMITED, 0.5), { how: "absolute", value: 4 });
  t.is(calculateValueToPercentage(LIMITED, 4), 50);
  t.is(calculateValueToPercentage(LIMITED, 8), 100);
});

test("volume limits: a volume outside the limits is shown as 0 or 100 %", (t) => {
  t.is(calculateValueToPercentage(LIMITED, 10), 100);
  t.is(calculateValueToPercentage({ ...LIMITED, hard_limit_min: 3 }, 1), 0);
  t.is(calculateValueToPercentage({ ...LIMITED, hard_limit_min: 8 }, 8), 0);
});

test("volume limits: limits which don't match the range of the device are ignored", (t) => {
  t.deepEqual(volumeRange({ ...LIMITED, hard_limit_min: -10, hard_limit_max: 200 }), { min: 0, max: 100 });
  t.deepEqual(volumeRange({ ...LIMITED, hard_limit_min: 50, hard_limit_max: 8 }), { min: 0, max: 100 });
  t.is(volumeRange({ type: "incremental" }), undefined);
  t.is(volumeRange({ type: "number", min: 0 }), undefined);
});

// --- optimistic volume value ----------------------------------------------------------------------------------------

test("calculateVolumeAfterSteps: number volume adds steps × step size", (t) => {
  const v: Volume = { type: "number", min: 0, max: 100, step: 1, value: 32, is_muted: false };
  t.is(calculateVolumeAfterSteps(v, 32, 1), 33);
  t.is(calculateVolumeAfterSteps(v, 32, 10), 42);
  t.is(calculateVolumeAfterSteps(v, 32, -2), 30);
  t.is(calculateVolumeAfterSteps(v, 32, 0), 32);
});

test("calculateVolumeAfterSteps: clamps to min and max", (t) => {
  const v: Volume = { type: "number", min: 1, max: 100, step: 1, value: 99, is_muted: false };
  t.is(calculateVolumeAfterSteps(v, 99, 5), 100);
  t.is(calculateVolumeAfterSteps(v, 2, -5), 1);
});

test("calculateVolumeAfterSteps: clamps to the maximum set in Roon, not to the comfort limit", (t) => {
  t.is(calculateVolumeAfterSteps(LIMITED, 5, 1), 6);
  t.is(calculateVolumeAfterSteps(LIMITED, 6, 1), 7);
  t.is(calculateVolumeAfterSteps(LIMITED, 7, 1), 8);
  t.is(calculateVolumeAfterSteps(LIMITED, 8, 1), 8);
  t.is(calculateVolumeAfterSteps(LIMITED, 8, -5), 3);
});

test("calculateVolumeAfterSteps: db volume with fractional step", (t) => {
  const v: Volume = { type: "db", min: -99.9, max: -10, step: 0.1, value: -25, hard_limit_max: -25, is_muted: false };
  t.is(calculateVolumeAfterSteps(v, -25.3, 1), -25.2);
  t.is(calculateVolumeAfterSteps(v, -25.3, 3), -25);
  t.is(calculateVolumeAfterSteps(v, -25.3, 10), -25);
  t.is(calculateVolumeAfterSteps(v, -99.8, -5), -99.9);
});

test("calculateVolumeAfterSteps: missing step size defaults to 1", (t) => {
  const v: Volume = { type: "number", min: 0, max: 100, value: 50, is_muted: false };
  t.is(calculateVolumeAfterSteps(v, 50, 2), 52);
});

test("calculateVolumeAfterSteps: incremental volume has no value", (t) => {
  const v: Volume = { type: "incremental", is_muted: false };
  t.is(calculateVolumeAfterSteps(v, 0, 1), undefined);
});

test("clampVolume: without a range the value is unchanged", (t) => {
  t.is(clampVolume({ type: "number" }, 123), 123);
  t.is(clampVolume({ type: "number", min: 0, max: 100, hard_limit_max: 60 }, 70), 60);
  t.is(clampVolume({ type: "number", min: 0, max: 100, hard_limit_max: 60 }, -1), 0);
});

test("calculateValueToPercentage: converts a native value with the volume range", (t) => {
  const v: Volume = { type: "number", min: 0, max: 100, step: 1, value: 32, is_muted: false };
  t.is(calculateValueToPercentage(v, 42), 42);
  const yamaha: Volume = { type: "number", min: 1, max: 100, step: 1, value: 71, is_muted: false };
  t.is(calculateValueToPercentage(yamaha, 100), 100);
  t.is(calculateValueToPercentage(yamaha, 1), 0);
  const db: Volume = { type: "db", min: -80, max: 0, step: 0.5, value: -40, is_muted: false };
  t.is(calculateValueToPercentage(db, -20), 75);
  t.is(calculateValueToPercentage({ type: "incremental" }, 5), 0);
});
