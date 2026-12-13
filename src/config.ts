/**
 * This module implements the Roon zone configuration of the Remote Two/3 integration driver.
 *
 * @copyright (c) 2024 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "fs";
import type { Zone } from "node-roon-api";
import path from "path";
import log from "./loggers.js";

const CFG_FILENAME = "roon_config.json";

class Config {
  private zones: { [key: string]: Zone } = {};
  private readonly configPath: string;

  constructor(configDir: string) {
    this.configPath = path.join(configDir, CFG_FILENAME);
    this.loadFromFile();
  }

  public updateZone(zone: Zone): boolean {
    this.zones[zone.zone_id] = zone;
    return this.saveToFile();
  }

  /**
   * Replace all stored zones with the given zones in a single write.
   *
   * @param zones the new zones.
   * @return true if the configuration was persisted, false if writing the file failed.
   *         The in-memory configuration is replaced in both cases.
   */
  public replaceZones(zones: Zone[]): boolean {
    const newZones: { [key: string]: Zone } = {};
    for (const zone of zones) {
      newZones[zone.zone_id] = zone;
    }
    this.zones = newZones;
    return this.saveToFile();
  }

  /**
   * Remove a stored zone.
   *
   * @return true if the configuration was persisted, false if writing the file failed.
   */
  public removeZone(zoneId: string): boolean {
    delete this.zones[zoneId];
    return this.saveToFile();
  }

  public clear(): boolean {
    this.zones = {};
    return this.saveToFile();
  }

  public hasZone(zoneId: string): boolean {
    const zone = this.getZone(zoneId);
    return !!zone;
  }

  public getZone(zoneId: string): Zone | null {
    return this.zones[zoneId] ?? null;
  }

  public getZoneIds(): string[] {
    return Object.keys(this.zones);
  }

  public forEachZone(callback: (zone: Zone) => void) {
    for (const zone of this.getAllZones()) {
      callback(zone);
    }
  }

  private getAllZones(): Zone[] {
    return Object.values(this.zones);
  }

  private loadFromFile() {
    if (!fs.existsSync(this.configPath)) {
      this.saveToFile();
      return;
    }

    let parsed: unknown;
    try {
      const data = fs.readFileSync(this.configPath, "utf-8");
      parsed = JSON.parse(data);
    } catch (e) {
      log.error("Failed to load configuration file %s: %s", this.configPath, e);
      this.moveCorruptFile();
      return;
    }

    if (!isPlainObject(parsed)) {
      log.error("Invalid configuration file %s: not a JSON object", this.configPath);
      this.moveCorruptFile();
      return;
    }

    const zones: { [key: string]: Zone } = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isPlainObject(value) && typeof value.zone_id === "string" && value.zone_id.length > 0) {
        const zone = value as unknown as Zone;
        zones[zone.zone_id] = zone;
      } else {
        log.warn("Ignoring invalid zone entry '%s' in configuration file %s", key, this.configPath);
      }
    }
    this.zones = zones;
  }

  /**
   * Move an unreadable configuration file aside, so it is not overwritten and can be inspected, then continue with an
   * empty configuration.
   */
  private moveCorruptFile() {
    this.zones = {};
    const corruptPath = `${this.configPath}.corrupt`;
    try {
      fs.renameSync(this.configPath, corruptPath);
      log.warn("Moved corrupt configuration file to %s. Continuing with an empty configuration.", corruptPath);
    } catch (e) {
      log.error("Failed to move corrupt configuration file %s: %s", this.configPath, e);
    }
  }

  /**
   * Atomically write the configuration: write to a temporary file, flush it, then rename it over the target file.
   *
   * @return true if the configuration was written, false otherwise. Errors are logged and not thrown.
   */
  private saveToFile(): boolean {
    const tmpPath = `${this.configPath}.tmp`;
    try {
      const data = JSON.stringify(this.zones, null, 2);
      const fd = fs.openSync(tmpPath, "w");
      try {
        fs.writeSync(fd, data, null, "utf-8");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, this.configPath);
      return true;
    } catch (e) {
      log.error("Failed to save configuration file %s: %s", this.configPath, e);
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore, nothing more we can do
      }
      return false;
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default Config;
