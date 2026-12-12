/**
 * Tests for the selection of Roon outputs which get a media-player entity.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import type { Output, Zone } from "node-roon-api";
import {
  outputRecord,
  parseSelection,
  selectionFieldId,
  unboundOutputs,
  zoneCandidates
} from "../src/zone-selection.js";

const output = (id: string, name = id): Output =>
  ({ output_id: `out-${id}`, zone_id: `zone-${id}`, display_name: name }) as Output;
const zone = (id: string, outputs: Output[], name = id): Zone =>
  ({ zone_id: `zone-${id}`, display_name: name, outputs, state: "stopped" }) as Zone;

const a = output("a", "Attic");
const b = output("b", "Bath");
const c = output("c", "Cellar");

test("outputRecord: the record of an entity bound to an output", (t) => {
  t.deepEqual(outputRecord("entity-1", a), { zone_id: "entity-1", display_name: "Attic", outputs: [a] } as Zone);
});

test("unboundOutputs: outputs without a configured entity", (t) => {
  const configured = [zone("a", [a])];
  const live = [zone("a", [a]), zone("b", [b]), zone("c", [c])];

  t.deepEqual([...unboundOutputs(configured, live).keys()], ["out-b", "out-c"]);
  t.is(unboundOutputs(configured, live).get("out-b")?.zone, live[1]);
  t.deepEqual([...unboundOutputs(configured, live, new Set(["out-b"])).keys()], ["out-c"]);
  t.deepEqual([...unboundOutputs(live, live).keys()], []);
  t.deepEqual([...unboundOutputs([], []).keys()], []);
});

test("unboundOutputs: an entity is bound to the first output of its record only", (t) => {
  // configured from a zone which was a group at setup time
  const configured = [zone("group", [a, b])];
  // now grouped differently
  const live = [zone("x", [b, a]), zone("c", [c])];

  t.deepEqual([...unboundOutputs(configured, live).keys()], ["out-b", "out-c"]);
});

test("unboundOutputs: a configured zone without outputs represents the zone with its ID", (t) => {
  const configured = [{ zone_id: "zone-a", display_name: "A" } as Zone];
  const live = [zone("a", [a]), zone("b", [b])];

  t.deepEqual([...unboundOutputs(configured, live).keys()], ["out-b"]);
});

test("unboundOutputs: invalid zones and outputs are ignored", (t) => {
  const live = [
    null,
    { zone_id: "zone-x" },
    { zone_id: "zone-y", outputs: [null, {}, { output_id: "" }, b, b] }
  ] as unknown as Zone[];

  t.deepEqual([...unboundOutputs([], live).keys()], ["out-b"]);
});

test("zoneCandidates: a first setup offers all outputs with their output ID, sorted by name", (t) => {
  const candidates = zoneCandidates([], [zone("c", [c]), zone("ab", [b, a], "Bath + 1")]);

  t.deepEqual(
    candidates.map((x) => [x.id, x.outputId, x.name, x.online, x.selected]),
    [
      ["out-a", "out-a", "Attic", true, true],
      ["out-b", "out-b", "Bath", true, true],
      ["out-c", "out-c", "Cellar", true, true]
    ]
  );
  t.deepEqual(candidates[0]!.record, outputRecord("out-a", a));
});

test("zoneCandidates: configured entities keep their ID and are offered if they are offline", (t) => {
  const configured = [zone("a", [{ ...a, display_name: "Old name" } as Output], "Old name"), zone("b", [b], "Bath")];
  const candidates = zoneCandidates(configured, [zone("new-id", [a, c], "Attic + 1")]);

  t.deepEqual(
    candidates.map((x) => [x.id, x.outputId, x.name, x.online, x.selected]),
    [
      ["zone-a", "out-a", "Attic", true, true],
      ["zone-b", "out-b", "Bath", false, true],
      ["out-c", "out-c", "Cellar", true, true]
    ]
  );
  // online: refreshed with the current output, offline: the stored record
  t.deepEqual(candidates[0]!.record, outputRecord("zone-a", a));
  t.is(candidates[1]!.record, configured[1]!);
});

test("zoneCandidates: a deselected output is offered without preselection and with its former entity ID", (t) => {
  const live = [zone("a", [a]), zone("b", [b])];
  const ignored = new Map([["out-b", "zone-b"]]);

  const candidates = zoneCandidates([zone("a", [a])], live, ignored);
  t.deepEqual(
    candidates.map((x) => [x.id, x.outputId, x.selected]),
    [
      ["zone-a", "out-a", true],
      ["zone-b", "out-b", false]
    ]
  );
  t.deepEqual(candidates[1]!.record, outputRecord("zone-b", b));

  // the former ID is in use by another entity
  const inUse = zoneCandidates([zone("b", [a])], live, ignored);
  t.deepEqual(
    inUse.map((x) => [x.id, x.outputId, x.selected]),
    [
      ["zone-b", "out-a", true],
      ["out-b", "out-b", false]
    ]
  );
});

test("zoneCandidates: a configured zone without outputs is kept as is", (t) => {
  const legacy = { zone_id: "zone-a", display_name: "A" } as Zone;
  const candidates = zoneCandidates([legacy], [zone("a", [a])]);

  t.is(candidates.length, 1);
  t.is(candidates[0]!.id, "zone-a");
  t.is(candidates[0]!.outputId, undefined);
  t.is(candidates[0]!.online, true);
  t.is(candidates[0]!.record, legacy);
});

test("parseSelection: checkbox values as booleans or strings, missing values keep the preselection", (t) => {
  const candidates = zoneCandidates(
    [],
    [zone("a", [a]), zone("b", [b]), zone("c", [c])],
    new Map([["out-c", "out-c"]])
  );
  const field = selectionFieldId;

  t.deepEqual([...parseSelection(candidates, undefined)], ["out-a", "out-b"]);
  t.deepEqual([...parseSelection(candidates, {})], ["out-a", "out-b"]);
  t.deepEqual(
    [...parseSelection(candidates, { [field("out-a")]: "false", [field("out-b")]: "true", [field("out-c")]: "true" })],
    ["out-b", "out-c"]
  );
  t.deepEqual(
    [...parseSelection(candidates, { [field("out-a")]: false, [field("out-b")]: " TRUE ", [field("out-c")]: true })],
    ["out-b", "out-c"]
  );
  t.deepEqual(
    [...parseSelection(candidates, { [field("out-a")]: "", [field("out-b")]: "0", [field("out-c")]: 1 })],
    ["out-a"]
  );
  t.deepEqual([...parseSelection(candidates, { [field("out-a")]: "no", [field("out-b")]: "off" })], []);
});
