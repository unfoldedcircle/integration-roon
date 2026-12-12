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
import {
  changedAttributes,
  convertImageToBase64,
  delay,
  getStandbySupport,
  mediaPlayerAttributesFromZone,
  newEntityFromZone
} from "./util.js";
import { type RoonDriver as RoonDriverInterface, RoonMediaPlayer } from "./media-player.js";

import os from "os";

/** Maximum time to wait for the Roon Core pairing during setup. */
const PAIRING_TIMEOUT_MS = 30_000;
const PAIRING_POLL_INTERVAL_MS = 500;
/** Maximum time to wait for the Roon get_zones response during setup. */
const GET_ZONES_TIMEOUT_MS = 10_000;

export default class RoonDriver implements RoonDriverInterface {
  private driver: uc.IntegrationAPI;
  private readonly roon: RoonApi;
  private readonly roonApiStatus: RoonApiStatus;
  private roonCore: Core | null = null;
  public roonTransport: RoonApiTransport | null = null;
  public browseService: BrowseService | null = null;
  public roonPaired = false;
  private config: Config;
  private setupAborted = false;
  private static imageConfig: RoonImageOptions = {
    scale: "fit",
    width: 480,
    height: 480,
    format: "image/jpeg"
  };

  constructor() {
    this.driver = new uc.IntegrationAPI();
    this.driver.init("driver.json", this.handleDriverSetup.bind(this));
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
    const img = convertImageToBase64("./assets/setupimg.png");
    if (!img) {
      log.error("Failed to convert image to base64");
      return new AbortDriverSetup("Failed to process image during setup");
    }
    return new uc.RequestUserConfirmation(
      "User action needed",
      "Please open Roon, navigate to *Settings/Extensions* and click *Enable* next to the Unfolded Circle Roon Integration.\n\nThen click Next.",
      img
    );
  }

  private async handleDriverSetupUserConfirmation(msg: uc.UserConfirmationResponse): Promise<uc.SetupAction> {
    if (!msg.confirm) {
      return new AbortDriverSetup("You need to confirm the setup");
    }

    if (!(await this.waitForRoonPairing(PAIRING_TIMEOUT_MS))) {
      if (this.setupAborted) {
        return new AbortDriverSetup("Setup aborted");
      }
      log.warn("Setup failed: Roon Core not paired within %d s", PAIRING_TIMEOUT_MS / 1000);
      return new uc.SetupError(uc.IntegrationSetupError.Timeout);
    }

    try {
      await this.getRoonZones();
    } catch (e) {
      log.error("Setup failed: cannot retrieve Roon zones: %s", e);
      return new uc.SetupError(uc.IntegrationSetupError.Other);
    }
    // TODO let user choose which Zones to add
    return new uc.SetupComplete();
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
    this.roon.start_discovery();
    this.roonApiStatus?.set_status("Connected", false);
    await this.driver.setDeviceState(uc.DeviceStates.Connected);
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
        const zone = this.roonTransport?.zone_by_zone_id(entityId);
        if (zone) {
          log.debug(`Zone data: ${JSON.stringify(zone)}`);
          // Not diffed: the Remote needs the full current attribute set after subscribing.
          const attr = { ...entity.attributes, ...this.zoneAttributes(zone) };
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
    await this.driver.setDeviceState(uc.DeviceStates.Disconnected);
  }

  private async handleEnterStandby() {
    log.debug("enter standby");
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
        forEachSafe(
          data.zones_added,
          (zone: Zone) => {
            log.info(`Zone added: ${zone.display_name}`);
            this.updateMediaPlayerFromZone(zone);
          },
          "Zone added"
        );

        forEachSafe(
          data.zones_removed,
          (zoneId) => {
            log.info(`Zone removed: ${zoneId}`);
            this.setEntityState(zoneId, uc.MediaPlayerStates.Unavailable);
          },
          "Zone removed"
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
            (zone) => {
              // ignore zone if it's not in our zone configuration
              if (!this.config.hasZone(zone.zone_id)) {
                return;
              }
              if (!this.driver.getConfiguredEntities().contains(zone.zone_id)) {
                log.debug(`Configured entity not found, not updating seek: ${zone.zone_id}`);
                return;
              }

              this.driver.getConfiguredEntities().updateEntityAttributes(zone.zone_id, {
                [uc.MediaPlayerAttributes.MediaPosition]: zone.seek_position ?? 0
              });
            },
            "Zone seek changed"
          );
        }
        break;
      }
      case "Subscribed": {
        const data = msg as SubscribeZoneSubscribed;
        const roonZoneIds = new Set((Array.isArray(data.zones) ? data.zones : []).map((zone) => zone?.zone_id));
        forEachSafe(
          data.zones,
          (zone) => {
            if (this.updateMediaPlayerFromZone(zone)) {
              log.info(`Subscribed: ${zone.display_name}`);
            }
          },
          "Zone subscribed"
        );

        // Configured zones that Roon doesn't report are not available (e.g. zone or endpoint offline)
        this.config.forEachZone((zone) => {
          if (!roonZoneIds.has(zone.zone_id)) {
            log.info(`Configured zone not available in Roon: ${zone.display_name} (${zone.zone_id})`);
            this.setEntityState(zone.zone_id, uc.MediaPlayerStates.Unavailable);
          }
        });
        break;
      }
      case "Unsubscribed": {
        log.debug("Zone unsubscribe %s", JSON.stringify(msg));
        break;
      }
    }
  }

  /**
   * Update configured media-player entity from given zone.
   *
   * @param {Object} zone The Roon zone
   */
  private updateMediaPlayerFromZone(zone: Zone): boolean {
    if (!zone) {
      return false;
    }
    // ignore zone if it's not in our zone configuration
    if (!this.config.hasZone(zone.zone_id)) {
      return false;
    }

    if (!this.driver.getConfiguredEntities().contains(zone.zone_id)) {
      log.info(`Configured entity not found, not updating: ${zone.display_name}`);
      return false;
    }
    const entity = this.driver.getConfiguredEntities().getEntity(zone.zone_id) as RoonMediaPlayer;
    if (!entity) {
      return false;
    }
    entity.updateStandbySupport(getStandbySupport(zone));

    // only send attributes that changed: one event per zone change, none if nothing changed
    const zoneAttr = this.zoneAttributes(zone);
    if (entity.volumeChangePending) {
      // Roon reports the volume applied so far: keep the optimistic value until all volume changes are sent
      delete zoneAttr[uc.MediaPlayerAttributes.Volume];
    }
    const attr = changedAttributes(entity.attributes, zoneAttr);
    if (Object.keys(attr).length === 0) {
      return true;
    }
    return this.driver.getConfiguredEntities().updateEntityAttributes(zone.zone_id, attr);
  }

  /**
   * Build the complete media-player attribute set for the given zone, including the artwork URL.
   */
  private zoneAttributes(zone: Zone): uc.EntityAttributes {
    return mediaPlayerAttributesFromZone(zone, (imageKey) => this.browseService?.buildImageUrl(imageKey));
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
   * Get the default output of a zone.
   *
   * Uses the live zone from the Roon transport subscription. The zone stored during setup is only a fallback, e.g.,
   * if the zone subscription hasn't been established yet: its volume and source control information might be outdated.
   */
  public getDefaultZoneOutput(zoneId: string): Output | undefined {
    return this.roonTransport?.zone_by_zone_id(zoneId)?.outputs?.[0] ?? this.config.getZone(zoneId)?.outputs?.[0];
  }

  public setEntityState(entityId: string, state: uc.MediaPlayerStates) {
    // ignore zone if it's not in our zone configuration
    if (!this.config.hasZone(entityId)) {
      return;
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
