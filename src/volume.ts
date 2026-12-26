/**
 * Volume utility functions for Roon integration.
 *
 * @copyright (c) 2024 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import type { Volume } from "node-roon-api";

export type ChangeVolumeHow = "relative" | "relative_step" | "absolute";

export interface ChangeVolumeResult {
  how: ChangeVolumeHow;
  value: number;
}

/** The volume range which can be used, in native units. */
export interface VolumeRange {
  min: number;
  max: number;
}

/**
 * The usable range of a volume control: the volume limits set in Roon, otherwise the range of the device.
 *
 * - `min` and `max` are the range of the device, they don't change with the volume limits set in Roon.
 * - `hard_limit_min` and `hard_limit_max` are the volume limits. Roon only applies them to relative changes: an absolute
 *   value outside the limits is accepted, the driver has to check it.
 * - `soft_limit` is the comfort limit. It is not used here: volume steps can exceed it, like in the Roon applications.
 *
 * @param {Volume} v The Roon volume object.
 * @returns {VolumeRange | undefined} The range, or `undefined` for `incremental` volume controls or without a range.
 */
export function volumeRange(v: Volume): VolumeRange | undefined {
  if (v.type === "incremental" || v.min === undefined || v.max === undefined) {
    return undefined;
  }
  const min = Math.max(v.min, v.hard_limit_min ?? v.min);
  const max = Math.min(v.max, v.hard_limit_max ?? v.max);
  // limits outside the range of the device can't be right
  return min <= max ? { min, max } : { min: v.min, max: v.max };
}

/**
 * Rounds a native volume value to the step size of the volume control, starting at the minimum of the device, and clamps it
 * to the usable range. Roon doesn't do this for absolute values.
 */
function validVolume(v: Volume, value: number): number {
  const step = v.step !== undefined && v.step > 0 ? v.step : 1;
  const base = v.min ?? 0;
  // avoid floating point artefacts like -24.900000000000002 with fractional step sizes
  return clampVolume(v, Number((base + Math.round((value - base) / step) * step).toFixed(6)));
}

/**
 * Number of device volume steps for one volume up / down command.
 *
 * - A configured number of steps is used as is.
 * - Automatic (0): one command changes the volume by one unit (1 dB or 1 on a number scale), but at least by one device
 *   step. A volume control with 0.1 dB steps changes by 10 steps, one with 0.5 dB steps by 2 steps and one with a step
 *   of 1 or more by a single step. This matches the volume buttons of the Roon applications.
 * - `incremental` volume controls only know up and down: always one step.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} configuredSteps The configured number of steps, 0 for automatic.
 * @returns {number} The number of device steps, 1 or more.
 */
export function calculateStepCount(v: Volume, configuredSteps: number = 0): number {
  if (v.type === "incremental") {
    return 1;
  }
  if (Number.isInteger(configuredSteps) && configuredSteps > 0) {
    return configuredSteps;
  }
  const step = v.step;
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0 || step >= 1) {
    return 1;
  }
  return Math.max(1, Math.round(1 / step));
}

/**
 * Calculates the parameters for increasing the volume by one step.
 *
 * @param {Volume} v The Roon volume object.
 * @returns {ChangeVolumeResult} The change volume command parameters.
 */
export function calculateVolumeUp(v: Volume): ChangeVolumeResult {
  switch (v.type) {
    case "incremental":
      return { how: "relative", value: 1 };
    case "db":
    case "number":
    default: {
      return { how: "relative_step", value: 1 };
    }
  }
}

/**
 * Calculates the parameters for decreasing the volume by one step.
 *
 * @param {Volume} v The Roon volume object.
 * @returns {ChangeVolumeResult} The change volume command parameters.
 */
export function calculateVolumeDown(v: Volume): ChangeVolumeResult {
  switch (v.type) {
    case "incremental":
      return { how: "relative", value: -1 };
    case "db":
    case "number":
    default: {
      return { how: "relative_step", value: -1 };
    }
  }
}

/**
 * Calculates the parameters for setting the volume to a normalized value (0..1) of the usable range.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} norm The normalized volume value (0..1).
 * @returns {ChangeVolumeResult} The change volume command parameters.
 * @throws {Error} If the volume control does not support absolute volume setting.
 */
export function calculateVolumeNormalized(v: Volume, norm: number): ChangeVolumeResult {
  if (v.type === "incremental") {
    throw new Error("Incremental volume does not support absolute volume setting");
  }

  const range = volumeRange(v);
  if (!range) {
    throw new Error("Volume range (min/max) not provided by Roon");
  }

  // Clamp 0..1
  const clamped = Math.min(1, Math.max(0, norm));
  return { how: "absolute", value: validVolume(v, range.min + (range.max - range.min) * clamped) };
}

/**
 * Calculates the parameters for setting the volume to an absolute native value.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} nativeValue The native volume value.
 * @returns {ChangeVolumeResult} The change volume command parameters.
 * @throws {Error} If the volume control does not support absolute volume setting.
 */
export function calculateVolumeAbsolute(v: Volume, nativeValue: number): ChangeVolumeResult {
  if (v.type === "incremental") {
    throw new Error("Incremental volume does not support absolute volume setting");
  }

  return { how: "absolute", value: validVolume(v, nativeValue) };
}

/**
 * Calculates the percentage (0..100) of the current volume value in the usable range.
 *
 * The volume can be outside the volume limits, e.g. if it was changed on the device: the result is 0 or 100.
 *
 * @param {Volume} v The Roon volume object.
 * @returns {number} The volume percentage (0..100).
 */
export function calculateVolumeToPercentage(v: Volume): number {
  const range = volumeRange(v);
  if (!range || v.value === undefined || range.max === range.min) {
    return 0;
  }
  const percentage = ((v.value - range.min) / (range.max - range.min)) * 100;
  return Math.round(Math.min(100, Math.max(0, percentage)));
}

/**
 * Clamps a native volume value to the usable range, see {@link volumeRange}. Without a range, the value is unchanged.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} value The native volume value.
 * @returns {number} The clamped value.
 */
export function clampVolume(v: Volume, value: number): number {
  const range = volumeRange(v);
  return range ? Math.max(range.min, Math.min(range.max, value)) : value;
}

/**
 * Calculates the expected native volume value after a number of relative steps.
 *
 * Used for an optimistic volume attribute update before Roon reports the new value.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} base The native volume value to start from.
 * @param {number} steps Number of steps, positive for up, negative for down.
 * @returns {number | undefined} The clamped native value, or `undefined` for `incremental` volume controls.
 */
export function calculateVolumeAfterSteps(v: Volume, base: number, steps: number): number | undefined {
  if (v.type === "incremental") {
    return undefined;
  }
  const step = v.step ?? 1.0;
  // avoid floating point artefacts like -24.900000000000002 with fractional step sizes
  const value = Number((base + steps * step).toFixed(6));
  return clampVolume(v, value);
}

/**
 * Calculates the volume percentage (0..100) of a native volume value.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} value The native volume value.
 * @returns {number} The volume percentage (0..100).
 */
export function calculateValueToPercentage(v: Volume, value: number): number {
  return calculateVolumeToPercentage({ ...v, value });
}
