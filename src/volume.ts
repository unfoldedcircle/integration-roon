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
 * Calculates the parameters for setting the volume to a normalized value (0..1).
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

  if (v.min === undefined || v.max === undefined) {
    throw new Error("Volume range (min/max) not provided by Roon");
  }

  // Clamp 0..1
  const clamped = Math.min(1, Math.max(0, norm));
  let value = v.min + (v.max - v.min) * clamped;

  const step = v.step ?? 1.0;
  if (Number.isInteger(step)) {
    value = Math.round(value);
  }

  return { how: "absolute", value };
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

  const min = v.min ?? nativeValue;
  const max = v.max ?? nativeValue;
  let clamped = Math.min(max, Math.max(min, nativeValue));

  const step = v.step ?? 1.0;
  if (Number.isInteger(step)) {
    clamped = Math.round(clamped);
  }

  return { how: "absolute", value: clamped };
}

/**
 * Calculates the percentage (0..100) of the current volume value.
 *
 * @param {Volume} v The Roon volume object.
 * @returns {number} The volume percentage (0..100).
 */
export function calculateVolumeToPercentage(v: Volume): number {
  if (v.type === "incremental" || v.min === undefined || v.max === undefined || v.value === undefined) {
    return 0;
  }
  const range = v.max - v.min;
  if (range === 0) {
    return 0;
  }
  const percentage = ((v.value - v.min) / range) * 100;
  return Math.round(percentage);
}

/**
 * Clamps a native volume value to the volume range and the soft limit, if present.
 *
 * @param {Volume} v The Roon volume object.
 * @param {number} value The native volume value.
 * @returns {number} The clamped value.
 */
export function clampVolume(v: Volume, value: number): number {
  let max = v.max ?? value;
  if (v.soft_limit !== undefined) {
    max = Math.min(max, v.soft_limit);
  }
  const min = v.min ?? value;
  return Math.max(min, Math.min(max, value));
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
