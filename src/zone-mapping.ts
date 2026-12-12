/**
 * Mapping between configured media-player entities and the current Roon zones.
 *
 * A Roon zone ID is not stable: grouping outputs removes their zones and creates a new zone with a new ID for the group,
 * ungrouping restores the original zones. The output ID of an endpoint is stable. A media-player entity is therefore
 * bound to one output: the first output of the zone it was configured from. The entity follows that output into
 * whatever zone currently contains it. The entity ID stays the ID of the configured zone.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import type { Output, Zone } from "node-roon-api";

/**
 * The output a configured entity is bound to: the first output of the configured zone.
 *
 * @param configuredZone The zone stored in the configuration during setup.
 * @return The output ID, or undefined if the configured zone has no outputs.
 */
export function entityOutputId(configuredZone: Zone | null | undefined): string | undefined {
  return configuredZone?.outputs?.[0]?.output_id || undefined;
}

/**
 * Find an output of a zone.
 *
 * @param zone The current Roon zone.
 * @param outputId The output to look for. If not set, the first output of the zone is returned.
 * @return The output, or undefined if the zone doesn't contain it.
 */
export function findZoneOutput(zone: Zone | null | undefined, outputId?: string): Output | undefined {
  const outputs = zone?.outputs;
  if (!Array.isArray(outputs)) {
    return undefined;
  }
  if (!outputId) {
    return outputs[0];
  }
  return outputs.find((output) => output?.output_id === outputId);
}

/**
 * All configured entities represented by a current Roon zone.
 *
 * A grouped zone contains multiple outputs and can therefore map to multiple entities.
 * A configured zone without outputs is matched by its zone ID.
 *
 * @param configuredZones The zones stored in the configuration. The zone ID is the entity ID.
 * @param zone A current Roon zone.
 * @return The entity IDs, empty if the zone doesn't contain an output of a configured entity.
 */
export function entityIdsForZone(configuredZones: Iterable<Zone>, zone: Zone | null | undefined): string[] {
  const entityIds: string[] = [];
  if (!zone) {
    return entityIds;
  }
  for (const configuredZone of configuredZones) {
    const outputId = entityOutputId(configuredZone);
    const matches = outputId ? findZoneOutput(zone, outputId) !== undefined : configuredZone.zone_id === zone.zone_id;
    if (matches) {
      entityIds.push(configuredZone.zone_id);
    }
  }
  return entityIds;
}
