/**
 * Volume of the Roon outputs: sends all volume changes of an output one after the other, and knows the volume which is
 * expected until Roon reports it.
 *
 * There is one instance per driver. An output can be changed by several media-player entities, e.g. if its zone is
 * grouped: they must share the state, otherwise their changes would overlap.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import type { Output } from "node-roon-api";
import type RoonApiTransport from "node-roon-api-transport";
import log from "./loggers.js";
import { roonCall } from "./util.js";
import {
  calculateStepCount,
  calculateValueToPercentage,
  calculateVolumeAfterSteps,
  calculateVolumeNormalized,
  calculateVolumeUp,
  volumeRange
} from "./volume.js";
import { VolumeCoalescer, type VolumeRequest } from "./volume-coalescer.js";

/** Delay after the last completed volume request until the volume reported by Roon is taken over. */
export const VOLUME_RECONCILE_DELAY_MS = 300;

/** The part of the driver used for volume changes. */
export interface OutputVolumesDriver {
  readonly roonTransport: RoonApiTransport | null;
  /** Number of device volume steps per volume up / down command, 0 or not set: chosen from the volume control. */
  readonly volumeStep?: number;
  /**
   * The volume to show for an output changed, see {@link OutputVolumes.percentage}.
   *
   * @param outputId The output.
   * @param settled false right after a volume command, true if the volume reported by Roon was taken over.
   */
  outputVolumeChanged(outputId: string, settled: boolean): void;
}

/** A new volume of an output. */
export interface VolumeChange {
  output: Output;
  /** Volume in percent of the usable range. */
  percentage: number;
}

/** The volume changes of an output. */
interface OutputState {
  /** The output of the last volume change. */
  output: Output;
  queue: VolumeCoalescer;
  /** Expected native volume, while a change is pending. */
  expected?: number;
  /** All changes are sent, the volume reported by Roon is taken over when it expires. */
  settleTimer?: NodeJS.Timeout;
}

export class OutputVolumes {
  private readonly states = new Map<string, OutputState>();
  /** Roon transport the volume changes were sent with. */
  private transport: RoonApiTransport | null = null;

  constructor(private readonly driver: OutputVolumesDriver) {}

  /**
   * Change the volume by a number of volume up (positive) or down (negative) commands.
   *
   * Returns as soon as the change is queued: Roon applies volume changes on a ~500 ms tick, see {@link VolumeCoalescer}.
   *
   * @param output The current output. Nothing is done if it has no volume control.
   */
  step(output: Output, delta: number) {
    const v = output.volume;
    if (!v) {
      return;
    }
    // changes which aren't confirmed by Roon yet are the base for the next one
    const base = this.value(output);
    // one key press can be more than one device step, e.g. with a 0.1 dB volume control
    const steps = delta * calculateStepCount(v, this.driver.volumeStep);
    const state = this.state(output);
    state.queue.step(steps);
    this.setExpected(state, base === undefined ? undefined : calculateVolumeAfterSteps(v, base, steps));
  }

  /** Set the volume in percent of the usable range, see {@link setPercentages}. */
  setPercentage(output: Output, percentage: number) {
    this.setPercentages([{ output, percentage }]);
  }

  /**
   * Set the volume of several outputs, e.g. of a group. Returns as soon as the changes are queued.
   *
   * The driver is notified after all volumes are known: a group volume in between would be wrong.
   *
   * @throws {Error} If one of the outputs has no volume level. No volume is changed in this case.
   */
  setPercentages(changes: VolumeChange[]) {
    const values = changes.map(({ output, percentage }) => {
      if (!output.volume) {
        throw new Error("Output has no volume control");
      }
      return { output, value: calculateVolumeNormalized(output.volume, percentage / 100).value };
    });
    for (const { output, value } of values) {
      const state = this.state(output);
      state.queue.absolute(value);
      this.cancelSettle(state);
      state.expected = value;
    }
    values.forEach(({ output }) => this.driver.outputVolumeChanged(output.output_id, false));
  }

  /**
   * The volume in native units: the expected one while a change is pending, otherwise the one reported by Roon.
   *
   * Roon reports the volume it has applied so far. While changes are pending, it must not be shown: the volume would
   * jump back and forth.
   */
  value(output: Output): number | undefined {
    this.checkTransport();
    return this.states.get(output.output_id)?.expected ?? output.volume?.value;
  }

  /** The volume in percent of the usable range, see {@link value}. Undefined if the output has no volume level. */
  percentage(output: Output): number | undefined {
    const v = output.volume;
    const value = this.value(output);
    return v && value !== undefined && volumeRange(v) ? calculateValueToPercentage(v, value) : undefined;
  }

  /** True while a volume change is queued or in flight, or its result hasn't been taken over from Roon yet. */
  pending(outputId: string): boolean {
    this.checkTransport();
    const state = this.states.get(outputId);
    return !!state && (state.queue.busy || state.settleTimer !== undefined);
  }

  /** Drop all pending changes, e.g. if the Roon Core is no longer paired. */
  clear() {
    for (const state of this.states.values()) {
      clearTimeout(state.settleTimer);
      state.queue.clear();
    }
    this.states.clear();
  }

  /** Don't wait for requests sent over a previous Roon Core connection. */
  private checkTransport() {
    if (this.driver.roonTransport !== this.transport) {
      this.clear();
      this.transport = this.driver.roonTransport;
    }
  }

  private state(output: Output): OutputState {
    this.checkTransport();
    const existing = this.states.get(output.output_id);
    if (existing) {
      // the volume control can change at any time in the audio settings of Roon
      existing.output = output;
      return existing;
    }
    const state: OutputState = {
      output,
      queue: new VolumeCoalescer(
        output.display_name,
        (request) => this.send(state, request),
        () => this.scheduleSettle(state)
      )
    };
    this.states.set(output.output_id, state);
    return state;
  }

  private setExpected(state: OutputState, value: number | undefined) {
    this.cancelSettle(state);
    state.expected = value;
    if (value !== undefined) {
      this.driver.outputVolumeChanged(state.output.output_id, false);
    }
  }

  /** Send a coalesced volume request to Roon. Rejects on a Roon error or timeout. */
  private async send(state: OutputState, request: VolumeRequest): Promise<void> {
    const transport = this.driver.roonTransport;
    if (!transport) {
      throw new Error("ServiceUnavailable");
    }
    const { output_id: outputId, volume } = state.output;
    // relative_step for number / db, relative for incremental volume controls
    const how = request.kind === "absolute" ? "absolute" : volume ? calculateVolumeUp(volume).how : "relative_step";
    log.debug("Changing volume for output %s with %s: %s", outputId, how, request.value);
    await roonCall((cb) => transport.change_volume(outputId, how, request.value, cb));
  }

  /**
   * All changes are sent: take over the volume reported by Roon after a short delay, in case the zone update with the
   * final volume arrives after the request completion.
   */
  private scheduleSettle(state: OutputState) {
    this.cancelSettle(state);
    state.settleTimer = setTimeout(() => {
      state.settleTimer = undefined;
      state.expected = undefined;
      this.driver.outputVolumeChanged(state.output.output_id, true);
    }, VOLUME_RECONCILE_DELAY_MS);
  }

  private cancelSettle(state: OutputState) {
    clearTimeout(state.settleTimer);
    state.settleTimer = undefined;
  }
}
