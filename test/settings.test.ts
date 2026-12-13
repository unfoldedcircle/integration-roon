/**
 * Tests for the driver settings and the volume step calculation.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import fs from "fs";
import os from "os";
import path from "path";
import type { Volume } from "node-roon-api";
import Settings, { parseBoolean, parseVolumeStep, VOLUME_STEP_AUTO, VOLUME_STEP_MAX } from "../src/settings.js";
import { calculateStepCount } from "../src/volume.js";

function tempDir(t: { teardown: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roon-settings-"));
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("parseVolumeStep: accepts integers 0..20 as number or string", (t) => {
  t.is(parseVolumeStep(0), 0);
  t.is(parseVolumeStep("0"), 0);
  t.is(parseVolumeStep("5"), 5);
  t.is(parseVolumeStep(VOLUME_STEP_MAX), VOLUME_STEP_MAX);
  for (const invalid of [undefined, null, "", " ", "abc", -1, 21, 1.5, "2.5", NaN, {}, true]) {
    t.is(parseVolumeStep(invalid), undefined, `value: ${String(invalid)}`);
  }
});

test("parseBoolean: accepts booleans and true / false strings", (t) => {
  t.true(parseBoolean(true));
  t.false(parseBoolean(false));
  t.true(parseBoolean("true"));
  t.true(parseBoolean(" TRUE "));
  t.false(parseBoolean("false"));
  for (const invalid of [undefined, null, "", "yes", 1, 0, {}]) {
    t.is(parseBoolean(invalid), undefined, `value: ${String(invalid)}`);
  }
});

test("Settings: the group volume setting is off by default, stored and loaded again", (t) => {
  const dir = tempDir(t);
  t.false(new Settings(dir).groupVolume);
  const settings = new Settings(dir);
  t.true(settings.setVolumeStep(3));
  t.true(settings.setGroupVolume(true));
  const loaded = new Settings(dir);
  t.true(loaded.groupVolume);
  t.is(loaded.volumeStep, 3);
  fs.writeFileSync(path.join(dir, "roon_settings.json"), '{"volume_step": 2, "group_volume": "x"}');
  t.false(new Settings(dir).groupVolume);
});

test("Settings: Core address, update of several values and delete", (t) => {
  const dir = tempDir(t);
  const settings = new Settings(dir);
  t.is(settings.coreAddress, null);
  t.true(settings.update({ volumeStep: 2, coreAddress: { host: "10.0.0.5", port: 9100 } }));
  let loaded = new Settings(dir);
  t.deepEqual(loaded.coreAddress, { host: "10.0.0.5", port: 9100 });
  t.is(loaded.volumeStep, 2);
  t.false(loaded.groupVolume);
  const file = JSON.parse(fs.readFileSync(path.join(dir, "roon_settings.json"), "utf-8"));
  t.is(file.core_address, "10.0.0.5:9100");

  // undefined keeps the value, null switches back to automatic discovery
  t.true(loaded.update({ groupVolume: true }));
  t.deepEqual(new Settings(dir).coreAddress, { host: "10.0.0.5", port: 9100 });
  t.true(loaded.update({ coreAddress: null }));
  loaded = new Settings(dir);
  t.is(loaded.coreAddress, null);
  t.true(loaded.groupVolume);

  t.true(loaded.delete());
  t.deepEqual(fs.readdirSync(dir), []);
  t.is(loaded.volumeStep, VOLUME_STEP_AUTO);
  t.false(loaded.groupVolume);
  t.true(loaded.delete());
});

test("Settings: an invalid Core address in the file is ignored", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "roon_settings.json"), '{"core_address": "not valid!", "volume_step": 3}');
  const settings = new Settings(dir);
  t.is(settings.coreAddress, null);
  t.is(settings.volumeStep, 3);
});

test("Settings: defaults without a file, and no file is created by loading", (t) => {
  const dir = tempDir(t);
  const settings = new Settings(dir);
  t.is(settings.volumeStep, VOLUME_STEP_AUTO);
  t.deepEqual(fs.readdirSync(dir), []);
});

test("Settings: a stored volume step is loaded again", (t) => {
  const dir = tempDir(t);
  t.true(new Settings(dir).setVolumeStep(10));
  t.is(new Settings(dir).volumeStep, 10);
  t.deepEqual(fs.readdirSync(dir), ["roon_settings.json"]);
});

test("Settings: an invalid file or value falls back to the default", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "roon_settings.json");
  for (const content of ["", "{", "[]", '{"volume_step": 99}', '{"volume_step": "x"}', '{"other": 1}']) {
    fs.writeFileSync(file, content);
    t.is(new Settings(dir).volumeStep, VOLUME_STEP_AUTO, content);
  }
  const settings = new Settings(dir);
  settings.setVolumeStep(99);
  t.is(settings.volumeStep, VOLUME_STEP_AUTO);
});

test("Settings: deselected outputs are stored together with the volume step", (t) => {
  const dir = tempDir(t);
  const settings = new Settings(dir);
  t.is(settings.ignoredOutputs.size, 0);

  t.true(settings.setVolumeStep(3));
  t.true(
    settings.setIgnoredOutputs([
      ["out-1", "zone-1"],
      ["out-2", "out-2"]
    ])
  );
  // changing one setting keeps the other
  t.true(settings.setVolumeStep(4));

  const loaded = new Settings(dir);
  t.is(loaded.volumeStep, 4);
  t.deepEqual(
    [...loaded.ignoredOutputs],
    [
      ["out-1", "zone-1"],
      ["out-2", "out-2"]
    ]
  );
  t.true(loaded.setIgnoredOutputs([]));
  t.is(new Settings(dir).ignoredOutputs.size, 0);
  t.is(new Settings(dir).volumeStep, 4);
});

test("Settings: a settings file of a previous version and invalid deselected outputs are accepted", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "roon_settings.json");
  fs.writeFileSync(file, '{"volume_step": 2}');
  t.is(new Settings(dir).ignoredOutputs.size, 0);
  t.is(new Settings(dir).volumeStep, 2);

  for (const content of ['{"ignored_outputs": ["a"]}', '{"ignored_outputs": "a"}', '{"ignored_outputs": null}']) {
    fs.writeFileSync(file, content);
    t.is(new Settings(dir).ignoredOutputs.size, 0, content);
  }
  fs.writeFileSync(file, '{"ignored_outputs": {"out-1": "zone-1", "out-2": 5, "out-3": ""}}');
  t.deepEqual([...new Settings(dir).ignoredOutputs], [["out-1", "zone-1"]]);
});

const volume = (type: string, step?: number): Volume =>
  ({ type, min: -80, max: 0, value: -40, step, is_muted: false }) as Volume;

test("calculateStepCount: automatic step is one unit, but at least one device step", (t) => {
  t.is(calculateStepCount(volume("number", 1)), 1);
  t.is(calculateStepCount(volume("number", 2)), 1);
  t.is(calculateStepCount(volume("db", 1)), 1);
  t.is(calculateStepCount(volume("db", 0.5)), 2);
  // feature-and-bug-tracker #769: Lyngdorf TDAI 1120 with 0.1 dB steps
  t.is(calculateStepCount(volume("db", 0.1)), 10);
  t.is(calculateStepCount(volume("db", 0.25)), 4);
  // missing or invalid step size
  t.is(calculateStepCount(volume("db")), 1);
  t.is(calculateStepCount(volume("db", 0)), 1);
  t.is(calculateStepCount(volume("db", -1)), 1);
  t.is(calculateStepCount(volume("db", NaN)), 1);
});

test("calculateStepCount: a configured step is used as is, except for incremental volume", (t) => {
  t.is(calculateStepCount(volume("number", 1), 3), 3);
  t.is(calculateStepCount(volume("db", 0.1), 5), 5);
  t.is(calculateStepCount(volume("db", 0.1), 0), 10);
  t.is(calculateStepCount(volume("incremental"), 5), 1);
  t.is(calculateStepCount(volume("incremental")), 1);
  // invalid configured values are treated as automatic
  t.is(calculateStepCount(volume("number", 1), -2), 1);
  t.is(calculateStepCount(volume("number", 1), 1.5), 1);
});
