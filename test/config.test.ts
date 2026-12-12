import test from "ava";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Zone } from "node-roon-api";
import Config from "../src/config.js";

const CFG_FILENAME = "roon_config.json";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uc-roon-config-test-"));
  tempDirs.push(dir);
  return dir;
}

test.after.always(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function zone(zoneId: string, displayName: string = zoneId): Zone {
  return {
    zone_id: zoneId,
    display_name: displayName,
    outputs: [],
    state: "stopped",
    is_next_allowed: false,
    is_previous_allowed: false,
    is_pause_allowed: false,
    is_play_allowed: true,
    is_seek_allowed: false,
    queue_items_remaining: 0,
    queue_time_remaining: 0,
    settings: { loop: "disabled", shuffle: false, auto_radio: false }
  } as unknown as Zone;
}

test("creates an empty configuration file if none exists", (t) => {
  const dir = tempDir();
  const cfg = new Config(dir);

  t.deepEqual(cfg.getZoneIds(), []);
  t.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, CFG_FILENAME), "utf-8")), {});
});

test("loads an existing configuration with full zone objects", (t) => {
  const dir = tempDir();
  const stored = { z1: zone("z1", "Living Room"), z2: zone("z2", "Kitchen") };
  fs.writeFileSync(path.join(dir, CFG_FILENAME), JSON.stringify(stored, null, 2));

  const cfg = new Config(dir);

  t.deepEqual(cfg.getZoneIds().sort(), ["z1", "z2"]);
  t.is(cfg.getZone("z1")?.display_name, "Living Room");
  t.true(cfg.hasZone("z2"));
  t.false(fs.existsSync(path.join(dir, `${CFG_FILENAME}.corrupt`)));
});

test("corrupt configuration file is moved aside and an empty configuration is used", (t) => {
  const dir = tempDir();
  const cfgPath = path.join(dir, CFG_FILENAME);
  fs.writeFileSync(cfgPath, '{ "z1": { "zone_id": "z1", "display_na');

  const cfg = new Config(dir);

  t.deepEqual(cfg.getZoneIds(), []);
  t.false(fs.existsSync(cfgPath));
  t.is(fs.readFileSync(`${cfgPath}.corrupt`, "utf-8"), '{ "z1": { "zone_id": "z1", "display_na');

  // configuration can be saved again afterwards
  t.true(cfg.replaceZones([zone("z1")]));
  t.deepEqual(new Config(dir).getZoneIds(), ["z1"]);
});

test("empty configuration file is moved aside and an empty configuration is used", (t) => {
  const dir = tempDir();
  const cfgPath = path.join(dir, CFG_FILENAME);
  fs.writeFileSync(cfgPath, "");

  const cfg = new Config(dir);

  t.deepEqual(cfg.getZoneIds(), []);
  t.true(fs.existsSync(`${cfgPath}.corrupt`));
});

test("configuration file with a non-object JSON value is moved aside", (t) => {
  const dir = tempDir();
  const cfgPath = path.join(dir, CFG_FILENAME);
  fs.writeFileSync(cfgPath, "[1, 2, 3]");

  const cfg = new Config(dir);

  t.deepEqual(cfg.getZoneIds(), []);
  t.true(fs.existsSync(`${cfgPath}.corrupt`));
});

test("invalid zone entries are ignored", (t) => {
  const dir = tempDir();
  const stored = { z1: zone("z1"), bad1: { display_name: "no id" }, bad2: "string", bad3: null };
  fs.writeFileSync(path.join(dir, CFG_FILENAME), JSON.stringify(stored));

  const cfg = new Config(dir);

  t.deepEqual(cfg.getZoneIds(), ["z1"]);
});

test("replaceZones replaces all zones in one write without leaving a temp file", (t) => {
  const dir = tempDir();
  const cfgPath = path.join(dir, CFG_FILENAME);
  const cfg = new Config(dir);
  cfg.updateZone(zone("old1"));
  cfg.updateZone(zone("old2"));

  t.true(cfg.replaceZones([zone("new1", "New 1"), zone("new2")]));

  t.deepEqual(cfg.getZoneIds().sort(), ["new1", "new2"]);
  t.false(cfg.hasZone("old1"));
  t.false(fs.existsSync(`${cfgPath}.tmp`));

  const persisted = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
  t.deepEqual(Object.keys(persisted).sort(), ["new1", "new2"]);
  t.is(persisted.new1.display_name, "New 1");

  const reloaded = new Config(dir);
  t.deepEqual(reloaded.getZoneIds().sort(), ["new1", "new2"]);
});

test("write errors are reported and not thrown", (t) => {
  const dir = tempDir();
  const cfg = new Config(dir);
  // a directory in place of the temp file makes the write fail
  fs.mkdirSync(path.join(dir, `${CFG_FILENAME}.tmp`));

  let result: boolean | undefined;
  t.notThrows(() => {
    result = cfg.replaceZones([zone("z1")]);
  });
  t.false(result);
  // in-memory configuration is still updated, file is unchanged
  t.true(cfg.hasZone("z1"));
  t.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, CFG_FILENAME), "utf-8")), {});
});
