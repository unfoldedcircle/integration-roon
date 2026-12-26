/**
 * Which Roon outputs get a media-player entity.
 *
 * A media-player entity is bound to one Roon output, see `zone-mapping.ts`. The configuration stores one record per
 * entity. A record has the shape of a Roon zone for compatibility with existing configurations:
 * - `zone_id` is the entity ID. For entities created by older versions this is the ID of the Roon zone at setup time.
 *   Entities created from now on use the ID of their output.
 * - `outputs[0]` is the output the entity is bound to.
 *
 * Existing records are never re-keyed: the entity IDs are stored on the Remote in activities, pages and button mappings.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import type { Output, Zone } from "node-roon-api";
import { entityOutputId, findZoneOutput } from "./zone-mapping.js";

/** Prefix of the setup field ID of a zone candidate. */
const SELECTION_FIELD_PREFIX = "zone_";

/** A Roon output which can be selected in the setup. */
export interface ZoneCandidate {
  /** The entity ID. */
  id: string;
  /** The output the entity is bound to. Not set for a configured zone without outputs. */
  outputId?: string;
  /** Name shown to the user. */
  name: string;
  /** The configuration record to store if the candidate is selected. */
  record: Zone;
  /** True if the output is part of a current Roon zone. */
  online: boolean;
  /** The preselection: false for an output the user deselected in an earlier setup. */
  selected: boolean;
}

/** A current Roon output without a media-player entity, and the zone it belongs to. */
export interface UnboundOutput {
  output: Output;
  zone: Zone;
}

/**
 * Create the configuration record of an entity bound to an output.
 *
 * @param entityId The entity ID: the ID of an existing record, or the output ID for a new entity.
 * @param output The Roon output.
 */
export function outputRecord(entityId: string, output: Output): Zone {
  return {
    zone_id: entityId,
    display_name: output.display_name,
    outputs: [output]
  } as Zone;
}

/**
 * Update the volume control of the output in a configuration record. Everything else is kept.
 *
 * @param record The configuration record.
 * @param volume The current volume control, undefined if the output doesn't have one anymore.
 */
export function recordWithVolume(record: Zone, volume: Output["volume"]): Zone {
  const [output, ...others] = record.outputs ?? [];
  return output ? { ...record, outputs: [{ ...output, volume }, ...others] } : record;
}

/**
 * The current Roon outputs which have no media-player entity.
 *
 * @param configured The configuration records.
 * @param liveZones The current Roon zones.
 * @param ignoredOutputs The outputs the user deselected in the setup: they are never returned.
 * @return The outputs by output ID.
 */
export function unboundOutputs(
  configured: Iterable<Zone>,
  liveZones: Iterable<Zone>,
  ignoredOutputs: { has(outputId: string): boolean } = new Set<string>()
): Map<string, UnboundOutput> {
  const bound = new Set<string>();
  const configuredZoneIds = new Set<string>();
  for (const record of configured) {
    const outputId = entityOutputId(record);
    if (outputId) {
      bound.add(outputId);
    } else {
      configuredZoneIds.add(record.zone_id);
    }
  }

  const unbound = new Map<string, UnboundOutput>();
  for (const zone of liveZones) {
    // a configured zone without outputs is matched by its zone ID: it represents all outputs of that zone
    if (!zone || !Array.isArray(zone.outputs) || configuredZoneIds.has(zone.zone_id)) {
      continue;
    }
    for (const output of zone.outputs) {
      const outputId = output?.output_id;
      if (typeof outputId !== "string" || outputId.length === 0) {
        continue;
      }
      if (!bound.has(outputId) && !ignoredOutputs.has(outputId) && !unbound.has(outputId)) {
        unbound.set(outputId, { output, zone });
      }
    }
  }
  return unbound;
}

/**
 * The outputs offered in the setup: all configured entities, also if their output is offline, and all other current
 * Roon outputs. Sorted by name.
 *
 * - A configured entity keeps its ID. Its record is refreshed with the current output data if the output is online.
 * - A current output without an entity gets its output ID as entity ID. It is preselected, unless the user deselected
 *   it in an earlier setup: then it is not preselected and gets the entity ID it had before.
 *
 * @param configured The configuration records.
 * @param liveZones The current Roon zones.
 * @param ignoredOutputs The outputs the user deselected in an earlier setup: the former entity ID by output ID.
 */
export function zoneCandidates(
  configured: Iterable<Zone>,
  liveZones: Zone[],
  ignoredOutputs: ReadonlyMap<string, string> = new Map()
): ZoneCandidate[] {
  const candidates: ZoneCandidate[] = [];
  const configuredRecords = [...configured];

  for (const record of configuredRecords) {
    const outputId = entityOutputId(record);
    if (!outputId) {
      candidates.push({
        id: record.zone_id,
        name: record.display_name || record.zone_id,
        record,
        online: liveZones.some((zone) => zone?.zone_id === record.zone_id),
        selected: true
      });
      continue;
    }
    let liveOutput: Output | undefined;
    for (const zone of liveZones) {
      liveOutput = findZoneOutput(zone, outputId);
      if (liveOutput) {
        break;
      }
    }
    const updated = liveOutput ? outputRecord(record.zone_id, liveOutput) : record;
    candidates.push({
      id: record.zone_id,
      outputId,
      name: updated.display_name || record.display_name || record.zone_id,
      record: updated,
      online: !!liveOutput,
      selected: true
    });
  }

  // all other outputs, including the ones the user deselected before
  for (const [outputId, { output }] of unboundOutputs(configuredRecords, liveZones)) {
    // the former entity ID must not be in use by another entity
    const formerId = ignoredOutputs.get(outputId);
    const id = formerId && !configuredRecords.some((record) => record.zone_id === formerId) ? formerId : outputId;
    candidates.push({
      id,
      outputId,
      name: output.display_name || outputId,
      record: outputRecord(id, output),
      online: true,
      selected: !ignoredOutputs.has(outputId)
    });
  }

  return candidates.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** The ID of the setup field to select a candidate. */
export function selectionFieldId(candidateId: string): string {
  return `${SELECTION_FIELD_PREFIX}${candidateId}`;
}

/**
 * Evaluate the zone selection of the setup.
 *
 * @param candidates The candidates offered to the user.
 * @param inputValues The values of the setup fields. A checkbox value is a boolean or the string `true` / `false`.
 * @return The IDs of the selected candidates. A candidate without an input value keeps its preselection.
 */
export function parseSelection(
  candidates: ZoneCandidate[],
  inputValues: Record<string, unknown> | undefined
): Set<string> {
  const selected = new Set<string>();
  for (const candidate of candidates) {
    const value = inputValues?.[selectionFieldId(candidate.id)];
    let isSelected = candidate.selected;
    if (typeof value === "boolean") {
      isSelected = value;
    } else if (typeof value === "string" && value.trim() !== "") {
      isSelected = ["true", "1", "on", "yes"].includes(value.trim().toLowerCase());
    }
    if (isSelected) {
      selected.add(candidate.id);
    }
  }
  return selected;
}
