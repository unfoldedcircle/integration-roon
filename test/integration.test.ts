/**
 * Integration tests: the complete driver between a simulated Remote and a fake Roon Core.
 *
 * Covers what unit tests can't: the connection life cycle, the zone subscription, and commands, media browsing and
 * setup from the Integration API message to the Roon request and back.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test, { type ExecutionContext } from "ava";
import net from "net";
import type { Volume, Zone } from "node-roon-api";
import { startDriver, type DriverHandle } from "./helpers/driver-harness.js";
import {
  createZone,
  FakeRoonCore,
  nowPlayingRadio,
  nowPlayingTrack,
  queueItem,
  tag
} from "./helpers/fake-roon-core.js";
import { RemoteClient } from "./helpers/remote-client.js";
import { VOLUME_RECONCILE_DELAY_MS } from "../src/output-volume.js";

const LIVING = "1601living";
const LIVING_OUT = "1701living";
const KITCHEN = "1601kitchen";
const KITCHEN_OUT = "1701kitchen";

/** Time after which the driver takes over a changed volume control. */
const VOLUME_CONTROL_CHECK_MS = 100;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Two zones which can be grouped: the living room is playing a track, the kitchen is stopped. */
function defaultZones(): Zone[] {
  const living = createZone("living", "Living Room", {
    state: "playing",
    is_next_allowed: true,
    is_previous_allowed: true,
    is_pause_allowed: true,
    is_seek_allowed: true,
    now_playing: nowPlayingTrack("Heart of Gold", "Neil Young", "Harvest", 187, 12) as Zone["now_playing"]
  });
  const kitchen = createZone("kitchen", "Kitchen");
  living.outputs[0]!.can_group_with_output_ids = [LIVING_OUT, KITCHEN_OUT];
  kitchen.outputs[0]!.can_group_with_output_ids = [LIVING_OUT, KITCHEN_OUT];
  kitchen.outputs[0]!.volume!.value = 20;
  return [living, kitchen];
}

interface Setup {
  core: FakeRoonCore;
  driver: DriverHandle;
  remote: RemoteClient;
}

/**
 * Start a fake Core and the driver, and connect a Remote which has all configured zones as entities.
 *
 * @param options `zones`: zones of the Core, `configured`: zones stored in the driver configuration (default: all
 *                zones of the Core), `ready`: wait until the entities have their state from Roon (default: true),
 *                `settings`: the stored driver settings.
 */
async function start(
  t: ExecutionContext,
  options: {
    zones?: Zone[];
    configured?: Zone[];
    authorized?: boolean;
    discoverable?: boolean;
    pairingTimeoutMs?: number;
    reconnectDelayMs?: number;
    connectTimeoutMs?: number;
    ready?: boolean;
    settings?: Record<string, unknown>;
  } = {}
): Promise<Setup> {
  const zones = options.zones ?? defaultZones();
  const core = new FakeRoonCore({ zones, authorized: options.authorized });
  await core.start();
  const configured = options.configured ?? zones;
  const driver = await startDriver(core, {
    zones: configured,
    settings: options.settings,
    discoverable: options.discoverable,
    driver: {
      pairingTimeoutMs: options.pairingTimeoutMs,
      reconnectDelayMs: options.reconnectDelayMs,
      connectTimeoutMs: options.connectTimeoutMs,
      volumeControlCheckDelayMs: VOLUME_CONTROL_CHECK_MS
    }
  });
  const remote = await RemoteClient.connectAndSubscribe(driver.port);
  t.teardown(async () => {
    remote.close();
    await driver.stop();
    await core.stop();
  });

  if (options.ready ?? true) {
    for (const zone of configured) {
      if (core.zone(zone.zone_id)) {
        await remote.waitForAttributes(zone.zone_id, (a) => a.state !== undefined && a.state !== "UNAVAILABLE");
      }
    }
  }
  return { core, driver, remote };
}

// The driver reads its configuration from environment variables: all tests run one after the other.

test.serial("configured zones are available entities and get their state from Roon", async (t) => {
  const { remote } = await start(t);

  const entities = await remote.availableEntities();
  t.deepEqual(entities.map((e) => e.entity_id).sort(), [KITCHEN, LIVING].sort());
  t.deepEqual(
    entities.map((e) => e.entity_type),
    ["media_player", "media_player"]
  );
  t.deepEqual(entities.find((e) => e.entity_id === LIVING)?.name, { en: "Living Room" });

  const states = await remote.entityStates();
  const living = states[LIVING]!;
  t.is(living.state, "PLAYING");
  t.is(living.media_title, "Heart of Gold");
  t.is(living.media_artist, "Neil Young");
  t.is(living.media_album, "Harvest");
  t.is(living.media_duration, 187);
  t.is(living.media_position, 12);
  t.is(living.media_type, "music");
  t.is(living.volume, 40);
  t.is(living.muted, false);
  t.is(living.shuffle, false);
  t.is(living.repeat, "OFF");
  t.regex(living.media_image_url as string, /^http:\/\/127\.0\.0\.1:\d+\/api\/image\/img-track\?/);

  const kitchen = states[KITCHEN]!;
  t.is(kitchen.state, "STANDBY");
  t.is(kitchen.media_title, "");
  t.is(kitchen.media_image_url, "");
  t.is(kitchen.volume, 20);
});

test.serial("zone changes are sent as entity changes with the changed attributes only", async (t) => {
  const { core, remote } = await start(t);

  let since = remote.events.length;
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED", { since });
  // the position is sent whenever playback starts or stops
  t.deepEqual(remote.entityChanges(LIVING, since).map(withoutTimestamp), [{ state: "PAUSED", media_position: 12 }]);

  since = remote.events.length;
  core.changeZone(LIVING, (zone) => {
    zone.now_playing = nowPlayingTrack("Harvest", "Neil Young", "Harvest", 191) as Zone["now_playing"];
    zone.state = "playing";
  });
  await remote.waitForState(LIVING, "PLAYING", { since });
  t.deepEqual(remote.entityChanges(LIVING, since).map(withoutTimestamp), [
    { state: "PLAYING", media_title: "Harvest", media_duration: 191, media_position: 0 }
  ]);

  // no event for the other zone, and none if nothing changed
  since = remote.events.length;
  core.changeZone(LIVING, () => {});
  core.changeZone(KITCHEN, (zone) => (zone.outputs[0]!.volume!.is_muted = true));
  await remote.waitForAttributes(KITCHEN, (a) => a.muted === true, { since });
  t.deepEqual(remote.entityChanges(LIVING, since), []);
  t.deepEqual(remote.entityChanges(KITCHEN, since), [{ muted: true, group_muted: true }]);
});

test.serial("a live radio station is reported as radio without a media position", async (t) => {
  const zones = defaultZones();
  zones[1]!.state = "playing";
  zones[1]!.now_playing = nowPlayingRadio("Radio Paradise") as unknown as Zone["now_playing"];
  const { core, remote } = await start(t, { zones });

  const kitchen = (await remote.entityStates())[KITCHEN]!;
  t.is(kitchen.state, "PLAYING");
  t.is(kitchen.media_type, "radio");
  t.is(kitchen.media_title, "Radio Paradise");
  t.is(kitchen.media_artist, "");
  t.is(kitchen.media_duration, 0);
  t.is(kitchen.media_position, 0);

  // Roon counts the time since the stream was started
  const since = remote.events.length;
  core.seek(KITCHEN, 5);
  core.seek(KITCHEN, 500);
  core.seek(LIVING, 100);
  await remote.waitForAttributes(LIVING, (a) => a.media_position === 100, { since });
  t.deepEqual(remote.entityChanges(KITCHEN, since), []);

  t.is(await remote.command(KITCHEN, "seek", { media_position: 30 }), 400);
  t.is(core.requestsOf("seek").length, 0);
});

test.serial("the media position is sent with a timestamp when it can't be derived, not every second", async (t) => {
  const { core, remote } = await start(t);

  // subscribing sends the position with the time it was valid
  const initial = await remote.waitForState(LIVING, "PLAYING");
  t.is(initial.media_position, 12);
  const updatedAt = Date.parse(initial.media_position_updated_at as string);
  t.true(Math.abs(Date.now() - updatedAt) < 2000, `timestamp ${initial.media_position_updated_at}`);
  t.regex(initial.media_position_updated_at as string, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

  // Roon's update one second later is as expected: the Remote counts by itself
  let since = remote.events.length;
  await delay(1000);
  core.seek(LIVING, 13);
  // other changes don't send the position either
  core.changeZone(LIVING, (zone) => (zone.outputs[0]!.volume!.value = 41));
  await remote.waitForAttributes(LIVING, (a) => a.volume === 41, { since });
  t.deepEqual(remote.entityChanges(LIVING, since), [{ volume: 41, group_volume: 41 }]);

  // a seek
  since = remote.events.length;
  t.is(await remote.command(LIVING, "seek", { media_position: 100 }), 200);
  const seeked = await remote.waitForAttributes(LIVING, (a) => a.media_position === 100, { since });
  t.deepEqual(Object.keys(seeked).sort(), ["media_position", "media_position_updated_at"]);

  // pause and resume
  since = remote.events.length;
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  const pausedAttr = await remote.waitForState(LIVING, "PAUSED", { since });
  t.is(pausedAttr.media_position, 100);
  t.truthy(pausedAttr.media_position_updated_at);
  since = remote.events.length;
  core.changeZone(LIVING, (zone) => (zone.state = "playing"));
  t.is((await remote.waitForState(LIVING, "PLAYING", { since })).media_position, 100);

  // the next track
  since = remote.events.length;
  core.changeZone(LIVING, (zone) => {
    zone.now_playing = nowPlayingTrack("Harvest", "Neil Young", "Harvest", 191) as Zone["now_playing"];
  });
  const next = await remote.waitForAttributes(LIVING, (a) => a.media_title === "Harvest", { since });
  t.is(next.media_position, 0);
  t.truthy(next.media_position_updated_at);
});

test.serial("transport commands are sent to Roon and the result comes back as an entity change", async (t) => {
  const { core, remote } = await start(t);

  let since = remote.events.length;
  t.is(await remote.command(LIVING, "play_pause"), 200);
  await remote.waitForState(LIVING, "PAUSED", { since });
  t.deepEqual(core.requestsOf("control").at(-1)?.body, { zone_or_output_id: LIVING_OUT, control: "playpause" });

  for (const [cmd, control] of [
    ["next", "next"],
    ["previous", "previous"],
    ["stop", "stop"],
    ["PLAY", "play"],
    ["PAUSE", "pause"]
  ]) {
    t.is(await remote.command(LIVING, cmd!), 200, cmd);
    t.is(core.requestsOf("control").at(-1)?.body.control, control, cmd);
  }

  t.is(await remote.command(LIVING, "seek", { media_position: 60 }), 200);
  t.deepEqual(core.requestsOf("seek").at(-1)?.body, { zone_or_output_id: LIVING_OUT, how: "absolute", seconds: 60 });

  since = remote.events.length;
  t.is(await remote.command(LIVING, "shuffle", { shuffle: true }), 200);
  await remote.waitForAttributes(LIVING, (a) => a.shuffle === true, { since });
  t.is(await remote.command(LIVING, "repeat", { repeat: "ALL" }), 200);
  await remote.waitForAttributes(LIVING, (a) => a.repeat === "ALL", { since });
  t.is(await remote.command(LIVING, "repeat", { repeat: "SOMETIMES" }), 400);

  t.is(await remote.command(LIVING, "ROON_RADIO_OFF"), 200);
  t.is(core.zone(LIVING)?.settings?.auto_radio, false);

  core.changeZone(KITCHEN, (zone) => (zone.state = "playing"));
  t.is(await remote.command(LIVING, "PAUSE_ALL"), 200);
  t.is(core.zone(KITCHEN)?.state, "paused");

  since = remote.events.length;
  t.is(await remote.command(LIVING, "MUTE_ALL"), 200);
  await remote.waitForAttributes(KITCHEN, (a) => a.muted === true, { since });
  await remote.waitForAttributes(LIVING, (a) => a.muted === true, { since });

  t.is(await remote.command(LIVING, "no_such_command"), 400);
  t.is(await remote.command("unknown-entity", "play_pause"), 404);
});

test.serial("a Roon error or a hanging Roon request is answered with an error", async (t) => {
  const { core, remote } = await start(t);

  core.onRequest("transport", "control", () => "ZoneNotFound");
  t.is(await remote.command(LIVING, "play_pause"), 503);

  core.onRequest("transport", "seek", () => "SomethingElse");
  t.is(await remote.command(LIVING, "seek", { media_position: 1 }), 500);

  // the driver gives up after 5 s
  core.unanswered.add("change_settings");
  const started = Date.now();
  t.is(await remote.command(LIVING, "shuffle", { shuffle: true }, 8000), 503);
  t.true(Date.now() - started >= 4900);

  // still working
  t.is(await remote.command(LIVING, "mute"), 200);
});

test.serial("volume and mute commands address the output of the entity", async (t) => {
  const { core, remote } = await start(t);

  let since = remote.events.length;
  t.is(await remote.command(LIVING, "volume", { volume: 55 }), 200);
  await remote.waitForAttributes(LIVING, (a) => a.volume === 55, { since });
  await waitFor(() => core.requestsOf("change_volume").length === 1);
  t.deepEqual(core.requestsOf("change_volume")[0]?.body, { output_id: LIVING_OUT, how: "absolute", value: 55 });

  t.is(await remote.command(LIVING, "volume", { volume: 101 }), 400);
  t.is(await remote.command(LIVING, "volume", {}), 400);

  since = remote.events.length;
  t.is(await remote.command(LIVING, "mute_toggle"), 200);
  await remote.waitForAttributes(LIVING, (a) => a.muted === true, { since });
  t.is(await remote.command(LIVING, "unmute"), 200);
  await remote.waitForAttributes(LIVING, (a) => a.muted === false, { since });
  t.deepEqual(
    core.requestsOf("mute").map((r) => r.body),
    [
      { output_id: LIVING_OUT, how: "mute" },
      { output_id: LIVING_OUT, how: "unmute" }
    ]
  );
});

test.serial("repeated volume steps are acknowledged at once and sent to Roon as few requests", async (t) => {
  const { core, remote } = await start(t);
  // a real Core applies volume changes on a 500 ms tick
  core.volumeDelayMs = 150;

  const since = remote.events.length;
  const started = Date.now();
  const codes = await Promise.all(Array.from({ length: 8 }, () => remote.command(LIVING, "volume_up")));
  const elapsed = Date.now() - started;
  t.deepEqual(codes, Array(8).fill(200));
  t.true(elapsed < 100, `commands took ${elapsed} ms`);

  // the volume attribute follows the key presses without waiting for Roon, and never jumps back
  await remote.waitForAttributes(LIVING, (a) => a.volume === 48, { since });
  await waitFor(() => core.output(LIVING_OUT)?.volume?.value === 48);
  await delay(450);
  const volumes = remote
    .entityChanges(LIVING, since)
    .map((a) => a.volume)
    .filter((v) => v !== undefined);
  t.deepEqual(volumes, [41, 42, 43, 44, 45, 46, 47, 48]);

  const requests = core.requestsOf("change_volume").map((r) => r.body);
  t.true(requests.length <= 3, `${requests.length} requests`);
  t.is(
    requests.reduce((sum, r) => sum + (r.value as number), 0),
    8
  );
  t.true(requests.every((r) => r.how === "relative_step" && r.output_id === LIVING_OUT));
});

test.serial("group volume setting: changes of two entities are sent to Roon one after the other", async (t) => {
  const { core, remote } = await start(t, { settings: { group_volume: true } });
  core.groupOutputs([LIVING_OUT, KITCHEN_OUT]);
  await delay(100);
  // a real Core applies volume changes on a 500 ms tick
  core.volumeDelayMs = 100;

  const since = remote.events.length;
  for (let i = 0; i < 4; i++) {
    t.is(await remote.command(LIVING, "volume_up"), 200);
    t.is(await remote.command(KITCHEN, "volume_up"), 200);
  }
  await waitFor(() => core.output(LIVING_OUT)?.volume?.value === 48 && core.output(KITCHEN_OUT)?.volume?.value === 28);
  await delay(VOLUME_RECONCILE_DELAY_MS + 100);

  // both entities follow every change right away, and never jump back
  const volumes = (id: string) =>
    remote.entityChanges(id, since).flatMap((a) => (a.volume === undefined ? [] : [a.volume]));
  t.deepEqual(volumes(LIVING), [41, 42, 43, 44, 45, 46, 47, 48]);
  t.deepEqual(volumes(KITCHEN), [21, 22, 23, 24, 25, 26, 27, 28]);
  // the first change is sent at once, all others together with the next request
  const steps = (id: string) =>
    core
      .requestsOf("change_volume")
      .filter((r) => r.body.output_id === id)
      .map((r) => r.body.value);
  t.deepEqual(steps(LIVING_OUT), [1, 7]);
  t.deepEqual(steps(KITCHEN_OUT), [1, 7]);
});

test.serial(
  "volume limits set in Roon: the slider stays within the limits, volume steps can exceed the comfort limit",
  async (t) => {
    const zones = defaultZones();
    Object.assign(zones[0]!.outputs[0]!.volume!, { value: 5, hard_limit_max: 8, soft_limit: 6 });
    const { core, remote } = await start(t, { zones });
    // a real Core applies volume changes on a 500 ms tick
    core.volumeDelayMs = 50;
    const volume = async () => (await remote.entityStates())[LIVING]!.volume;
    const settled = async (value: number) => {
      await waitFor(() => core.output(LIVING_OUT)?.volume?.value === value);
      await delay(VOLUME_RECONCILE_DELAY_MS + 100);
    };
    t.is(await volume(), 63);

    let since = remote.events.length;
    t.is(await remote.command(LIVING, "volume", { volume: 100 }), 200);
    await settled(8);
    t.is(await remote.command(LIVING, "volume", { volume: 50 }), 200);
    await settled(4);
    t.deepEqual(
      core.requestsOf("change_volume").map((r) => r.body.value),
      [8, 4]
    );

    // 4 -> 8: the comfort limit is 6, the shown value never jumps back
    for (let i = 0; i < 5; i++) {
      t.is(await remote.command(LIVING, "volume_up"), 200);
    }
    await settled(8);
    const volumes = remote
      .entityChanges(LIVING, since)
      .map((a) => a.volume)
      .filter((v) => v !== undefined);
    t.deepEqual([...new Set(volumes)], [100, 50, 63, 75, 88]);
    t.is(await volume(), 100);

    // a volume above the limit, e.g. set on the device
    since = remote.events.length;
    core.changeZone(LIVING, (zone) => (zone.outputs[0]!.volume!.value = 10));
    await delay(100);
    t.deepEqual(remote.entityChanges(LIVING, since), []);
  }
);

test.serial("volume control with 0.1 dB steps and limits: the slider sends valid values", async (t) => {
  const zones = defaultZones();
  Object.assign(zones[0]!.outputs[0]!.volume!, {
    min: -99.9,
    max: -10,
    value: -42.5,
    step: 0.1,
    hard_limit_min: -50,
    hard_limit_max: -10,
    soft_limit: -25
  });
  const { core, remote } = await start(t, { zones });
  for (const volume of [0, 33, 50, 100]) {
    const since = remote.events.length;
    t.is(await remote.command(LIVING, "volume", { volume }), 200);
    await remote.waitForAttributes(LIVING, (a) => a.volume === volume, { since });
    await delay(50);
  }
  t.deepEqual(
    core.requestsOf("change_volume").map((r) => r.body.value),
    [-50, -36.8, -30, -10]
  );
});

/** Change the volume control of an output in the audio settings of Roon: the zone is removed and added again. */
async function changeVolumeControl(core: FakeRoonCore, zoneId: string, volume: Volume | undefined) {
  const zone = structuredClone(core.zone(zoneId)!);
  core.removeZone(zoneId);
  await delay(20);
  zone.outputs[0]!.volume = volume;
  core.addZone(zone);
}

const volumeFeaturesOf = (features: string[]) => features.filter((f) => f === "volume" || f === "volume_up_down");

test.serial("a volume control which is added after the setup is offered on the Remote", async (t) => {
  const zones = defaultZones();
  const volume = zones[1]!.outputs[0]!.volume!;
  zones[1]!.outputs[0]!.volume = undefined;
  const { core, driver, remote } = await start(t, { zones });
  const features = async () =>
    volumeFeaturesOf((await remote.availableEntities()).find((e) => e.entity_id === KITCHEN)!.features as string[]);
  t.deepEqual(await features(), []);
  // the Remote might still send volume commands, e.g. in a sequence: they are ignored
  t.is(await remote.command(KITCHEN, "volume_up"), 200);
  t.is(await remote.command(KITCHEN, "volume", { volume: 30 }), 200);
  t.is(core.requestsOf("change_volume").length, 0);

  // fixed volume -> device volume
  const since = remote.events.length;
  await changeVolumeControl(core, KITCHEN, volume);
  const event = await remote.waitForEvent((e) => e.msg === "entity_available", { since });
  t.is(event.msg_data.entity_id, KITCHEN);
  t.deepEqual(volumeFeaturesOf(event.msg_data.features), ["volume", "volume_up_down"]);
  // all other features are kept
  t.true(event.msg_data.features.includes("browse_media"));
  t.deepEqual(await features(), ["volume", "volume_up_down"]);
  t.is((await remote.entityStates())[KITCHEN]!.volume, 20);
  t.is(await remote.command(KITCHEN, "volume_up"), 200);

  // stored for the next start, with the same IDs
  const record = driver.readConfig()[KITCHEN]!;
  t.is(record.outputs[0]!.output_id, KITCHEN_OUT);
  t.is(record.outputs[0]!.volume?.type, "number");
  await delay(2 * VOLUME_CONTROL_CHECK_MS);
  t.is(remote.events.slice(since).filter((e) => e.msg === "entity_available").length, 1);
});

test.serial("a volume control which Roon doesn't report with the added zone is found", async (t) => {
  const { core, remote } = await start(t);
  const dsp: Volume = { type: "db", min: -80, max: 0, value: -20, step: 1, is_muted: false };

  // device volume -> DSP volume: the zone is added without volume, no event is sent when the output has it
  const since = remote.events.length;
  await changeVolumeControl(core, KITCHEN, undefined);
  core.output(KITCHEN_OUT)!.volume = dsp;

  await remote.waitForAttributes(KITCHEN, (a) => a.volume === 75, { since });
  // commands work without another event of Roon
  t.is(await remote.command(KITCHEN, "volume", { volume: 50 }), 200);
  await waitFor(() => core.output(KITCHEN_OUT)?.volume?.value === -40);
  // the entity has a volume before and after the change: the Remote is not bothered with the time in between
  t.false(remote.events.slice(since).some((e) => e.msg === "entity_available"));
});

test.serial(
  "the volume features are removed if the output has no volume control anymore, or only + and -",
  async (t) => {
    const { core, driver, remote } = await start(t);

    let since = remote.events.length;
    await changeVolumeControl(core, KITCHEN, undefined);
    let event = await remote.waitForEvent((e) => e.msg === "entity_available", { since });
    t.deepEqual(volumeFeaturesOf(event.msg_data.features), []);
    t.is(driver.readConfig()[KITCHEN]!.outputs[0]!.volume, undefined);

    since = remote.events.length;
    await changeVolumeControl(core, KITCHEN, { type: "incremental" });
    event = await remote.waitForEvent((e) => e.msg === "entity_available", { since });
    t.deepEqual(volumeFeaturesOf(event.msg_data.features), ["volume_up_down"]);

    // an output which is offline keeps its volume control
    since = remote.events.length;
    core.removeZone(LIVING);
    await delay(2 * VOLUME_CONTROL_CHECK_MS);
    t.false(remote.events.slice(since).some((e) => e.msg === "entity_available"));
    t.is(driver.readConfig()[LIVING]!.outputs[0]!.volume?.type, "number");
  }
);

test.serial("a volume control which was added while the driver was not running is offered on the Remote", async (t) => {
  const configured = defaultZones();
  configured[1]!.outputs[0]!.volume = undefined;
  const { remote } = await start(t, { configured });
  const event = await remote.waitForEvent((e) => e.msg === "entity_available");
  t.is(event.msg_data.entity_id, KITCHEN);
  t.deepEqual(volumeFeaturesOf(event.msg_data.features), ["volume", "volume_up_down"]);
});

test.serial("a new output which gets its volume control late is stored with it", async (t) => {
  const { core, driver, remote } = await start(t);
  const since = remote.events.length;
  const bedroom = createZone("bedroom", "Bedroom");
  const volume = bedroom.outputs[0]!.volume;
  bedroom.outputs[0]!.volume = undefined;
  core.addZone(bedroom);
  core.output("1701bedroom")!.volume = volume;

  await remote.waitForEvent((e) => e.msg === "entity_available" && e.msg_data.features.includes("volume"), { since });
  await remote.request("subscribe_events", { entity_ids: ["1701bedroom"] });
  await waitFor(() => driver.readConfig()["1701bedroom"] !== undefined);
  t.is(driver.readConfig()["1701bedroom"]!.outputs[0]!.volume?.type, "number");
});

test.serial("the setup updates the volume features of an existing entity", async (t) => {
  const configured = defaultZones();
  configured[1]!.outputs[0]!.volume = undefined;
  const { remote } = await start(t, { configured });
  // before the driver checks it by itself
  await runSetup(remote, { reconfigure: true });
  const entity = (await remote.availableEntities()).find((e) => e.entity_id === KITCHEN)!;
  t.deepEqual(volumeFeaturesOf(entity.features as string[]), ["volume", "volume_up_down"]);
});

test.serial("toggle switches off an amplifier which is on, but not playing", async (t) => {
  const zones = defaultZones();
  zones[0]!.state = "stopped";
  zones[0]!.outputs[0]!.source_controls = [
    { control_key: "amp", display_name: "Amplifier", supports_standby: true, status: "selected" }
  ];
  const { core, remote } = await start(t, { zones });
  t.is((await remote.entityStates())[LIVING]!.state, "STANDBY");

  t.is(await remote.command(LIVING, "toggle"), 200);
  t.is(core.requestsOf("standby").length, 1);
  t.is(core.requestsOf("convenience_switch").length, 0);
  // the reported status is used for the next one
  core.changeZone(LIVING, (zone) => (zone.outputs[0]!.source_controls![0]!.status = "standby"));
  await delay(100);
  t.is(await remote.command(LIVING, "toggle"), 200);
  t.is(core.requestsOf("standby").length, 1);
  t.is(core.requestsOf("convenience_switch").length, 1);
});

test.serial("on and off use the standby control of the output, or play and stop without one", async (t) => {
  const zones = defaultZones();
  zones[0]!.outputs[0]!.source_controls = [
    { control_key: "amp", display_name: "Amplifier", supports_standby: true, status: "selected" }
  ];
  const { core, remote } = await start(t, { zones });

  let since = remote.events.length;
  t.is(await remote.command(LIVING, "off"), 200);
  await remote.waitForState(LIVING, "OFF", { since });
  t.deepEqual(core.requestsOf("standby").at(-1)?.body, { output_id: LIVING_OUT, control_key: "amp" });

  since = remote.events.length;
  t.is(await remote.command(LIVING, "on"), 200);
  await remote.waitForState(LIVING, "PLAYING", { since });
  t.deepEqual(core.requestsOf("convenience_switch").at(-1)?.body, { output_id: LIVING_OUT, control_key: "amp" });

  // no standby control: stop and play
  core.changeZone(KITCHEN, (zone) => {
    zone.now_playing = nowPlayingTrack("Harvest", "Neil Young", "Harvest", 191) as Zone["now_playing"];
    zone.state = "playing";
  });
  t.is(await remote.command(KITCHEN, "off"), 200);
  t.deepEqual(core.requestsOf("control").at(-1)?.body, { zone_or_output_id: KITCHEN_OUT, control: "stop" });
  t.is(await remote.command(KITCHEN, "on"), 200);
  t.deepEqual(core.requestsOf("control").at(-1)?.body, { zone_or_output_id: KITCHEN_OUT, control: "play" });
});

test.serial("grouped zones: both entities stay available and keep their own volume", async (t) => {
  const { core, remote } = await start(t);
  const muteRequests = core.requestsOf("mute").length;

  let since = remote.events.length;
  core.groupOutputs([LIVING_OUT, KITCHEN_OUT]);
  // the kitchen joins the playback of the living room
  const kitchen = await remote.waitForState(KITCHEN, "PLAYING", { since });
  t.is(kitchen.media_title, "Heart of Gold");
  await delay(50);
  t.false(remote.entityChanges(LIVING, since).some((a) => a.state === "UNAVAILABLE"));
  t.false(remote.entityChanges(KITCHEN, since).some((a) => a.state === "UNAVAILABLE"));
  let states = await remote.entityStates();
  t.is(states[LIVING]!.volume, 40);
  t.is(states[KITCHEN]!.volume, 20);

  // volume of one member
  since = remote.events.length;
  t.is(await remote.command(KITCHEN, "volume", { volume: 30 }), 200);
  await waitFor(() => core.output(KITCHEN_OUT)?.volume?.value === 30);
  t.is(core.output(LIVING_OUT)?.volume?.value, 40);

  // without the group volume setting, volume steps and mute only change the output of the entity
  t.is(await remote.command(KITCHEN, "volume_up"), 200);
  await waitFor(() => core.output(KITCHEN_OUT)?.volume?.value === 31);
  t.is(await remote.command(KITCHEN, "mute"), 200);
  t.deepEqual(
    core
      .requestsOf("mute")
      .slice(muteRequests)
      .map((r) => r.body),
    [{ output_id: KITCHEN_OUT, how: "mute" }]
  );
  await delay(50);
  t.is(core.output(LIVING_OUT)?.volume?.value, 40);

  // playback control of any member acts on the group
  since = remote.events.length;
  t.is(await remote.command(KITCHEN, "play_pause"), 200);
  await remote.waitForState(LIVING, "PAUSED", { since });
  await remote.waitForState(KITCHEN, "PAUSED", { since });

  since = remote.events.length;
  core.ungroupOutputs([KITCHEN_OUT]);
  await remote.waitForAttributes(
    KITCHEN,
    (attr) => Array.isArray(attr.group_members) && attr.group_members.length === 0,
    { since }
  );
  await delay(50);
  t.false(remote.entityChanges(LIVING, since).some((a) => a.state === "UNAVAILABLE"));
  states = await remote.entityStates();
  // both keep the queue and the paused state of the group
  t.is(states[LIVING]!.state, "PAUSED");
  t.is(states[KITCHEN]!.state, "PAUSED");
  t.is(states[KITCHEN]!.volume, 31);
});

test.serial("grouped zones with the group volume setting: volume steps and mute change all outputs", async (t) => {
  const { core, remote } = await start(t, { settings: { group_volume: true } });

  let since = remote.events.length;
  core.groupOutputs([LIVING_OUT, KITCHEN_OUT]);
  await remote.waitForState(KITCHEN, "PLAYING", { since });

  since = remote.events.length;
  t.is(await remote.command(KITCHEN, "volume_up"), 200);
  await waitFor(() => core.output(LIVING_OUT)?.volume?.value === 41 && core.output(KITCHEN_OUT)?.volume?.value === 21);
  // each entity shows the volume of its own output
  await remote.waitForAttributes(KITCHEN, (a) => a.volume === 21, { since });
  await remote.waitForAttributes(LIVING, (a) => a.volume === 41, { since });

  t.is(await remote.command(LIVING, "mute"), 200);
  t.deepEqual(
    core
      .requestsOf("mute")
      .map((r) => r.body)
      .sort((a, b) => String(a.output_id).localeCompare(String(b.output_id))),
    [
      { output_id: KITCHEN_OUT, how: "mute" },
      { output_id: LIVING_OUT, how: "mute" }
    ]
  );

  // the volume slider only changes the output of the entity
  t.is(await remote.command(LIVING, "volume", { volume: 60 }), 200);
  await waitFor(() => core.output(LIVING_OUT)?.volume?.value === 60);
  await delay(50);
  t.is(core.output(KITCHEN_OUT)?.volume?.value, 21);

  // ungrouped: only the own output again
  since = remote.events.length;
  core.ungroupOutputs([KITCHEN_OUT]);
  await remote.waitForAttributes(
    KITCHEN,
    (attr) => Array.isArray(attr.group_members) && attr.group_members.length === 0,
    { since }
  );
  t.is(await remote.command(KITCHEN, "volume_down"), 200);
  await waitFor(() => core.output(KITCHEN_OUT)?.volume?.value === 20);
  await delay(50);
  t.is(core.output(LIVING_OUT)?.volume?.value, 60);
});

test.serial("a zone going offline becomes unavailable and recovers when it is back", async (t) => {
  const { core, remote } = await start(t);
  const kitchen = structuredClone(core.zone(KITCHEN)!);

  let since = remote.events.length;
  core.removeZone(KITCHEN);
  await remote.waitForState(KITCHEN, "UNAVAILABLE", { since });
  t.is(await remote.command(KITCHEN, "play_pause"), 503);
  // only one event, also if other zones change
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED", { since });
  t.is(remote.entityChanges(KITCHEN, since).length, 1);

  since = remote.events.length;
  core.addZone(kitchen);
  await remote.waitForState(KITCHEN, "STANDBY", { since });
});

test.serial("a configured zone which doesn't exist in Roon is unavailable", async (t) => {
  const zones = defaultZones();
  const { remote } = await start(t, { zones: [zones[0]!], configured: zones });

  await remote.waitForState(LIVING, "PLAYING");
  // no event required: the entity is unavailable from the start
  const states = await remote.entityStates();
  t.is(states[KITCHEN]!.state, "UNAVAILABLE");
  t.is(states[LIVING]!.state, "PLAYING");
  t.is(await remote.command(KITCHEN, "play_pause"), 503);
});

test.serial("losing the Roon Core makes all entities unavailable until it is back", async (t) => {
  const { core, remote } = await start(t);

  let since = remote.events.length;
  core.dropConnections();
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });
  await remote.waitForState(KITCHEN, "UNAVAILABLE", { since });

  // the driver reconnects, subscribes again and restores the entity states
  await remote.waitForState(LIVING, "PLAYING", { since });
  await remote.waitForState(KITCHEN, "STANDBY", { since });
  t.is(core.requestsOf("subscribe_zones").length, 2);

  since = remote.events.length;
  t.is(await remote.command(LIVING, "play_pause"), 200);
  await remote.waitForState(LIVING, "PAUSED", { since });
});

test.serial("Remote standby disconnects from Roon, wake-up reconnects", async (t) => {
  const { core, remote } = await start(t);

  let since = remote.events.length;
  remote.sendEvent("enter_standby");
  await waitFor(() => core.connections === 0);
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });
  await delay(100);
  t.is(core.connections, 0, "must not reconnect during standby");

  since = remote.events.length;
  remote.sendEvent("exit_standby");
  await remote.waitForState(LIVING, "PLAYING", { since });
  await remote.waitForState(KITCHEN, "STANDBY", { since });
  t.is(core.connections, 1);

  // rapid standby changes, as during a short wake-up
  for (let i = 0; i < 5; i++) {
    remote.sendEvent("enter_standby");
    remote.sendEvent("exit_standby");
  }
  remote.sendEvent("connect");
  since = remote.events.length;
  await waitFor(() => core.connections === 1);
  await delay(200);
  t.is(core.connections, 1);
  t.is(await remote.command(LIVING, "play_pause"), 200);
  await remote.waitForState(LIVING, "PAUSED", { since });
});

test.serial("the device state reports if the Roon Core is paired", async (t) => {
  const { core, remote } = await start(t);
  const deviceStates = (since = 0) =>
    remote.events
      .slice(since)
      .filter((e) => e.msg === "device_state")
      .map((e) => e.msg_data.state);
  const waitForDeviceState = (state: string, since: number) =>
    remote.waitForEvent((e) => e.msg === "device_state" && e.msg_data.state === state, { since });

  await waitForDeviceState("CONNECTED", 0);
  t.is((await remote.request("get_device_state")).msg_data.state, "CONNECTED");

  // the Roon Core is lost and comes back
  let since = remote.events.length;
  core.dropConnections();
  await waitForDeviceState("CONNECTING", since);
  await waitForDeviceState("CONNECTED", since);
  t.deepEqual(deviceStates(since), ["CONNECTING", "CONNECTED"]);

  // the Remote always gets an answer to its connect request
  since = remote.events.length;
  remote.sendEvent("connect");
  await waitForDeviceState("CONNECTED", since);

  // nothing is sent during standby: the Roon connection is closed on purpose
  since = remote.events.length;
  remote.sendEvent("enter_standby");
  await waitFor(() => core.connections === 0);
  await delay(100);
  t.deepEqual(deviceStates(since), []);
  remote.sendEvent("exit_standby");
  await waitForDeviceState("CONNECTED", since);
  t.deepEqual(deviceStates(since), ["CONNECTING", "CONNECTED"]);

  since = remote.events.length;
  remote.sendEvent("disconnect");
  await waitForDeviceState("DISCONNECTED", since);
  core.dropConnections();
  await waitFor(() => core.requestsOf("subscribe_zones").length === 4);
  await delay(50);
  t.deepEqual(deviceStates(since), ["DISCONNECTED"]);
});

test.serial("the device state is connecting while no Roon Core is paired", async (t) => {
  const { core, remote } = await start(t, { authorized: false, ready: false });

  await remote.waitForEvent((e) => e.msg === "device_state");
  t.is(remote.events.find((e) => e.msg === "device_state")?.msg_data.state, "CONNECTING");
  t.is((await remote.request("get_device_state")).msg_data.state, "CONNECTING");
  t.is((await remote.entityStates())[LIVING]!.state, "UNAVAILABLE");

  // the user enables the extension in Roon
  core.authorize();
  await remote.waitForEvent((e) => e.msg === "device_state" && e.msg_data.state === "CONNECTED");
  await remote.waitForState(LIVING, "PLAYING");
});

test.serial("entity states are sent again when the Remote subscribes", async (t) => {
  const { driver, remote } = await start(t);

  const second = await RemoteClient.connectAndSubscribe(driver.port, [LIVING]);
  t.teardown(() => second.close());
  const living = await second.waitForState(LIVING, "PLAYING");
  t.is(living.media_title, "Heart of Gold");
  t.is(living.volume, 40);
  // the full attribute set, not only changes
  t.true(Object.keys(living).length >= 12);
  t.truthy(remote);
});

test.serial("media browsing with item keys", async (t) => {
  const { remote } = await start(t);
  const browse = async (mediaId?: string, mediaType?: string, paging = { page: 1, limit: 10 }) => {
    const response = await remote.request("browse_media", {
      entity_id: LIVING,
      media_id: mediaId,
      media_type: mediaType,
      paging
    });
    t.is(response.code, 200);
    t.is(response.msg, "media_browse");
    return response.msg_data;
  };
  const item = (result: { media: { items: Record<string, unknown>[] } }, title: string) => {
    const found = result.media.items.find((i) => i.title === title);
    t.truthy(found, `item ${title}`);
    return found as Record<string, string>;
  };

  const root = await browse();
  // Settings is not shown, the play queue is offered first
  t.deepEqual(
    root.media.items.map((i: Record<string, unknown>) => i.title),
    ["Queue", "Library", "Playlists", "My Live Radio", "Genres"]
  );
  t.is(item(root, "Library").can_browse as unknown, true);
  t.is(item(root, "Library").can_play as unknown, false);

  const library = await browse(item(root, "Library").media_id, item(root, "Library").media_type);
  // paging: the Remote browses the same item again with another page
  const page2 = await browse(item(library, "Albums").media_id, item(library, "Albums").media_type, {
    page: 2,
    limit: 2
  });
  t.deepEqual(
    page2.media.items.map((i: Record<string, unknown>) => i.title),
    ["-"]
  );
  t.is(page2.pagination.count, 3);

  const albums = await browse(item(library, "Albums").media_id, item(library, "Albums").media_type);
  t.is(albums.pagination.count, 3);
  // an album without a title gets a placeholder: the browse result must stay valid
  t.deepEqual(
    albums.media.items.map((i: Record<string, unknown>) => i.title),
    ["Harvest", "AC/DC Live", "-"]
  );

  // the play actions of an album are not listed
  const harvest = await browse(item(albums, "Harvest").media_id, item(albums, "Harvest").media_type);
  t.deepEqual(
    harvest.media.items.map((i: Record<string, unknown>) => i.title),
    ["Out on the Weekend", "Harvest", "Heart of Gold"]
  );

  // an item of a higher level can still be browsed
  const radio = await browse(item(root, "My Live Radio").media_id, item(root, "My Live Radio").media_type);
  t.is(item(radio, "BBC Radio 4").subtitle, "London");
  // a radio station without a location has no subtitle: an empty string is not valid
  t.false("subtitle" in item(radio, "Radio Paradise"));
  t.is(item(radio, "Radio Paradise").can_play as unknown, true);
  t.is(item(radio, "Radio Paradise").can_browse as unknown, false);

  // the item keys of a list are no longer valid once Roon has left it
  const response = await remote.request("browse_media", {
    entity_id: LIVING,
    media_id: item(harvest, "Harvest").media_id,
    media_type: item(harvest, "Harvest").media_type,
    paging: { page: 1, limit: 10 }
  });
  t.is(response.code, 400);
});

test.serial("media browsing: items of all loaded pages can be played and browsed", async (t) => {
  const { core, remote } = await start(t);
  const tracks = Array.from({ length: 50 }, (_, i) => ({
    title: `Track ${i + 1}`,
    hint: "action_list" as const,
    length: 200,
    children: [{ title: "Play Now", hint: "action" as const }]
  }));
  core.library.children!.find((c) => c.title === "Playlists")!.children = [
    { title: "Long", hint: "list", children: tracks }
  ];
  type Item = Record<string, string>;
  const browse = async (item?: Item, page = 1) => {
    const response = await remote.request("browse_media", {
      entity_id: LIVING,
      media_id: item?.media_id,
      media_type: item?.media_type,
      paging: { page, limit: 20 }
    });
    t.is(response.code, 200);
    return response.msg_data.media.items as Item[];
  };
  const play = (item: Item) =>
    remote.command(LIVING, "play_media", { media_id: item.media_id, media_type: item.media_type });

  const playlists = await browse((await browse()).find((i) => i.title === "Playlists"));
  const page1 = await browse(playlists[0], 1);
  const page2 = await browse(playlists[0], 2);
  t.is(await play(page1[4]!), 200);
  // continue scrolling after playing, then use items of all pages
  const page3 = await browse(playlists[0], 3);
  t.is(page3[0]!.title, "Track 41");
  t.is(await play(page1[5]!), 200);
  t.is(await play(page2[5]!), 200);
  t.is(await play(page3[5]!), 200);
  t.deepEqual(
    core.played.map((p) => p.path.at(-2)),
    ["Track 5", "Track 6", "Track 26", "Track 46"]
  );
});

test.serial("media browsing: another live radio station can be played from the same list", async (t) => {
  const { core, remote } = await start(t);
  const browse = async (mediaId?: string) =>
    (await remote.request("browse_media", { entity_id: LIVING, media_id: mediaId, paging: { page: 1, limit: 20 } }))
      .msg_data.media.items as Record<string, string>[];
  const radio = (await browse()).find((i) => i.title === "My Live Radio")!;
  const stations = await browse(radio.media_id);

  for (const station of [...stations, ...stations]) {
    const params = { media_id: station.media_id, media_type: station.media_type };
    t.is(await remote.command(LIVING, "play_media", params), 200);
  }
  const titles = ["Radio Paradise", "BBC Radio 4"];
  t.deepEqual(
    core.played.map((p) => p.path.at(-1)),
    [...titles, ...titles]
  );
});

test.serial("media browsing: tags can be played by item key and by path", async (t) => {
  const { core, remote } = await start(t);
  const library = core.library.children!.find((c) => c.title === "Library")!;
  const albums = library.children!.find((c) => c.title === "Albums")!.children!;
  library.children!.push({ title: "Tags", hint: "list", children: [tag("Favorites", [albums[0]!])] });
  const browse = async (item?: Record<string, string>) =>
    (
      await remote.request("browse_media", {
        entity_id: LIVING,
        media_id: item?.media_id,
        media_type: item?.media_type,
        paging: { page: 1, limit: 20 }
      })
    ).msg_data.media.items as Record<string, string>[];
  const child = async (title: string, parent?: Record<string, string>) =>
    (await browse(parent)).find((i) => i.title === title)!;

  const favorites = await child("Favorites", await child("Tags", await child("Library")));
  // the play action is not listed
  t.deepEqual(
    (await browse(favorites)).map((i) => i.title),
    ["Harvest"]
  );
  const play = (mediaId: string, mediaType?: string) =>
    remote.command(LIVING, "play_media", { media_id: mediaId, media_type: mediaType });
  // Roon only has the actions "Shuffle" and "Start Radio" for a tag: it's not played instead of adding it to the queue
  for (const action of ["ADD_TO_QUEUE", "PLAY_NEXT"]) {
    const params = { media_id: favorites.media_id, media_type: favorites.media_type, action };
    t.is(await remote.command(LIVING, "play_media", params), 404);
  }
  t.is(core.played.length, 0);

  t.is(await play(favorites.media_id!, favorites.media_type), 200);
  t.is(await play("Library/Tags/Favorites"), 200);
  // a stored path of the play action itself
  t.is(await play("Library/Tags/Favorites/Play Tag"), 200);
  t.deepEqual(
    core.played.map((p) => p.path.slice(-3)),
    Array(3).fill(["Favorites", "Play Tag", "Shuffle"])
  );
});

test.serial("media browsing: loaded items after a reconnect and after a restart of the Core", async (t) => {
  const { core, remote } = await start(t);
  const radio = core.library.children!.find((c) => c.title === "My Live Radio")!;
  radio.children = Array.from({ length: 45 }, (_, i) => ({ title: `Station ${i + 1}`, hint: "action" as const }));
  const request = (mediaId?: string, page = 1) =>
    remote.request("browse_media", { entity_id: LIVING, media_id: mediaId, paging: { page, limit: 20 } });
  const browse = async (mediaId?: string, page = 1) =>
    (await request(mediaId, page)).msg_data.media.items as Record<string, string>[];
  const play = (item: Record<string, string>) =>
    remote.command(LIVING, "play_media", { media_id: item.media_id, media_type: item.media_type });
  const reconnect = async (disconnect: () => void) => {
    const since = remote.events.length;
    disconnect();
    await remote.waitForState(LIVING, "UNAVAILABLE", { since });
    await remote.waitForAttributes(LIVING, (a) => a.state !== "UNAVAILABLE", { since: remote.events.length });
  };

  const listId = (await browse()).find((i) => i.title === "My Live Radio")!.media_id;
  const page1 = await browse(listId);
  await reconnect(() => core.dropConnections());
  const page2 = await browse(listId, 2);
  t.is(await play(page1[2]!), 200);
  t.is(await play(page2[2]!), 200);
  t.deepEqual(
    core.played.map((p) => p.path.at(-1)),
    ["Station 3", "Station 23"]
  );

  await reconnect(() => core.simulateRestart());
  t.is(await play(page1[3]!), 400);
  t.is((await request(listId, 2)).code, 400);
  t.is(core.played.length, 2);
});

test.serial("media browsing: two Remotes can browse with different entities at the same time", async (t) => {
  const { core, driver, remote } = await start(t);
  const second = await RemoteClient.connectAndSubscribe(driver.port, [KITCHEN]);
  t.teardown(() => second.close());
  const browse = async (client: RemoteClient, entityId: string, item?: Record<string, string>) => {
    const response = await client.request("browse_media", {
      entity_id: entityId,
      media_id: item?.media_id,
      media_type: item?.media_type,
      paging: { page: 1, limit: 20 }
    });
    t.is(response.code, 200);
    return response.msg_data.media.items as Record<string, string>[];
  };
  const find = (items: Record<string, string>[], title: string) => items.find((i) => i.title === title)!;
  const play = (client: RemoteClient, entityId: string, item: Record<string, string>) =>
    client.command(entityId, "play_media", { media_id: item.media_id, media_type: item.media_type });

  const library = await browse(remote, LIVING, find(await browse(remote, LIVING), "Library"));
  const tracks = await browse(remote, LIVING, find(library, "Tracks"));
  const stations = await browse(second, KITCHEN, find(await browse(second, KITCHEN), "My Live Radio"));

  t.is(await play(remote, LIVING, find(tracks, "Thunderstruck")), 200);
  t.is(await play(second, KITCHEN, find(stations, "BBC Radio 4")), 200);
  t.is(await play(remote, LIVING, find(tracks, "Heart of Gold")), 200);
  t.deepEqual(
    core.played.map((p) => p.path.at(p.path.at(-1) === "Play Now" ? -2 : -1)),
    ["Thunderstruck", "BBC Radio 4", "Heart of Gold"]
  );
});

test.serial("a long play queue is only loaded up to the requested page", async (t) => {
  const zones = defaultZones();
  zones[0]!.queue_items_remaining = 1200;
  const { core, remote } = await start(t, { zones });
  core.queues.set(
    LIVING,
    Array.from({ length: 1200 }, (_, i) => queueItem(i + 1, `Track ${i + 1}`, "Artist", "Album", 200))
  );
  const page = async (page: number, limit: number) => {
    const { code, msg_data: data } = await remote.request("browse_media", {
      entity_id: LIVING,
      media_id: "queue",
      media_type: "queue",
      paging: { page, limit }
    });
    t.is(code, 200);
    const titles = data.media.items.map((item: Record<string, unknown>) => item.title);
    return { first: titles[0], last: titles.at(-1), loaded: titles.length, count: data.pagination.count };
  };
  const requested = () => core.requestsOf("subscribe_queue").map((r) => r.body.max_item_count);

  t.deepEqual(await page(1, 20), { first: "Track 1", last: "Track 20", loaded: 20, count: 500 });
  t.deepEqual(await page(3, 20), { first: "Track 41", last: "Track 60", loaded: 20, count: 500 });
  // only the first 500 items are offered
  t.deepEqual(await page(17, 30), { first: "Track 481", last: "Track 500", loaded: 20, count: 500 });
  t.deepEqual(await page(18, 30), { first: undefined, last: undefined, loaded: 0, count: 500 });
  t.deepEqual(requested(), [20, 60, 500]);
});

test.serial("the play queue can be browsed and playback continued from a queue item", async (t) => {
  const { core, remote } = await start(t);
  core.queues.set(LIVING, [
    queueItem(11, "Heart of Gold", "Neil Young", "Harvest", 187),
    queueItem(12, "Old Man", "Neil Young", "Harvest", 204),
    queueItem(13, "", "", "", 0),
    queueItem(14, "Thunderstruck", "AC/DC", "AC/DC Live", 292)
  ]);
  const browse = async (entityId: string, mediaId?: string, mediaType?: string, paging = { page: 1, limit: 10 }) => {
    const response = await remote.request("browse_media", {
      entity_id: entityId,
      media_id: mediaId,
      media_type: mediaType,
      paging
    });
    t.is(response.code, 200);
    return response.msg_data;
  };

  // the queue is the first entry of the media browser
  const root = await browse(LIVING);
  const entry = root.media.items[0];
  t.like(entry, { media_id: "queue", title: "Queue", media_type: "queue", can_browse: true, can_play: false });
  t.is(root.pagination.count, 5);
  // only on the first page of the root, and not with path-based media IDs: queue items have no stable ID
  t.deepEqual((await browse(LIVING, undefined, undefined, { page: 2, limit: 10 })).media.items, []);
  const pathRoot = await remote.request("browse_media", {
    entity_id: LIVING,
    stable_ids: true,
    paging: { page: 1, limit: 10 }
  });
  t.false(pathRoot.msg_data.media.items.some((i: Record<string, unknown>) => i.title === "Queue"));

  const queue = await browse(LIVING, entry.media_id, entry.media_type);
  t.is(queue.media.title, "Queue");
  t.is(queue.pagination.count, 4);
  t.deepEqual(core.requestsOf("subscribe_queue").at(-1)?.body.zone_or_output_id, LIVING_OUT);
  t.like(queue.media.items[1], {
    media_id: "12",
    title: "Old Man",
    artist: "Neil Young",
    album: "Harvest",
    duration: 204,
    media_class: "track",
    media_type: "queue",
    can_play: true,
    can_browse: false
  });
  t.regex(queue.media.items[1].thumbnail, /\/api\/image\/img-queue-12\?/);
  // an item without metadata is still valid
  t.is(queue.media.items[2].title, "-");
  t.false("artist" in queue.media.items[2]);
  t.false("duration" in queue.media.items[2]);
  // the driver doesn't keep the subscription
  await waitFor(() => core.requestsOf("unsubscribe_queue").length === 1);

  const page2 = await browse(LIVING, "queue", "queue", { page: 2, limit: 3 });
  t.deepEqual(
    page2.media.items.map((i: Record<string, unknown>) => i.title),
    ["Thunderstruck"]
  );

  // play from here
  const since = remote.events.length;
  t.is(await remote.command(LIVING, "play_media", { media_id: "14", media_type: "queue" }), 200);
  t.deepEqual(core.requestsOf("play_from_here").at(-1)?.body, { zone_or_output_id: LIVING_OUT, queue_item_id: 14 });
  await remote.waitForAttributes(LIVING, (a) => a.media_title === "Thunderstruck", { since });

  // an empty queue, an outdated item and an invalid ID
  t.deepEqual((await browse(KITCHEN, "queue", "queue")).media.items, []);
  // Roon wouldn't answer the request for an item which is gone: the driver checks the queue first
  t.is(await remote.command(LIVING, "play_media", { media_id: "11", media_type: "queue" }), 404);
  t.is(await remote.command(LIVING, "play_media", { media_id: "abc", media_type: "queue" }), 400);
  t.is(core.requestsOf("play_from_here").length, 1);
});

test.serial("play media with an item key and with a path", async (t) => {
  const { core, remote } = await start(t);
  const browse = async (mediaId?: string, stableIds = false) => {
    const response = await remote.request("browse_media", {
      entity_id: KITCHEN,
      media_id: mediaId,
      stable_ids: stableIds,
      paging: { page: 1, limit: 10 }
    });
    t.is(response.code, 200);
    return response.msg_data.media.items as Record<string, string>[];
  };
  const find = (items: Record<string, string>[], title: string) => items.find((i) => i.title === title)!;

  // item keys
  const root = await browse();
  const library = await browse(find(root, "Library").media_id);
  const albums = await browse(find(library, "Albums").media_id);
  const album = find(albums, "Harvest");
  let since = remote.events.length;
  t.is(await remote.command(KITCHEN, "play_media", { media_id: album.media_id, media_type: album.media_type }), 200);
  t.deepEqual(core.played.at(-1), {
    zone_or_output_id: KITCHEN_OUT,
    path: ["Library", "Albums", "Harvest", "Play Album", "Play Now"]
  });
  await remote.waitForState(KITCHEN, "PLAYING", { since });

  // the play action is also used for item keys: nothing is played immediately
  for (const [action, title] of [
    ["ADD_TO_QUEUE", "Queue"],
    ["PLAY_NEXT", "Add Next"],
    ["PLAY_NOW", "Play Now"]
  ]) {
    const params = { media_id: album.media_id, media_type: album.media_type, action };
    t.is(await remote.command(KITCHEN, "play_media", params), 200);
    t.deepEqual(core.played.at(-1)?.path, ["Library", "Albums", "Harvest", "Play Album", title!]);
  }

  // paths: stable IDs which can be stored in a button mapping
  const pathRoot = await browse(undefined, true);
  t.is(find(pathRoot, "Library").media_id, "Library");
  const pathAlbums = await browse("Library/Albums", true);
  // a slash in a title is escaped
  t.is(find(pathAlbums, "AC/DC Live").media_id, "Library/Albums/AC\\/DC Live");

  t.is(await remote.command(KITCHEN, "play_media", { media_id: "Library/Albums/AC\\/DC Live" }), 200);
  t.deepEqual(core.played.at(-1)?.path, ["Library", "Albums", "AC/DC Live", "Play Album", "Play Now"]);
  // the old format with quotes is still accepted
  t.is(
    await remote.command(KITCHEN, "play_media", { media_id: 'Library/Albums/"AC/DC Live"', action: "ADD_TO_QUEUE" }),
    200
  );
  t.deepEqual(core.played.at(-1)?.path, ["Library", "Albums", "AC/DC Live", "Play Album", "Queue"]);
  t.is(await remote.command(KITCHEN, "play_media", { media_id: "Library/Albums/Harvest", action: "PLAY_NEXT" }), 200);
  t.deepEqual(core.played.at(-1)?.path, ["Library", "Albums", "Harvest", "Play Album", "Add Next"]);

  // a live radio station is an action: browsing its key starts playback
  since = remote.events.length;
  t.is(await remote.command(KITCHEN, "play_media", { media_id: "My Live Radio/Radio Paradise" }), 200);
  t.deepEqual(core.played.at(-1)?.path, ["My Live Radio", "Radio Paradise"]);
  await remote.waitForAttributes(KITCHEN, (a) => a.media_type === "radio", { since });

  t.is(await remote.command(KITCHEN, "play_media", { media_id: "Library/Albums/Nothing" }), 404);
  t.is(await remote.command(KITCHEN, "play_media", {}), 400);
  // an outdated item key
  t.is(await remote.command(KITCHEN, "play_media", { media_id: "9999:0", media_type: "library" }), 400);
});

test.serial("search: all results, limited to media classes, and playing a result", async (t) => {
  const { core, remote } = await start(t);
  const search = async (query: string, mediaClasses?: string[]) => {
    const response = await remote.request("search_media", {
      entity_id: LIVING,
      query,
      filter: mediaClasses ? { media_classes: mediaClasses } : undefined,
      paging: { page: 1, limit: 10 }
    });
    t.is(response.code, 200);
    t.is(response.msg, "media_search");
    return response.msg_data;
  };

  // "harvest" is an album and a track
  const all = await search("harvest");
  t.deepEqual(
    all.media.map((i: Record<string, unknown>) => i.title),
    ["Albums", "Tracks"]
  );

  const both = await search("harvest", ["track", "album"]);
  t.deepEqual(
    both.media.map((i: Record<string, unknown>) => [i.title, i.media_class]),
    [
      ["Harvest", "track"],
      ["Harvest", "album"]
    ]
  );

  const albums = await search("harvest", ["album"]);
  t.is(albums.pagination.count, 1);
  t.is(albums.media[0].title, "Harvest");
  t.is(albums.media[0].media_class, "album");
  t.is(albums.media[0].media_type, "search:album");

  // the album is still playable after a search in another media class and a search without a filter
  await search("heart", ["track"]);
  await search("young");
  t.is(
    await remote.command(LIVING, "play_media", {
      media_id: albums.media[0].media_id,
      media_type: albums.media[0].media_type
    }),
    200
  );
  t.deepEqual(core.played.at(-1)?.path, ["Albums", "Harvest", "Harvest", "Play Album", "Play Now"]);

  const nothing = await search("zzz");
  t.deepEqual(nothing.media, []);
  t.is(nothing.pagination.count, 0);
  t.deepEqual((await search("zzz", ["artist"])).media, []);
});

test.serial("invalid requests are answered with an error and don't stop the driver", async (t) => {
  const { remote } = await start(t);

  // Not covered: a browse request with page 0 isn't answered until the request handler fix of the integration
  // library is released (unfoldedcircle/integration-node-library#92).
  const requests: [string, unknown][] = [
    ["browse_media", { entity_id: LIVING, media_id: 42, paging: { page: 1, limit: 10 } }],
    ["browse_media", { entity_id: LIVING, media_id: "9999:1", media_type: "library", paging: { page: 1, limit: 10 } }],
    ["browse_media", { entity_id: LIVING, media_id: "No/Such/Path", stable_ids: true, paging: { page: 1, limit: 10 } }],
    ["browse_media", { paging: { page: 1, limit: 10 } }],
    ["search_media", { entity_id: LIVING, paging: { page: 1, limit: 10 } }],
    ["entity_command", { entity_id: LIVING }],
    ["entity_command", { entity_id: LIVING, cmd_id: "seek", params: { media_position: "abc" } }],
    ["entity_command", { entity_id: LIVING, cmd_id: "play_media", params: { media_id: 5 } }],
    ["no_such_request", {}]
  ];
  for (const [msg, data] of requests) {
    let code: number | string;
    try {
      code = (await remote.request(msg, data, 1500)).code;
    } catch {
      code = "no response";
    }
    t.true(typeof code === "number" && code >= 400 && code < 600, `${msg} ${JSON.stringify(data)}: ${code}`);
  }

  t.is(await remote.command(LIVING, "play_pause"), 200);
});

test.serial("setup offers the outputs of the Roon Core and creates an entity for each selected one", async (t) => {
  const { core, driver, remote } = await start(t, { configured: [], ready: false });
  // nothing configured yet. The outputs may already be offered as available entities once the Core is paired.
  t.deepEqual(driver.readConfig(), {});

  const setup = await runSetup(remote);
  t.is(setup.result.state, "OK");
  t.is(setup.title?.en, "Zones and settings");
  // the Roon Core is already paired: the user doesn't have to enable the extension
  t.deepEqual(
    setup.screens.map((s) => s.title),
    ["Zones and settings"]
  );
  // all outputs are preselected, sorted by name
  t.deepEqual(
    setup.zones.map((z) => [z.label.en, z.selected]),
    [
      ["Kitchen", true],
      ["Living Room", true]
    ]
  );

  // a new entity has the ID of its output
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN_OUT, LIVING_OUT].sort());
  const entities = await remote.availableEntities();
  t.deepEqual(entities.map((e) => e.entity_id).sort(), [KITCHEN_OUT, LIVING_OUT].sort());
  t.deepEqual(entities.find((e) => e.entity_id === LIVING_OUT)?.name, { en: "Living Room" });

  // the Remote subscribes to the new entities
  const since = remote.events.length;
  await remote.request("subscribe_events", { entity_ids: [LIVING_OUT, KITCHEN_OUT] });
  await remote.waitForState(LIVING_OUT, "PLAYING", { since });
  t.is(core.requestsOf("get_zones").length, 1);
  t.is(await remote.command(LIVING_OUT, "play_pause"), 200);
  await remote.waitForState(LIVING_OUT, "PAUSED", { since });
});

test.serial("setup with a deselected zone: no entity, not offered again, selectable in the next setup", async (t) => {
  const { core, driver, remote } = await start(t, { configured: [], ready: false });

  let setup = await runSetup(remote, { select: (zone) => zone.label.en !== "Kitchen" });
  t.is(setup.result.state, "OK");
  t.deepEqual(Object.keys(driver.readConfig()), [LIVING_OUT]);
  t.deepEqual(
    (await remote.availableEntities()).map((e) => e.entity_id),
    [LIVING_OUT]
  );

  // the deselected output is not offered as a new entity when Roon reports it again
  const since = remote.events.length;
  const kitchen = structuredClone(core.zone(KITCHEN)!);
  core.removeZone(KITCHEN);
  core.addZone(kitchen);
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await delay(100);
  t.false(remote.events.slice(since).some((e) => e.msg === "entity_available"));

  // the next setup offers it, not preselected
  setup = await runSetup(remote, { reconfigure: true, select: () => true });
  t.deepEqual(
    setup.zones.map((z) => [z.label.en, z.selected]),
    [
      ["Kitchen", false],
      ["Living Room", true]
    ]
  );
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN_OUT, LIVING_OUT].sort());
  t.is((await remote.availableEntities()).length, 2);
});

test.serial("reconfigure keeps the entity IDs of an existing configuration and zones which are offline", async (t) => {
  // an existing configuration: the entity IDs are zone IDs. The kitchen is switched off.
  const zones = defaultZones();
  const { driver, remote } = await start(t, { zones: [zones[0]!], configured: zones });
  await remote.waitForState(LIVING, "PLAYING");

  const setup = await runSetup(remote, { reconfigure: true });
  t.is(setup.result.state, "OK");
  t.deepEqual(
    setup.zones.map((z) => [z.label.en, z.selected]),
    [
      ["Kitchen (offline)", true],
      ["Living Room", true]
    ]
  );
  t.truthy(setup.zones[0]!.label.de);

  const config = driver.readConfig();
  t.deepEqual(Object.keys(config).sort(), [KITCHEN, LIVING].sort());
  t.is(config[LIVING]!.outputs[0]!.output_id, LIVING_OUT);
  t.is(config[KITCHEN]!.outputs[0]!.output_id, KITCHEN_OUT);
  t.deepEqual((await remote.availableEntities()).map((e) => e.entity_id).sort(), [KITCHEN, LIVING].sort());
  t.is(await remote.command(LIVING, "play_pause"), 200);
});

test.serial("a deselected zone of an existing configuration gets its entity ID back when selected again", async (t) => {
  const { driver, remote } = await start(t);

  await runSetup(remote, { reconfigure: true, select: (zone) => zone.label.en !== "Kitchen" });
  t.deepEqual(Object.keys(driver.readConfig()), [LIVING]);

  await runSetup(remote, { reconfigure: true, select: () => true });
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING].sort());
});

test.serial("a new Roon output is offered as an available entity and stored once the Remote uses it", async (t) => {
  const { core, driver, remote } = await start(t);
  const BEDROOM_OUT = "1701bedroom";

  // an endpoint is switched on
  let since = remote.events.length;
  core.addZone(createZone("bedroom", "Bedroom"));
  const available = await remote.waitForEvent((e) => e.msg === "entity_available", { since });
  t.is(available.msg_data.entity_id, BEDROOM_OUT);
  t.is(available.msg_data.entity_type, "media_player");
  t.deepEqual(available.msg_data.name, { en: "Bedroom" });
  t.true(available.msg_data.features.includes("volume"));
  t.deepEqual((await remote.availableEntities()).map((e) => e.entity_id).sort(), [BEDROOM_OUT, KITCHEN, LIVING].sort());
  // not stored yet, and the existing entities are not touched
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING].sort());

  // the user adds the entity on the Remote
  since = remote.events.length;
  await remote.request("subscribe_events", { entity_ids: [BEDROOM_OUT] });
  await remote.waitForState(BEDROOM_OUT, "STANDBY", { since });
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [BEDROOM_OUT, KITCHEN, LIVING].sort());
  t.is(await remote.command(BEDROOM_OUT, "volume", { volume: 10 }), 200);
  await waitFor(() => core.output(BEDROOM_OUT)?.volume?.value === 10);

  // it stays when the endpoint is switched off
  since = remote.events.length;
  core.removeZone("1601bedroom");
  await remote.waitForState(BEDROOM_OUT, "UNAVAILABLE", { since });
  t.false(remote.events.slice(since).some((e) => e.msg === "entity_removed"));
  t.is((await remote.availableEntities()).length, 3);
});

test.serial("a new Roon output which disappears before it is used is withdrawn", async (t) => {
  const { core, driver, remote } = await start(t);

  // e.g. a phone running the Roon app
  let since = remote.events.length;
  core.addZone(createZone("phone", "Phone"));
  await remote.waitForEvent((e) => e.msg === "entity_available" && e.msg_data.entity_id === "1701phone", { since });

  // losing the Roon Core doesn't withdraw it
  since = remote.events.length;
  core.dropConnections();
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });
  await remote.waitForState(LIVING, "PLAYING", { since });
  t.false(remote.events.slice(since).some((e) => e.msg === "entity_removed" || e.msg === "entity_available"));

  since = remote.events.length;
  core.removeZone("1601phone");
  const removed = await remote.waitForEvent((e) => e.msg === "entity_removed", { since });
  t.is(removed.msg_data.entity_id, "1701phone");
  t.is((await remote.availableEntities()).length, 2);
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING].sort());
});

test.serial("outputs which were missing at setup are offered when the driver connects to Roon", async (t) => {
  // only the living room was found by an earlier setup
  const zones = defaultZones();
  const { remote } = await start(t, { zones, configured: [zones[0]!] });

  const available = await remote.waitForEvent((e) => e.msg === "entity_available");
  t.is(available.msg_data.entity_id, KITCHEN_OUT);
  t.deepEqual((await remote.availableEntities()).map((e) => e.entity_id).sort(), [KITCHEN_OUT, LIVING].sort());
});

test.serial(
  "a zone which was a group at setup: the entity follows its first output, the others are offered",
  async (t) => {
    // configuration of an older version: one entity for a grouped zone
    const zones = defaultZones();
    const group = createZone("group", "Living Room + 1", { outputs: [zones[0]!.outputs[0]!, zones[1]!.outputs[0]!] });
    const { core, driver, remote } = await start(t, { zones, configured: [group], ready: false });
    const GROUP = group.zone_id;

    const state = await remote.waitForState(GROUP, "PLAYING");
    t.is(state.media_title, "Heart of Gold");
    t.is(state.volume, 40);
    const available = await remote.waitForEvent((e) => e.msg === "entity_available");
    t.is(available.msg_data.entity_id, KITCHEN_OUT);

    // setup keeps the entity and its ID
    const setup = await runSetup(remote, { reconfigure: true });
    t.deepEqual(
      setup.zones.map((z) => z.label.en),
      ["Kitchen", "Living Room"]
    );
    const config = driver.readConfig();
    t.deepEqual(Object.keys(config).sort(), [KITCHEN_OUT, GROUP].sort());
    t.is(config[GROUP]!.outputs[0]!.output_id, LIVING_OUT);
    t.is(await remote.command(GROUP, "play_pause"), 200);
    t.deepEqual(core.requestsOf("control").at(-1)?.body, { zone_or_output_id: LIVING_OUT, control: "playpause" });
  }
);

test.serial("setup is aborted if the user doesn't confirm", async (t) => {
  const { driver, remote } = await start(t, { configured: [], authorized: false, ready: false });

  const since = remote.events.length;
  await remote.request("setup_driver", { setup_data: {}, reconfigure: false });
  await remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.state === "WAIT_USER_ACTION", {
    since
  });
  await remote.request("set_driver_user_data", { confirm: false });
  const result = await remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.event_type === "STOP", {
    since
  });
  t.is(result.msg_data.state, "ERROR");
  t.deepEqual(driver.readConfig(), {});
});

test.serial("an existing configuration is kept if setup is aborted at the zone selection", async (t) => {
  const { driver, remote } = await start(t);

  const aborted = await runSetup(remote, {
    reconfigure: true,
    onScreen: (screen) => screen.title !== "Zones and settings"
  });
  t.is(aborted.result.state, "ABORTED");

  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING].sort());
  t.is((await remote.availableEntities()).length, 2);
  // a selection which arrives after the abort has no effect on the next setup
  const setup = await runSetup(remote, { reconfigure: true });
  t.is(setup.result.state, "OK");
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING].sort());
});

test.serial("setup tells the user to enable the extension and continues once it is enabled", async (t) => {
  const { core, driver, remote } = await start(t, {
    configured: [],
    authorized: false,
    pairingTimeoutMs: 300,
    ready: false
  });
  const userAction = (since: number) =>
    remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.state === "WAIT_USER_ACTION", { since });

  let since = remote.events.length;
  await remote.request("setup_driver", { setup_data: {}, reconfigure: false });
  const first = (await userAction(since)).msg_data.require_user_action.confirmation;
  t.is(first.title.en, "User action needed");
  t.truthy(first.title.de);
  t.truthy(first.image);

  // the user confirms without enabling the extension
  since = remote.events.length;
  await remote.request("set_driver_user_data", { confirm: true });
  const retry = (await userAction(since)).msg_data.require_user_action.confirmation;
  t.is(retry.title.en, "Extension not enabled");
  t.regex(retry.message1.en, /Roon Core was found/);
  t.truthy(retry.message1.de);

  since = remote.events.length;
  core.authorize();
  await remote.request("set_driver_user_data", { confirm: true });
  const selection = (await userAction(since)).msg_data.require_user_action.input;
  // info, two zones, and the settings
  t.is(selection.settings.length, 6);
  await remote.request("set_driver_user_data", { input_values: {} });
  const result = await remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.event_type === "STOP", {
    since
  });
  t.is(result.msg_data.state, "OK");
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN_OUT, LIVING_OUT].sort());
});

test.serial("setup fails with an authorization error if the extension is never enabled", async (t) => {
  const { remote } = await start(t, { configured: [], authorized: false, pairingTimeoutMs: 100, ready: false });

  const since = remote.events.length;
  await remote.request("setup_driver", { setup_data: {}, reconfigure: false });
  let events = since;
  // the first screen and two more attempts
  for (let attempt = 0; attempt < 3; attempt++) {
    await remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.state === "WAIT_USER_ACTION", {
      since: events
    });
    events = remote.events.length;
    await remote.request("set_driver_user_data", { confirm: true });
  }
  const result = await remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.event_type === "STOP", {
    since
  });
  t.is(result.msg_data.state, "ERROR");
  t.is(result.msg_data.error, "AUTHORIZATION_ERROR");
});

test.serial("setup tells the user if no Roon Core is found", async (t) => {
  const { remote } = await start(t, { configured: [], discoverable: false, pairingTimeoutMs: 100, ready: false });

  const setup = await runSetup(remote);
  t.deepEqual(
    setup.screens.map((s) => [s.kind, s.title]),
    [
      ["confirmation", "User action needed"],
      ["input", "No Roon Core found"],
      ["input", "No Roon Core found"]
    ]
  );
  // the user can enter the address of the Core
  const address = setup.screens[1]!.settings.find((s) => s.id === "address");
  t.is(address?.field.text?.value, "");
  t.is(setup.result.state, "ERROR");
  t.is(setup.result.error, "NOT_FOUND");
});

test.serial("a failed setup keeps the existing configuration", async (t) => {
  const { core, driver, remote } = await start(t);
  core.onRequest("transport", "get_zones", () => "NetworkError");

  const setup = await runSetup(remote, { reconfigure: true });
  t.is(setup.result.state, "ERROR");
  t.deepEqual(setup.zones, []);

  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING].sort());
  t.is((await remote.availableEntities()).length, 2);
  t.is(await remote.command(LIVING, "play_pause"), 200);
});

test.serial("setup without any Roon zone completes: zones are offered when they appear", async (t) => {
  const { core, driver, remote } = await start(t, { zones: [], configured: [], ready: false });

  const setup = await runSetup(remote);
  t.is(setup.result.state, "OK");
  t.deepEqual(setup.zones, []);
  t.deepEqual(driver.readConfig(), {});

  const since = remote.events.length;
  core.addZone(createZone("bedroom", "Bedroom"));
  await remote.waitForEvent((e) => e.msg === "entity_available" && e.msg_data.entity_id === "1701bedroom", { since });
});

// --- setup flow: configuration screen, actions and the Roon Core connection -------------------------------------

/** A second Roon Core, e.g. the user moved Roon Server to new hardware. Stopped after the test. */
async function startSecondCore(t: ExecutionContext, options: { authorized?: boolean } = {}): Promise<FakeRoonCore> {
  const core = new FakeRoonCore({
    coreId: "fake-core-2",
    displayName: "Second Core",
    zones: [createZone("office", "Office")],
    authorized: options.authorized
  });
  await core.start();
  t.teardown(() => core.stop());
  return core;
}

test.serial(
  "reconfigure shows the connection status and the actions, zones and settings skip the authorization",
  async (t) => {
    const { remote } = await start(t);

    const setup = await runSetup(remote, { reconfigure: true });
    t.is(setup.result.state, "OK");
    t.deepEqual(
      setup.screens.map((s) => s.title),
      ["Configuration", "Zones and settings"]
    );
    const configuration = setup.screens[0]!.settings;
    t.is(
      (configuration.find((s) => s.id === "status")!.field.label!.value as Record<string, string>).en,
      "Connected to the Roon Core *Fake Core*."
    );
    const action = configuration.find((s) => s.id === "action")!.field.dropdown!;
    t.is(action.value, "zones");
    t.deepEqual(
      (action.items as { id: string }[]).map((item) => item.id),
      ["zones", "core", "reset", "delete"]
    );
  }
);

test.serial("the settings are on the zones screen, stored and shown again in the next setup", async (t) => {
  const { driver, remote } = await start(t, { configured: [], ready: false });

  let setup = await runSetup(remote, { values: { volume_step: "3", group_volume: "true" } });
  t.is(setup.result.state, "OK");
  const volumeStep = setup.zonesSettings.find((s) => s.id === "volume_step")!.field.number!;
  t.is(volumeStep.value, 0);
  t.is(setup.zonesSettings.find((s) => s.id === "group_volume")!.field.checkbox!.value, false);
  t.like(driver.readSettings(), { volume_step: 3, group_volume: true });
  t.is(driver.driver.volumeStep, 3);
  t.true(driver.driver.groupVolume);

  setup = await runSetup(remote, { reconfigure: true });
  t.is(setup.zonesSettings.find((s) => s.id === "volume_step")!.field.number!.value, 3);
  t.is(setup.zonesSettings.find((s) => s.id === "group_volume")!.field.checkbox!.value, true);
  // submitting the screen unchanged keeps the settings
  t.like(driver.readSettings(), { volume_step: 3, group_volume: true });
});

test.serial("reset selects all zones with the default settings and keeps entity IDs and pairing", async (t) => {
  // the office is switched off: it stays configured
  const zones = defaultZones();
  const officeZone = createZone("office", "Office");
  const { core, driver, remote } = await start(t, { zones, configured: [...zones, officeZone] });
  await runSetup(remote, {
    reconfigure: true,
    select: (zone) => zone.label.en !== "Kitchen",
    values: { volume_step: "4", group_volume: "true" }
  });
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [LIVING, officeZone.zone_id].sort());
  t.deepEqual(Object.keys(driver.readSettings()!.ignored_outputs as object), [KITCHEN_OUT]);

  const setup = await runSetup(remote, { reconfigure: true, action: "reset" });
  t.is(setup.result.state, "OK");
  t.deepEqual(
    setup.screens.map((s) => s.title),
    ["Configuration", "Zones and settings"]
  );
  t.deepEqual(
    setup.zones.map((z) => [z.label.en, z.selected]),
    [
      ["Kitchen", true],
      ["Living Room", true],
      ["Office (offline)", true]
    ]
  );
  t.is(setup.zonesSettings.find((s) => s.id === "volume_step")!.field.number!.value, 0);
  t.is(setup.zonesSettings.find((s) => s.id === "group_volume")!.field.checkbox!.value, false);

  // the kitchen gets its former entity ID back, the office stays
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN, LIVING, officeZone.zone_id].sort());
  t.like(driver.readSettings(), { volume_step: 0, group_volume: false, ignored_outputs: {} });
  t.is(driver.readRoonState()?.paired_core_id, core.coreId);
  t.is(await remote.command(LIVING, "play_pause"), 200);
});

test.serial("delete removes zones, settings and the Roon pairing, a new setup starts over", async (t) => {
  const { core, driver, remote } = await start(t, { settings: { volume_step: 2 } });
  t.is(driver.readRoonState()?.paired_core_id, core.coreId);
  // the Core asks the user again for a registration without a token
  core.requireAuthorization();

  const since = remote.events.length;
  const setup = await runSetup(remote, { reconfigure: true, action: "delete" });
  t.is(setup.result.state, "OK");
  t.deepEqual(
    setup.screens.map((s) => [s.kind, s.title]),
    [
      ["input", "Configuration"],
      ["confirmation", "Delete all configuration data?"]
    ]
  );
  t.deepEqual(driver.readConfig(), {});
  t.deepEqual(await remote.availableEntities(), []);
  t.is(driver.readSettings(), undefined);
  t.deepEqual(driver.readRoonState(), {});
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });

  // the driver registers again, without the old token
  await waitFor(() => core.requestsOf("register").length === 2);
  t.is(core.requestsOf("register")[1]!.body.token, undefined);

  // a new setup asks the user to enable the extension
  const next = await runSetup(remote, { onScreen: () => core.authorize() });
  t.is(next.result.state, "OK");
  t.deepEqual(
    next.screens.map((s) => s.title),
    ["User action needed", "Zones and settings"]
  );
  t.is(driver.readRoonState()?.paired_core_id, core.coreId);
});

test.serial("connect to another Roon Core at a manually entered address", async (t) => {
  const { core, driver, remote } = await start(t);
  const second = await startSecondCore(t, { authorized: false });

  const setup = await runSetup(remote, {
    reconfigure: true,
    action: "core",
    address: `127.0.0.1:${second.port}`,
    onScreen: (screen) => {
      if (screen.title === "User action needed") {
        second.authorize();
      }
    }
  });
  t.is(setup.result.state, "OK");
  t.deepEqual(
    setup.screens.map((s) => s.title),
    ["Configuration", "Connect to another Roon Core", "User action needed", "Zones and settings"]
  );
  // the zones of the first Core are offline now, the office is new
  t.deepEqual(
    setup.zones.map((z) => [z.label.en, z.selected]),
    [
      ["Kitchen (offline)", true],
      ["Living Room (offline)", true],
      ["Office", true]
    ]
  );

  t.like(driver.readSettings(), { core_address: `127.0.0.1:${second.port}` });
  const state = driver.readRoonState()!;
  t.is(state.paired_core_id, second.coreId);
  t.false(core.coreId in state.tokens!);
  t.true(second.coreId in state.tokens!);
  // no discovery anymore: the first Core isn't connected
  await waitFor(() => core.connections === 0);
  const since = remote.events.length;
  await remote.request("subscribe_events", { entity_ids: ["1701office"] });
  await remote.waitForState("1701office", "STANDBY", { since });
  t.is(await remote.command("1701office", "play_pause"), 200);
});

test.serial("a Roon Core which isn't found automatically can be entered by address", async (t) => {
  const { core, driver, remote } = await start(t, {
    configured: [],
    discoverable: false,
    pairingTimeoutMs: 2000,
    ready: false
  });

  const setup = await runSetup(remote, { address: ` 127.0.0.1:${core.port} ` });
  t.is(setup.result.state, "OK");
  t.deepEqual(
    setup.screens.map((s) => s.title),
    ["User action needed", "No Roon Core found", "Zones and settings"]
  );
  t.like(driver.readSettings(), { core_address: `127.0.0.1:${core.port}` });
  t.deepEqual(Object.keys(driver.readConfig()).sort(), [KITCHEN_OUT, LIVING_OUT].sort());
});

test.serial("the Core of a previous pairing which can't be reached is reported as not found right away", async (t) => {
  const { core, driver, remote } = await start(t, { pairingTimeoutMs: 2000 });
  // the Core gets another address: the stored one doesn't work anymore
  driver.driver["connection"].setAddress({ host: "127.0.0.1", port: 9 });
  await remote.waitForState(LIVING, "UNAVAILABLE");

  const setup = await runSetup(remote, { reconfigure: true, address: `127.0.0.1:${core.port}` });
  t.is(setup.result.state, "OK");
  t.deepEqual(
    setup.screens.map((s) => s.title),
    ["Configuration", "No Roon Core found", "Zones and settings"]
  );
  t.like(driver.readSettings(), { core_address: `127.0.0.1:${core.port}` });
});

test.serial("an invalid address is rejected, and an aborted setup doesn't keep the entered address", async (t) => {
  const { core, driver, remote } = await start(t, {
    configured: [],
    discoverable: false,
    pairingTimeoutMs: 2000,
    ready: false
  });

  let setup = await runSetup(remote, {
    address: "not a host!",
    onScreen: (screen) => !screen.settings.some((s) => s.id === "invalid")
  });
  t.is(setup.result.state, "ABORTED");
  const invalid = setup.screens.at(-1)!;
  t.is(invalid.title, "No Roon Core found");
  t.is(invalid.settings.find((s) => s.id === "address")!.field.text!.value, "not a host!");

  // the Core is found at the address, but the user aborts at the zones screen
  setup = await runSetup(remote, {
    address: `127.0.0.1:${core.port}`,
    onScreen: (screen) => screen.title !== "Zones and settings"
  });
  t.is(setup.result.state, "ABORTED");
  t.is(driver.readSettings()?.core_address, undefined);
  t.is(driver.driver["connection"].address, null);
});

test.serial("an address which accepts the connection but doesn't answer is given up and retried", async (t) => {
  // e.g. another port of Roon Server: measured with a real Core, the WebSocket handshake never completes
  const accepted: net.Socket[] = [];
  const silent = net.createServer((socket) => accepted.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.teardown(() => {
    accepted.forEach((socket) => socket.destroy());
    silent.close();
  });
  const silentPort = (silent.address() as net.AddressInfo).port;

  const { core, driver, remote } = await start(t, {
    configured: [],
    discoverable: false,
    settings: { core_address: `127.0.0.1:${silentPort}` },
    connectTimeoutMs: 100,
    reconnectDelayMs: 50,
    pairingTimeoutMs: 2000,
    ready: false
  });
  await waitFor(() => accepted.length >= 3);

  const setup = await runSetup(remote, { address: `127.0.0.1:${core.port}` });
  t.is(setup.result.state, "OK");
  t.like(driver.readSettings(), { core_address: `127.0.0.1:${core.port}` });
  // no further attempts to the old address
  const attempts = accepted.length;
  await delay(300);
  t.is(accepted.length, attempts);
});

test.serial("a stored Core address is used at startup, and the connection is re-established", async (t) => {
  const second = await startSecondCore(t);
  const office = second.zones[0]!;
  const { remote } = await start(t, {
    zones: [],
    configured: [office],
    discoverable: false,
    settings: { core_address: `127.0.0.1:${second.port}` },
    reconnectDelayMs: 100,
    ready: false
  });
  await remote.waitForState(office.zone_id, "STANDBY");

  const since = remote.events.length;
  second.dropConnections();
  await remote.waitForState(office.zone_id, "UNAVAILABLE", { since });
  await remote.waitForState(office.zone_id, "STANDBY", { since });
  t.is(await remote.command(office.zone_id, "play_pause"), 200);
});

interface SetupZone {
  id: string;
  label: Record<string, string>;
  selected: boolean;
}

interface SetupSetting {
  id: string;
  label: Record<string, string>;
  field: Record<string, Record<string, unknown>>;
}

interface SetupScreen {
  kind: "confirmation" | "input";
  title: string;
  /** The text of a confirmation screen. */
  message?: string;
  /** The fields of an input screen. */
  settings: SetupSetting[];
}

interface SetupOptions {
  reconfigure?: boolean;
  /** The action to choose on the configuration screen of a reconfiguration. Default: select zones and settings. */
  action?: string;
  /** Returns true for the zones to select. Default: the preselection is submitted as is. */
  select?: (zone: SetupZone) => boolean;
  /** Further values to submit with the zones screen, e.g. settings. */
  values?: Record<string, string>;
  /** The value to submit in an address field. Default: the shown value. */
  address?: string;
  /** Called for each screen before it is answered. Return false to abort the setup instead. */
  onScreen?: (screen: SetupScreen) => boolean | void;
}

/**
 * Run the driver setup as the Remote does: answer each screen until the setup ends.
 *
 * @return The final setup event data, the screens shown, and the zones offered in the zones screen (empty if it
 *         wasn't shown).
 */
async function runSetup(
  remote: RemoteClient,
  options: SetupOptions = {}
): Promise<{
  result: Record<string, unknown>;
  title?: Record<string, string>;
  zones: SetupZone[];
  screens: SetupScreen[];
  zonesSettings: SetupSetting[];
}> {
  const isSetupEvent = (e: { msg: string }) => e.msg === "driver_setup_change";
  const screens: SetupScreen[] = [];
  let zones: SetupZone[] = [];
  let zonesSettings: SetupSetting[] = [];
  let title: Record<string, string> | undefined;

  let since = remote.events.length;
  await remote.request("setup_driver", { setup_data: {}, reconfigure: options.reconfigure ?? false });
  for (let count = 0; count < 10; count++) {
    const event = await remote.waitForEvent(
      (e) =>
        isSetupEvent(e) &&
        (e.msg_data.event_type === "STOP" ||
          !!e.msg_data.require_user_action?.confirmation ||
          !!e.msg_data.require_user_action?.input),
      // the driver can wait for the pairing before it answers
      { since, timeoutMs: 10_000 }
    );
    since = remote.events.length;
    if (event.msg_data.event_type === "STOP") {
      return { result: event.msg_data, title, zones, screens, zonesSettings };
    }

    const confirmation = event.msg_data.require_user_action.confirmation;
    if (confirmation) {
      const screen: SetupScreen = {
        kind: "confirmation",
        title: confirmation.title.en,
        message: confirmation.message1?.en,
        settings: []
      };
      screens.push(screen);
      if (options.onScreen?.(screen) === false) {
        break;
      }
      await remote.request("set_driver_user_data", { confirm: true });
      continue;
    }

    const input = event.msg_data.require_user_action.input;
    const settings: SetupSetting[] = input.settings;
    const screen: SetupScreen = { kind: "input", title: input.title.en, settings };
    screens.push(screen);
    if (options.onScreen?.(screen) === false) {
      break;
    }
    // the Remote sends all values as strings
    const values: Record<string, string> = {};
    if (settings.some((setting) => setting.id === "action")) {
      values.action = options.action ?? "zones";
    } else if (settings.some((setting) => setting.id === "address")) {
      const field = settings.find((setting) => setting.id === "address")!.field.text!;
      values.address = options.address ?? String(field.value ?? "");
    } else {
      title = input.title;
      zonesSettings = settings;
      zones = settings
        .filter((setting) => setting.id.startsWith("zone_"))
        .map((setting) => ({
          id: setting.id,
          label: setting.label,
          selected: setting.field.checkbox!.value as boolean
        }));
      for (const zone of zones) {
        values[zone.id] = String(options.select ? options.select(zone) : zone.selected);
      }
      Object.assign(values, options.values);
    }
    await remote.request("set_driver_user_data", { input_values: values });
  }

  remote.sendEvent("abort_driver_setup", { error: "CANCELED" });
  await delay(50);
  return { result: { state: "ABORTED" }, title, zones, screens, zonesSettings };
}

/** Entity attributes without the media position timestamp. */
function withoutTimestamp(attributes: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...attributes };
  delete copy.media_position_updated_at;
  return copy;
}

/** Wait until a condition is true. */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= end) {
      throw new Error(`Timeout waiting for: ${condition.toString()}`);
    }
    await delay(5);
  }
}
