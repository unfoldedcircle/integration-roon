/**
 * Fake Roon Core for integration tests.
 *
 * Speaks the Roon extension protocol (MOO over WebSocket) as far as the driver uses it: registration, the transport
 * service (zone subscription, control, volume, settings, standby, grouping) and the browse service with stateful
 * browse sessions. The behavior follows what was observed with a real Roon Core, see the comments on the handlers.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import { WebSocketServer, type WebSocket } from "ws";
import type { Output, Zone } from "node-roon-api";

const TRANSPORT = "com.roonlabs.transport:2";
const BROWSE = "com.roonlabs.browse:1";
const REGISTRY = "com.roonlabs.registry:1";

/** Item of the fake browse tree. */
export interface BrowseNode {
  title: string;
  subtitle?: string;
  hint?: "list" | "action" | "action_list" | "header" | null;
  image_key?: string;
  children?: BrowseNode[];
  /** Media length in seconds if playing this item starts a track. Not set for a live stream. */
  length?: number;
}

/** A request received from the extension. */
export interface CoreRequest {
  /** Request name without the service, e.g. `control`. */
  name: string;
  service: string;
  body: Record<string, unknown>;
}

/** An item of the play queue of a zone. */
export interface FakeQueueItem {
  queue_item_id: number;
  length: number;
  image_key?: string;
  one_line: { line1: string };
  two_line: { line1: string; line2: string };
  three_line: { line1: string; line2: string; line3: string };
}

/** Create a queue item. */
export function queueItem(id: number, title: string, artist: string, album: string, length = 200): FakeQueueItem {
  return {
    queue_item_id: id,
    length,
    image_key: `img-queue-${id}`,
    one_line: { line1: `${title} - ${artist}` },
    two_line: { line1: title, line2: artist },
    three_line: { line1: title, line2: artist, line3: album }
  };
}

/** A play action executed through the browse service. */
export interface PlayedItem {
  zone_or_output_id: string | undefined;
  /** Titles from the root of the browse session to the executed action. */
  path: string[];
}

interface MooRequest {
  service: string;
  name: string;
  requestId: string;
  body: Record<string, unknown>;
}

interface BrowseLevel {
  id: number;
  node: BrowseNode;
}

type Handler = (socket: WebSocket, req: MooRequest) => void;

/** The zones of a group change: they are reported in a single message. */
class ZoneChange {
  readonly removed: string[] = [];
  readonly added: Zone[] = [];
  readonly changed: Zone[] = [];
}

/** Create an output with a `number` volume control 0..100. */
export function createOutput(id: string, name: string, overrides: Partial<Output> = {}): Output {
  return {
    output_id: `1701${id}`,
    zone_id: `1601${id}`,
    can_group_with_output_ids: [],
    display_name: name,
    volume: {
      type: "number",
      min: 0,
      max: 100,
      value: 40,
      step: 1,
      is_muted: false,
      hard_limit_min: 0,
      hard_limit_max: 100,
      soft_limit: 100
    },
    source_controls: [{ control_key: "1", display_name: name, supports_standby: false, status: "indeterminate" }],
    ...overrides
  } as Output;
}

/** Create a stopped zone with a single output. The zone ID is `1601<id>`, the output ID `1701<id>`. */
export function createZone(id: string, name: string, overrides: Partial<Zone> = {}): Zone {
  return {
    zone_id: `1601${id}`,
    display_name: name,
    outputs: [createOutput(id, name)],
    state: "stopped",
    is_next_allowed: false,
    is_previous_allowed: false,
    is_pause_allowed: false,
    is_play_allowed: false,
    is_seek_allowed: false,
    queue_items_remaining: 0,
    queue_time_remaining: 0,
    settings: { loop: "disabled", shuffle: false, auto_radio: true },
    ...overrides
  } as Zone;
}

/** Now-playing data of a track. */
export function nowPlayingTrack(title: string, artist: string, album: string, length: number, position = 0) {
  return {
    seek_position: position,
    length,
    one_line: { line1: `${title} - ${artist}` },
    two_line: { line1: title, line2: artist },
    three_line: { line1: title, line2: artist, line3: album },
    image_key: "img-track"
  };
}

/** Now-playing data of a live radio station: no length, empty lines. */
export function nowPlayingRadio(station: string) {
  return {
    seek_position: null,
    one_line: { line1: station },
    two_line: { line1: station, line2: "" },
    three_line: { line1: station, line2: "", line3: "" },
    image_key: "img-radio"
  };
}

const playActions = (): BrowseNode[] => [
  { title: "Play Now", hint: "action" },
  { title: "Add Next", hint: "action" },
  { title: "Queue", hint: "action" },
  { title: "Start Radio", hint: "action" }
];

/** A tag as returned by a real Core: the play actions have no hint. */
export function tag(title: string, children: BrowseNode[]): BrowseNode {
  const actions: BrowseNode[] = [{ title: "Shuffle" }, { title: "Start Radio" }];
  return {
    title,
    hint: "list",
    children: [{ title: "Play Tag", hint: "action_list", children: actions }, ...children]
  };
}

const track = (title: string, artist: string): BrowseNode => ({
  title,
  subtitle: artist,
  hint: "action_list",
  children: playActions(),
  length: 200
});

const album = (title: string, artist: string, tracks: string[]): BrowseNode => ({
  title,
  subtitle: artist,
  hint: "list",
  image_key: "img-album",
  children: [
    { title: "Play Album", hint: "action_list", children: playActions(), length: 200 },
    ...tracks.map((t) => track(t, artist))
  ]
});

/** The default library of the fake Core. */
export function defaultLibrary(): BrowseNode {
  const albums = [
    album("Harvest", "Neil Young", ["Out on the Weekend", "Harvest", "Heart of Gold"]),
    album("AC/DC Live", "AC/DC", ["Thunderstruck", "Shoot to Thrill"]),
    // Roon returns an empty title for albums without an album tag
    album("", "Unknown Artist", ["Untitled"])
  ];
  return {
    title: "Explore",
    hint: "list",
    children: [
      {
        title: "Library",
        hint: "list",
        children: [
          {
            title: "Artists",
            hint: "list",
            children: [
              { title: "Neil Young", hint: "list", children: [albums[0]!] },
              { title: "AC/DC", hint: "list", children: [albums[1]!] }
            ]
          },
          { title: "Albums", hint: "list", children: albums },
          {
            title: "Tracks",
            hint: "list",
            children: albums.flatMap((a) => a.children!.slice(1))
          },
          { title: "Composers", hint: "list", children: [] }
        ]
      },
      {
        title: "Playlists",
        hint: "list",
        children: [
          {
            title: "Morning",
            subtitle: "2 Tracks",
            hint: "list",
            children: [
              { title: "Play Playlist", hint: "action_list", children: playActions(), length: 200 },
              track("Heart of Gold", "Neil Young"),
              track("Thunderstruck", "AC/DC")
            ]
          }
        ]
      },
      {
        title: "My Live Radio",
        hint: "list",
        children: [
          // a station without a location has an empty subtitle
          { title: "Radio Paradise", subtitle: "", hint: "action", image_key: "img-radio" },
          { title: "BBC Radio 4", subtitle: "London", hint: "action", image_key: "img-radio" }
        ]
      },
      { title: "Genres", hint: "list", children: [] },
      { title: "Settings", hint: "list", children: [] }
    ]
  };
}

export class FakeRoonCore {
  readonly coreId: string;
  readonly displayName: string;
  readonly displayVersion = "2.75 (build 1727) production";

  /** The current zones. Use the methods to change them, so subscribers are notified. */
  zones: Zone[];
  library: BrowseNode;
  /** All requests received from the extension, in order of arrival. */
  readonly requests: CoreRequest[] = [];
  /** All play actions executed through the browse service. */
  readonly played: PlayedItem[] = [];
  /** Delay until a `change_volume` request is applied and answered. A real Core applies them on a ~500 ms tick. */
  volumeDelayMs = 0;
  /** The play queue by zone ID. The first item is the item which is playing. */
  readonly queues = new Map<string, FakeQueueItem[]>();
  /** Requests which are never answered, by request name. Simulates a hanging Core. */
  readonly unanswered = new Set<string>();

  private server: WebSocketServer | undefined;
  private _port = 0;
  private authorized: boolean;
  /** Tokens of the registrations the Core accepted: an extension registering with one of them is enabled. */
  private readonly tokens = new Set<string>();
  private readonly pendingRegistrations: { socket: WebSocket; req: MooRequest }[] = [];
  private readonly zoneSubscriptions = new Map<WebSocket, MooRequest[]>();
  private readonly browseSessions = new Map<string, BrowseLevel[]>();
  private levelCounter = 0;
  private groupCounter = 0;
  /** ID and name of the zone an output has when it is not grouped, by output ID. */
  private readonly singleZones = new Map<string, Pick<Zone, "zone_id" | "display_name">>();
  /** Time the playback is interrupted by a group change or a transfer. 0: not interrupted. */
  interruptionMs = 0;
  private readonly interruptions = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; nowPlaying: Zone["now_playing"] }
  >();

  private readonly handlers = new Map<string, Handler>();

  constructor(
    options: { zones?: Zone[]; library?: BrowseNode; authorized?: boolean; coreId?: string; displayName?: string } = {}
  ) {
    this.coreId = options.coreId ?? "fake-core-1";
    this.displayName = options.displayName ?? "Fake Core";
    this.zones = options.zones ?? [];
    this.library = options.library ?? defaultLibrary();
    this.authorized = options.authorized ?? true;
    this.registerHandlers();
  }

  get port(): number {
    return this._port;
  }

  /** Number of connected extensions. */
  get connections(): number {
    return this.server?.clients.size ?? 0;
  }

  /** Start listening on a free local port. */
  async start(): Promise<number> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/api" });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    this._port = typeof address === "object" && address ? address.port : 0;

    server.on("connection", (socket) => {
      socket.on("message", (data) => {
        const req = parseMoo(data as Buffer);
        if (req) {
          this.handleRequest(socket, req);
        }
      });
      socket.on("close", () => {
        this.zoneSubscriptions.delete(socket);
        const index = this.pendingRegistrations.findIndex((p) => p.socket === socket);
        if (index >= 0) {
          this.pendingRegistrations.splice(index, 1);
        }
      });
    });
    return this._port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) {
      return;
    }
    this.server = undefined;
    server.clients.forEach((socket) => socket.terminate());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Close all extension connections, e.g. the Core is restarted or the network is lost. */
  dropConnections() {
    this.server?.clients.forEach((socket) => socket.terminate());
  }

  /** The Core is restarted: the connections and the browse sessions are lost. The item keys start again. */
  simulateRestart() {
    this.browseSessions.clear();
    this.levelCounter = 0;
    this.dropConnections();
  }

  /** The user enables the extension in Roon: answers pending registrations. */
  authorize() {
    this.authorized = true;
    for (const { socket, req } of this.pendingRegistrations.splice(0)) {
      this.sendRegistered(socket, req);
    }
  }

  /**
   * A new registration, i.e. without a token issued by this Core, waits until the user enables the extension with
   * {@link authorize}. Registrations with a known token are still accepted.
   */
  requireAuthorization() {
    this.authorized = false;
  }

  /** All requests with the given name, e.g. `control`. */
  requestsOf(name: string): CoreRequest[] {
    return this.requests.filter((r) => r.name === name);
  }

  zone(zoneOrOutputId: unknown): Zone | undefined {
    return this.zones.find(
      (z) => z.zone_id === zoneOrOutputId || z.outputs.some((o) => o.output_id === zoneOrOutputId)
    );
  }

  output(outputId: unknown): Output | undefined {
    for (const zone of this.zones) {
      const output = zone.outputs.find((o) => o.output_id === outputId);
      if (output) {
        return output;
      }
    }
    return undefined;
  }

  /** Change a zone and notify the subscribers with `zones_changed`. */
  changeZone(zoneOrOutputId: string, change: (zone: Zone) => void) {
    const zone = this.zone(zoneOrOutputId);
    if (!zone) {
      throw new Error(`Unknown zone: ${zoneOrOutputId}`);
    }
    change(zone);
    this.notifyZones({ zones_changed: [zone] });
  }

  /** Report a new seek position, as Roon does once per second while playing. */
  seek(zoneId: string, position: number) {
    const zone = this.zone(zoneId);
    if (!zone) {
      throw new Error(`Unknown zone: ${zoneId}`);
    }
    if (zone.now_playing) {
      zone.now_playing.seek_position = position;
    }
    this.notifyZones({
      zones_seek_changed: [{ zone_id: zone.zone_id, seek_position: position, queue_time_remaining: 100 }]
    });
  }

  /** A new zone appears, e.g. an endpoint is switched on. */
  addZone(zone: Zone) {
    this.zones.push(zone);
    this.notifyZones({ zones_added: [zone] });
  }

  /** A zone disappears, e.g. an endpoint is switched off. */
  removeZone(zoneId: string) {
    this.zones = this.zones.filter((z) => z.zone_id !== zoneId);
    this.notifyZones({ zones_removed: [zoneId] });
  }

  /**
   * Group outputs like a real Core (recorded with 2.76):
   * - Outputs are only added: the members which are not listed stay. Without a new output, nothing changes.
   * - The first output is the primary, the new outputs are inserted after it.
   * - An output which is in another group leaves that group.
   * - Zones which become part of a new group are removed and a zone with a new ID is added, in a single message.
   *
   * @return The result of the request.
   */
  groupOutputs(outputIds: string[]): string {
    if (outputIds.some((id) => !this.output(id))) {
      return "OutputNotFound";
    }
    const target = this.zone(outputIds[0]);
    const added = outputIds.filter((id) => this.zone(id) !== target).map((id) => this.output(id)!);
    if (!target || added.length === 0) {
      return "Success";
    }
    const change = new ZoneChange();
    this.endInterruption([target, ...added.map((o) => this.zone(o.output_id)!)]);
    for (const zone of new Set(added.map((o) => this.zone(o.output_id)!))) {
      this.removeFromZone(
        zone,
        added.filter((o) => zone.outputs.includes(o)),
        change,
        false
      );
    }

    const first = this.output(outputIds[0])!;
    const outputs = [first, ...added, ...target.outputs.filter((o) => o !== first)];
    if (target.outputs.length === 1) {
      const zone = { ...structuredClone(target), zone_id: `1601group${++this.groupCounter}` };
      this.singleZones.set(first.output_id, { zone_id: target.zone_id, display_name: target.display_name });
      change.removed.push(target.zone_id);
      this.zones = this.zones.filter((z) => z !== target);
      this.zones.push(zone);
      change.added.push(zone);
      this.setOutputs(zone, outputs);
    } else {
      change.changed.push(target);
      this.setOutputs(target, outputs);
    }
    this.notifyChange(change);
    return "Success";
  }

  /**
   * Ungroup outputs like a real Core (recorded with 2.76):
   * - Two or more remaining outputs stay grouped and continue the playback. The removed outputs are paused.
   * - Otherwise the group is dissolved: the primary continues the playback, also if it was listed. The others are paused.
   * - All outputs keep the queue. The zone of an ungrouped output has the same ID as before.
   *
   * @return The result of the request.
   */
  ungroupOutputs(outputIds: string[]): string {
    if (outputIds.some((id) => !this.output(id))) {
      return "OutputNotFound";
    }
    const change = new ZoneChange();
    const groups = new Set(outputIds.map((id) => this.zone(id)!).filter((zone) => zone.outputs.length > 1));
    this.endInterruption([...groups]);
    for (const zone of groups) {
      this.removeFromZone(
        zone,
        zone.outputs.filter((o) => outputIds.includes(o.output_id)),
        change,
        true
      );
    }
    this.notifyChange(change);
    return "Success";
  }

  /**
   * Transfer the queue and playback of a zone like a real Core (recorded with 2.76): the target continues with the
   * state of the source, the source is paused. Nothing happens within the same zone.
   *
   * @return The result of the request.
   */
  transferZone(from: string, to: string): string {
    const source = this.zone(from);
    const target = this.zone(to);
    if (!source || !target) {
      return "ZoneNotFound";
    }
    if (source !== target) {
      this.endInterruption([source, target]);
      target.now_playing = structuredClone(source.now_playing);
      target.state = source.state;
      source.state = source.state === "stopped" ? "stopped" : "paused";
      const change = new ZoneChange();
      change.changed.push(source, target);
      this.notifyChange(change);
    }
    return "Success";
  }

  /**
   * Remove outputs from a zone.
   *
   * @param keepQueue The removed outputs get their own zone with the queue of the group. Otherwise they are moved to
   *        another group.
   */
  private removeFromZone(zone: Zone, removed: Output[], change: ZoneChange, keepQueue: boolean) {
    const primary = zone.outputs[0]!;
    const remaining = zone.outputs.filter((o) => !removed.includes(o));
    const single = (output: Output, playing: boolean) => {
      const own = this.singleZones.get(output.output_id) ?? { zone_id: `1601${output.output_id.slice(4)}` };
      const copy: Zone = {
        ...structuredClone(zone),
        display_name: output.display_name,
        ...own,
        state: playing || zone.state !== "playing" ? zone.state : "paused"
      };
      this.setOutputs(copy, [output]);
      this.zones.push(copy);
      change.added.push(copy);
    };
    if (remaining.length > 1) {
      this.setOutputs(zone, remaining);
      change.changed.push(zone);
    } else {
      this.zones = this.zones.filter((z) => z !== zone);
      change.removed.push(zone.zone_id);
      if (zone.outputs.length === 1) {
        this.singleZones.set(primary.output_id, { zone_id: zone.zone_id, display_name: zone.display_name });
      }
      // the other output is paused if the primary was moved to another group
      remaining.forEach((output) => single(output, output === primary || (!keepQueue && !removed.includes(primary))));
    }
    if (keepQueue) {
      removed.forEach((output) => single(output, output === primary && remaining.length < 2));
    }
  }

  private setOutputs(zone: Zone, outputs: Output[]) {
    zone.outputs = outputs.map((o) => ({ ...o, zone_id: zone.zone_id }));
    zone.display_name = outputs.length > 1 ? `${outputs[0]!.display_name} + ${outputs.length - 1}` : zone.display_name;
  }

  /** The playback stays paused if a zone is changed again while it is interrupted. */
  private endInterruption(zones: Zone[]) {
    for (const zone of zones) {
      const interruption = this.interruptions.get(zone.outputs[0]!.output_id);
      if (interruption) {
        clearTimeout(interruption.timer);
        this.interruptions.delete(zone.outputs[0]!.output_id);
        zone.now_playing = interruption.nowPlaying;
        zone.state = "paused";
      }
    }
  }

  /**
   * Send a group change. With {@link interruptionMs}, the changed zones are reported as stopped first, and with their
   * playback after that time.
   */
  private notifyChange(change: ZoneChange) {
    const zones = [...change.added, ...change.changed];
    const interrupted = this.interruptionMs > 0 ? zones.filter((zone) => zone.now_playing) : [];
    for (const zone of interrupted) {
      const { state, now_playing: nowPlaying } = zone;
      const outputId = zone.outputs[0]!.output_id;
      const timer = setTimeout(() => {
        this.interruptions.delete(outputId);
        zone.state = state;
        zone.now_playing = nowPlaying;
        this.notifyZones({ zones_changed: [zone] });
      }, this.interruptionMs);
      this.interruptions.set(outputId, { timer, nowPlaying });
      zone.state = "stopped";
      delete zone.now_playing;
    }
    this.notifyZones({
      ...(change.removed.length > 0 && { zones_removed: change.removed }),
      ...(change.added.length > 0 && { zones_added: change.added }),
      ...(change.changed.length > 0 && { zones_changed: change.changed })
    });
  }

  /** Replace the handler of a request, e.g. to return an error. The name includes the service, see the constants. */
  onRequest(service: "transport" | "browse" | "registry", name: string, handler: (req: CoreRequest) => string) {
    const svc = service === "transport" ? TRANSPORT : service === "browse" ? BROWSE : REGISTRY;
    this.handlers.set(`${svc}/${name}`, (socket, req) => {
      this.complete(socket, req, handler({ name: req.name, service: req.service, body: req.body }));
    });
  }

  // --- protocol ---

  private handleRequest(socket: WebSocket, req: MooRequest) {
    this.requests.push({ name: req.name, service: req.service, body: req.body });
    if (this.unanswered.has(req.name)) {
      return;
    }
    const handler = this.handlers.get(`${req.service}/${req.name}`);
    if (!handler) {
      this.complete(socket, req, "InvalidRequest", { error: `unknown request: ${req.service}/${req.name}` });
      return;
    }
    handler(socket, req);
  }

  private send(socket: WebSocket, verb: "CONTINUE" | "COMPLETE", req: MooRequest, name: string, body?: unknown) {
    if (socket.readyState !== socket.OPEN) {
      return;
    }
    let header = `MOO/1 ${verb} ${name}\nRequest-Id: ${req.requestId}\n`;
    if (body === undefined) {
      socket.send(Buffer.from(`${header}\n`), { binary: true });
      return;
    }
    const data = Buffer.from(JSON.stringify(body), "utf8");
    header += `Content-Length: ${data.length}\nContent-Type: application/json\n\n`;
    socket.send(Buffer.concat([Buffer.from(header), data]), { binary: true });
  }

  private complete(socket: WebSocket, req: MooRequest, name: string, body?: unknown) {
    this.send(socket, "COMPLETE", req, name, body);
  }

  private notifyZones(body: Record<string, unknown>) {
    // a real Core sends its own copy of the data: later changes must not leak into messages already sent
    const copy = structuredClone(body);
    for (const [socket, subscriptions] of this.zoneSubscriptions) {
      for (const req of subscriptions) {
        this.send(socket, "CONTINUE", req, "Changed", copy);
      }
    }
  }

  private issueToken(): string {
    const token = `${this.coreId}-token-${this.tokens.size + 1}`;
    this.tokens.add(token);
    return token;
  }

  private sendRegistered(socket: WebSocket, req: MooRequest) {
    this.send(socket, "CONTINUE", req, "Registered", {
      core_id: this.coreId,
      display_name: this.displayName,
      display_version: this.displayVersion,
      token: this.issueToken(),
      provided_services: [TRANSPORT, BROWSE],
      http_port: this._port
    });
  }

  private registerHandlers() {
    const on = (name: string, handler: Handler) => this.handlers.set(name, handler);

    on(`${REGISTRY}/info`, (socket, req) => {
      this.complete(socket, req, "Success", {
        core_id: this.coreId,
        display_name: this.displayName,
        display_version: this.displayVersion
      });
    });
    // An extension which isn't enabled in Roon gets no answer until the user enables it.
    on(`${REGISTRY}/register`, (socket, req) => {
      const token = req.body.token;
      if (this.authorized || (typeof token === "string" && this.tokens.has(token))) {
        this.sendRegistered(socket, req);
      } else {
        this.pendingRegistrations.push({ socket, req });
      }
    });

    on(`${TRANSPORT}/subscribe_zones`, (socket, req) => {
      const subscriptions = this.zoneSubscriptions.get(socket) ?? [];
      subscriptions.push(req);
      this.zoneSubscriptions.set(socket, subscriptions);
      this.send(socket, "CONTINUE", req, "Subscribed", structuredClone({ zones: this.zones }));
    });
    on(`${TRANSPORT}/unsubscribe_zones`, (socket, req) => {
      const subscriptions = this.zoneSubscriptions.get(socket) ?? [];
      this.zoneSubscriptions.set(
        socket,
        subscriptions.filter((s) => s.body.subscription_key !== req.body.subscription_key)
      );
      this.complete(socket, req, "Unsubscribed");
    });
    on(`${TRANSPORT}/get_zones`, (socket, req) => {
      this.complete(socket, req, "Success", structuredClone({ zones: this.zones }));
    });

    const withZone = (handler: (zone: Zone, body: Record<string, unknown>) => void): Handler => {
      return (socket, req) => {
        const zone = this.zone(req.body.zone_or_output_id);
        if (!zone) {
          this.complete(socket, req, "ZoneNotFound");
          return;
        }
        handler(zone, req.body);
        this.notifyZones({ zones_changed: [zone] });
        this.complete(socket, req, "Success");
      };
    };
    const withOutput = (handler: (output: Output, body: Record<string, unknown>) => void): Handler => {
      return (socket, req) => {
        const output = this.output(req.body.output_id);
        if (!output) {
          this.complete(socket, req, "OutputNotFound");
          return;
        }
        handler(output, req.body);
        this.notifyZones({ zones_changed: [this.zone(output.output_id)] });
        this.complete(socket, req, "Success");
      };
    };

    on(
      `${TRANSPORT}/control`,
      withZone((zone, body) => {
        const live = !zone.now_playing?.length;
        switch (body.control) {
          case "play":
            zone.state = zone.now_playing ? "playing" : zone.state;
            break;
          case "pause":
            // a live stream can't be paused: it stops
            zone.state = live ? "stopped" : "paused";
            break;
          case "playpause":
            zone.state = zone.state === "playing" ? (live ? "stopped" : "paused") : "playing";
            break;
          case "stop":
            zone.state = "stopped";
            break;
        }
      })
    );
    on(
      `${TRANSPORT}/seek`,
      withZone((zone, body) => {
        if (zone.now_playing) {
          zone.now_playing.seek_position = body.seconds as number;
        }
      })
    );
    on(
      `${TRANSPORT}/change_settings`,
      withZone((zone, body) => {
        const settings = { ...body };
        delete settings.zone_or_output_id;
        zone.settings = { ...zone.settings, ...settings };
      })
    );
    on(`${TRANSPORT}/change_volume`, (socket, req) => {
      const apply = withOutput((output, body) => {
        const volume = output.volume;
        if (!volume) {
          return;
        }
        const value = body.value as number;
        const current = volume.value ?? 0;
        if (body.how === "absolute") {
          // a real Core neither rounds nor clamps absolute values, also not to the volume limits set in Roon
          volume.value = value;
          return;
        }
        const next = current + value * (body.how === "relative" ? 1 : (volume.step ?? 1));
        const limited =
          value > 0
            ? Math.min(volume.hard_limit_max ?? volume.max ?? 100, next)
            : Math.max(volume.hard_limit_min ?? volume.min ?? 0, next);
        volume.value = Number(limited.toFixed(6));
      });
      if (this.volumeDelayMs > 0) {
        setTimeout(() => apply(socket, req), this.volumeDelayMs);
      } else {
        apply(socket, req);
      }
    });
    on(
      `${TRANSPORT}/mute`,
      withOutput((output, body) => {
        if (output.volume) {
          output.volume.is_muted = body.how === "mute";
        }
      })
    );
    on(
      `${TRANSPORT}/standby`,
      withOutput((output, body) => {
        const control = output.source_controls?.find((c) => c.control_key === body.control_key);
        if (control) {
          control.status = "standby";
        }
      })
    );
    on(
      `${TRANSPORT}/convenience_switch`,
      withOutput((output, body) => {
        const control = output.source_controls?.find((c) => c.control_key === body.control_key);
        if (control) {
          control.status = "selected";
        }
      })
    );
    on(`${TRANSPORT}/pause_all`, (socket, req) => {
      const changed = this.zones.filter((z) => z.state === "playing");
      changed.forEach((z) => (z.state = "paused"));
      if (changed.length > 0) {
        this.notifyZones({ zones_changed: changed });
      }
      this.complete(socket, req, "Success");
    });
    on(`${TRANSPORT}/mute_all`, (socket, req) => {
      for (const zone of this.zones) {
        for (const output of zone.outputs) {
          if (output.volume) {
            output.volume.is_muted = req.body.how === "mute";
          }
        }
      }
      this.notifyZones({ zones_changed: this.zones });
      this.complete(socket, req, "Success");
    });
    on(`${TRANSPORT}/group_outputs`, (socket, req) => {
      const outputIds = req.body.output_ids as string[];
      const compatible = this.output(outputIds[0])?.can_group_with_output_ids ?? [];
      const known = outputIds.every((id) => this.output(id));
      const supported = !known || outputIds.every((id) => id === outputIds[0] || compatible.includes(id));
      this.complete(socket, req, supported ? this.groupOutputs(outputIds) : "NotSupported");
    });
    on(`${TRANSPORT}/ungroup_outputs`, (socket, req) => {
      this.complete(socket, req, this.ungroupOutputs(req.body.output_ids as string[]));
    });
    on(`${TRANSPORT}/transfer_zone`, (socket, req) => {
      const { from_zone_or_output_id: from, to_zone_or_output_id: to } = req.body;
      this.complete(socket, req, this.transferZone(from as string, to as string));
    });

    // The queue subscription sends the current queue, then the changes. Only the first message is implemented.
    on(`${TRANSPORT}/subscribe_queue`, (socket, req) => {
      const zone = this.zone(req.body.zone_or_output_id);
      if (!zone) {
        this.complete(socket, req, "ZoneNotFound");
        return;
      }
      const max = typeof req.body.max_item_count === "number" ? req.body.max_item_count : 100;
      const items = (this.queues.get(zone.zone_id) ?? []).slice(0, max);
      this.send(socket, "CONTINUE", req, "Subscribed", structuredClone({ items }));
    });
    on(`${TRANSPORT}/unsubscribe_queue`, (socket, req) => {
      this.complete(socket, req, "Unsubscribed");
    });
    on(`${TRANSPORT}/play_from_here`, (socket, req) => {
      const zone = this.zone(req.body.zone_or_output_id);
      if (!zone) {
        this.complete(socket, req, "ZoneNotFound");
        return;
      }
      const queue = this.queues.get(zone.zone_id) ?? [];
      const index = queue.findIndex((item) => item.queue_item_id === req.body.queue_item_id);
      if (index < 0) {
        // no answer either
        return;
      }
      // the queue starts with the item which is playing
      const remaining = queue.slice(index);
      this.queues.set(zone.zone_id, remaining);
      const item = remaining[0]!;
      zone.now_playing = nowPlayingTrack(
        item.three_line.line1,
        item.three_line.line2,
        item.three_line.line3,
        item.length
      ) as Zone["now_playing"];
      zone.state = "playing";
      this.notifyZones({ zones_changed: [zone] });
      // a real Core starts playback, but doesn't answer the request
    });

    on(`${BROWSE}/browse`, (socket, req) => this.handleBrowse(socket, req));
    on(`${BROWSE}/load`, (socket, req) => this.handleLoad(socket, req));
  }

  // --- browse service ---

  private session(body: Record<string, unknown>): BrowseLevel[] {
    const key = `${body.hierarchy}|${body.multi_session_key ?? ""}`;
    let session = this.browseSessions.get(key);
    if (!session) {
      session = [];
      this.browseSessions.set(key, session);
    }
    return session;
  }

  private pushLevel(session: BrowseLevel[], node: BrowseNode) {
    session.push({ id: ++this.levelCounter, node });
  }

  private listOf(session: BrowseLevel[], levelIndex = session.length - 1) {
    const level = session[levelIndex];
    if (!level) {
      return undefined;
    }
    return {
      title: level.node.title,
      subtitle: level.node.subtitle,
      image_key: level.node.image_key,
      count: level.node.children?.length ?? 0,
      level: levelIndex,
      hint: level.node.hint === "action_list" ? "action_list" : undefined
    };
  }

  private rootNode(body: Record<string, unknown>): BrowseNode {
    if (body.hierarchy !== "search") {
      return this.library;
    }
    return this.searchResults(typeof body.input === "string" ? body.input : "");
  }

  /**
   * Search result as a real Core returns it: one list per category with results. An album in the Albums category is
   * a list with the album as its only item. A search without results has a single item without an item key.
   */
  private searchResults(query: string): BrowseNode {
    const matches = (node: BrowseNode) => !!query && node.title.toLowerCase().includes(query.toLowerCase());
    const section = (title: string) =>
      this.library.children?.find((c) => c.title === "Library")?.children?.find((c) => c.title === title)?.children ??
      [];
    const categories: BrowseNode[] = [];
    const artists = section("Artists").filter(matches);
    const albums = section("Albums").filter(matches);
    const tracks = section("Tracks").filter(matches);
    if (artists.length > 0) {
      categories.push({ title: "Artists", hint: "list", children: artists });
    }
    if (albums.length > 0) {
      categories.push({
        title: "Albums",
        hint: "list",
        children: albums.map((a) => ({ title: a.title, subtitle: a.subtitle, hint: "list" as const, children: [a] }))
      });
    }
    if (tracks.length > 0) {
      categories.push({ title: "Tracks", hint: "list", children: tracks });
    }
    if (categories.length === 0) {
      return { title: "Search", hint: "list", children: [{ title: "No Results", hint: null }] };
    }
    return { title: "Search", hint: "list", children: categories };
  }

  private handleBrowse(socket: WebSocket, req: MooRequest) {
    const body = req.body;
    const session = this.session(body);

    if (body.pop_all) {
      session.length = 0;
      this.pushLevel(session, this.rootNode(body));
    } else if (typeof body.pop_levels === "number") {
      session.length = Math.max(1, session.length - body.pop_levels);
    } else if (session.length === 0) {
      // a new session: the root list is returned, also for an item key, which is ignored
      this.pushLevel(session, this.rootNode(body));
    } else if (typeof body.item_key === "string") {
      // An item key is only valid in the session and for the level it was returned from.
      const [levelId, index] = body.item_key.split(":").map(Number);
      const levelIndex = session.findIndex((l) => l.id === levelId);
      const node = levelIndex >= 0 ? session[levelIndex]!.node.children?.[index ?? -1] : undefined;
      if (!node) {
        this.complete(socket, req, "InvalidItemKey");
        return;
      }
      session.length = levelIndex + 1;

      // the play actions of a tag have no hint
      const isAction =
        node.hint === "action" || (node.hint === undefined && session[levelIndex]!.node.hint === "action_list");
      if (isAction) {
        this.executeAction(session, node, body.zone_or_output_id as string | undefined);
        const parent = session[session.length - 1]!.node;
        if (parent.hint === "action_list") {
          // back to the list containing the action list
          session.length = Math.max(1, session.length - 1);
        } else {
          // an action in a regular list, e.g. a radio station: Roon returns to the root
          session.length = 1;
        }
      } else {
        this.pushLevel(session, node);
      }
    }

    this.complete(socket, req, "Success", { action: "list", list: this.listOf(session) });
  }

  private handleLoad(socket: WebSocket, req: MooRequest) {
    const body = req.body;
    const session = this.session(body);
    if (session.length === 0) {
      this.complete(socket, req, "SessionNotFound");
      return;
    }
    const levelIndex = typeof body.level === "number" ? body.level : session.length - 1;
    const level = session[levelIndex];
    if (!level) {
      this.complete(socket, req, "InvalidLevel");
      return;
    }
    const offset = typeof body.offset === "number" ? body.offset : 0;
    const count = typeof body.count === "number" ? body.count : 100;
    const items = (level.node.children ?? []).slice(offset, offset + count).map((node, i) => ({
      title: node.title,
      subtitle: node.subtitle,
      image_key: node.image_key,
      // display-only items have no item key
      item_key: node.hint === null || node.hint === "header" ? undefined : `${level.id}:${offset + i}`,
      hint: node.hint
    }));
    this.complete(socket, req, "Success", { items, offset, list: this.listOf(session, levelIndex) });
  }

  /** Execute a play action: record it and start playback in the zone. */
  private executeAction(session: BrowseLevel[], action: BrowseNode, zoneOrOutputId: string | undefined) {
    const path = [...session.slice(1).map((l) => l.node.title), action.title];
    this.played.push({ zone_or_output_id: zoneOrOutputId, path });

    const zone = this.zone(zoneOrOutputId);
    if (!zone || action.title === "Queue" || action.title === "Add Next") {
      return;
    }
    const parent = session[session.length - 1]!.node;
    if (parent.hint === "action_list") {
      const container = session[session.length - 2]?.node;
      const title = parent.title.startsWith("Play ") ? (container?.title ?? parent.title) : parent.title;
      zone.now_playing = nowPlayingTrack(title, parent.subtitle ?? "", container?.title ?? "", parent.length ?? 200);
      zone.is_seek_allowed = true;
      zone.is_next_allowed = true;
      zone.is_previous_allowed = true;
    } else {
      zone.now_playing = nowPlayingRadio(action.title) as unknown as Zone["now_playing"];
      zone.is_seek_allowed = false;
      zone.is_next_allowed = false;
      zone.is_previous_allowed = false;
    }
    zone.state = "playing";
    this.notifyZones({ zones_changed: [zone] });
  }
}

/** Parse a MOO request. Returns undefined for anything else. */
function parseMoo(data: Buffer): MooRequest | undefined {
  const headerEnd = data.indexOf("\n\n");
  if (headerEnd < 0) {
    return undefined;
  }
  const lines = data.subarray(0, headerEnd).toString("utf8").split("\n");
  const first = /^MOO\/1 REQUEST ([^/]+)\/(.*)$/.exec(lines[0] ?? "");
  if (!first) {
    return undefined;
  }
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const match = /^([^:]+): *(.*)$/.exec(line);
    if (match) {
      headers.set(match[1]!, match[2]!);
    }
  }
  const requestId = headers.get("Request-Id");
  if (requestId === undefined) {
    return undefined;
  }
  let body: Record<string, unknown> = {};
  const length = Number(headers.get("Content-Length") ?? 0);
  if (length > 0) {
    try {
      body = JSON.parse(data.subarray(headerEnd + 2, headerEnd + 2 + length).toString("utf8"));
    } catch {
      return undefined;
    }
  }
  return { service: first[1]!, name: first[2]!, requestId, body };
}
