/**
 * Minimal Remote Two/3 client for integration tests: talks the Integration API over WebSocket to the driver.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import WebSocket from "ws";

export interface RemoteResponse {
  code: number;
  msg: string;
  msg_data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface RemoteEvent {
  msg: string;
  msg_data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Reception time in ms since the epoch. */
  time: number;
}

export type Attributes = Record<string, unknown>;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class RemoteClient {
  /** All events received from the driver, in order of arrival. */
  readonly events: RemoteEvent[] = [];
  private id = 100;
  private readonly pending = new Map<number, (response: RemoteResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const json = JSON.parse(data.toString());
      if (json.kind === "resp") {
        this.pending.get(json.req_id)?.({ code: json.code, msg: json.msg, msg_data: json.msg_data });
        this.pending.delete(json.req_id);
      } else if (json.kind === "req") {
        if (json.msg === "get_supported_entity_types") {
          // `webview` tells the driver that entity lifecycle events are supported (Integration API >= 0.18)
          this.send({
            kind: "resp",
            req_id: json.id,
            code: 200,
            msg: "supported_entity_types",
            msg_data: ["media_player", "webview"]
          });
        }
      } else if (json.kind === "event") {
        this.events.push({ msg: json.msg, msg_data: json.msg_data, time: Date.now() });
      }
    });
  }

  /** Open a connection to the driver. Does not send the `connect` event, see {@link connectAndSubscribe}. */
  static async open(port: number): Promise<RemoteClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    // the driver sends its first request right after accepting the connection: listen before the connection is open
    const remote = new RemoteClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return remote;
  }

  /**
   * Do what the Remote does after connecting: send the `connect` event and subscribe to the given entities.
   *
   * @param port The driver port.
   * @param entityIds The entities configured on the Remote. Default: all available entities.
   */
  static async connectAndSubscribe(port: number, entityIds?: string[]): Promise<RemoteClient> {
    const remote = await RemoteClient.open(port);
    remote.sendEvent("connect");
    const ids = entityIds ?? (await remote.availableEntities()).map((e) => e.entity_id as string);
    await remote.request("subscribe_events", { entity_ids: ids });
    return remote;
  }

  close() {
    this.ws.close();
  }

  private send(json: unknown) {
    this.ws.send(JSON.stringify(json));
  }

  sendEvent(msg: string, msgData?: unknown) {
    this.send({ kind: "event", msg, msg_data: msgData });
  }

  /**
   * Send a request and wait for the response.
   *
   * @param timeoutMs Rejects if the driver doesn't answer in time.
   */
  request(msg: string, msgData?: unknown, timeoutMs = 5000): Promise<RemoteResponse> {
    return new Promise((resolve, reject) => {
      const id = this.id++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`No response to ${msg} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      this.send({ kind: "req", id, msg, msg_data: msgData });
    });
  }

  /** Send an entity command. Returns the status code of the response. */
  async command(
    entityId: string,
    cmdId: string,
    params?: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<number> {
    const response = await this.request("entity_command", { entity_id: entityId, cmd_id: cmdId, params }, timeoutMs);
    return response.code;
  }

  async availableEntities(): Promise<Record<string, unknown>[]> {
    const response = await this.request("get_available_entities");
    return response.msg_data.available_entities;
  }

  /** The current attributes of all configured entities, by entity ID. */
  async entityStates(): Promise<Record<string, Attributes>> {
    const response = await this.request("get_entity_states");
    const states: Record<string, Attributes> = {};
    for (const entity of response.msg_data) {
      states[entity.entity_id] = entity.attributes;
    }
    return states;
  }

  /** All `entity_change` events of an entity received since the given event index. */
  entityChanges(entityId: string, since = 0): Attributes[] {
    return this.events
      .slice(since)
      .filter((e) => e.msg === "entity_change" && e.msg_data.entity_id === entityId)
      .map((e) => e.msg_data.attributes);
  }

  /**
   * Wait for an event.
   *
   * @param predicate Returns true for the expected event. Events already received are checked too, from `since`.
   * @param options `since`: index of the first event to check, `timeoutMs`: rejects if no event matches in time.
   */
  async waitForEvent(
    predicate: (event: RemoteEvent) => boolean,
    options: { since?: number; timeoutMs?: number; description?: string } = {}
  ): Promise<RemoteEvent> {
    const end = Date.now() + (options.timeoutMs ?? 3000);
    let index = options.since ?? 0;
    for (;;) {
      for (; index < this.events.length; index++) {
        const event = this.events[index]!;
        if (predicate(event)) {
          return event;
        }
      }
      if (Date.now() >= end) {
        throw new Error(`Timeout waiting for event: ${options.description ?? predicate.toString()}`);
      }
      await delay(5);
    }
  }

  /** Wait for an `entity_change` event of an entity with matching attributes. */
  async waitForAttributes(
    entityId: string,
    predicate: (attributes: Attributes) => boolean,
    options: { since?: number; timeoutMs?: number } = {}
  ): Promise<Attributes> {
    const event = await this.waitForEvent(
      (e) => e.msg === "entity_change" && e.msg_data.entity_id === entityId && predicate(e.msg_data.attributes),
      { ...options, description: `entity_change of ${entityId}: ${predicate.toString()}` }
    );
    return event.msg_data.attributes;
  }

  /** Wait for an entity state, e.g. `PLAYING`. */
  waitForState(entityId: string, state: string, options: { since?: number; timeoutMs?: number } = {}) {
    return this.waitForAttributes(entityId, (a) => a.state === state, options);
  }
}
