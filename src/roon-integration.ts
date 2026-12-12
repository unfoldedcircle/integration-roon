/**
 * Roon integration driver for Remote Two/3.
 *
 * @copyright (c) 2024 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import * as uc from "@unfoldedcircle/integration-api";
import { AbortDriverSetup } from "@unfoldedcircle/integration-api";
import log from "./loggers.js";
import RoonApi from "node-roon-api";
import type { Core, Output, Zone } from "node-roon-api";
import RoonApiBrowse from "node-roon-api-browse";
import type { RoonImageOptions } from "node-roon-api-image";
import type { PositionSample } from "./media-position.js";
import RoonApiStatus from "node-roon-api-status";
import RoonApiTransport from "node-roon-api-transport";
import type {
  SubscribeZoneChanged,
  SubscribeZoneMsg,
  SubscribeZoneResponse,
  SubscribeZoneSubscribed
} from "node-roon-api-transport";
import { forEachSafe } from "./crash-guards.js";
import { BrowseService } from "./roon-browse.js";
import Config from "./config.js";
import Settings, { parseBoolean, parseVolumeStep } from "./settings.js";
import fs from "fs";
import {
  changedAttributes,
  convertImageToBase64,
  delay,
  getStandbySupport,
  isLiveStream,
  mediaPlayerAttributesFromZone,
  newEntityFromZone
} from "./util.js";
import { type RoonDriver as RoonDriverInterface, RoonMediaPlayer } from "./media-player.js";

import { entityIdsForZone, entityOutputId, findZoneOutput } from "./zone-mapping.js";

import os from "os";
import {
  CORE_NOT_FOUND_MESSAGE,
  CORE_NOT_FOUND_TITLE,
  ENABLE_EXTENSION_MESSAGE,
  ENABLE_EXTENSION_TITLE,
  NOT_ENABLED_MESSAGE,
  NOT_ENABLED_TITLE
} from "./setup-texts.js";

/** Maximum time to wait for the Roon Core pairing during setup. */
const PAIRING_TIMEOUT_MS = 30_000;
/** How often the user can try again in the running setup if the Roon Core isn't paired, before setup fails. */
const MAX_PAIRING_RETRIES = 2;
const PAIRING_POLL_INTERVAL_MS = 500;
/** Maximum time to wait for the Roon get_zones response during setup. */
const GET_ZONES_TIMEOUT_MS = 10_000;

/** Setup field: number of device volume steps per volume up / down command. */
const SETUP_VOLUME_STEP = "volume_step";
/** Setup field: volume up / down and mute change all outputs of a grouped zone. */
const SETUP_GROUP_VOLUME = "group_volume";

/** The parts of the driver metadata (driver.json) the driver modifies. */
type DriverInfo = uc.DriverInfo & {
  setup_data_schema?: {
    settings?: { id?: string; field?: { number?: { value?: number }; checkbox?: { value?: boolean } } }[];
  };
};

/** Optional driver settings, for tests. */
export interface RoonDriverOptions {
  /** Maximum time to wait for the Roon Core pairing during setup, in milliseconds. */
  pairingTimeoutMs?: number;
}

export default class RoonDriver implements RoonDriverInterface {
  private driver: uc.IntegrationAPI;
  private readonly roon: RoonApi;
  private readonly roonApiStatus: RoonApiStatus;
  private roonCore: Core | null = null;
  public roonTransport: RoonApiTransport | null = null;
  public browseService: BrowseService | null = null;
  public roonPaired = false;
  private config: Config;
  private settings: Settings;
  /** Driver metadata as announced to the Remote: the setup defaults are kept in sync with the stored settings. */
  private driverInfo: DriverInfo | undefined;
  /** Volume step entered in the running setup, stored when setup completes. */
  private pendingVolumeStep: number | undefined;
  /** Group volume setting of the running setup, stored when setup completes. */
  private pendingGroupVolume: boolean | undefined;
  private setupAborted = false;
  /** The Remote asked the driver to connect, and didn't ask to disconnect since. */
  private connectionRequested = false;
  /** The Remote is in standby: the Roon connection is closed on purpose. */
  private standby = false;
  /** The device state last sent to the Remote. */
  private deviceState: uc.DeviceStates | undefined;
  /** Number of times the user was asked to try again in the running setup. */
  private pairingRetries = 0;
  private readonly pairingTimeoutMs: number;
  private static imageConfig: RoonImageOptions = {
    scale: "fit",
    width: 480,
    height: 480,
    format: "image/jpeg"
  };

  constructor(options: RoonDriverOptions = {}) {
    this.pairingTimeoutMs = options.pairingTimeoutMs ?? PAIRING_TIMEOUT_MS;
    this.driver = new uc.IntegrationAPI();
    this.settings = new Settings(this.driver.getConfigDirPath());
    this.driverInfo = this.loadDriverInfo("driver.json");
    this.driver.init(this.driverInfo ?? "driver.json", this.handleDriverSetup.bind(this));
    this.config = new Config(this.driver.getConfigDirPath());
    this.initLocalZones();
    this.roon = new RoonApi({
      extension_id: "com.uc.remote",
      display_name: `Remote Two/3 Integration (${os.hostname()})`,
      display_version: this.driver.getDriverVersion().version.driver,
      publisher: "Unfolded Circle",
      email: "support@unfoldedcircle.com",
      website: "https://unfoldedcircle.com",
      core_paired: this.handleRoonCorePaired.bind(this),
      core_unpaired: this.handleRoonCoreUnpaired.bind(this),
      configDir: this.driver.getConfigDirPath()
    });

    this.roonApiStatus = new RoonApiStatus(this.roon);
    this.setupDriverEvents();
  }

  private async handleDriverSetup(msg: uc.SetupDriver): Promise<uc.SetupAction> {
    if (msg instanceof uc.DriverSetupRequest) {
      return this.handleDriverSetupRequest(msg);
    }

    if (msg instanceof uc.UserConfirmationResponse) {
      return this.handleDriverSetupUserConfirmation(msg);
    }

    if (msg instanceof uc.AbortDriverSetup) {
      log.info("Setup aborted: %s", msg.error);
      this.setupAborted = true;
      return msg;
    }
    log.error("Unknown Roon integration setup message", msg);
    return new uc.AbortDriverSetup("Unknown Roon integration setup message");
  }

  private handleDriverSetupRequest(msg: uc.DriverSetupRequest): uc.SetupAction {
    // The existing configuration is kept on reconfigure: it is only replaced after the Roon zones have been retrieved
    // successfully, so the user doesn't lose the configuration if setup fails or is aborted.
    log.info("Driver setup request, reconfigure: %s", msg.reconfigure);
    this.setupAborted = false;
    this.pairingRetries = 0;
    // optional settings: missing or invalid values keep the stored setting
    this.pendingVolumeStep = parseVolumeStep(msg.setupData?.[SETUP_VOLUME_STEP]);
    this.pendingGroupVolume = parseBoolean(msg.setupData?.[SETUP_GROUP_VOLUME]);
    const img = convertImageToBase64("./assets/setupimg.png");
    if (!img) {
      log.error("Failed to convert image to base64");
      return new AbortDriverSetup("Failed to process image during setup");
    }
    return new uc.RequestUserConfirmation(ENABLE_EXTENSION_TITLE, ENABLE_EXTENSION_MESSAGE, img);
  }

  private async handleDriverSetupUserConfirmation(msg: uc.UserConfirmationResponse): Promise<uc.SetupAction> {
    if (!msg.confirm) {
      return new AbortDriverSetup("You need to confirm the setup");
    }

    if (!(await this.waitForRoonPairing(this.pairingTimeoutMs))) {
      if (this.setupAborted) {
        return new AbortDriverSetup("Setup aborted");
      }
      return this.handlePairingTimeout();
    }

    try {
      await this.getRoonZones();
    } catch (e) {
      log.error("Setup failed: cannot retrieve Roon zones: %s", e);
      return new uc.SetupError(uc.IntegrationSetupError.Other);
    }
    if (this.pendingVolumeStep !== undefined) {
      log.info("Volume step setting: %d (0 = automatic)", this.pendingVolumeStep);
      this.settings.setVolumeStep(this.pendingVolumeStep);
      this.pendingVolumeStep = undefined;
    }
    if (this.pendingGroupVolume !== undefined) {
      log.info("Group volume setting: %s", this.pendingGroupVolume);
      this.settings.setGroupVolume(this.pendingGroupVolume);
      this.pendingGroupVolume = undefined;
    }
    this.updateSetupDefaults();
    // TODO let user choose which Zones to add
    return new uc.SetupComplete();
  }

  /**
   * The Roon Core isn't paired: tell the user why, and let them try again without starting over.
   *
   * - A Roon Core answered the discovery: the extension isn't enabled in Roon yet.
   * - No Roon Core answered: Roon Server isn't running or can't be reached, e.g. it is in another network.
   */
  private handlePairingTimeout(): uc.SetupAction {
    const coreFound = this.roonCoreDiscovered();
    log.warn(
      "Roon Core not paired within %d s: %s",
      this.pairingTimeoutMs / 1000,
      coreFound ? "extension not enabled in Roon" : "no Roon Core found"
    );
    if (this.pairingRetries >= MAX_PAIRING_RETRIES) {
      log.warn("Setup failed: Roon Core not paired after %d attempts", this.pairingRetries + 1);
      return new uc.SetupError(
        coreFound ? uc.IntegrationSetupError.AuthorizationError : uc.IntegrationSetupError.NotFound
      );
    }
    this.pairingRetries++;
    const img = coreFound ? convertImageToBase64("./assets/setupimg.png") : null;
    return coreFound
      ? new uc.RequestUserConfirmation(NOT_ENABLED_TITLE, NOT_ENABLED_MESSAGE, img ?? undefined)
      : new uc.RequestUserConfirmation(CORE_NOT_FOUND_TITLE, CORE_NOT_FOUND_MESSAGE);
  }

  /**
   * Check if a Roon Core answered the discovery: there is a connection to a Core, paired or not.
   */
  private roonCoreDiscovered(): boolean {
    // connections of the Roon API discovery, by the unique ID of the Core
    const connections = (this.roon as unknown as { _sood_conns?: Record<string, unknown> })._sood_conns;
    return !!connections && Object.keys(connections).length > 0;
  }

  /**
   * Wait until the Roon Core is paired, the timeout expires or the setup is aborted.
   *
   * @param timeoutMs maximum wait time in milliseconds.
   * @return true if paired, false on timeout or abort.
   */
  private async waitForRoonPairing(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!this.roonPaired) {
      if (this.setupAborted || Date.now() >= deadline) {
        return false;
      }
      await delay(PAIRING_POLL_INTERVAL_MS);
    }
    return true;
  }

  /**
   * Load saved configuration and create an available media-player entity for each zone.
   */
  private initLocalZones() {
    let count = 0;
    this.config.forEachZone((zone) => {
      log.info(`Creating media-player for configured zone: ${zone.display_name} (${zone.zone_id})`);
      const entity = newEntityFromZone(zone, this, true);
      this.driver.addAvailableEntity(entity);
      count++;
    });

    if (count === 0) {
      log.warn("Setup required: no configured zones found!");
    }
  }

  private setupDriverEvents() {
    this.driver.on(uc.Events.Connect, this.handleConnect.bind(this));
    this.driver.on(uc.Events.SubscribeEntities, this.handleSubscribeEntities.bind(this));
    this.driver.on(uc.Events.Disconnect, this.handleDisconnect.bind(this));
    this.driver.on(uc.Events.EnterStandby, this.handleEnterStandby.bind(this));
    this.driver.on(uc.Events.ExitStandby, this.handleExitStandby.bind(this));
  }

  private async handleConnect() {
    this.connectionRequested = true;
    this.standby = false;
    this.roon.start_discovery();
    this.roonApiStatus?.set_status("Connected", false);
    // the Remote expects an answer to its connect request, also if the state didn't change
    await this.updateDeviceState(true);
  }

  /**
   * Report the connection state to the Remote. The "device" of this integration is the Roon Core:
   * - connected: paired with the Roon Core.
   * - connecting: looking for the Roon Core, or waiting until the extension is enabled in Roon.
   * - disconnected: the Remote asked the driver to disconnect.
   *
   * Nothing is sent while the Remote is in standby: the Roon connection is closed on purpose and re-established on
   * wake-up.
   *
   * @param force Send the state even if it didn't change.
   */
  private async updateDeviceState(force = false) {
    if (this.standby) {
      return;
    }
    const state = !this.connectionRequested
      ? uc.DeviceStates.Disconnected
      : this.roonPaired
        ? uc.DeviceStates.Connected
        : uc.DeviceStates.Connecting;
    if (!force && state === this.deviceState) {
      return;
    }
    this.deviceState = state;
    try {
      await this.driver.setDeviceState(state);
    } catch (e) {
      log.error("Failed to send device state %s: %s", state, e);
    }
  }

  private async handleSubscribeEntities(entityIds: string[]) {
    log.debug("Subscribe entities: %s", entityIds);
    if (!this.roonCore) {
      log.warn("Can't send entity data after subscribe: Roon core not available");
      return;
    }

    entityIds.forEach((entityId) => {
      const entity = this.driver.getConfiguredEntities().getEntity(entityId);
      if (entity) {
        log.info(`Subscribe: ${entityId}`);

        // update entity with current Zone information
        const zone = this.currentZone(entityId);
        if (zone) {
          log.debug("Zone data: %j", zone);
          // Not diffed: the Remote needs the full current attribute set after subscribing.
          const zoneAttr = this.zoneAttributes(zone, entityId);
          zoneAttr[uc.MediaPlayerAttributes.MediaPositionUpdatedAt] = new Date().toISOString();
          (entity as RoonMediaPlayer).positionTracker?.record(positionSample(zoneAttr));
          const attr = { ...entity.attributes, ...zoneAttr };
          this.driver.getConfiguredEntities().updateEntityAttributes(entity.id, attr);
        } else {
          // Send entity change with last known information to update UI
          this.driver.emit(uc.Events.EntityAttributesUpdated, entity.id, entity.entity_type, entity.attributes);
        }
      }
    });
  }

  private async handleDisconnect() {
    this.roonApiStatus?.set_status("Disconnected", false);
    // TODO unsubscribe from Roon? how?
    this.connectionRequested = false;
    await this.updateDeviceState(true);
  }

  private async handleEnterStandby() {
    log.debug("enter standby");
    this.standby = true;
    this.roonApiStatus?.set_status("Standby", false);
    // #56 force Roon disconnect
    this.roon.stop_discovery();
    this.roon.disconnect_all();
  }

  private async handleExitStandby() {
    log.info("exit standby");
    // #56 force Roon reconnect
    this.roon.start_discovery();

    this.roonApiStatus?.set_status("Connected", false);
    this.standby = false;
    await this.updateDeviceState();
  }

  private async subscribeRoonZones() {
    if (this.roonCore == null) {
      log.warn("Cannot subscribe to Roon zones. Roon Core not available.");
      return;
    }

    if (this.roonTransport == null) {
      log.warn("Cannot subscribe to Roon zones. Roon Transport not available.");
      return;
    }

    // add event listeners to roon
    // The callback must not be async: an exception would become an unhandled promise rejection.
    this.roonTransport.subscribe_zones((cmd, msg) => {
      // log.debug("subscribe_zones callback: %s - %s", cmd, JSON.stringify(msg))
      try {
        this.handleZoneSubscription(cmd, msg);
      } catch (e) {
        log.error("Failed to process Roon zone subscription event %s: %o", cmd, e);
      }
    });
  }

  /**
   * Process a zone subscription event from Roon.
   *
   * Each zone is processed in isolation: an error with one zone must not drop the update for the other zones.
   */
  private handleZoneSubscription(cmd: SubscribeZoneResponse, msg: SubscribeZoneMsg) {
    switch (cmd) {
      case "Changed": {
        const data = msg as SubscribeZoneChanged;
        // Grouping and ungrouping outputs is reported in a single message: the zones of the outputs are removed and
        // the zone containing them now is added. An entity follows its output: only the added and changed zones are
        // applied here, availability is checked once the whole message is processed.
        forEachSafe(
          data.zones_removed,
          (zoneId) => {
            log.info(`Zone removed: ${zoneId}`);
          },
          "Zone removed"
        );

        forEachSafe(
          data.zones_added,
          (zone: Zone) => {
            log.info(`Zone added: ${zone.display_name}`);
            this.updateMediaPlayerFromZone(zone);
          },
          "Zone added"
        );

        if (data.zones_changed) {
          forEachSafe(
            data.zones_changed,
            (zone: Zone) => {
              log.debug(`Zone changed: ${zone.display_name}`);
              this.updateMediaPlayerFromZone(zone);
            },
            "Zone changed"
          );
        } else if (data.zones_seek_changed) {
          forEachSafe(
            data.zones_seek_changed,
            (seekChange) => {
              // the seek position of a zone applies to all entities with an output in that zone
              const zone = this.roonTransport?.zone_by_zone_id(seekChange.zone_id);
              if (!zone || isLiveStream(zone)) {
                // no media position for a live stream: Roon reports the time since playback started
                return;
              }
              // Roon reports the position every second. The Remote counts by itself: only send what it can't know.
              for (const entityId of this.entityIdsForZone(zone)) {
                const entity = this.driver.getConfiguredEntities().getEntity(entityId) as RoonMediaPlayer | undefined;
                if (!entity) {
                  continue;
                }
                const zoneAttr = this.zoneAttributes(zone, entityId);
                zoneAttr[uc.MediaPlayerAttributes.MediaPosition] = seekChange.seek_position ?? 0;
                const now = Date.now();
                if (entity.positionTracker.update(positionSample(zoneAttr), now)) {
                  this.driver
                    .getConfiguredEntities()
                    .updateEntityAttributes(entityId, positionAttributes(zoneAttr, now));
                }
              }
            },
            "Zone seek changed"
          );
        }

        if (data.zones_removed || data.zones_added) {
          this.updateEntityAvailability();
        }
        break;
      }
      case "Subscribed": {
        const data = msg as SubscribeZoneSubscribed;
        forEachSafe(
          data.zones,
          (zone) => {
            if (this.updateMediaPlayerFromZone(zone)) {
              log.info(`Subscribed: ${zone.display_name}`);
            }
          },
          "Zone subscribed"
        );

        // Configured entities whose output isn't part of any Roon zone are not available (e.g. endpoint offline)
        this.updateEntityAvailability();
        break;
      }
      case "Unsubscribed": {
        log.debug("Zone unsubscribe %s", JSON.stringify(msg));
        break;
      }
    }
  }

  /**
   * The zones stored in the configuration. The zone ID of a configured zone is the entity ID.
   */
  private configuredZones(): Zone[] {
    const zones: Zone[] = [];
    this.config.forEachZone((zone) => zones.push(zone));
    return zones;
  }

  /**
   * All configured entities with an output in the given current Roon zone. See `zone-mapping.ts`.
   */
  private entityIdsForZone(zone: Zone | null | undefined): string[] {
    return entityIdsForZone(this.configuredZones(), zone);
  }

  /**
   * The Roon zone an entity currently belongs to: the zone containing the output the entity is bound to.
   *
   * @param entityId The entity ID, which is the ID of the configured zone.
   * @return The current zone, or undefined if the output isn't part of any zone, or the zones aren't known yet.
   */
  private currentZone(entityId: string): Zone | undefined {
    const outputId = entityOutputId(this.config.getZone(entityId));
    const zone = outputId
      ? this.roonTransport?.zone_by_output_id(outputId)
      : this.roonTransport?.zone_by_zone_id(entityId);
    return zone ?? undefined;
  }

  /**
   * Set all configured entities to unavailable whose output isn't part of any current Roon zone.
   *
   * Only sends a state change: an entity which is already unavailable is not updated again.
   */
  private updateEntityAvailability() {
    this.config.forEachZone((configuredZone) => {
      const entityId = configuredZone.zone_id;
      const entity = this.driver.getConfiguredEntities().getEntity(entityId);
      if (!entity || this.currentZone(entityId)) {
        return;
      }
      if (entity.attributes?.[uc.MediaPlayerAttributes.State] === uc.MediaPlayerStates.Unavailable) {
        return;
      }
      log.info(`Configured zone not available in Roon: ${configuredZone.display_name} (${entityId})`);
      this.setEntityState(entityId, uc.MediaPlayerStates.Unavailable);
    });
  }

  /**
   * Update all configured media-player entities with an output in the given zone.
   *
   * A grouped zone contains the outputs of multiple entities: all of them show the playback state of the group, each
   * with the volume, mute and power state of its own output.
   *
   * @param {Object} zone The Roon zone
   * @return true if at least one configured entity belongs to the zone.
   */
  private updateMediaPlayerFromZone(zone: Zone): boolean {
    if (!zone) {
      return false;
    }
    let updated = false;
    // ignore zone if it doesn't contain an output of our zone configuration
    for (const entityId of this.entityIdsForZone(zone)) {
      if (this.updateEntityFromZone(entityId, zone)) {
        updated = true;
      }
    }
    return updated;
  }

  private updateEntityFromZone(entityId: string, zone: Zone): boolean {
    if (!this.driver.getConfiguredEntities().contains(entityId)) {
      log.info(`Configured entity not found, not updating: ${zone.display_name}`);
      return false;
    }
    const entity = this.driver.getConfiguredEntities().getEntity(entityId) as RoonMediaPlayer;
    if (!entity) {
      return false;
    }
    entity.updateStandbySupport(getStandbySupport(zone, entityOutputId(this.config.getZone(entityId))));

    // only send attributes that changed: one event per zone change, none if nothing changed
    const zoneAttr = this.zoneAttributes(zone, entityId);
    if (entity.volumeChangePending) {
      // Roon reports the volume applied so far: keep the optimistic value until all volume changes are sent
      delete zoneAttr[uc.MediaPlayerAttributes.Volume];
    }
    // The media position is not diffed: it changes all the time during playback. It is sent with its timestamp when
    // the Remote can't derive it, see MediaPositionTracker.
    const now = Date.now();
    const position = entity.positionTracker.update(positionSample(zoneAttr), now)
      ? positionAttributes(zoneAttr, now)
      : undefined;
    delete zoneAttr[uc.MediaPlayerAttributes.MediaPosition];
    const attr = { ...changedAttributes(entity.attributes, zoneAttr), ...position };
    if (Object.keys(attr).length === 0) {
      return true;
    }
    return this.driver.getConfiguredEntities().updateEntityAttributes(entityId, attr);
  }

  /**
   * Build the complete media-player attribute set of an entity for the given zone, including the artwork URL.
   *
   * @param zone The current Roon zone of the entity.
   * @param entityId The entity: volume, mute and power state are taken from the output the entity is bound to.
   */
  private zoneAttributes(zone: Zone, entityId: string): uc.EntityAttributes {
    return mediaPlayerAttributesFromZone(
      zone,
      (imageKey) => this.browseService?.buildImageUrl(imageKey),
      entityOutputId(this.config.getZone(entityId))
    );
  }

  private async handleRoonCorePaired(core: Core) {
    if (this.roonCore && this.roonCore.core_id !== core.core_id) {
      log.warn(
        `Ignoring pairing of Roon Core ${core.core_id} ${core.display_name}: already paired with ${this.roonCore.core_id} ${this.roonCore.display_name}`
      );
      return;
    }
    this.roonCore = core;
    this.roonPaired = true;
    this.roonTransport = core.services.RoonApiTransport as RoonApiTransport;
    const browseApi = core.services.RoonApiBrowse as RoonApiBrowse;

    this.browseService = new BrowseService(
      browseApi,
      RoonDriver.imageConfig,
      this.roonCore.moo.transport.host,
      +this.roonCore.moo.transport.port
    );

    log.info(`Roon Core paired: ${core.core_id} ${core.display_name} ${core.display_version}`);

    await this.updateDeviceState();
    await this.subscribeRoonZones();
  }

  private handleRoonCoreUnpaired(core: Core) {
    // The Roon API reports every lost core, not only the paired one
    if (!this.roonCore || core?.core_id !== this.roonCore.core_id) {
      log.info(`Ignoring unpairing of Roon Core ${core?.core_id} ${core?.display_name}: not the paired core`);
      return;
    }
    log.info(`Roon Core unpaired: ${core.core_id} ${core.display_name}`);
    this.roonPaired = false;
    this.roonCore = null;
    this.roonTransport = null;
    this.browseService = null;
    // #56 set all entities to unavailable if we are no longer paired with the Roon core
    this.driver
      .getConfiguredEntities()
      .getIds()
      .forEach((entityId) => {
        this.setEntityState(entityId, uc.MediaPlayerStates.Unavailable);
      });
    // never rejects: errors are handled in updateDeviceState
    this.updateDeviceState();
  }

  /**
   * Retrieve all Roon zones, replace the zone configuration and update the available entities.
   *
   * The stored configuration is only replaced if the zones could be retrieved successfully.
   * Note: zones which are currently not available in Roon are removed from the configuration.
   *
   * @throws Error if the Roon Core is not available or the zones cannot be retrieved.
   */
  private async getRoonZones(): Promise<void> {
    if (this.roonCore == null) {
      throw new Error("Roon Core not available");
    }

    const transport = this.roonTransport;
    if (transport == null) {
      throw new Error("Roon Transport not available");
    }

    const zones = await new Promise<Zone[]>((resolve, reject) => {
      // make sure the promise is settled even if Roon never answers
      const timer = setTimeout(() => reject(new Error("Timeout getting Roon zones")), GET_ZONES_TIMEOUT_MS);
      try {
        transport.get_zones((error, data) => {
          clearTimeout(timer);
          if (error) {
            reject(new Error(`Failed to get Roon zones: ${error}`));
            return;
          }
          if (!Array.isArray(data?.zones)) {
            reject(new Error("Failed to get Roon zones: invalid response"));
            return;
          }
          resolve(
            data.zones.filter((zone) => {
              if (typeof zone?.zone_id !== "string" || zone.zone_id.length === 0) {
                log.warn("Ignoring Roon zone without zone_id: %o", zone);
                return false;
              }
              return true;
            })
          );
        });
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });

    if (!this.config.replaceZones(zones)) {
      log.warn("Zone configuration could not be saved, it is only valid until the next restart");
    }

    const zoneIds = new Set<string>();
    for (const zone of zones) {
      zoneIds.add(zone.zone_id);
      log.info(`Found available zone: ${zone.display_name} (${zone.zone_id})`);
      if (!this.driver.getAvailableEntities().getEntity(zone.zone_id)) {
        this.driver.addAvailableEntity(newEntityFromZone(zone, this));
      }
    }

    // remove available entities of zones which no longer exist
    for (const entityId of this.driver.getAvailableEntities().getIds()) {
      if (!zoneIds.has(entityId)) {
        log.info(`Removing available entity of zone which is no longer available: ${entityId}`);
        this.driver.removeAvailableEntity(entityId);
      }
    }
  }

  /**
   * Get the output of an entity: the output the entity is bound to, with its current volume and source controls.
   *
   * Uses the live zone from the Roon transport subscription, also if the output is grouped with other outputs. The
   * output stored during setup is only a fallback, e.g., if the zone subscription hasn't been established yet: its
   * volume and source control information might be outdated.
   *
   * @param zoneId The entity ID, which is the ID of the configured zone.
   */
  public getDefaultZoneOutput(zoneId: string): Output | undefined {
    const configuredOutput = this.config.getZone(zoneId)?.outputs?.[0];
    const liveOutput = findZoneOutput(this.currentZone(zoneId), configuredOutput?.output_id);
    return liveOutput ?? configuredOutput;
  }

  /**
   * Get the other outputs in the live zone of an entity, if its output is grouped with other outputs.
   *
   * @param entityId The entity ID, which is the ID of the configured zone.
   * @return The grouped outputs without the entity's own output, an empty array if the output isn't grouped.
   */
  public getGroupedOutputs(entityId: string): Output[] {
    const outputId = entityOutputId(this.config.getZone(entityId));
    const outputs = this.currentZone(entityId)?.outputs;
    if (!outputId || !Array.isArray(outputs)) {
      return [];
    }
    return outputs.filter((output) => output && output.output_id !== outputId);
  }

  public get volumeStep(): number {
    return this.settings.volumeStep;
  }

  public get groupVolume(): boolean {
    return this.settings.groupVolume;
  }

  /**
   * Load the driver metadata, so the setup defaults can show the stored settings.
   *
   * @return The driver metadata, or undefined if the file can't be read: the integration library then loads the file
   *         itself and reports the error.
   */
  private loadDriverInfo(file: string): DriverInfo | undefined {
    try {
      this.driverInfo = JSON.parse(fs.readFileSync(file, "utf-8")) as DriverInfo;
      this.updateSetupDefaults();
      return this.driverInfo;
    } catch (e) {
      log.error("Cannot load %s: %s", file, e);
      return undefined;
    }
  }

  /**
   * Show the stored settings as default values in the setup screen, e.g. when the user reconfigures the integration.
   */
  private updateSetupDefaults() {
    const settings = this.driverInfo?.setup_data_schema?.settings;
    if (!Array.isArray(settings)) {
      return;
    }
    for (const setting of settings) {
      if (setting?.id === SETUP_VOLUME_STEP && setting.field?.number) {
        setting.field.number.value = this.settings.volumeStep;
      }
      if (setting?.id === SETUP_GROUP_VOLUME && setting.field?.checkbox) {
        setting.field.checkbox.value = this.settings.groupVolume;
      }
    }
  }

  public getZoneOrOutputId(entityId: string): string {
    return entityOutputId(this.config.getZone(entityId)) ?? entityId;
  }

  public setEntityState(entityId: string, state: uc.MediaPlayerStates) {
    // ignore zone if it's not in our zone configuration
    if (!this.config.hasZone(entityId)) {
      return;
    }
    if (state === uc.MediaPlayerStates.Unavailable) {
      // playback might continue unnoticed: report the position again when the zone is back
      const entity = this.driver.getConfiguredEntities().getEntity(entityId) as RoonMediaPlayer | undefined;
      entity?.positionTracker?.reset();
    }
    this.driver.getConfiguredEntities().updateEntityAttributes(entityId, {
      [uc.MediaPlayerAttributes.State]: state
    });
  }

  public updateEntityAttributes(entityId: string, attributes: uc.EntityAttributes) {
    // ignore zone if it's not in our zone configuration
    if (!this.config.hasZone(entityId)) {
      return;
    }
    this.driver.getConfiguredEntities().updateEntityAttributes(entityId, attributes);
  }

  async init() {
    this.roon.init_services({
      required_services: [RoonApiTransport, RoonApiBrowse],
      provided_services: [this.roonApiStatus]
    });
    this.roonApiStatus.set_status("Disconnected", false);
    this.roon.start_discovery();
  }
}

/**
 * The media position of a zone attribute set, as input for the position tracker of the entity.
 */
function positionSample(zoneAttr: uc.EntityAttributes): PositionSample {
  const A = uc.MediaPlayerAttributes;
  return {
    position: Number(zoneAttr[A.MediaPosition] ?? 0),
    playing: zoneAttr[A.State] === uc.MediaPlayerStates.Playing,
    mediaKey: JSON.stringify([
      zoneAttr[A.MediaTitle],
      zoneAttr[A.MediaArtist],
      zoneAttr[A.MediaAlbum],
      zoneAttr[A.MediaDuration]
    ])
  };
}

/**
 * The media position attributes to send: the position is always sent together with its timestamp.
 */
function positionAttributes(zoneAttr: uc.EntityAttributes, now: number): uc.EntityAttributes {
  return {
    [uc.MediaPlayerAttributes.MediaPosition]: zoneAttr[uc.MediaPlayerAttributes.MediaPosition] ?? 0,
    [uc.MediaPlayerAttributes.MediaPositionUpdatedAt]: new Date(now).toISOString()
  };
}
