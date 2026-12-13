/**
 * Runs the Roon driver in-process against a {@link FakeRoonCore} for integration tests.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import type { Zone } from "node-roon-api";
import RoonDriver, { type RoonDriverOptions } from "../../src/roon-integration.js";
import type { FakeRoonCore } from "./fake-roon-core.js";

/** Delay between attempts to connect to the fake Core. Roon discovery repeats its query every 10 s. */
const RECONNECT_DELAY_MS = 20;

export interface DriverHandle {
  driver: RoonDriver;
  /** Port of the Integration API WebSocket server. */
  port: number;
  /** Directory with the driver configuration files. */
  configDir: string;
  /** Read the stored zone configuration (`roon_config.json`). */
  readConfig(): Record<string, Zone>;
  /** The content of the settings file `roon_settings.json`, undefined if it doesn't exist. */
  readSettings(): Record<string, unknown> | undefined;
  /** The state the Roon API stores in `config.json`: the paired Core and the authorization tokens. */
  readRoonState(): { paired_core_id?: string; tokens?: Record<string, string> } | undefined;
  /** Stop the driver and remove the configuration directory. */
  stop(): Promise<void>;
}

/** The parts of the Roon API the harness replaces. */
interface DiscoveryApi {
  _sood_conns: Record<string, { transport: { close(): void } }>;
  ws_connect(options: { host: string; port: number; onclose: () => void }): { transport: { close(): void } };
  start_discovery(): void;
  stop_discovery(): void;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Start the driver.
 *
 * Roon discovery uses UDP multicast, which isn't available in every test environment and would find a real Roon Core
 * on the developer's network. It is replaced with a direct connection to the fake Core: `start_discovery` connects and
 * reconnects after a connection loss, `stop_discovery` stops reconnecting. Everything else is the unmodified driver.
 *
 * Note: the driver reads its configuration from environment variables, so drivers must be started one after the other.
 *
 * @param core The fake Core. Must be started.
 * @param options `zones`: the zones stored in the driver configuration, as a previous setup would have stored them.
 *                `settings`: the content of the settings file `roon_settings.json`, as a previous setup would have
 *                stored it.
 *                `discoverable`: false if the discovery doesn't find the Core (default: true).
 *                `driver`: driver options.
 */
export async function startDriver(
  core: FakeRoonCore,
  options: {
    zones?: Zone[];
    settings?: Record<string, unknown>;
    discoverable?: boolean;
    driver?: RoonDriverOptions;
  } = {}
): Promise<DriverHandle> {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "roon-intg-test-"));
  const configFile = path.join(configDir, "roon_config.json");
  if (options.zones) {
    const zones: Record<string, Zone> = {};
    for (const zone of options.zones) {
      zones[zone.zone_id] = structuredClone(zone);
    }
    fs.writeFileSync(configFile, JSON.stringify(zones));
  }
  if (options.settings) {
    fs.writeFileSync(path.join(configDir, "roon_settings.json"), JSON.stringify(options.settings));
  }

  const port = await freePort();
  process.env.UC_CONFIG_HOME = configDir;
  process.env.UC_INTEGRATION_HTTP_PORT = String(port);
  process.env.UC_INTEGRATION_INTERFACE = "127.0.0.1";
  process.env.UC_DISABLE_MDNS_PUBLISH = "true";

  const driver = new RoonDriver(options.driver);

  const roon = driver["roon"] as unknown as DiscoveryApi;
  let discovering = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    timer = undefined;
    if (!discovering || stopped || roon._sood_conns.fake || options.discoverable === false) {
      return;
    }
    roon._sood_conns.fake = roon.ws_connect({
      host: "127.0.0.1",
      port: core.port,
      onclose: () => {
        delete roon._sood_conns.fake;
        if (discovering && !stopped && !timer) {
          timer = setTimeout(connect, RECONNECT_DELAY_MS);
        }
      }
    });
  };
  roon._sood_conns = {};
  roon.start_discovery = () => {
    discovering = true;
    if (!timer) {
      connect();
    }
  };
  roon.stop_discovery = () => {
    discovering = false;
    clearTimeout(timer);
    timer = undefined;
  };

  await driver.init();

  return {
    driver,
    port,
    configDir,
    readConfig: () => JSON.parse(fs.readFileSync(configFile, "utf-8")),
    readSettings: () => readJson(path.join(configDir, "roon_settings.json")),
    readRoonState: () => readJson(path.join(configDir, "config.json"))?.roonstate,
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      roon._sood_conns.fake?.transport.close();
      // a connection to a manually entered Core address
      driver["connection"].stop();
      await driver["driver"].close();
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  };
}

function readJson(file: string) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf-8")) : undefined;
}
