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
  convertImageToBase64,
  delay,
  getStandbySupport,
  mediaPlayerAttributesFromZone,
  newEntityFromZone
} from "./util.js";
import { type RoonDriver as RoonDriverInterface, RoonMediaPlayer } from "./media-player.js";

import os from "os";

export default class RoonDriver implements RoonDriverInterface {
  private driver: uc.IntegrationAPI;
  private readonly roon: RoonApi;
  private readonly roonApiStatus: RoonApiStatus;
  private roonCore: Core | null = null;
  public roonTransport: RoonApiTransport | null = null;
  public browseService: BrowseService | null = null;
  public roonPaired = false;
  private config: Config;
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
    log.error("Unknown Roon integration setup message", msg);
    return new uc.AbortDriverSetup("Unknown Roon integration setup message");
  }

  private handleDriverSetupRequest(msg: uc.DriverSetupRequest): uc.SetupAction {
    if (msg.reconfigure) {
      // TODO redesign setup flow: do we really want to delete the configuration at this point?
      //      This should be done as late as possible: the user should not lose the old cfg if setup fails!
      this.config.clear();
    }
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
    await delay(3000);
    if (this.roonPaired) {
      await this.getRoonZones();
      // TODO let user choose which Zones to add
      return new uc.SetupComplete();
    }
    return new uc.SetupError("Failed to pair with Roon");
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
          const attr = mediaPlayerAttributesFromZone(zone);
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
        forEachSafe(
          data.zones,
          (zone) => {
            if (this.updateMediaPlayerFromZone(zone)) {
              log.info(`Subscribed: ${zone.display_name}`);
            }
          },
          "Zone subscribed"
        );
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
    const attr = mediaPlayerAttributesFromZone(zone);
    if (zone.now_playing) {
      if (!zone.now_playing.image_key) {
        attr[uc.MediaPlayerAttributes.MediaImageUrl] = "";
      } else {
        const image = this.browseService?.buildImageUrl(zone.now_playing.image_key);
        if (image) {
          this.driver.getConfiguredEntities().updateEntityAttributes(zone.zone_id, {
            [uc.MediaPlayerAttributes.MediaImageUrl]: image
          });
        }
      }
    }

    const entity = this.driver.getConfiguredEntities().getEntity(zone.zone_id) as RoonMediaPlayer;
    if (entity) {
      entity.updateStandbySupport(getStandbySupport(zone));
    }

    return this.driver.getConfiguredEntities().updateEntityAttributes(zone.zone_id, attr);
  }

  private async handleRoonCorePaired(core: Core) {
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

  private handleRoonCoreUnpaired() {
    log.info("Roon Core unpaired");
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

  private async getRoonZones(): Promise<void> {
    if (this.roonCore == null) {
      log.warn("Cannot get Roon zones. Roon Core not available.");
      return;
    }

    if (this.roonTransport == null) {
      log.warn("Cannot get Roon zones. Roon Transport not available.");
      return;
    }

    return new Promise((resolve, reject) => {
      this.roonTransport?.get_zones(async (error, data) => {
        if (error) {
          log.warn("Failed to get Roon Zones");
          reject(error);
        }

        // clear config every time we fetch zones
        // so we can keep track of available zones
        this.config.clear();
        for (const zone of data.zones) {
          log.info(`Found available zone: ${zone.display_name} (${zone.zone_id})`);
          const res = this.driver.getAvailableEntities().getEntity(zone.zone_id);
          if (!res) {
            const entity = newEntityFromZone(zone, this);
            this.driver.addAvailableEntity(entity);
          }
          this.config.updateZone(zone);
        }
        resolve();
      });
    });
  }

  public getDefaultZoneOutput(zoneId: string): Output | undefined {
    return this.config.getZone(zoneId)?.outputs?.[0];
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

  async init() {
    this.roon.init_services({
      required_services: [RoonApiTransport, RoonApiBrowse],
      provided_services: [this.roonApiStatus]
    });
    this.roonApiStatus.set_status("Disconnected", false);
    this.roon.start_discovery();
  }
}
