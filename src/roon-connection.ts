/**
 * Connection to the Roon Core: automatic discovery, or a manually entered Core address for networks where the
 * discovery doesn't work, e.g. if the Roon Core is in another subnet or VLAN.
 *
 * Also forgets the pairing with a Roon Core, which the Roon API doesn't offer itself.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import log from "./loggers.js";

/** Default port of the Roon extension API. */
export const DEFAULT_ROON_PORT = 9330;
/** Delay before connecting again to a manually entered Core address after the connection was lost or failed. */
export const MANUAL_RECONNECT_DELAY_MS = 5_000;

/** A manually entered Roon Core address. */
export interface CoreAddress {
  host: string;
  port: number;
}

/**
 * Parse a Roon Core address entered by the user: an IP address or host name, optionally followed by `:port`.
 * An IPv6 address with a port must be enclosed in brackets, e.g. `[fd00::20]:9330`.
 *
 * @param value The entered value.
 * @return The address, `null` if the value is empty (automatic discovery), or `undefined` if it is not valid.
 */
export function parseCoreAddress(value: unknown): CoreAddress | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  let text = value.trim();
  if (text.length === 0) {
    return null;
  }
  // tolerate a pasted URL
  text = text.replace(/^(wss?|https?):\/\//i, "").replace(/\/.*$/, "");

  let host: string;
  let portText: string | undefined;
  const bracketed = /^\[([0-9a-fA-F:.]+)](?::(\d+))?$/.exec(text);
  if (bracketed) {
    host = bracketed[1]!;
    portText = bracketed[2];
  } else if ((text.match(/:/g) ?? []).length > 1) {
    // IPv6 address without port
    if (!/^[0-9a-fA-F:.]+$/.test(text)) {
      return undefined;
    }
    host = text;
  } else {
    const [h, p] = text.split(":");
    host = h ?? "";
    portText = p;
    if (text.endsWith(":")) {
      return undefined;
    }
    // IPv4 address or host name
    if (!/^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)) {
      return undefined;
    }
  }
  if (host.length === 0) {
    return undefined;
  }

  let port = DEFAULT_ROON_PORT;
  if (portText !== undefined) {
    if (!/^\d{1,5}$/.test(portText)) {
      return undefined;
    }
    port = Number(portText);
    if (port < 1 || port > 65535) {
      return undefined;
    }
  }
  return { host, port };
}

/** Format a Core address as entered by the user, e.g. `192.168.1.20:9330` or `[fd00::20]:9330`. */
export function formatCoreAddress(address: CoreAddress): string {
  const host = address.host.includes(":") ? `[${address.host}]` : address.host;
  return `${host}:${address.port}`;
}

export function sameCoreAddress(a: CoreAddress | null | undefined, b: CoreAddress | null | undefined): boolean {
  return (a?.host ?? null) === (b?.host ?? null) && (a?.port ?? null) === (b?.port ?? null);
}

/** A connection of the Roon API to a Core. */
interface MooConnection {
  transport: { close(): void; ws?: { readyState?: number } };
}

/** The parts of the Roon API used here, including internals for the discovery connections and the pairing. */
export interface RoonApiConnector {
  start_discovery(): void;
  stop_discovery(): void;
  disconnect_all(): void;
  ws_connect(options: { host: string; port: number; onclose?: () => void }): MooConnection;
  get_persisted_state(): Record<string, unknown> | undefined;
  set_persisted_state(state: Record<string, unknown>): void;
  _sood_conns?: Record<string, unknown>;
  paired_core_id?: string;
  paired_core?: unknown;
  is_paired?: boolean;
  extension_reginfo?: { token?: string };
}

/** WebSocket readyState OPEN. */
const WS_OPEN = 1;

export class RoonConnection {
  private _address: CoreAddress | null;
  private running = false;
  private manualConnection: MooConnection | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * @param roon The Roon API.
   * @param address The manually entered Core address, `null` for automatic discovery.
   * @param reconnectDelayMs Delay before connecting again to a manual address.
   */
  constructor(
    private readonly roon: RoonApiConnector,
    address: CoreAddress | null,
    private readonly reconnectDelayMs = MANUAL_RECONNECT_DELAY_MS
  ) {
    this._address = address;
  }

  /** The manually entered Core address, `null` for automatic discovery. */
  get address(): CoreAddress | null {
    return this._address;
  }

  /**
   * Use another Core address, or the automatic discovery with `null`. A running connection is re-established.
   */
  setAddress(address: CoreAddress | null) {
    if (sameCoreAddress(address, this._address)) {
      return;
    }
    log.info("Roon Core connection: %s", address ? `address ${formatCoreAddress(address)}` : "automatic discovery");
    const wasRunning = this.running;
    this.stop();
    this._address = address;
    if (wasRunning) {
      this.start();
    }
  }

  /** Connect to the Roon Core: start the discovery, or connect to the manual address. */
  start() {
    this.running = true;
    if (this._address) {
      this.connectManual();
    } else {
      this.roon.start_discovery();
    }
  }

  /** Close all connections to Roon Cores and don't reconnect until {@link start} is called. */
  stop() {
    this.running = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.roon.stop_discovery();
    this.roon.disconnect_all();
    const manual = this.manualConnection;
    this.manualConnection = undefined;
    manual?.transport.close();
  }

  /** Close and re-establish the connections, e.g. to register again after the pairing has been forgotten. */
  restart() {
    this.stop();
    this.start();
  }

  /**
   * True if there is a connection to a Roon Core, paired or not: the Core is reachable, but the extension might not
   * be enabled in Roon.
   */
  get coreReachable(): boolean {
    if (this._address) {
      return this.manualConnection?.transport.ws?.readyState === WS_OPEN;
    }
    const connections = this.roon._sood_conns;
    return !!connections && Object.keys(connections).length > 0;
  }

  /** The ID of the Roon Core the extension was paired with, also if it isn't connected now. */
  get pairedCoreId(): string | undefined {
    const id = this.roon.paired_core_id ?? this.roon.get_persisted_state()?.paired_core_id;
    return typeof id === "string" && id.length > 0 ? id : undefined;
  }

  /**
   * Forget the pairing with the Roon Core, so the next Core on which the user enables the extension is paired.
   *
   * The authorization token of the paired Core is removed as well: otherwise the Core is paired again right away when
   * it reconnects. The connections must be re-established afterwards with {@link restart}.
   *
   * @param allTokens Remove the authorization tokens of all Roon Cores, not only the one of the paired Core.
   */
  forgetPairing(allTokens = false) {
    const coreId = this.pairedCoreId;
    log.info("Forgetting the Roon Core pairing%s", coreId ? `: ${coreId}` : "");
    const state = { ...(this.roon.get_persisted_state() ?? {}) };
    delete state.paired_core_id;
    if (allTokens) {
      delete state.tokens;
    } else if (coreId && state.tokens && typeof state.tokens === "object") {
      const tokens = { ...(state.tokens as Record<string, unknown>) };
      delete tokens[coreId];
      state.tokens = tokens;
    }
    this.roon.set_persisted_state(state);

    delete this.roon.paired_core_id;
    delete this.roon.paired_core;
    this.roon.is_paired = false;
    // the token of the last registration is kept in memory and sent with the next registration
    if (this.roon.extension_reginfo) {
      delete this.roon.extension_reginfo.token;
    }
  }

  private connectManual() {
    const address = this._address;
    if (!this.running || !address || this.manualConnection) {
      return;
    }
    log.info("Connecting to Roon Core at %s", formatCoreAddress(address));
    const connection = this.roon.ws_connect({
      host: address.host,
      port: address.port,
      onclose: () => {
        if (this.manualConnection !== connection) {
          return;
        }
        this.manualConnection = undefined;
        if (this.running && !this.reconnectTimer) {
          log.info("Connection to Roon Core at %s closed, reconnecting", formatCoreAddress(address));
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            this.connectManual();
          }, this.reconnectDelayMs);
        }
      }
    });
    this.manualConnection = connection;
  }
}
