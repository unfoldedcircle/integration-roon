/**
 * User settings of the Roon integration driver, set in the driver setup.
 *
 * Stored in a separate file: the zone configuration file is a map of zones and can't hold other values.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "fs";
import path from "path";
import log from "./loggers.js";
import { type CoreAddress, formatCoreAddress, parseCoreAddress } from "./roon-connection.js";

const SETTINGS_FILENAME = "roon_settings.json";

/** Volume step setting: let the driver choose the step size from the volume control of the output. */
export const VOLUME_STEP_AUTO = 0;
/** Maximum number of device volume steps per volume up / down command. */
export const VOLUME_STEP_MAX = 20;

/**
 * Parse a volume step setting from user input or the settings file.
 *
 * @param value The value, a number or a numeric string as sent by the setup flow.
 * @return An integer between 0 (automatic) and {@link VOLUME_STEP_MAX}, or undefined if the value is not valid.
 */
export function parseVolumeStep(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") {
    return undefined;
  }
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  const step = Number(value);
  if (!Number.isInteger(step) || step < VOLUME_STEP_AUTO || step > VOLUME_STEP_MAX) {
    return undefined;
  }
  return step;
}

/**
 * Parse a boolean setting from user input or the settings file.
 *
 * @param value The value, a boolean or a "true" / "false" string as sent by the setup flow for a checkbox.
 * @return The boolean value, or undefined if the value is not valid.
 */
export function parseBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") {
      return true;
    }
    if (normalized === "false") {
      return false;
    }
  }
  return undefined;
}

export default class Settings {
  private readonly settingsPath: string;
  private _volumeStep = VOLUME_STEP_AUTO;
  private _groupVolume = false;
  private _ignoredOutputs = new Map<string, string>();
  private _coreAddress: CoreAddress | null = null;

  constructor(configDir: string) {
    this.settingsPath = path.join(configDir, SETTINGS_FILENAME);
    this.load();
  }

  /**
   * Number of device volume steps per volume up / down command. {@link VOLUME_STEP_AUTO}: chosen by the driver.
   */
  get volumeStep(): number {
    return this._volumeStep;
  }

  /**
   * Set and persist the volume step.
   *
   * @return true if the settings were persisted, false if writing the file failed. The value is used in both cases.
   */
  setVolumeStep(volumeStep: number): boolean {
    this._volumeStep = parseVolumeStep(volumeStep) ?? VOLUME_STEP_AUTO;
    return this.save();
  }

  /**
   * Volume up / down and mute change all outputs of a grouped zone, instead of only the output of the entity.
   * Default: false, each entity controls the volume of its own output.
   *
   * Planned for removal: replaced by the group volume and mute commands of the speaker groups, see `SpeakerGroups`. It is
   * kept until the Remote UI supports them, otherwise there is no way to change all volumes of a group at once. To remove it:
   * - the setting `group_volume` here (ignore it in existing files), and `FIELD_GROUP_VOLUME` in the setup screens,
   * - `RoonDriver.groupVolume`, `getGroupedOutputs` and `groupedVolumeOutputs` of the media player,
   * - `setup.zones.group_volume` in the translations, and the setting in the README.
   */
  get groupVolume(): boolean {
    return this._groupVolume;
  }

  /**
   * Set and persist the group volume setting.
   *
   * @return true if the settings were persisted, false if writing the file failed. The value is used in both cases.
   */
  setGroupVolume(groupVolume: boolean): boolean {
    this._groupVolume = groupVolume === true;
    return this.save();
  }

  /**
   * The Roon outputs the user deselected in the setup: they don't get a media-player entity.
   *
   * @return The entity ID an output had when it was deselected, by output ID. The entity gets the same ID again if the
   *         user selects the output in a later setup, so it still matches what is stored on the Remote.
   */
  get ignoredOutputs(): ReadonlyMap<string, string> {
    return this._ignoredOutputs;
  }

  /**
   * Set and persist the deselected outputs.
   *
   * @param outputs The entity ID by output ID.
   * @return true if the settings were persisted, false if writing the file failed. The value is used in both cases.
   */
  setIgnoredOutputs(outputs: Iterable<[string, string]>): boolean {
    this._ignoredOutputs = new Map(outputs);
    return this.save();
  }

  /**
   * The manually entered Roon Core address, `null` for automatic discovery (default).
   */
  get coreAddress(): CoreAddress | null {
    return this._coreAddress;
  }

  /**
   * Set and persist several settings at once. Settings which are not given keep their value.
   *
   * @return true if the settings were persisted, false if writing the file failed. The values are used in both cases.
   */
  update(values: {
    volumeStep?: number;
    groupVolume?: boolean;
    ignoredOutputs?: Iterable<[string, string]>;
    coreAddress?: CoreAddress | null;
  }): boolean {
    if (values.volumeStep !== undefined) {
      this._volumeStep = parseVolumeStep(values.volumeStep) ?? VOLUME_STEP_AUTO;
    }
    if (values.groupVolume !== undefined) {
      this._groupVolume = values.groupVolume === true;
    }
    if (values.ignoredOutputs !== undefined) {
      this._ignoredOutputs = new Map(values.ignoredOutputs);
    }
    if (values.coreAddress !== undefined) {
      this._coreAddress = values.coreAddress ? { ...values.coreAddress } : null;
    }
    return this.save();
  }

  /**
   * Delete the settings file and use the defaults.
   *
   * @return true if the file was deleted or didn't exist.
   */
  delete(): boolean {
    this._volumeStep = VOLUME_STEP_AUTO;
    this._groupVolume = false;
    this._ignoredOutputs = new Map();
    this._coreAddress = null;
    try {
      fs.rmSync(this.settingsPath, { force: true });
      return true;
    } catch (e) {
      log.error("Failed to delete settings file %s: %s", this.settingsPath, e);
      return false;
    }
  }

  /** A missing or invalid settings file is not an error: the defaults are used. */
  private load() {
    if (!fs.existsSync(this.settingsPath)) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.settingsPath, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const values = parsed as Record<string, unknown>;
        const volumeStep = parseVolumeStep(values.volume_step);
        if (volumeStep !== undefined) {
          this._volumeStep = volumeStep;
        }
        const groupVolume = parseBoolean(values.group_volume);
        if (groupVolume !== undefined) {
          this._groupVolume = groupVolume;
        }
        const coreAddress = parseCoreAddress(values.core_address);
        if (coreAddress) {
          this._coreAddress = coreAddress;
        } else if (coreAddress === undefined) {
          log.warn("Ignoring invalid Roon Core address in settings file: %s", values.core_address);
        }
        const ignoredOutputs = values.ignored_outputs;
        if (ignoredOutputs && typeof ignoredOutputs === "object" && !Array.isArray(ignoredOutputs)) {
          for (const [outputId, entityId] of Object.entries(ignoredOutputs)) {
            if (outputId.length > 0 && typeof entityId === "string" && entityId.length > 0) {
              this._ignoredOutputs.set(outputId, entityId);
            }
          }
        }
      }
    } catch (e) {
      log.error("Failed to load settings file %s, using defaults: %s", this.settingsPath, e);
    }
  }

  /** Atomic write: temporary file, then rename. Errors are logged and not thrown. */
  private save(): boolean {
    const tmpPath = `${this.settingsPath}.tmp`;
    try {
      const data = {
        volume_step: this._volumeStep,
        group_volume: this._groupVolume,
        ignored_outputs: Object.fromEntries(this._ignoredOutputs),
        ...(this._coreAddress ? { core_address: formatCoreAddress(this._coreAddress) } : {})
      };
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
      fs.renameSync(tmpPath, this.settingsPath);
      return true;
    } catch (e) {
      log.error("Failed to save settings file %s: %s", this.settingsPath, e);
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore, nothing more we can do
      }
      return false;
    }
  }
}
