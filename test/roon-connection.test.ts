/**
 * Tests for the Roon Core connection: address parsing, manual connection and forgetting the pairing.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test, { type ExecutionContext } from "ava";
import { mock } from "node:test";
import {
  DEFAULT_ROON_PORT,
  formatCoreAddress,
  parseCoreAddress,
  RoonConnection,
  type RoonApiConnector
} from "../src/roon-connection.js";

test("parseCoreAddress: host names, IPv4 and IPv6 addresses with optional port", (t) => {
  t.deepEqual(parseCoreAddress("192.168.1.20"), { host: "192.168.1.20", port: DEFAULT_ROON_PORT });
  t.deepEqual(parseCoreAddress(" 192.168.1.20:9100 "), { host: "192.168.1.20", port: 9100 });
  t.deepEqual(parseCoreAddress("roon-server.local"), { host: "roon-server.local", port: DEFAULT_ROON_PORT });
  t.deepEqual(parseCoreAddress("nucleus:9330"), { host: "nucleus", port: 9330 });
  t.deepEqual(parseCoreAddress("fd00::20"), { host: "fd00::20", port: DEFAULT_ROON_PORT });
  t.deepEqual(parseCoreAddress("[fd00::20]:9331"), { host: "fd00::20", port: 9331 });
  t.deepEqual(parseCoreAddress("ws://192.168.1.20:9330/api"), { host: "192.168.1.20", port: 9330 });
});

test("parseCoreAddress: empty means automatic discovery, invalid values are rejected", (t) => {
  for (const empty of [undefined, null, "", "  "]) {
    t.is(parseCoreAddress(empty), null, String(empty));
  }
  for (const invalid of [
    "not a host",
    "host!",
    "192.168.1.20:",
    "192.168.1.20:0",
    "192.168.1.20:65536",
    "192.168.1.20:abc",
    "-host",
    "[fd00::20",
    "fd00::zz",
    42,
    {}
  ]) {
    t.is(parseCoreAddress(invalid), undefined, String(invalid));
  }
});

test("formatCoreAddress: round trip, IPv6 in brackets", (t) => {
  for (const text of ["192.168.1.20:9330", "nucleus:9100", "[fd00::20]:9330"]) {
    t.is(formatCoreAddress(parseCoreAddress(text)!), text);
  }
});

/** A fake Roon API recording the calls. `ws_connect` returns a connection which can be opened and closed. */
function fakeRoon(state: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const connections: { host: string; port: number; close: () => void; open: () => void; fail: () => void }[] = [];
  let persisted: Record<string, unknown> = structuredClone(state);
  const roon: RoonApiConnector = {
    start_discovery: () => calls.push("start_discovery"),
    stop_discovery: () => calls.push("stop_discovery"),
    disconnect_all: () => calls.push("disconnect_all"),
    ws_connect: ({ host, port, onclose }) => {
      calls.push(`ws_connect ${host}:${port}`);
      const ws: { readyState: number } = { readyState: 0 };
      let closed = false;
      const close = () => {
        ws.readyState = 3;
        if (!closed) {
          closed = true;
          onclose?.();
        }
      };
      const transport: {
        close: () => void;
        ws: { readyState: number };
        onopen?: () => void;
        onerror?: (error: unknown) => void;
      } = { close, ws, onopen: () => calls.push("library onopen"), onerror: () => calls.push("library onerror") };
      connections.push({
        host,
        port,
        close,
        open: () => {
          ws.readyState = 1;
          transport.onopen?.();
        },
        fail: () => {
          transport.onerror?.({ message: "connect ECONNREFUSED" });
          close();
        }
      });
      return { transport };
    },
    get_persisted_state: () => persisted,
    set_persisted_state: (s) => {
      persisted = structuredClone(s);
    },
    _sood_conns: {}
  };
  return { roon, calls, connections, persisted: () => persisted };
}

/**
 * Use a simulated time: the result doesn't depend on the load of the machine. Only for serial tests.
 *
 * @return Function to let the given time pass.
 */
function simulateTime(t: ExecutionContext): (ms: number) => void {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.teardown(() => mock.timers.reset());
  return (ms) => {
    // one by one: a timer can start another one
    for (let i = 0; i < ms; i++) {
      mock.timers.tick(1);
    }
  };
}

test("RoonConnection: automatic discovery", (t) => {
  const { roon, calls } = fakeRoon();
  const connection = new RoonConnection(roon, null);
  connection.start();
  t.deepEqual(calls, ["start_discovery"]);
  t.false(connection.coreReachable);
  roon._sood_conns!.core = {};
  t.true(connection.coreReachable);
  connection.stop();
  t.deepEqual(calls.slice(1), ["stop_discovery", "disconnect_all"]);
});

test.serial("RoonConnection: manual address connects directly and reconnects after a connection loss", (t) => {
  const wait = simulateTime(t);
  const { roon, calls, connections } = fakeRoon();
  const connection = new RoonConnection(roon, { host: "10.0.0.5", port: 9330 }, 20);
  connection.start();
  t.deepEqual(calls, ["ws_connect 10.0.0.5:9330"]);
  // calling start again, e.g. on every connect of the Remote, doesn't open a second connection
  connection.start();
  t.is(connections.length, 1);
  t.false(connection.coreReachable);
  connections[0]!.open();
  t.true(connection.coreReachable);

  connections[0]!.close();
  t.false(connection.coreReachable);
  wait(50);
  t.is(connections.length, 2);

  // stopped: no reconnect
  connection.stop();
  wait(50);
  t.is(connections.length, 2);
  t.false(calls.includes("start_discovery"));
});

test.serial("RoonConnection: an unreachable Core is retried less often, without the library's error log", (t) => {
  const wait = simulateTime(t);
  const { roon, calls, connections } = fakeRoon();
  const connection = new RoonConnection(roon, { host: "10.0.0.5", port: 9330 }, 10);
  connection.start();
  const failNext = (expected: number, waitMs: number) => {
    connections.at(-1)!.fail();
    wait(waitMs);
    t.is(connections.length, expected);
  };
  // the first six failed attempts are retried with the short delay
  for (let attempt = 1; attempt <= 6; attempt++) {
    failNext(attempt + 1, 30);
  }
  // then with the long delay: not yet after the short one
  connections.at(-1)!.fail();
  wait(30);
  t.is(connections.length, 7);
  wait(60);
  t.is(connections.length, 8);
  // the library's error handler, which logs the complete error object, is replaced
  t.false(calls.includes("library onerror"));

  // connected: the library's handler runs, and the next connection loss is retried with the short delay again
  connections.at(-1)!.open();
  t.true(calls.includes("library onopen"));
  connections.at(-1)!.close();
  wait(30);
  t.is(connections.length, 9);
  connection.stop();
});

test.serial("RoonConnection: a connection which isn't established in time is closed and retried", (t) => {
  const wait = simulateTime(t);
  const { roon, connections } = fakeRoon();
  const connection = new RoonConnection(roon, { host: "10.0.0.5", port: 9331 }, 10, 30);
  connection.start();
  wait(20);
  t.is(connections.length, 1);
  // closed after the connect timeout, retried after the reconnect delay
  wait(40);
  t.is(connections.length, 2);
  // an established connection is not closed
  connections.at(-1)!.open();
  wait(60);
  t.is(connections.length, 2);
  t.true(connection.coreReachable);
  connection.stop();
});

test("RoonConnection: changing the address re-establishes a running connection", (t) => {
  const { roon, calls, connections } = fakeRoon();
  const connection = new RoonConnection(roon, null);
  connection.setAddress({ host: "10.0.0.5", port: 9330 });
  t.deepEqual(calls, ["stop_discovery", "disconnect_all"]);
  t.is(connections.length, 0);

  connection.start();
  connection.setAddress({ host: "10.0.0.6", port: 9330 });
  t.deepEqual(
    connections.map((c) => c.host),
    ["10.0.0.5", "10.0.0.6"]
  );
  // the same address again: no reconnect
  connection.setAddress({ host: "10.0.0.6", port: 9330 });
  t.is(connections.length, 2);

  connection.setAddress(null);
  t.is(calls.at(-1), "start_discovery");
});

test("RoonConnection: forgetPairing removes the paired Core and its token, or all tokens", (t) => {
  const state = { paired_core_id: "core-a", tokens: { "core-a": "token-a", "core-b": "token-b" }, other: 1 };
  const { roon, persisted } = fakeRoon(state);
  roon.paired_core_id = "core-a";
  roon.paired_core = {};
  roon.is_paired = true;
  roon.extension_reginfo = { token: "token-a" };
  const connection = new RoonConnection(roon, null);
  t.is(connection.pairedCoreId, "core-a");

  connection.forgetPairing();
  t.deepEqual(persisted(), { tokens: { "core-b": "token-b" }, other: 1 });
  t.false("paired_core_id" in roon);
  t.is(roon.paired_core, undefined);
  t.false(roon.is_paired);
  t.is(roon.extension_reginfo.token, undefined);
  t.is(connection.pairedCoreId, undefined);

  connection.forgetPairing(true);
  t.deepEqual(persisted(), { other: 1 });
});

test("RoonConnection: the paired Core of the persisted state is known before it connects", (t) => {
  const { roon } = fakeRoon({ paired_core_id: "core-a" });
  t.is(new RoonConnection(roon, null).pairedCoreId, "core-a");
  t.is(new RoonConnection(fakeRoon().roon, null).pairedCoreId, undefined);
});
