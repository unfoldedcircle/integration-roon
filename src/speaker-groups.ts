/**
 * Speaker groups and playback transfer.
 *
 * A Roon group is a zone with several outputs. The first output is the primary: its playback and queue are kept when
 * outputs are added. Behavior of the Roon API this module is based on, recorded with a Roon Core 2.76:
 *
 * - `group_outputs` only adds outputs, and makes the first one in the list the primary. Outputs are only removed with
 *   `ungroup_outputs`, or if they are added to another group.
 * - The playback is interrupted for 1 to 2 seconds by every change. If another change is requested in the meantime, the
 *   playback stays paused.
 * - `transfer_zone` to a member of the same group does nothing, but is answered with success.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import * as uc from "@unfoldedcircle/integration-api";
import type { Output, Volume, Zone } from "node-roon-api";
import type RoonApiTransport from "node-roon-api-transport";
import log from "./loggers.js";
import { delay, mapRoonErrorToStatusCode, roonCall, type RoonCallback } from "./util.js";
import { calculateStepCount, clampVolume } from "./volume.js";
import { type VolumeRequest, VolumeCoalescer } from "./volume-coalescer.js";
import { findZoneOutput } from "./zone-mapping.js";

/** Maximum time to wait until the playback continues after a group change. Recorded: up to 3.8 s. */
const PLAYBACK_TIMEOUT_MS = 5000;
/** The playback doesn't continue by itself if it is reported as paused for this time. Recorded: mostly up to 1.5 s. */
const PLAYBACK_PAUSED_MS = 2500;
const PLAYBACK_POLL_INTERVAL_MS = 50;
/** Time after the last group volume request until the volume reported by Roon is used again. */
const VOLUME_SETTLE_MS = 300;

/** A Roon output as media player of this integration. */
export interface Player {
  entityId: string;
  name: string;
  /** The player is an available entity. False for an output the user deselected in the setup. */
  offered: boolean;
}

/** The driver functions required for speaker groups. */
export interface SpeakerGroupsDriver {
  readonly roonTransport: RoonApiTransport | null;
  /** Number of device volume steps per volume up / down command, 0 for automatic. */
  readonly volumeStep: number;
  /** The current Roon zones. */
  getLiveZones(): Iterable<Zone>;
  /** The media player of a Roon output. */
  playerOfOutput(output: Output): Player;
  /** The output of a media player, also if it is offline. Undefined if the player is not known. */
  outputIdOfPlayer(entityId: string): string | undefined;
  /** The group attributes of the players have changed without a Roon zone update. */
  groupAttributesChanged(): void;
}

const GROUP_COMMANDS: ReadonlySet<string> = new Set([
  uc.MediaPlayerCommands.Join,
  uc.MediaPlayerCommands.Unjoin,
  uc.MediaPlayerCommands.SetGroup,
  uc.MediaPlayerCommands.GroupVolume,
  uc.MediaPlayerCommands.GroupVolumeUp,
  uc.MediaPlayerCommands.GroupVolumeDown,
  uc.MediaPlayerCommands.GroupMute,
  uc.MediaPlayerCommands.GroupUnmute,
  uc.MediaPlayerCommands.GroupMuteToggle,
  uc.MediaPlayerCommands.TransferPlayback
]);

/** True for the commands handled by {@link SpeakerGroups.command}. */
export function isGroupCommand(cmdId: string): boolean {
  return GROUP_COMMANDS.has(cmdId);
}

/** A command which can't be executed: the status code is returned to the Remote. */
class CommandError extends Error {
  constructor(
    readonly status: uc.StatusCodes,
    message: string
  ) {
    super(message);
  }
}

/** Reports that Roon accepted the first request of a command. */
type AcceptedCallback = () => void;

/** The volume of an output set by a group volume command. */
interface GroupLevel {
  /** Exact volume in percent. The volume of the output is rounded to its step size. */
  percent: number;
  /** The rounded volume in native units, as sent to Roon. */
  value: number;
}

/**
 * The volume balance group volume changes are based on.
 *
 * The volumes are not calculated from the previous change: scaling down and up again is not symmetric, the volumes of
 * the players would become more and more equal. This also restores the balance after the group volume was 0.
 */
interface GroupBalance {
  /** Group volume in percent. */
  volume: number;
  /** Volume in percent by output ID. */
  levels: Map<string, number>;
}

/** The volume in percent without rounding, or undefined if the output has no volume level. */
function volumeLevel(v: Volume | undefined | null, value = v?.value): number | undefined {
  if (!v || v.type === "incremental" || v.min === undefined || v.max === undefined || value === undefined) {
    return undefined;
  }
  const range = v.max - v.min;
  return range > 0 ? Math.min(100, Math.max(0, ((value - v.min) / range) * 100)) : undefined;
}

/** One device step in percent of the volume range. */
function stepPercent(v: Volume): number {
  return ((v.step || 1) / (v.max! - v.min!)) * 100;
}

/** The native volume of a level in percent, rounded to the step size of the output. */
function nativeVolume(v: Volume, percent: number): number {
  const step = v.step || 1;
  const steps = Math.round(((v.max! - v.min!) * percent) / 100 / step);
  // avoid floating point artefacts with fractional step sizes
  return clampVolume(v, Number((v.min! + steps * step).toFixed(6)));
}

/**
 * Volume of a group member after changing the group volume: every member moves proportionally towards 0 or 100, so all
 * members are at 0 if the group is at 0, and at 100 if the group is at 100.
 *
 * @param level Volume of the member in percent.
 * @param from Current group volume in percent.
 * @param to New group volume in percent.
 */
export function scaleGroupLevel(level: number, from: number, to: number): number {
  let result: number;
  if (to <= from) {
    result = from > 0 ? (level * to) / from : 0;
  } else {
    result = 100 - ((100 - level) * (100 - to)) / (100 - from);
  }
  // a member can be louder than the group volume if it is switched off
  return Math.min(100, Math.max(0, result));
}

/** The output is in standby or another source is selected. */
function isSwitchedOff(output: Output): boolean {
  const control = output.source_controls?.find((c) => c.supports_standby && c.status !== "indeterminate");
  return control?.status === "standby" || control?.status === "deselected";
}

function canMute(output: Output): boolean {
  return typeof output.volume?.is_muted === "boolean";
}

function isPlaying(zone: Zone | undefined): boolean {
  return zone?.state === "playing" || zone?.state === "loading";
}

function outputIds(zone: Zone): string[] {
  return zone.outputs.map((output) => output.output_id);
}

/** The zone has a playback which can be moved: playing or paused. */
function hasPlayback(zone: Zone): boolean {
  return isPlaying(zone) || (zone.state === "paused" && !!zone.now_playing);
}

export class SpeakerGroups {
  /** Group changes are executed one after the other: Roon needs some time for each of them. */
  private queue: Promise<unknown> = Promise.resolve();
  /** A change with several Roon requests is running: the current groups are only an intermediate state. */
  private changing = false;
  private readonly volumeQueues = new Map<string, VolumeCoalescer>();
  private readonly groupLevels = new Map<string, GroupLevel>();
  private groupBalance: GroupBalance | undefined;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Roon transport the volume queues were used with. */
  private volumeTransport: RoonApiTransport | null = null;

  constructor(private readonly driver: SpeakerGroupsDriver) {}

  // --- attributes ---

  /**
   * The group attributes of a player.
   *
   * @param outputId The output of the player.
   * @return Empty if the output is not part of a current zone, and in an intermediate state of a group change.
   */
  attributes(outputId: string | undefined): uc.EntityAttributes {
    const zone = this.zoneOf(outputId);
    const attr: uc.EntityAttributes = {};
    if (!zone || this.changing) {
      return attr;
    }
    const outputs = zone.outputs;
    attr[uc.MediaPlayerAttributes.GroupMembers] =
      outputs.length > 1 ? outputs.map((output) => this.groupMember(output)) : [];
    attr[uc.MediaPlayerAttributes.GroupCandidates] = this.candidates(zone);

    const volume = this.groupVolume(outputs);
    if (volume !== undefined) {
      attr[uc.MediaPlayerAttributes.GroupVolume] = Math.round(volume);
    }
    attr[uc.MediaPlayerAttributes.GroupMuted] = this.groupMuted(outputs);
    return attr;
  }

  /**
   * The players whose playback can be moved to a player: the primary outputs of all zones with a playback.
   *
   * A follower can also take over the playback of its own group, because it leaves the group first.
   */
  transferSources(outputId: string | undefined): uc.GroupMember[] {
    const sources: Output[] = [];
    for (const zone of this.driver.getLiveZones()) {
      const primary = zone.outputs?.[0];
      if (primary && primary.output_id !== outputId && hasPlayback(zone)) {
        sources.push(primary);
      }
    }
    return this.offeredPlayers(sources);
  }

  /** The players which can be added to a group: compatible with the primary output and not in the group yet. */
  private candidates(zone: Zone): uc.GroupMember[] {
    const compatible = new Set(zone.outputs[0]?.can_group_with_output_ids ?? []);
    const outputs: Output[] = [];
    for (const other of this.driver.getLiveZones()) {
      if (other.zone_id !== zone.zone_id) {
        outputs.push(...(other.outputs ?? []).filter((output) => compatible.has(output.output_id)));
      }
    }
    return this.offeredPlayers(outputs);
  }

  /** The offered players in a stable order: the order of the Roon zones changes with every group change. */
  private offeredPlayers(outputs: Output[]): uc.GroupMember[] {
    return outputs
      .filter((output) => this.driver.playerOfOutput(output).offered)
      .map((output) => this.groupMember(output))
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.entity_id.localeCompare(b.entity_id));
  }

  private groupMember(output: Output): uc.GroupMember {
    const { entityId, name } = this.driver.playerOfOutput(output);
    return name ? { entity_id: entityId, name } : { entity_id: entityId };
  }

  private zoneOf(outputId: string | undefined): Zone | undefined {
    if (!outputId) {
      return undefined;
    }
    for (const zone of this.driver.getLiveZones()) {
      if (findZoneOutput(zone, outputId)) {
        return zone;
      }
    }
    return undefined;
  }

  // --- commands ---

  /**
   * Execute a group command, see {@link isGroupCommand}.
   *
   * A group change or transfer is successful once Roon accepted the first request. The rest runs in the background, the
   * result is reported with the attributes.
   *
   * @param outputId The output of the player the command was sent to.
   */
  async command(
    outputId: string | undefined,
    cmdId: string,
    params: uc.EntityCommandParams | undefined
  ): Promise<uc.StatusCodes> {
    try {
      switch (cmdId) {
        case uc.MediaPlayerCommands.Join: {
          const members = this.outputIdsParam(params, 1);
          await this.exclusive((accepted) => this.join(outputId, members, accepted));
          break;
        }
        case uc.MediaPlayerCommands.Unjoin: {
          const members = params?.group_members === undefined ? undefined : this.outputIdsParam(params, 1);
          await this.exclusive((accepted) => this.unjoin(outputId, members, accepted));
          break;
        }
        case uc.MediaPlayerCommands.SetGroup: {
          const members = this.outputIdsParam(params, 0);
          await this.exclusive((accepted) => this.setGroup(outputId, members, accepted));
          break;
        }
        case uc.MediaPlayerCommands.TransferPlayback: {
          const source = params?.source === undefined ? undefined : this.knownOutputId(params.source);
          await this.exclusive((accepted) => this.transferPlayback(outputId, source, accepted));
          break;
        }
        case uc.MediaPlayerCommands.GroupVolume: {
          const volume = params?.volume;
          if (typeof volume !== "number" || !(volume >= 0 && volume <= 100)) {
            throw new CommandError(uc.StatusCodes.BadRequest, `volume parameter is not valid: ${volume}`);
          }
          this.setGroupVolume(this.requireZone(outputId).outputs, volume);
          break;
        }
        case uc.MediaPlayerCommands.GroupVolumeUp:
          this.stepGroupVolume(this.requireZone(outputId).outputs, 1);
          break;
        case uc.MediaPlayerCommands.GroupVolumeDown:
          this.stepGroupVolume(this.requireZone(outputId).outputs, -1);
          break;
        case uc.MediaPlayerCommands.GroupMute:
          await this.muteGroup(this.requireZone(outputId).outputs, "mute");
          break;
        case uc.MediaPlayerCommands.GroupUnmute:
          await this.muteGroup(this.requireZone(outputId).outputs, "unmute");
          break;
        case uc.MediaPlayerCommands.GroupMuteToggle: {
          const outputs = this.requireZone(outputId).outputs;
          await this.muteGroup(outputs, this.groupMuted(outputs) ? "unmute" : "mute");
          break;
        }
        default:
          return uc.StatusCodes.NotImplemented;
      }
      return uc.StatusCodes.Ok;
    } catch (e: unknown) {
      log.warn("Group command %s failed: %s", cmdId, e instanceof Error ? e.message : e);
      return e instanceof CommandError ? e.status : mapRoonErrorToStatusCode(e);
    }
  }

  private async join(target: string | undefined, members: string[], accepted: AcceptedCallback) {
    const zone = this.requireZone(target);
    const added = this.outputsToAdd(zone, members);
    if (added.length > 0) {
      await this.groupOutputs(zone, added);
      accepted();
      await this.waitForPlayback(isPlaying(zone), [target!]);
    }
  }

  private async unjoin(target: string | undefined, members: string[] | undefined, accepted: AcceptedCallback) {
    const zone = this.requireZone(target);
    // never remove an output from another group
    const removed = (members ?? [target!]).filter((outputId) => findZoneOutput(zone, outputId));
    if (zone.outputs.length > 1 && removed.length > 0) {
      await this.ungroupOutputs(removed);
      accepted();
      await this.waitForPlayback(isPlaying(zone), outputIds(zone));
    }
  }

  private async setGroup(target: string | undefined, members: string[], accepted: AcceptedCallback) {
    const zone = this.requireZone(target);
    const others = members.filter((outputId) => outputId !== target);
    if (others.length === 0 && zone.outputs[0]?.output_id !== target) {
      // a follower leaves the group: the other members keep playing together
      return this.unjoin(target, undefined, accepted);
    }
    // the primary keeps its playback: with an empty list, the other members leave
    const added = this.outputsToAdd(zone, others);
    const removed = outputIds(zone).filter((outputId) => outputId !== target && !others.includes(outputId));
    const playing = isPlaying(zone);

    if (added.length === 0 || removed.length === 0) {
      if (added.length > 0) {
        await this.groupOutputs(zone, added);
      } else if (removed.length > 0) {
        await this.ungroupOutputs(removed);
      } else {
        return;
      }
      accepted();
      await this.waitForPlayback(playing, outputIds(zone));
      return;
    }

    // Add first: the playback also continues if the primary leaves. The player takes over as primary in this case.
    const primary = zone.outputs[0]!.output_id;
    await this.multiStepChange(async () => {
      await this.groupOutputs(zone, added, removed.includes(primary) ? target : primary);
      accepted();
      const settled = await this.waitForPlayback(playing, [target!]);
      await this.ungroupOutputs(removed);
      return settled;
    });
    await this.finishPlayback(playing, target!);
  }

  private async transferPlayback(target: string | undefined, source: string | undefined, accepted: AcceptedCallback) {
    const targetZone = this.requireZone(target);
    const follower = targetZone.outputs[0]?.output_id !== target;
    let sourceZone: Zone | undefined;
    if (source === undefined) {
      sourceZone = this.playingZone(targetZone, follower);
      if (!sourceZone) {
        throw new CommandError(uc.StatusCodes.BadRequest, "no player is playing");
      }
    } else {
      sourceZone = this.requireZone(source);
    }
    const sameGroup = sourceZone.zone_id === targetZone.zone_id;
    if (source === target || (sameGroup && !follower)) {
      log.info("The player already has the playback");
      return;
    }

    // the player whose playback is moved, also if the zone gets a new ID
    const sourceOutputId = sourceZone.outputs[0]!.output_id;
    const playing = isPlaying(sourceZone);
    const transfer = () => {
      log.info("Transfer playback from %s to %s", sourceOutputId, target);
      return this.transportCall((transport, cb) => transport.transfer_zone(sourceOutputId, target!, cb));
    };
    if (!follower) {
      await transfer();
      accepted();
      await this.waitForPlayback(playing, [target!]);
      return;
    }

    // Roon would transfer the playback to the whole group, or do nothing if it's the group of the source
    await this.multiStepChange(async () => {
      await this.ungroupOutputs([target!]);
      accepted();
      const settled = await this.waitForPlayback(playing && sameGroup, [sourceOutputId]);
      await transfer();
      return settled;
    });
    await this.finishPlayback(playing, target!);
  }

  /** Execute a change with several Roon requests, without reporting the intermediate groups. */
  private async multiStepChange(change: () => Promise<boolean>) {
    this.changing = true;
    try {
      if (!(await change())) {
        log.warn("The playback didn't continue in time between two group changes");
      }
    } finally {
      this.changing = false;
      this.driver.groupAttributesChanged();
    }
  }

  /** The zone to take the playback from if the source is not specified. */
  private playingZone(targetZone: Zone, includeOwnGroup: boolean): Zone | undefined {
    let ownGroup: Zone | undefined;
    for (const zone of this.driver.getLiveZones()) {
      const primary = zone.outputs?.[0];
      if (!primary || !isPlaying(zone) || !this.driver.playerOfOutput(primary).offered) {
        continue;
      }
      if (zone.zone_id !== targetZone.zone_id) {
        return zone;
      }
      ownGroup = includeOwnGroup ? zone : undefined;
    }
    return ownGroup;
  }

  /**
   * The requested outputs which are not in the group yet.
   *
   * Outputs which are offline are left out: an activity should also work if one of the players is switched off.
   */
  private outputsToAdd(zone: Zone, requested: string[]): string[] {
    const missing = requested.filter((outputId) => !findZoneOutput(zone, outputId));
    const online = missing.filter((outputId) => this.zoneOf(outputId));
    if (missing.length > 0 && online.length === 0 && requested.length === missing.length) {
      throw new CommandError(uc.StatusCodes.ServiceUnavailable, "the players are offline");
    }
    if (online.length < missing.length) {
      log.warn("Not adding %d offline player(s) to the group", missing.length - online.length);
    }
    const compatible = zone.outputs[0]?.can_group_with_output_ids ?? [];
    const incompatible = online.find((outputId) => !compatible.includes(outputId));
    if (incompatible) {
      throw new CommandError(uc.StatusCodes.BadRequest, `output can't be grouped: ${incompatible}`);
    }
    return online;
  }

  /**
   * Add outputs to a group.
   *
   * @param primary The first output becomes the primary of the group in Roon: the current one, if not set.
   */
  private groupOutputs(zone: Zone, added: string[], primary = zone.outputs[0]!.output_id): Promise<void> {
    const outputs = [primary, ...added];
    log.info("Group outputs: %s", outputs);
    return this.transportCall((transport, cb) => transport.group_outputs(outputs, cb));
  }

  private ungroupOutputs(outputs: string[]): Promise<void> {
    log.info("Ungroup outputs: %s", outputs);
    return this.transportCall((transport, cb) => transport.ungroup_outputs(outputs, cb));
  }

  /**
   * Wait until the playback continues after a group change: with another change before that, it would stay paused.
   *
   * @param playing False if nothing was playing before the change: there is nothing to wait for.
   * @param outputs The outputs which can continue the playback: it's not always the previous primary.
   * @return false if the playback didn't continue in time.
   */
  private async waitForPlayback(playing: boolean, outputs: string[]): Promise<boolean> {
    if (!playing) {
      return true;
    }
    const deadline = Date.now() + PLAYBACK_TIMEOUT_MS;
    let pausedSince: number | undefined;
    for (;;) {
      const states = outputs.map((outputId) => this.zoneOf(outputId)?.state);
      if (states.includes("playing")) {
        break;
      }
      const now = Date.now();
      pausedSince = states.every((state) => state === "paused") ? (pausedSince ?? now) : undefined;
      const paused = pausedSince !== undefined && now - pausedSince >= PLAYBACK_PAUSED_MS;
      if (paused || now >= deadline || !this.driver.roonTransport) {
        return false;
      }
      await delay(PLAYBACK_POLL_INTERVAL_MS);
    }
    return true;
  }

  /** The playback should continue after several changes: start it if Roon left it paused. */
  private async finishPlayback(playing: boolean, outputId: string) {
    if (!(await this.waitForPlayback(playing, [outputId])) && this.zoneOf(outputId)?.state === "paused") {
      log.info("Continue the paused playback after the group change");
      await this.transportCall((transport, cb) => transport.control(outputId, "play", cb));
    }
  }

  /**
   * Execute a group change after all previous ones are finished.
   *
   * @param change The change. It calls the given function once Roon accepted the first request.
   * @return Resolves when the change is accepted or finished, rejects if it fails before that.
   */
  private exclusive(change: (accepted: AcceptedCallback) => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let accepted = false;
      this.queue = this.queue
        .then(() =>
          change(() => {
            accepted = true;
            resolve();
          })
        )
        .then(resolve, (e: unknown) => {
          if (accepted) {
            log.error("Group change failed after the first request: %s", e instanceof Error ? e.message : e);
          }
          reject(e);
        });
    });
  }

  private transportCall(invoke: (transport: RoonApiTransport, cb: RoonCallback) => void): Promise<void> {
    const transport = this.driver.roonTransport;
    if (!transport) {
      return Promise.reject(new Error("ServiceUnavailable"));
    }
    return roonCall((cb) => invoke(transport, cb));
  }

  private requireZone(outputId: string | undefined): Zone {
    const zone = this.zoneOf(outputId);
    if (!zone) {
      throw new CommandError(uc.StatusCodes.ServiceUnavailable, `player is offline: ${outputId}`);
    }
    return zone;
  }

  /** The outputs of the players in the `group_members` parameter. */
  private outputIdsParam(params: uc.EntityCommandParams | undefined, minimum: number): string[] {
    const members: unknown = params?.group_members;
    if (!Array.isArray(members) || members.length < minimum) {
      throw new CommandError(uc.StatusCodes.BadRequest, `group_members parameter is not valid: ${members}`);
    }
    return [...new Set(members.map((entityId) => this.knownOutputId(entityId)))];
  }

  private knownOutputId(entityId: unknown): string {
    if (typeof entityId !== "string" || entityId === "") {
      throw new CommandError(uc.StatusCodes.BadRequest, `player is not valid: ${entityId}`);
    }
    const outputId = this.driver.outputIdOfPlayer(entityId);
    if (!outputId) {
      throw new CommandError(uc.StatusCodes.NotFound, `unknown player: ${entityId}`);
    }
    return outputId;
  }

  // --- group volume ---

  /** The volume of the loudest output which is switched on, in percent. Undefined if no output has a volume level. */
  private groupVolume(outputs: Output[]): number | undefined {
    const levels = (list: Output[]) => list.map((o) => this.level(o)).filter((level) => level !== undefined);
    const on = levels(outputs.filter((output) => !isSwitchedOff(output)));
    const used = on.length > 0 ? on : levels(outputs);
    return used.length > 0 ? Math.max(...used) : undefined;
  }

  /**
   * Volume of an output in percent.
   *
   * After a group volume command, it is the requested volume without rounding, as long as the volume isn't changed
   * otherwise: the balance of the group is kept, also with many small changes.
   */
  private level(output: Output): number | undefined {
    return this.requestedLevel(output) ?? volumeLevel(output.volume);
  }

  /** The requested volume of the last group volume command, or undefined if the volume was changed otherwise. */
  private requestedLevel(output: Output): number | undefined {
    const requested = this.groupLevels.get(output.output_id);
    return requested && (this.volumePending || requested.value === output.volume?.value)
      ? requested.percent
      : undefined;
  }

  /** The balance to use for a group volume change: the last one, if neither the group nor a volume was changed since. */
  private currentBalance(outputs: Output[], volume: number): GroupBalance {
    const levels = new Map<string, number>();
    let unchanged = true;
    for (const output of outputs) {
      const level = this.level(output);
      if (level !== undefined) {
        levels.set(output.output_id, level);
        unchanged &&= this.requestedLevel(output) !== undefined && !!this.groupBalance?.levels.has(output.output_id);
      }
    }
    if (!this.groupBalance || !unchanged || this.groupBalance.levels.size !== levels.size) {
      this.groupBalance = { volume, levels };
    }
    return this.groupBalance;
  }

  private setGroupVolume(outputs: Output[], volume: number) {
    this.useCurrentTransport();
    const current = this.groupVolume(outputs);
    if (current === undefined) {
      throw new CommandError(uc.StatusCodes.BadRequest, "no player of the group has a volume level");
    }
    const balance = this.currentBalance(outputs, current);
    for (const output of outputs) {
      const level = balance.levels.get(output.output_id);
      const v = output.volume;
      if (level === undefined || !v) {
        continue;
      }
      const percent = scaleGroupLevel(level, balance.volume, volume);
      const value = nativeVolume(v, percent);
      const reached = volumeLevel(v, value)!;
      // the volume limit set in Roon can be lower
      const limited = Math.abs(reached - percent) > stepPercent(v);
      this.groupLevels.set(output.output_id, { percent: limited ? reached : percent, value });
      this.volumeQueue(output).absolute(value);
    }
    this.driver.groupAttributesChanged();
  }

  /** Change the group volume by one volume step of the loudest player. Players without a volume level also step. */
  private stepGroupVolume(outputs: Output[], direction: 1 | -1) {
    this.useCurrentTransport();
    const incremental = outputs.filter((output) => output.volume?.type === "incremental");
    const current = this.groupVolume(outputs);
    if (current === undefined && incremental.length === 0) {
      throw new CommandError(uc.StatusCodes.BadRequest, "no player of the group has a volume control");
    }
    if (current !== undefined) {
      const loudest = outputs.find((output) => this.level(output) === current)!.volume!;
      const step = calculateStepCount(loudest, this.driver.volumeStep) * stepPercent(loudest);
      this.setGroupVolume(outputs, Math.min(100, Math.max(0, current + direction * step)));
    }
    for (const output of incremental) {
      this.volumeQueue(output).step(direction);
    }
  }

  private volumeQueue(output: Output): VolumeCoalescer {
    const outputId = output.output_id;
    let queue = this.volumeQueues.get(outputId);
    if (!queue) {
      const send = (request: VolumeRequest) =>
        this.transportCall((transport, cb) =>
          // steps are only used for incremental volume controls
          transport.change_volume(outputId, request.kind === "steps" ? "relative" : "absolute", request.value, cb)
        );
      queue = new VolumeCoalescer(output.display_name, send, () => this.scheduleSettled());
      this.volumeQueues.set(outputId, queue);
    }
    return queue;
  }

  /** Don't wait for volume requests sent over a previous Roon Core connection. */
  private useCurrentTransport() {
    if (this.driver.roonTransport !== this.volumeTransport) {
      this.volumeTransport = this.driver.roonTransport;
      this.volumeQueues.forEach((queue) => queue.clear());
      this.volumeQueues.clear();
      this.groupLevels.clear();
      this.groupBalance = undefined;
      clearTimeout(this.settleTimer);
      this.settleTimer = undefined;
    }
  }

  /** True while the volume reported by Roon lags behind the requested group volume. */
  private get volumePending(): boolean {
    return (
      this.volumeTransport === this.driver.roonTransport &&
      (this.settleTimer !== undefined || [...this.volumeQueues.values()].some((queue) => queue.busy))
    );
  }

  private scheduleSettled() {
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined;
      if (!this.volumePending) {
        this.driver.groupAttributesChanged();
      }
    }, VOLUME_SETTLE_MS);
  }

  /** True if all outputs of the group which can be muted are muted. */
  private groupMuted(outputs: Output[]): boolean {
    const mutable = outputs.filter(canMute);
    return mutable.length > 0 && mutable.every((output) => output.volume!.is_muted);
  }

  private async muteGroup(outputs: Output[], how: "mute" | "unmute") {
    const mutable = outputs.filter(canMute);
    if (mutable.length === 0) {
      throw new CommandError(uc.StatusCodes.BadRequest, "no player of the group can be muted");
    }
    await Promise.all(
      mutable.map((output) => this.transportCall((transport, cb) => transport.mute(output.output_id, how, cb)))
    );
  }
}
