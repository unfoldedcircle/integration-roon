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
import type { OutputVolumes, VolumeChange } from "./output-volume.js";
import { delay, mapRoonErrorToStatusCode, roonCall, type RoonCallback } from "./util.js";
import { calculateStepCount, calculateVolumeNormalized, volumeRange } from "./volume.js";
import { findZoneOutput } from "./zone-mapping.js";

/** Maximum time to wait until the playback continues after a group change. Recorded: up to 3.8 s. */
const PLAYBACK_TIMEOUT_MS = 5000;
/** The playback doesn't continue by itself if it is reported as paused for this time. Recorded: mostly up to 1.5 s. */
const PLAYBACK_PAUSED_MS = 2500;
const PLAYBACK_POLL_INTERVAL_MS = 50;
/** Maximum time to wait until a zone which isn't playing has its state back after a change. Recorded: up to 1.6 s. */
const RESTORE_TIMEOUT_MS = 3000;
/**
 * Maximum time to wait after a change until the other changed zones have their state back. Recorded: up to 0.6 s after
 * the zone the change was requested for. A zone can also lose its queue.
 */
const OTHER_ZONES_TIMEOUT_MS = 2000;
/**
 * Maximum time until a group command is answered which has to wait for other changes. They take several seconds each: the
 * Remote would report a timeout.
 */
const COMMAND_ANSWER_MS = 3000;
/** Maximum time a playback command waits for a running change. */
const PLAYBACK_COMMAND_WAIT_MS = 3000;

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
  /** Volume changes of all outputs. */
  readonly outputVolumes: OutputVolumes;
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

/** A running group change or transfer. */
interface GroupChange {
  /** The outputs whose zones are changed, with the playback of the zone before the change. */
  readonly outputs: Map<string, Playback>;
  /** Several Roon requests are required: the current groups are only an intermediate state. */
  intermediate: boolean;
  /** The playback may be started again if Roon leaves it paused. False after a playback command of the user. */
  resume: boolean;
  /** Reports that Roon accepted the first request. */
  readonly accepted: () => void;
}

/**
 * Playback of a zone before a change. Roon restores it after a short interruption.
 *
 * `paused` is also a stopped zone with an item in its queue, `none` is a zone with an empty queue.
 */
type Playback = "playing" | "paused" | "none";

/**
 * The volume balance group volume changes are based on: volume in percent by output ID.
 *
 * The volumes are not calculated from the previous change: a volume limited to 100, or a group volume of 0, would lose the
 * balance.
 */
type GroupBalance = ReadonlyMap<string, number>;

/** The volume of an output after a group volume command. */
interface GroupLevel {
  /** Exact volume in percent. The volume of the output is rounded to its step size. */
  percent: number;
  /** The balance the volume was calculated from. */
  balance: GroupBalance;
}

/** The volume in percent of the usable range without rounding, or undefined if the output has no volume level. */
function volumeLevel(v: Volume | undefined | null, value: number | undefined): number | undefined {
  const range = v ? volumeRange(v) : undefined;
  if (!range || value === undefined || range.max <= range.min) {
    return undefined;
  }
  return Math.min(100, Math.max(0, ((value - range.min) / (range.max - range.min)) * 100));
}

/** One device step in percent of the usable range. */
function stepPercent(v: Volume): number {
  const range = volumeRange(v);
  return range && range.max > range.min ? ((v.step || 1) / (range.max - range.min)) * 100 : 0;
}

/**
 * Volume of a group member after changing the group volume: all members are multiplied by the same factor, limited to 100.
 *
 * All members are at 0 if the group is at 0. If the group is at 100, only the loudest member is at 100.
 *
 * @param level Volume of the member in percent.
 * @param from Current group volume in percent.
 * @param to New group volume in percent.
 */
export function scaleGroupLevel(level: number, from: number, to: number): number {
  // no factor from 0: all members which are switched on are at 0, and get the same volume
  const result = from > 0 ? (level * to) / from : Math.max(level, to);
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

function playbackOf(zone: Zone): Playback {
  return isPlaying(zone) ? "playing" : zone.state === "paused" || zone.now_playing ? "paused" : "none";
}

/** Roon reports a zone as stopped and without the item of its queue while its group is changed. */
function isInterrupted(zone: Zone | undefined): boolean {
  return (zone?.state ?? "stopped") === "stopped" && !zone?.now_playing;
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
  /** Number of running and waiting changes. */
  private queued = 0;
  /** The running change. */
  private change: GroupChange | undefined;
  /** Outputs of finished changes whose zone might not have its state back yet, with the time to wait for it. */
  private readonly restoring = new Map<string, number>();
  /** Result of the last group volume command by output ID. */
  private readonly groupLevels = new Map<string, GroupLevel>();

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
    if (!zone || (this.change?.intermediate && this.change.outputs.has(outputId!))) {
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

  /**
   * Wait for the running change of the zone of a player, before a playback command is sent to it.
   *
   * Roon stops the zone for a moment after every group change, and then restores the previous state. It acknowledges a
   * playback command during this time, but mostly ignores it.
   *
   * @return Resolves when the zone has its state back, at the latest after {@link PLAYBACK_COMMAND_WAIT_MS}. Undefined
   *   if the zone isn't being changed.
   */
  waitForChange(outputId: string | undefined): Promise<void> | undefined {
    return outputId && this.isChanging(outputId) ? this.waitUntilChanged(outputId) : undefined;
  }

  private async waitUntilChanged(outputId: string) {
    const deadline = Date.now() + PLAYBACK_COMMAND_WAIT_MS;
    while (this.isChanging(outputId) && Date.now() < deadline) {
      await delay(PLAYBACK_POLL_INTERVAL_MS);
    }
    if (this.change?.outputs.has(outputId)) {
      this.change.resume = false;
    }
  }

  /** The zone of an output is part of the running change, or doesn't have its state back after the last one. */
  private isChanging(outputId: string): boolean {
    if (!this.driver.roonTransport) {
      // nothing to wait for: the command fails
      return false;
    }
    if (this.change?.outputs.has(outputId)) {
      return true;
    }
    return Date.now() < (this.restoring.get(outputId) ?? 0) && isInterrupted(this.zoneOf(outputId));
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
          await this.exclusive((change) => this.join(outputId, members, change));
          break;
        }
        case uc.MediaPlayerCommands.Unjoin: {
          const members = params?.group_members === undefined ? undefined : this.outputIdsParam(params, 1);
          await this.exclusive((change) => this.unjoin(outputId, members, change));
          break;
        }
        case uc.MediaPlayerCommands.SetGroup: {
          const members = this.outputIdsParam(params, 0);
          await this.exclusive((change) => this.setGroup(outputId, members, change));
          break;
        }
        case uc.MediaPlayerCommands.TransferPlayback: {
          const source = params?.source === undefined ? undefined : this.knownOutputId(params.source);
          await this.exclusive((change) => this.transferPlayback(outputId, source, change));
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

  private async join(target: string | undefined, members: string[], change: GroupChange) {
    const zone = this.requireZone(target);
    const added = this.outputsToAdd(zone, members);
    if (added.length > 0) {
      const playback = playbackOf(zone);
      this.addOutputs(change, [target!, ...added]);
      await this.groupOutputs(zone, added);
      change.accepted();
      await this.waitForPlayback(playback, [target!]);
    } else if (!members.some((outputId) => findZoneOutput(zone, outputId))) {
      throw new CommandError(uc.StatusCodes.ServiceUnavailable, "the players are offline");
    }
  }

  private async unjoin(target: string | undefined, members: string[] | undefined, change: GroupChange) {
    const zone = this.requireZone(target);
    // never remove an output from another group
    const removed = (members ?? [target!]).filter((outputId) => findZoneOutput(zone, outputId));
    if (zone.outputs.length > 1 && removed.length > 0) {
      const playback = playbackOf(zone);
      this.addOutputs(change, [target!]);
      await this.ungroupOutputs(removed);
      change.accepted();
      await this.waitForPlayback(playback, outputIds(zone));
    }
  }

  private async setGroup(target: string | undefined, members: string[], change: GroupChange) {
    const zone = this.requireZone(target);
    const others = members.filter((outputId) => outputId !== target);
    if (others.length === 0 && zone.outputs[0]?.output_id !== target) {
      // a follower leaves the group: the other members keep playing together
      return this.unjoin(target, undefined, change);
    }
    // the primary keeps its playback: with an empty list, the other members leave
    const added = this.outputsToAdd(zone, others);
    const removed = outputIds(zone).filter((outputId) => outputId !== target && !others.includes(outputId));
    const playback = playbackOf(zone);
    this.addOutputs(change, [target!, ...added]);

    if (added.length === 0 || removed.length === 0) {
      if (added.length > 0) {
        await this.groupOutputs(zone, added);
      } else if (removed.length > 0) {
        // also if the requested players are offline: the group is what is left of it
        await this.ungroupOutputs(removed);
      } else if (others.length > 0 && !others.some((outputId) => findZoneOutput(zone, outputId))) {
        throw new CommandError(uc.StatusCodes.ServiceUnavailable, "the players are offline");
      } else {
        return;
      }
      change.accepted();
      await this.waitForPlayback(playback, outputIds(zone));
      return;
    }

    // Add first: the playback also continues if the primary leaves. The player takes over as primary in this case.
    const primary = zone.outputs[0]!.output_id;
    await this.multiStepChange(change, async () => {
      await this.groupOutputs(zone, added, removed.includes(primary) ? target : primary);
      change.accepted();
      const settled = await this.waitForContinuation(playback, [target!]);
      await this.ungroupOutputs(removed);
      return settled;
    });
    await this.finishPlayback(change, playback, target!);
  }

  private async transferPlayback(target: string | undefined, source: string | undefined, change: GroupChange) {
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
    const playback = playbackOf(sourceZone);
    this.addOutputs(change, [target!, sourceOutputId]);
    const transfer = () => {
      log.info("Transfer playback from %s to %s", sourceOutputId, target);
      return this.transportCall((transport, cb) => transport.transfer_zone(sourceOutputId, target!, cb));
    };
    if (!follower) {
      await transfer();
      change.accepted();
      await this.waitForPlayback(playback, [target!]);
      return;
    }

    // Roon would transfer the playback to the whole group, or do nothing if it's the group of the source
    await this.multiStepChange(change, async () => {
      await this.ungroupOutputs([target!]);
      change.accepted();
      const settled = await this.waitForContinuation(sameGroup ? playback : "none", [sourceOutputId]);
      await transfer();
      return settled;
    });
    await this.finishPlayback(change, playback, target!);
  }

  /** Execute a change with several Roon requests, without reporting the intermediate groups. */
  private async multiStepChange(change: GroupChange, execute: () => Promise<boolean>) {
    change.intermediate = true;
    try {
      if (!(await execute())) {
        log.warn("The playback didn't continue in time between two group changes");
      }
    } finally {
      change.intermediate = false;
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

  /** Add the outputs of all zones the given outputs are part of: they are changed as well. */
  private addOutputs(change: GroupChange, outputs: string[]) {
    for (const outputId of outputs) {
      const zone = this.zoneOf(outputId);
      const playback = zone ? playbackOf(zone) : "none";
      (zone ? outputIds(zone) : [outputId]).forEach((id) => change.outputs.set(id, playback));
    }
  }

  /**
   * Wait until Roon has restored the playback after the last request of a change.
   *
   * @param playback The playback before the change.
   * @param outputs The outputs which can continue the playback: it's not always the previous primary.
   * @return false if the playback didn't continue in time.
   */
  private async waitForPlayback(playback: Playback, outputs: string[]): Promise<boolean> {
    if (playback !== "paused") {
      return this.waitForContinuation(playback, outputs);
    }
    const deadline = Date.now() + RESTORE_TIMEOUT_MS;
    const restored = () => outputs.some((outputId) => !isInterrupted(this.zoneOf(outputId)));
    while (!restored() && Date.now() < deadline && this.driver.roonTransport) {
      await delay(PLAYBACK_POLL_INTERVAL_MS);
    }
    return true;
  }

  /**
   * Wait until a playing zone continues: with another change before that, it would stay paused.
   *
   * @return false if the playback didn't continue in time. True if the zone wasn't playing: there is nothing to wait for.
   */
  private async waitForContinuation(playback: Playback, outputs: string[]): Promise<boolean> {
    if (playback !== "playing") {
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
  private async finishPlayback(change: GroupChange, playback: Playback, outputId: string) {
    const continued = await this.waitForPlayback(playback, [outputId]);
    if (!continued && change.resume && this.zoneOf(outputId)?.state === "paused") {
      log.info("Continue the paused playback after the group change");
      await this.transportCall((transport, cb) => transport.control(outputId, "play", cb));
    }
  }

  /**
   * Execute a group change after all previous ones are finished.
   *
   * @param execute The change. It calls `accepted` once Roon accepted the first request.
   * @return Resolves when the change is accepted or finished, or after {@link COMMAND_ANSWER_MS} if it has to wait.
   *   Rejects if it fails before that.
   */
  private exclusive(execute: (change: GroupChange) => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let answered = false;
      const answer = () => {
        answered = true;
        clearTimeout(timer);
        resolve();
      };
      // without waiting, the result of the first request is returned: it can fail
      const timer =
        this.queued > 0
          ? setTimeout(() => {
              log.info("The group command waits for another one: answered before it is finished");
              answer();
            }, COMMAND_ANSWER_MS)
          : undefined;
      this.queued++;
      const run = async () => {
        const change: GroupChange = {
          outputs: new Map(),
          intermediate: false,
          resume: true,
          accepted: answer
        };
        this.change = change;
        try {
          await execute(change);
        } finally {
          this.queued--;
          this.change = undefined;
          for (const [outputId, playback] of change.outputs) {
            if (playback !== "none") {
              this.restoring.set(outputId, Date.now() + OTHER_ZONES_TIMEOUT_MS);
            }
          }
        }
      };
      this.queue = this.queue.then(run).then(answer, (e: unknown) => {
        clearTimeout(timer);
        if (answered) {
          log.error("Group change failed after the command was answered: %s", e instanceof Error ? e.message : e);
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

  /**
   * The volume of the loudest output which is switched on, in percent. Undefined if no output has a volume level.
   *
   * @param levelOf The volume of an output, the current one by default.
   */
  private groupVolume(
    outputs: Output[],
    levelOf: (output: Output) => number | undefined = (output) => this.level(output)
  ): number | undefined {
    const levels = (list: Output[]) => list.map(levelOf).filter((level) => level !== undefined);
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
    return this.requestedLevel(output)?.percent ?? volumeLevel(output.volume, this.driver.outputVolumes.value(output));
  }

  /** The requested volume of the last group volume command, or undefined if the volume was changed otherwise. */
  private requestedLevel(output: Output): GroupLevel | undefined {
    const requested = this.groupLevels.get(output.output_id);
    const value = this.driver.outputVolumes.value(output);
    if (!requested || !output.volume || volumeLevel(output.volume, value) === undefined) {
      return undefined;
    }
    return calculateVolumeNormalized(output.volume, requested.percent / 100).value === value ? requested : undefined;
  }

  /** The balance of a group: the last one, if neither the group nor one of its volumes was changed otherwise since. */
  private balanceOf(outputs: Output[]): GroupBalance {
    const levels = new Map<string, number>();
    const balances = new Set<GroupBalance | undefined>();
    for (const output of outputs) {
      const level = this.level(output);
      if (level !== undefined) {
        levels.set(output.output_id, level);
        balances.add(this.requestedLevel(output)?.balance);
      }
    }
    const [balance] = balances;
    const unchanged = balance && balances.size === 1 && balance.size === levels.size;
    return unchanged && this.hasBalance(outputs, balance) ? balance : levels;
  }

  /**
   * True if the current volumes of the members which are switched on have the given balance.
   *
   * They don't have it if a member was limited to 100 while it was switched off, and is switched on now.
   */
  private hasBalance(outputs: Output[], balance: GroupBalance): boolean {
    const reference = this.groupVolume(outputs, (output) => balance.get(output.output_id)) ?? 0;
    const current = this.groupVolume(outputs) ?? 0;
    return (
      reference === 0 ||
      outputs.every((output) => {
        const level = balance.get(output.output_id);
        return (
          level === undefined ||
          isSwitchedOff(output) ||
          Math.abs(this.level(output)! - (level * current) / reference) < 0.001
        );
      })
    );
  }

  private setGroupVolume(outputs: Output[], volume: number) {
    const balance = this.balanceOf(outputs);
    // calculated from the balance: another member can be the loudest one now, if a member was switched on or off
    const reference = this.groupVolume(outputs, (output) => balance.get(output.output_id));
    if (reference === undefined) {
      throw new CommandError(uc.StatusCodes.BadRequest, "no player of the group has a volume level");
    }
    const changes: VolumeChange[] = [];
    for (const output of outputs) {
      const level = balance.get(output.output_id);
      if (level !== undefined) {
        const percentage = scaleGroupLevel(level, reference, volume);
        this.groupLevels.set(output.output_id, { percent: percentage, balance });
        changes.push({ output, percentage });
      }
    }
    this.driver.outputVolumes.setPercentages(changes);
  }

  /** Change the group volume by one volume step of the loudest player. Players without a volume level also step. */
  private stepGroupVolume(outputs: Output[], direction: 1 | -1) {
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
      this.driver.outputVolumes.step(output, direction);
    }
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
