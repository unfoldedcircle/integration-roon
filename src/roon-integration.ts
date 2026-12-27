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
import { BrowseService, BrowseState } from "./roon-browse.js";
import Config from "./config.js";
import Settings, { VOLUME_STEP_AUTO } from "./settings.js";
import {
  changedAttributes,
  convertImageToBase64,
  delay,
  getStandbySupport,
  isLiveStream,
  mediaPlayerAttributesFromZone,
  newEntityFromZone,
  sameVolumeFeatures,
  volumeFeatures
} from "./util.js";
import { type RoonDriver as RoonDriverInterface, RoonMediaPlayer } from "./media-player.js";
import { OutputVolumes, type OutputVolumesDriver } from "./output-volume.js";

import { type Player, SpeakerGroups } from "./speaker-groups.js";
import { entityIdsForZone, entityOutputId, findZoneOutput } from "./zone-mapping.js";

import os from "os";
import {
  ACTION_CORE,
  CONFIGURATION_TITLE,
  CORE_MESSAGE,
  CORE_NOT_FOUND_ADDRESS_HINT,
  CORE_NOT_FOUND_MESSAGE,
  CORE_NOT_FOUND_TITLE,
  DELETE_MESSAGE,
  DELETE_TITLE,
  ENABLE_EXTENSION_MESSAGE,
  ENABLE_EXTENSION_TITLE,
  NOT_ENABLED_MESSAGE,
  NOT_ENABLED_TITLE,
  SELECT_ZONES_TITLE
} from "./setup-texts.js";
import {
  outputRecord,
  parseSelection,
  recordWithVolume,
  unboundOutputs,
  type ZoneCandidate,
  zoneCandidates
} from "./zone-selection.js";
import {
  type CoreAddress,
  formatCoreAddress,
  parseCoreAddress,
  RoonConnection,
  type RoonApiConnector,
  sameCoreAddress
} from "./roon-connection.js";
import {
  addressScreen,
  ConfigurationAction,
  configurationScreen,
  joinTexts,
  parseConfigurationAction,
  parseZonesScreenSettings,
  zonesScreen
} from "./setup-screens.js";

/** Maximum time to wait for the Roon Core pairing during setup. */
const PAIRING_TIMEOUT_MS = 30_000;
/** How often the user can try again in the running setup if the Roon Core isn't paired, before setup fails. */
const MAX_PAIRING_RETRIES = 2;
const PAIRING_POLL_INTERVAL_MS = 500;
/**
 * Maximum time to wait in setup for the Roon Core the driver was paired with before, e.g. if the connection is being
 * re-established after the Remote woke up. The user is only asked to enable the extension if it doesn't come back.
 */
const PREVIOUS_CORE_WAIT_MS = 5_000;
/** Maximum time to wait for the Roon get_zones response during setup. */
const GET_ZONES_TIMEOUT_MS = 10_000;

/**
 * Delay before the changed transfer sources are sent: Roon reports the zones as stopped for 1 to 2 seconds during a
 * group change or a transfer.
 */
const TRANSFER_SOURCES_DELAY_MS = 2_000;
/** Time to wait after a volume control appeared or disappeared, before it is taken over: Roon changes it in steps. */
const VOLUME_CONTROL_CHECK_DELAY_MS = 2_000;

/** Optional driver settings, for tests. */
export interface RoonDriverOptions {
  /** Maximum time to wait for the Roon Core pairing during setup, in milliseconds. */
  pairingTimeoutMs?: number;
  /** Delay before connecting again to a manually entered Core address, in milliseconds. */
  reconnectDelayMs?: number;
  /** Maximum time to establish the connection to a manually entered Core address, in milliseconds. */
  connectTimeoutMs?: number;
  /** Delay before the changed transfer sources are sent, in milliseconds. */
  transferSourcesDelayMs?: number;
  /** Time to wait before a changed volume control of an output is taken over, in milliseconds. */
  volumeControlCheckDelayMs?: number;
}

/** The screen of the running setup the next user response belongs to. */
type SetupStep = "none" | "configuration" | "enable" | "retry" | "address" | "zones" | "delete";

export default class RoonDriver implements RoonDriverInterface, OutputVolumesDriver {
  private driver: uc.IntegrationAPI;
  private readonly roon: RoonApi;
  private readonly roonApiStatus: RoonApiStatus;
  private roonCore: Core | null = null;
  public roonTransport: RoonApiTransport | null = null;
  public browseService: BrowseService | null = null;
  /** The browse state of the last paired Roon Core: it is still valid after a reconnect. */
  private browseState: { coreId: string; state: BrowseState } | undefined;
  public roonPaired = false;
  /** Volume changes of all outputs. */
  public readonly outputVolumes = new OutputVolumes(this);
  private config: Config;
  private settings: Settings;
  /** Connection to the Roon Core: discovery or the manually entered address. */
  private readonly connection: RoonConnection;
  private setupStep: SetupStep = "none";
  /** The user chose to reset zones and settings in the running setup. */
  private setupReset = false;
  /**
   * Core address entered in the running setup, `null` for automatic discovery, `undefined` if not changed. It is used
   * right away to find the Core, but only stored when the setup completes.
   */
  private pendingAddress: CoreAddress | null | undefined;
  private setupAborted = false;
  /** The zones offered in the running setup, and the Roon zones they were created from. */
  private pendingSelection: { candidates: ZoneCandidate[]; zones: Zone[] } | undefined;
  /** The current Roon zones by zone ID, as reported by the zone subscription. */
  private readonly liveZones = new Map<string, Zone>();
  /**
   * Roon outputs without a configured entity which are offered to the Remote as available entities, by entity ID.
   * They are not stored in the configuration until the Remote subscribes to them: an output which is only online
   * from time to time, e.g. a phone running the Roon app, would otherwise stay in the list forever.
   */
  private readonly discoveredOutputs = new Map<string, Zone>();
  /** The Remote asked the driver to connect, and didn't ask to disconnect since. */
  private connectionRequested = false;
  /** The Remote is in standby: the Roon connection is closed on purpose. */
  private standby = false;
  /** The device state last sent to the Remote. */
  private deviceState: uc.DeviceStates | undefined;
  /** Number of times the user was asked to try again in the running setup. */
  private pairingRetries = 0;
  private readonly pairingTimeoutMs: number;
  /** Speaker groups and playback transfer. */
  public readonly speakerGroups: SpeakerGroups;
  private readonly transferSourcesDelayMs: number;
  private transferSourcesTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly volumeControlCheckDelayMs: number;
  private volumeControlTimer: NodeJS.Timeout | undefined;
  private static imageConfig: RoonImageOptions = {
    scale: "fit",
    width: 480,
    height: 480,
    format: "image/jpeg"
  };

  constructor(options: RoonDriverOptions = {}) {
    this.pairingTimeoutMs = options.pairingTimeoutMs ?? PAIRING_TIMEOUT_MS;
    this.transferSourcesDelayMs = options.transferSourcesDelayMs ?? TRANSFER_SOURCES_DELAY_MS;
    this.speakerGroups = new SpeakerGroups(this);
    this.volumeControlCheckDelayMs = options.volumeControlCheckDelayMs ?? VOLUME_CONTROL_CHECK_DELAY_MS;
    this.driver = new uc.IntegrationAPI();
    this.settings = new Settings(this.driver.getConfigDirPath());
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
    this.connection = new RoonConnection(
      this.roon as unknown as RoonApiConnector,
      this.settings.coreAddress,
      options.reconnectDelayMs,
      options.connectTimeoutMs
    );
    this.setupDriverEvents();
  }

  /**
   * Setup flow.
   *
   * First setup: the user enables the extension in Roon (skipped if the Roon Core is already paired), then selects the
   * zones and the settings.
   *
   * Reconfiguration: a configuration screen shows the connection status and offers the actions of
   * {@link ConfigurationAction}.
   *
   * The configuration is only changed when the setup completes: a failed or aborted setup keeps it. Exceptions are the
   * actions which forget the Roon pairing: the pairing can't be restored.
   */
  private async handleDriverSetup(msg: uc.SetupDriver): Promise<uc.SetupAction> {
    if (msg instanceof uc.AbortDriverSetup) {
      log.info("Setup aborted: %s", msg.error);
      this.setupAborted = true;
      this.endSetup(false);
      return msg;
    }

    let action: uc.SetupAction;
    try {
      action = await this.handleSetupMessage(msg);
    } catch (e) {
      log.error("Setup failed: %s", e);
      action = new uc.SetupError(uc.IntegrationSetupError.Other);
    }
    if (action instanceof uc.SetupError || action instanceof uc.AbortDriverSetup) {
      this.endSetup(false);
    }
    return action;
  }

  private async handleSetupMessage(msg: uc.SetupDriver): Promise<uc.SetupAction> {
    if (msg instanceof uc.DriverSetupRequest) {
      return this.startSetup(msg);
    }

    if (msg instanceof uc.UserConfirmationResponse) {
      if (!msg.confirm) {
        return new AbortDriverSetup("You need to confirm the setup");
      }
      switch (this.setupStep) {
        case "enable":
        case "retry":
          return this.pairAndSelectZones();
        case "delete":
          return this.deleteConfiguration();
      }
    }

    if (msg instanceof uc.UserDataResponse) {
      switch (this.setupStep) {
        case "configuration":
          return this.handleConfigurationAction(msg.inputValues);
        case "address":
          return this.handleAddressInput(msg.inputValues, true);
        case "retry":
          return this.handleAddressInput(msg.inputValues, false);
        case "zones":
          return this.handleZoneSelection(msg.inputValues);
      }
    }

    log.error("Unexpected setup message in setup step %s: %o", this.setupStep, msg);
    return new uc.SetupError(uc.IntegrationSetupError.Other);
  }

  private startSetup(msg: uc.DriverSetupRequest): Promise<uc.SetupAction> | uc.SetupAction {
    log.info("Driver setup request, reconfigure: %s", msg.reconfigure);
    this.endSetup(false);
    this.setupAborted = false;
    this.pairingRetries = 0;

    const configured =
      this.config.getZoneIds().length > 0 ||
      this.roonPaired ||
      !!this.connection.pairedCoreId ||
      !!this.settings.coreAddress;
    if (msg.reconfigure && configured) {
      return this.showConfigurationScreen();
    }
    return this.selectZones();
  }

  /**
   * Finish the running setup. If it didn't complete, the Core address entered in the setup is reverted.
   */
  private endSetup(completed: boolean) {
    if (!completed && this.pendingAddress !== undefined) {
      this.connection.setAddress(this.settings.coreAddress);
    }
    this.pendingAddress = undefined;
    this.pendingSelection = undefined;
    this.setupReset = false;
    this.setupStep = "none";
  }

  private showConfigurationScreen(): uc.SetupAction {
    this.setupStep = "configuration";
    const core = this.roonPaired && this.roonCore ? this.roonCore.display_name : undefined;
    const address = this.settings.coreAddress ? formatCoreAddress(this.settings.coreAddress) : undefined;
    return new uc.RequestUserInput(CONFIGURATION_TITLE, configurationScreen(core, address));
  }

  private handleConfigurationAction(
    values: Record<string, unknown> | undefined
  ): Promise<uc.SetupAction> | uc.SetupAction {
    const action = parseConfigurationAction(values);
    log.info("Setup action: %s", action);
    switch (action) {
      case ConfigurationAction.Zones:
        return this.selectZones();
      case ConfigurationAction.Core:
        return this.showAddressScreen(false);
      case ConfigurationAction.Reset:
        this.setupReset = true;
        return this.selectZones();
      case ConfigurationAction.Delete:
        this.setupStep = "delete";
        return new uc.RequestUserConfirmation(DELETE_TITLE, DELETE_MESSAGE);
      default:
        log.error("Setup failed: invalid configuration action %s", values?.action);
        return new uc.SetupError(uc.IntegrationSetupError.Other);
    }
  }

  /** The screen of the action to connect to another Roon Core, with the optional Core address. */
  private showAddressScreen(invalid: boolean, entered?: string): uc.SetupAction {
    this.setupStep = "address";
    return new uc.RequestUserInput(
      ACTION_CORE,
      addressScreen(ACTION_CORE, CORE_MESSAGE, entered ?? this.currentAddressText(), invalid)
    );
  }

  /** The Core address used in the running setup, as shown in the address field. */
  private currentAddressText(): string {
    const address = this.connection.address;
    return address ? formatCoreAddress(address) : "";
  }

  /**
   * The user entered a Core address.
   *
   * @param values The entered values.
   * @param anotherCore The user wants to connect to another Roon Core: the current pairing is forgotten. Otherwise the
   *        Core wasn't found and the user can enter its address before trying again.
   */
  private handleAddressInput(
    values: Record<string, unknown> | undefined,
    anotherCore: boolean
  ): Promise<uc.SetupAction> | uc.SetupAction {
    const entered = values?.address;
    const address = parseCoreAddress(entered);
    if (address === undefined) {
      log.warn("Setup: invalid Roon Core address: %s", entered);
      const text = typeof entered === "string" ? entered : "";
      return anotherCore ? this.showAddressScreen(true, text) : this.showCoreNotFoundScreen(true, text);
    }

    if (!sameCoreAddress(address, this.connection.address)) {
      this.pendingAddress = address;
    }
    if (anotherCore) {
      this.forgetRoonCore(false, address);
    } else {
      this.connection.setAddress(address);
    }
    return anotherCore ? this.showEnableExtensionScreen() : this.pairAndSelectZones();
  }

  /**
   * Continue with the zones screen if the Roon Core is paired, otherwise ask the user to enable the extension in Roon.
   */
  private async selectZones(): Promise<uc.SetupAction> {
    if (!this.roonPaired && this.connection.pairedCoreId) {
      // e.g. the connection is being re-established after the Remote woke up
      await this.waitForRoonPairing(Math.min(PREVIOUS_CORE_WAIT_MS, this.pairingTimeoutMs));
      if (this.setupAborted) {
        return new AbortDriverSetup("Setup aborted");
      }
    }
    if (this.roonPaired) {
      log.info("Roon Core is paired, skipping the extension authorization");
      return this.showZonesScreen();
    }
    if (this.connection.pairedCoreId && !this.connection.coreReachable) {
      // the extension was enabled before: the Core can't be reached, e.g. its address changed
      log.warn("Roon Core of the previous pairing not found");
      this.pairingRetries++;
      return this.showCoreNotFoundScreen(false);
    }
    return this.showEnableExtensionScreen();
  }

  private showEnableExtensionScreen(): uc.SetupAction {
    this.setupStep = "enable";
    const img = convertImageToBase64("./assets/setupimg.png");
    if (!img) {
      log.error("Failed to convert image to base64");
      return new AbortDriverSetup("Failed to process image during setup");
    }
    return new uc.RequestUserConfirmation(ENABLE_EXTENSION_TITLE, ENABLE_EXTENSION_MESSAGE, img);
  }

  /** Wait until the Roon Core is paired, then show the zones screen. */
  private async pairAndSelectZones(): Promise<uc.SetupAction> {
    if (!(await this.waitForRoonPairing(this.pairingTimeoutMs))) {
      if (this.setupAborted) {
        return new AbortDriverSetup("Setup aborted");
      }
      return this.handlePairingTimeout();
    }
    return this.showZonesScreen();
  }

  /**
   * Let the user choose the zones: all configured ones, also if they are offline, and all other Roon outputs. The
   * settings are on the same screen.
   */
  private async showZonesScreen(): Promise<uc.SetupAction> {
    let zones: Zone[];
    try {
      zones = await this.getRoonZones();
    } catch (e) {
      log.error("Setup failed: cannot retrieve Roon zones: %s", e);
      return new uc.SetupError(uc.IntegrationSetupError.Other);
    }

    let candidates = zoneCandidates(this.configuredZones(), zones, this.settings.ignoredOutputs);
    if (this.setupReset) {
      // start over: all zones are selected, also the ones the user deselected before. Offline zones stay selected: an
      // output is often only switched off. The entity IDs of known outputs are kept, so the entities on the Remote stay
      // valid.
      candidates = candidates.map((candidate) => ({ ...candidate, selected: true }));
    }
    this.pendingSelection = { candidates, zones };
    this.setupStep = "zones";
    const volumeStep = this.setupReset ? VOLUME_STEP_AUTO : this.settings.volumeStep;
    const groupVolume = this.setupReset ? false : this.settings.groupVolume;
    return new uc.RequestUserInput(SELECT_ZONES_TITLE, zonesScreen(candidates, volumeStep, groupVolume));
  }

  /**
   * The user selected the zones and settings: store them and create the entities.
   */
  private handleZoneSelection(values: Record<string, unknown> | undefined): uc.SetupAction {
    const selection = this.pendingSelection;
    this.pendingSelection = undefined;
    if (!selection) {
      log.error("Setup failed: zone selection received without a pending selection");
      return new uc.SetupError(uc.IntegrationSetupError.Other);
    }
    const selected = parseSelection(selection.candidates, values);
    const ignored = this.setupReset ? new Map<string, string>() : this.settings.ignoredOutputs;
    this.applyZoneSelection(selection.candidates, selected, selection.zones, ignored);

    const options = parseZonesScreenSettings(values);
    if (this.setupReset) {
      options.volumeStep ??= VOLUME_STEP_AUTO;
      options.groupVolume ??= false;
    }
    return this.completeSetup(options);
  }

  private completeSetup(options: { volumeStep?: number; groupVolume?: boolean }): uc.SetupAction {
    const coreAddress = this.pendingAddress;
    if (!this.settings.update({ ...options, coreAddress })) {
      log.warn("Settings could not be saved, they are only valid until the next restart");
    }
    log.info(
      "Setup completed. Volume step: %d (0 = automatic), group volume: %s, Roon Core: %s",
      this.settings.volumeStep,
      this.settings.groupVolume,
      this.settings.coreAddress ? formatCoreAddress(this.settings.coreAddress) : "automatic discovery"
    );
    this.endSetup(true);
    return new uc.SetupComplete();
  }

  /**
   * Store the selected zones in the configuration and update the available entities.
   *
   * - Selected zones are stored, also if they are offline: an offline zone is unavailable, not gone.
   * - Zones which are not selected are removed, and their outputs are no longer offered as new entities.
   *
   * @param candidates The zones offered to the user.
   * @param selected The IDs of the selected candidates.
   * @param zones The Roon zones the candidates were created from.
   * @param previouslyIgnored The outputs deselected in earlier setups, by output ID.
   */
  private applyZoneSelection(
    candidates: ZoneCandidate[],
    selected: Set<string>,
    zones: Zone[],
    previouslyIgnored: ReadonlyMap<string, string>
  ) {
    const records = candidates.filter((candidate) => selected.has(candidate.id)).map((candidate) => candidate.record);
    if (!this.config.replaceZones(records)) {
      log.warn("Zone configuration could not be saved, it is only valid until the next restart");
    }

    // remember the entity ID of a deselected output: it gets the same ID if it is selected again later
    const ignored = new Map(previouslyIgnored);
    for (const candidate of candidates) {
      if (!candidate.outputId) {
        continue;
      }
      if (selected.has(candidate.id)) {
        ignored.delete(candidate.outputId);
      } else {
        ignored.set(candidate.outputId, candidate.id);
      }
    }
    this.settings.setIgnoredOutputs(ignored);

    for (const candidate of candidates) {
      if (!selected.has(candidate.id)) {
        log.info(`Zone not selected: ${candidate.name} (${candidate.id})`);
        continue;
      }
      log.info(`Zone selected: ${candidate.name} (${candidate.id})${candidate.online ? "" : " - offline"}`);
      this.discoveredOutputs.delete(candidate.id);
      if (!this.driver.getAvailableEntities().getEntity(candidate.id)) {
        const liveZone = zones.find((zone) => findZoneOutput(zone, candidate.outputId) !== undefined);
        this.driver.addAvailableEntity(
          newEntityFromZone(candidate.record, this, candidate.outputId ? liveZone : undefined)
        );
      } else {
        this.updateVolumeFeatures(candidate.record);
      }
    }

    // remove the available entities of zones which are not selected
    for (const entityId of this.driver.getAvailableEntities().getIds()) {
      if (!selected.has(entityId)) {
        log.info(`Removing available entity of zone which is not selected: ${entityId}`);
        this.driver.removeAvailableEntity(entityId);
        this.discoveredOutputs.delete(entityId);
      }
    }

    // outputs which appeared while the user was selecting
    this.syncDiscoveredOutputs();
    this.updateGroupAttributes();
  }

  /**
   * Delete zones, entities, settings and the Roon pairing. The driver keeps looking for a Roon Core, so a new setup
   * can pair again.
   */
  private deleteConfiguration(): uc.SetupAction {
    log.info("Deleting all configuration data");
    this.forgetRoonCore(true, null);
    if (!this.config.clear()) {
      log.warn("Zone configuration could not be deleted");
    }
    for (const entityId of this.driver.getAvailableEntities().getIds()) {
      this.driver.removeAvailableEntity(entityId);
    }
    this.discoveredOutputs.clear();
    if (!this.settings.delete()) {
      log.warn("Settings could not be deleted");
    }
    this.pendingAddress = undefined;
    this.endSetup(true);
    return new uc.SetupComplete();
  }

  /**
   * Forget the paired Roon Core and look for a Core again: the next Core on which the user enables the extension is
   * paired.
   *
   * @param allTokens Also remove the authorization of all other Roon Cores.
   * @param address The Core address to connect to afterwards, `null` for automatic discovery.
   */
  private forgetRoonCore(allTokens: boolean, address: CoreAddress | null) {
    this.connection.stop();
    // closing the connection reports the paired Core as lost, but not if the connection was already gone
    if (this.roonCore) {
      this.handleRoonCoreUnpaired(this.roonCore);
    }
    this.connection.forgetPairing(allTokens);
    // set while stopped: a connection to the previous address would only be opened to be closed again
    this.connection.setAddress(address);
    this.connection.start();
  }

  /**
   * The Roon Core isn't paired: tell the user why, and let them try again without starting over.
   *
   * - A Roon Core answered: the extension isn't enabled in Roon yet.
   * - No Roon Core answered: Roon Server isn't running or can't be reached, e.g. it is in another network. The user can
   *   enter the address of the Core.
   */
  private handlePairingTimeout(): uc.SetupAction {
    const coreFound = this.connection.coreReachable;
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
    if (!coreFound) {
      return this.showCoreNotFoundScreen(false);
    }
    this.setupStep = "retry";
    const img = convertImageToBase64("./assets/setupimg.png");
    return new uc.RequestUserConfirmation(NOT_ENABLED_TITLE, NOT_ENABLED_MESSAGE, img ?? undefined);
  }

  private showCoreNotFoundScreen(invalid: boolean, entered?: string): uc.SetupAction {
    this.setupStep = "retry";
    const message = joinTexts([CORE_NOT_FOUND_MESSAGE, CORE_NOT_FOUND_ADDRESS_HINT]);
    return new uc.RequestUserInput(
      CORE_NOT_FOUND_TITLE,
      addressScreen(CORE_NOT_FOUND_TITLE, message, entered ?? this.currentAddressText(), invalid)
    );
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
      const entity = newEntityFromZone(zone, this);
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
    this.connection.start();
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
    // The Remote uses an output which was offered as a new entity: from now on it is a configured zone.
    for (const entityId of entityIds) {
      const record = this.discoveredOutputs.get(entityId);
      if (record) {
        log.info(
          `New zone is used by the Remote, adding it to the configuration: ${record.display_name} (${entityId})`
        );
        this.discoveredOutputs.delete(entityId);
        if (!this.config.updateZone(record)) {
          log.warn("Zone configuration could not be saved, it is only valid until the next restart");
        }
      }
    }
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
          zoneAttr[uc.MediaPlayerAttributes.TransferSources] = this.speakerGroups.transferSources(
            this.outputIdOfPlayer(entityId)
          );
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
    // The Roon connection and zone subscription stay active: they keep the zone state and the available outputs
    // current, so a reconnecting Remote gets the current attributes right away. The connection is only closed in
    // standby (#56), see handleEnterStandby.
    this.connectionRequested = false;
    await this.updateDeviceState(true);
  }

  private async handleEnterStandby() {
    log.debug("enter standby");
    this.standby = true;
    this.roonApiStatus?.set_status("Standby", false);
    // #56 force Roon disconnect
    this.connection.stop();
  }

  private async handleExitStandby() {
    log.info("exit standby");
    // #56 force Roon reconnect
    this.connection.start();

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
            this.liveZones.delete(zoneId);
          },
          "Zone removed"
        );
        // the group attributes of an entity depend on all zones
        for (const zone of [...(data.zones_added ?? []), ...(data.zones_changed ?? [])]) {
          if (zone) {
            this.liveZones.set(zone.zone_id, zone);
          }
        }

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
          this.syncDiscoveredOutputs();
        }
        if (data.zones_removed || data.zones_added || data.zones_changed) {
          const zones = [...(data.zones_added ?? []), ...(data.zones_changed ?? [])];
          // wait for the final state of a group change
          this.updateGroupAttributes(zones.some((zone) => zone?.state === "stopped" && !zone.now_playing));
        }
        this.scheduleVolumeControlCheck(data.zones_added, true);
        this.scheduleVolumeControlCheck(data.zones_changed, false);
        break;
      }
      case "Subscribed": {
        const data = msg as SubscribeZoneSubscribed;
        this.liveZones.clear();
        for (const zone of data.zones ?? []) {
          if (zone) {
            this.liveZones.set(zone.zone_id, zone);
          }
        }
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
        this.syncDiscoveredOutputs();
        this.updateGroupAttributes();
        this.updateTransferSources();
        this.scheduleVolumeControlCheck(data.zones, false);
        break;
      }
      case "Unsubscribed": {
        log.debug("Zone unsubscribe %s", JSON.stringify(msg));
        break;
      }
    }
  }

  /**
   * Offer the Roon outputs without a configured entity to the Remote as available entities, and withdraw the offer
   * for outputs which are gone. The Remote is notified, so new zones show up without running the setup again.
   *
   * The entity ID of a new output is its output ID. Outputs the user deselected in the setup are not offered.
   */
  private syncDiscoveredOutputs() {
    try {
      const unbound = unboundOutputs(this.configuredZones(), this.liveZones.values(), this.settings.ignoredOutputs);
      for (const [outputId, { output, zone }] of unbound) {
        if (this.discoveredOutputs.has(outputId)) {
          continue;
        }
        const record = outputRecord(outputId, output);
        if (this.driver.addAvailableEntity(newEntityFromZone(record, this, zone), { notify: true })) {
          log.info(`New Roon output offered as available entity: ${output.display_name} (${outputId})`);
          this.discoveredOutputs.set(outputId, record);
        }
      }
      for (const [entityId, record] of this.discoveredOutputs) {
        if (!unbound.has(entityId)) {
          log.info(`Roon output is gone, available entity removed: ${record.display_name} (${entityId})`);
          this.discoveredOutputs.delete(entityId);
          this.driver.removeAvailableEntity(entityId, { notify: true });
        }
      }
    } catch (e) {
      log.error("Failed to update the available entities of new Roon outputs: %o", e);
    }
  }

  /**
   * Check the volume controls later, if an output has another volume control than its entity.
   *
   * The volume control can change at any time in the audio settings of Roon. Roon then removes the zone and adds it
   * again. The added zone might not have the volume control yet, and Roon doesn't report it afterwards: it is only
   * known by requesting the zones again.
   *
   * @param zones The zones reported by Roon.
   * @param added True for added zones: a missing volume control is also checked if the entity doesn't have one.
   */
  private scheduleVolumeControlCheck(zones: Zone[] | undefined, added: boolean) {
    const changed = this.entityRecords().some((record) => {
      const outputId = entityOutputId(record);
      const output = outputId && zones?.map((zone) => findZoneOutput(zone, outputId)).find((o) => o !== undefined);
      return output && ((added && !output.volume) || !sameVolumeFeatures(output.volume, record.outputs[0]?.volume));
    });
    // an added zone restarts the time, other changes don't: they can happen all the time during playback
    if (!changed || (this.volumeControlTimer && !added)) {
      return;
    }
    this.cancelVolumeControlCheck();
    this.volumeControlTimer = setTimeout(() => {
      this.volumeControlTimer = undefined;
      this.checkVolumeControls();
    }, this.volumeControlCheckDelayMs);
  }

  private cancelVolumeControlCheck() {
    clearTimeout(this.volumeControlTimer);
    this.volumeControlTimer = undefined;
  }

  /** Take over volume controls of Roon outputs which appeared, disappeared or changed their type. Never rejects. */
  private async checkVolumeControls() {
    const transport = this.roonTransport;
    try {
      const zones = await this.getRoonZones();
      if (transport !== this.roonTransport) {
        return;
      }
      for (const record of this.entityRecords()) {
        const outputId = entityOutputId(record);
        const zone = outputId ? zones.find((z) => findZoneOutput(z, outputId)) : undefined;
        if (!zone) {
          // offline: keep the last known volume control
          continue;
        }
        const volume = findZoneOutput(zone, outputId)?.volume;
        const entityId = record.zone_id;

        if (!sameVolumeFeatures(volume, record.outputs[0]?.volume)) {
          log.info(`Volume control of ${record.display_name} (${entityId}) changed: ${volume?.type ?? "none"}`);
          const updated = recordWithVolume(record, volume);
          if (this.discoveredOutputs.has(entityId)) {
            this.discoveredOutputs.set(entityId, updated);
          } else if (!this.config.updateZone(updated)) {
            log.warn("Zone configuration could not be saved, it is only valid until the next restart");
          }
          this.updateVolumeFeatures(updated);
        }

        // the zones of the subscription are used for attributes and commands
        const liveZone = this.currentZone(entityId);
        const liveOutput = findZoneOutput(liveZone, outputId);
        if (liveZone && liveOutput && !sameVolumeFeatures(volume, liveOutput.volume)) {
          liveOutput.volume = volume;
          this.updateMediaPlayerFromZone(liveZone);
        }
      }
    } catch (e) {
      log.error("Failed to check the volume controls: %s", e);
    }
  }

  /**
   * Update the volume features of an existing entity, and notify the Remote if they changed.
   *
   * The entity object is kept: it has the state of the running playback and of the media browser.
   */
  private updateVolumeFeatures(record: Zone) {
    const entity = this.driver.getAvailableEntities().getEntity(record.zone_id);
    if (!entity) {
      return;
    }
    const all: string[] = [uc.MediaPlayerFeatures.Volume, uc.MediaPlayerFeatures.VolumeUpDown];
    const current = entity.features ?? [];
    const features = volumeFeatures(record.outputs?.[0]?.volume);
    if (all.every((feature) => current.includes(feature) === (features as string[]).includes(feature))) {
      return;
    }
    entity.features = [...current.filter((feature) => !all.includes(feature)), ...features];
    this.driver.updateAvailableEntity(entity, { notify: true });
  }

  /** The records of all entities: the configured ones, and the new outputs offered to the Remote. */
  private entityRecords(): Zone[] {
    return [...this.configuredZones(), ...this.discoveredOutputs.values()];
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
      // logged on every change of a zone which isn't added on the Remote
      log.debug(`Configured entity not found, not updating: ${zone.display_name}`);
      return false;
    }
    const entity = this.driver.getConfiguredEntities().getEntity(entityId) as RoonMediaPlayer;
    if (!entity) {
      return false;
    }
    entity.updateStandbySupport(getStandbySupport(zone, entityOutputId(this.config.getZone(entityId))));

    // only send attributes that changed: one event per zone change, none if nothing changed
    const zoneAttr = this.zoneAttributes(zone, entityId);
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
    const outputId = entityOutputId(this.config.getZone(entityId));
    const attributes = mediaPlayerAttributesFromZone(
      zone,
      (imageKey) => this.browseService?.buildImageUrl(imageKey),
      outputId
    );
    // Roon reports the volume applied so far: keep the expected volume until all volume changes are sent
    const output = findZoneOutput(zone, outputId);
    const volume = output && this.outputVolumes.percentage(output);
    if (volume !== undefined) {
      attributes[uc.MediaPlayerAttributes.Volume] = volume;
    }
    return { ...attributes, ...this.speakerGroups.attributes(outputId) };
  }

  /**
   * Show the volume of an output on its entity and in the group volume, see {@link OutputVolumes}.
   *
   * After a command it is always sent: the Remote might show another value, e.g. a slider position between two steps.
   */
  public outputVolumeChanged(outputId: string, settled: boolean) {
    for (const { zone_id: entityId } of this.configuredZones()) {
      const output = this.getDefaultZoneOutput(entityId);
      if (output?.output_id !== outputId) {
        continue;
      }
      const volume = this.outputVolumes.percentage(output);
      const entity = this.driver.getConfiguredEntities().getEntity(entityId);
      if (!entity || volume === undefined) {
        continue;
      }
      if (!settled || entity.attributes?.[uc.MediaPlayerAttributes.Volume] !== volume) {
        this.updateEntityAttributes(entityId, { [uc.MediaPlayerAttributes.Volume]: volume });
      }
    }
    // the volume of a player is part of the group volume
    this.updateConfiguredEntities((id) => this.speakerGroups.attributes(id));
  }

  /**
   * Update the group attributes of all entities: they also depend on the other zones, e.g. if a player which can be
   * added to a group appears, or if a player starts to play. Only sends attributes that changed.
   *
   * @param interrupted The playback of a zone is interrupted, maybe only for a moment by a group change.
   */
  private updateGroupAttributes(interrupted = false) {
    this.updateConfiguredEntities((outputId) => this.speakerGroups.attributes(outputId));
    if (interrupted) {
      clearTimeout(this.transferSourcesTimer);
      this.transferSourcesTimer = undefined;
    }
    this.transferSourcesTimer ??= setTimeout(() => this.updateTransferSources(), this.transferSourcesDelayMs);
  }

  private updateTransferSources() {
    clearTimeout(this.transferSourcesTimer);
    this.transferSourcesTimer = undefined;
    this.updateConfiguredEntities((outputId) => ({
      [uc.MediaPlayerAttributes.TransferSources]: this.speakerGroups.transferSources(outputId)
    }));
  }

  /** Send the changed attributes of all configured entities whose output is part of a current zone. */
  private updateConfiguredEntities(attributes: (outputId: string) => uc.EntityAttributes) {
    const entities = this.driver.getConfiguredEntities();
    for (const { entity_id: entityId } of entities.getEntities()) {
      const outputId = this.outputIdOfPlayer(entityId as string);
      if (!outputId || !this.currentZone(entityId as string)) {
        continue;
      }
      const attr = changedAttributes(entities.getEntity(entityId as string)?.attributes, attributes(outputId));
      if (Object.keys(attr).length > 0) {
        entities.updateEntityAttributes(entityId as string, attr);
      }
    }
  }

  // --- SpeakerGroupsDriver ---

  public getLiveZones(): Iterable<Zone> {
    return this.liveZones.values();
  }

  public playerOfOutput(output: Output): Player {
    const outputId = output.output_id;
    const configured = this.configuredZones().find((zone) => entityOutputId(zone) === outputId);
    if (configured) {
      return {
        entityId: configured.zone_id,
        name: configured.display_name || output.display_name,
        offered: true
      };
    }
    // An output the user deselected in the setup can still be a member of a group
    const ignoredId = this.settings.ignoredOutputs.get(outputId);
    return { entityId: ignoredId ?? outputId, name: output.display_name, offered: ignoredId === undefined };
  }

  public outputIdOfPlayer(entityId: string): string | undefined {
    const configured = this.config.getZone(entityId);
    if (configured) {
      return entityOutputId(configured);
    }
    if (this.discoveredOutputs.has(entityId)) {
      return entityId;
    }
    for (const [outputId, ignoredId] of this.settings.ignoredOutputs) {
      if (ignoredId === entityId) {
        return outputId;
      }
    }
    return undefined;
  }

  public groupAttributesChanged() {
    this.updateGroupAttributes();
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

    if (this.browseState?.coreId !== core.core_id) {
      this.browseState = { coreId: core.core_id, state: new BrowseState() };
    }
    this.browseService = new BrowseService(
      browseApi,
      RoonDriver.imageConfig,
      this.roonCore.moo.transport.host,
      +this.roonCore.moo.transport.port,
      undefined,
      this.browseState.state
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
    this.cancelVolumeControlCheck();
    this.outputVolumes.clear();
    // the outputs offered as new entities stay until the zones are known again
    this.liveZones.clear();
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
   * Retrieve all current Roon zones.
   *
   * @throws Error if the Roon Core is not available or the zones cannot be retrieved.
   */
  private async getRoonZones(): Promise<Zone[]> {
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

    return zones;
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

  public getZoneOrOutputId(entityId: string): string {
    return entityOutputId(this.config.getZone(entityId)) ?? entityId;
  }

  public getQueueLength(entityId: string): number | undefined {
    return this.currentZone(entityId)?.queue_items_remaining;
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

  private updateEntityAttributes(entityId: string, attributes: uc.EntityAttributes) {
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
    this.connection.start();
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
