/**
 * Tests for the mapping between configured entities and current Roon zones, including grouped zones.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import * as uc from "@unfoldedcircle/integration-api";
import type { Output, Zone } from "node-roon-api";
import { getStandbySupport, mediaPlayerAttributesFromZone } from "../src/util.js";
import { entityIdsForZone, entityOutputId, findZoneOutput } from "../src/zone-mapping.js";

function output(
  id: string,
  value: number,
  options: { muted?: boolean; standby?: "selected" | "standby" } = {}
): Output {
  return {
    output_id: `output-${id}`,
    zone_id: `zone-${id}`,
    display_name: id,
    state: "paused",
    volume: { type: "number", min: 0, max: 100, step: 1, value, is_muted: options.muted ?? false },
    source_controls: options.standby
      ? [{ control_key: "1", display_name: id, supports_standby: true, status: options.standby }]
      : undefined
  } as unknown as Output;
}

function zone(id: string, outputs: Output[], state = "paused"): Zone {
  return {
    zone_id: `zone-${id}`,
    display_name: id,
    state,
    outputs,
    settings: { loop: "disabled", shuffle: false, auto_radio: false }
  } as unknown as Zone;
}

// configuration: two single-output zones as stored during setup
const kitchen = zone("kitchen", [output("kitchen", 20)]);
const living = zone("living", [output("living", 40)]);
const configured = [kitchen, living];

test("entityOutputId: an entity is bound to the first output of the configured zone", (t) => {
  t.is(entityOutputId(kitchen), "output-kitchen");
  t.is(entityOutputId(zone("group", [output("a", 1), output("b", 2)])), "output-a");
  t.is(entityOutputId(zone("empty", [])), undefined);
  t.is(entityOutputId(null), undefined);
  t.is(entityOutputId({ zone_id: "x" } as unknown as Zone), undefined);
});

test("findZoneOutput: finds an output by ID, defaults to the first output", (t) => {
  const group = zone("group", [output("living", 40), output("kitchen", 20)]);
  t.is(findZoneOutput(group, "output-kitchen")?.display_name, "kitchen");
  t.is(findZoneOutput(group)?.display_name, "living");
  t.is(findZoneOutput(group, "output-other"), undefined);
  t.is(findZoneOutput(undefined, "output-kitchen"), undefined);
  t.is(findZoneOutput({ zone_id: "x" } as unknown as Zone), undefined);
});

test("entityIdsForZone: an ungrouped zone maps to its own entity only", (t) => {
  t.deepEqual(entityIdsForZone(configured, zone("kitchen", [output("kitchen", 25)])), ["zone-kitchen"]);
  t.deepEqual(entityIdsForZone(configured, zone("other", [output("other", 1)])), []);
  t.deepEqual(entityIdsForZone(configured, undefined), []);
});

test("entityIdsForZone: a grouped zone with a new zone ID maps to all entities with an output in it", (t) => {
  // Roon creates a new zone for the group: its ID matches none of the configured zones
  const group = zone("new-group-id", [output("living", 40), output("kitchen", 20), output("other", 5)]);
  t.deepEqual(entityIdsForZone(configured, group).sort(), ["zone-kitchen", "zone-living"]);
});

test("entityIdsForZone: an entity configured from a group follows its first output only", (t) => {
  const configuredGroup = zone("group", [output("a", 1), output("b", 2)]);
  // after ungrouping there is a zone for each output
  t.deepEqual(entityIdsForZone([configuredGroup], zone("a", [output("a", 1)])), ["zone-group"]);
  t.deepEqual(entityIdsForZone([configuredGroup], zone("b", [output("b", 2)])), []);
});

test("entityIdsForZone: a configured zone without outputs is matched by its zone ID", (t) => {
  const noOutputs = zone("legacy", []);
  t.deepEqual(entityIdsForZone([noOutputs], zone("legacy", [output("x", 1)])), ["zone-legacy"]);
  t.deepEqual(entityIdsForZone([noOutputs], zone("other", [output("x", 1)])), []);
});

test("mediaPlayerAttributesFromZone: each entity of a group gets the volume and mute state of its own output", (t) => {
  const group = zone("new-group-id", [output("living", 40), output("kitchen", 20, { muted: true })], "playing");

  const livingAttr = mediaPlayerAttributesFromZone(group, undefined, "output-living");
  const kitchenAttr = mediaPlayerAttributesFromZone(group, undefined, "output-kitchen");

  // both show the playback state of the group
  t.is(livingAttr[uc.MediaPlayerAttributes.State], uc.MediaPlayerStates.Playing);
  t.is(kitchenAttr[uc.MediaPlayerAttributes.State], uc.MediaPlayerStates.Playing);
  t.is(livingAttr[uc.MediaPlayerAttributes.Volume], 40);
  t.is(livingAttr[uc.MediaPlayerAttributes.Muted], false);
  t.is(kitchenAttr[uc.MediaPlayerAttributes.Volume], 20);
  t.is(kitchenAttr[uc.MediaPlayerAttributes.Muted], true);
});

test("mediaPlayerAttributesFromZone: without an output ID the first output is used as before", (t) => {
  const group = zone("group", [output("living", 40), output("kitchen", 20)]);
  t.is(mediaPlayerAttributesFromZone(group)[uc.MediaPlayerAttributes.Volume], 40);
  // an unknown output ID falls back to the first output
  t.is(mediaPlayerAttributesFromZone(group, undefined, "output-other")[uc.MediaPlayerAttributes.Volume], 40);
});

test("mediaPlayerAttributesFromZone: power state of a grouped entity comes from its own output", (t) => {
  const group = zone(
    "new-group-id",
    [output("amp", 40, { standby: "standby" }), output("kitchen", 20, { standby: "selected" })],
    "playing"
  );
  t.is(
    mediaPlayerAttributesFromZone(group, undefined, "output-amp")[uc.MediaPlayerAttributes.State],
    uc.MediaPlayerStates.Off
  );
  t.is(
    mediaPlayerAttributesFromZone(group, undefined, "output-kitchen")[uc.MediaPlayerAttributes.State],
    uc.MediaPlayerStates.Playing
  );
});

test("getStandbySupport: uses the output of the entity in a grouped zone", (t) => {
  const group = zone("new-group-id", [output("amp", 40, { standby: "selected" }), output("kitchen", 20)]);
  t.true(getStandbySupport(group));
  t.true(getStandbySupport(group, "output-amp"));
  t.false(getStandbySupport(group, "output-kitchen"));
});
