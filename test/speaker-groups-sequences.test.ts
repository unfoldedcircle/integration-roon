/**
 * Speaker groups: sequences of commands, e.g. playback commands right after a group change, and many volume changes.
 */

import test, { type ExecutionContext } from "ava";
import type { Output, Zone } from "node-roon-api";
import { startDriver } from "./helpers/driver-harness.js";
import { createZone, FakeRoonCore, nowPlayingTrack } from "./helpers/fake-roon-core.js";
import { RemoteClient } from "./helpers/remote-client.js";

const LIVING = "1601living";
const KITCHEN = "1601kitchen";
const BATH = "1601bath";
const OFFICE = "1601office";
const out = (entityId: string) => entityId.replace("1601", "1701");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const track = () => nowPlayingTrack("Heart of Gold", "Neil Young", "Harvest", 187, 12) as Zone["now_playing"];

async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs: number, what = "condition") {
  const end = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > end) {
      throw new Error(`Timeout waiting for ${what}`);
    }
    await delay(20);
  }
}

/** The living room is playing. It can be grouped with the kitchen and bath, but not with the office. */
function zones(): Zone[] {
  const list = [
    createZone("living", "Living Room", { state: "playing", now_playing: track() }),
    createZone("kitchen", "Kitchen"),
    createZone("bath", "Bath"),
    createZone("office", "Office")
  ];
  const compatible = [LIVING, KITCHEN, BATH].map(out);
  [40, 20, 30, 50].forEach((value, i) => {
    const output = list[i]!.outputs[0]!;
    output.volume!.value = value;
    output.can_group_with_output_ids = i < 3 ? compatible : [output.output_id];
  });
  return list;
}

async function start(
  t: ExecutionContext,
  options: { change?: (outputs: Record<string, Output>) => void; interruptionMs?: number } = {}
) {
  const all = zones();
  options.change?.(Object.fromEntries(all.map((zone) => [zone.zone_id, zone.outputs[0]!])));
  const core = new FakeRoonCore({ zones: all });
  core.interruptionMs = options.interruptionMs ?? 40;
  await core.start();
  const configured = [LIVING, KITCHEN, BATH, OFFICE];
  const driver = await startDriver(core, { zones: all, driver: { transferSourcesDelayMs: 100 } });
  const remote = await RemoteClient.connectAndSubscribe(driver.port);
  t.teardown(async () => {
    remote.close();
    await driver.stop();
    await core.stop();
  });
  for (const id of configured) {
    await remote.waitForAttributes(id, (a) => a.state !== undefined && a.state !== "UNAVAILABLE");
  }
  const ids = (value: unknown) => (value as { entity_id: string }[] | undefined)?.map((m) => m.entity_id);
  const members = async (id: string) => ids((await remote.entityStates())[id]!.group_members);
  const waitForMembers = (id: string, expected: string[], timeoutMs = 3000) =>
    waitUntil(
      async () => JSON.stringify(await members(id)) === JSON.stringify(expected),
      timeoutMs,
      `members of ${id}: ${expected}`
    );
  const command = (id: string, cmd: string, params?: Record<string, unknown>, timeoutMs?: number) =>
    remote.command(id, cmd, params, timeoutMs);
  const volumes = (...entityIds: string[]) => entityIds.map((id) => core.output(out(id))?.volume?.value);
  const controls = () => core.requestsOf("control").map((r) => r.body.control);
  const groupVolume = async (id: string) => (await remote.entityStates())[id]!.group_volume;
  return { core, driver, remote, ids, members, waitForMembers, command, volumes, controls, groupVolume };
}

const standby = (status: string) => [{ control_key: "1", display_name: "Bath", supports_standby: true, status }];

// --- the change ends before all its zones have their state back ---
//
// A real Core reports every zone of a group change as stopped without now_playing, and with its state from before about
// 1 s later, also if it was stopped. A zone is stopped with a queue after `stop`, and for a player which was removed from
// a playing group or whose playback was transferred to another player. Recorded with Core 2.76.

test.serial("PLAY right after a join starts a stopped player which has a queue", async (t) => {
  const { core, remote, waitForMembers, command, controls } = await start(t, { interruptionMs: 300 });
  // as after the STOP command: the queue is kept
  core.changeZone(LIVING, (zone) => (zone.state = "stopped"));
  await remote.waitForState(LIVING, "STANDBY");
  // an activity: group the players, then play
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PLAY"), 200);
  // the command must wait until the zone has its queue back, as it does for a paused player
  await delay(100);
  const sentDuringInterruption = controls().length;
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(1000);
  t.deepEqual(
    { sentDuringInterruption, state: core.zone(out(LIVING))!.state },
    { sentDuringInterruption: 0, state: "playing" }
  );
});

test.serial("PLAY after an unjoin waits for the zone of the player, not for the removed one", async (t) => {
  const { core, remote, waitForMembers, command, controls } = await start(t);
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED");
  core.interruptionMs = 0;
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);

  // Recorded in all 7 runs of a real Core: the zone of the removed player is reported as
  // paused 0.9 to 1.1 s after the response, the zone of the player which stays 0.5 to 0.6 s after that.
  core.interruptionMs = 1500;
  t.is(await command(LIVING, "unjoin", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PLAY"), 200);
  await delay(500);
  t.is(core.zone(out(LIVING))!.state, "stopped");
  core.changeZone(out(KITCHEN), (zone) => {
    zone.state = "paused";
    zone.now_playing = track();
  });
  await delay(300);
  // the living room is still stopped without a queue
  const sentBeforeRestored = controls().length;
  await waitUntil(() => core.zone(out(LIVING))!.state !== "stopped", 3000, "living room restored");
  await delay(500);
  t.deepEqual(
    { sentBeforeRestored, state: core.zone(out(LIVING))!.state },
    { sentBeforeRestored: 0, state: "playing" }
  );
});

test.serial("PAUSE of a group which lost a member to another player is not lost", async (t) => {
  const { core, remote, waitForMembers, command } = await start(t);
  core.interruptionMs = 0;
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await remote.waitForState(KITCHEN, "PLAYING");
  // recorded: the rest of the group is interrupted for 2 s as well
  core.interruptionMs = 300;
  // the bath is stopped and has no queue: it takes the kitchen from the group of the living room
  t.is(await command(BATH, "join", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PAUSE"), 200);
  await waitForMembers(BATH, [BATH, KITCHEN]);
  await delay(1000);
  t.is(core.zone(out(LIVING))!.state, "paused");
});

// --- group volume ---

test.serial("one group volume step after a member limited to 100 is switched on is one step", async (t) => {
  const { core, remote, waitForMembers, command, volumes, groupVolume } = await start(t, {
    change: (outputs) => {
      outputs[BATH]!.source_controls = standby("standby") as Output["source_controls"];
      outputs[BATH]!.volume!.value = 80;
    }
  });
  core.groupOutputs([LIVING, BATH].map(out));
  await waitForMembers(LIVING, [LIVING, BATH]);
  // the bath is switched off: the group volume is the one of the living room
  t.is(await groupVolume(LIVING), 40);
  t.is(await command(LIVING, "group_volume", { volume: 60 }), 200);
  await delay(400);
  // same factor for all members, limited to 100
  t.deepEqual(volumes(LIVING, BATH), [60, 100]);

  core.changeZone(out(BATH), (zone) => {
    zone.outputs.find((o) => o.output_id === out(BATH))!.source_controls = standby("selected") as never;
  });
  await remote.waitForAttributes(LIVING, (a) => a.group_volume === 100);
  t.is(await command(LIVING, "group_volume_down"), 200);
  await delay(400);
  // one step of the loudest member: 100 -> 99. The living room follows by the same factor: 60 -> 59.4
  t.deepEqual(volumes(LIVING, BATH), [59, 99]);
});

test.serial("many group volume steps down and up end at the volumes from before", async (t) => {
  const { core, waitForMembers, command, volumes, groupVolume } = await start(t, {
    change: (outputs) => {
      // 0.5 dB steps, and a coarse control with 21 steps
      Object.assign(outputs[KITCHEN]!.volume!, { type: "db", min: -80, max: 0, step: 0.5, value: -60 });
      Object.assign(outputs[KITCHEN]!.volume!, { hard_limit_min: -80, hard_limit_max: 0, soft_limit: 0 });
      Object.assign(outputs[BATH]!.volume!, { min: 0, max: 20, step: 1, value: 3, hard_limit_max: 20, soft_limit: 20 });
    }
  });
  core.groupOutputs([LIVING, KITCHEN, BATH].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN, BATH]);
  t.deepEqual(volumes(LIVING, KITCHEN, BATH), [40, -60, 3]);
  const shown: unknown[] = [];
  for (const direction of ["down", "up", "up", "down"]) {
    for (let i = 0; i < 23; i++) {
      t.is(await command([LIVING, KITCHEN, BATH][i % 3]!, `group_volume_${direction}`), 200);
      shown.push(await groupVolume(BATH));
    }
  }
  await delay(600);
  t.deepEqual(volumes(LIVING, KITCHEN, BATH), [40, -60, 3]);
  // the shown group volume changes by one with every key press, and is the same for all members
  const expected = [
    ...Array.from({ length: 23 }, (_, i) => 39 - i),
    ...Array.from({ length: 46 }, (_, i) => 18 + i),
    ...Array.from({ length: 23 }, (_, i) => 62 - i)
  ];
  t.deepEqual(shown, expected);
  t.is(await groupVolume(LIVING), 40);
});

test.serial("the balance survives a group volume of 0 and of 100, also for a member at 0", async (t) => {
  const { core, waitForMembers, command, volumes, groupVolume } = await start(t, {
    change: (outputs) => (outputs[BATH]!.volume!.value = 0)
  });
  core.groupOutputs([LIVING, KITCHEN, BATH].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN, BATH]);
  for (const volume of [0, 100, 0, 40]) {
    t.is(await command(KITCHEN, "group_volume", { volume }), 200);
    await delay(400);
    t.is(await groupVolume(LIVING), volume);
    t.deepEqual(volumes(LIVING, KITCHEN, BATH), [volume, volume / 2, 0]);
  }
  // 45 steps down end at 0, the steps up from there keep the balance
  for (let i = 0; i < 45; i++) {
    await command(LIVING, "group_volume_down");
  }
  for (let i = 0; i < 30; i++) {
    await command(LIVING, "group_volume_up");
  }
  await delay(600);
  t.deepEqual(volumes(LIVING, KITCHEN, BATH), [30, 15, 0]);
});

test.serial("two groups keep their own balance, and a group which changes starts a new one", async (t) => {
  const { core, waitForMembers, command, volumes } = await start(t, {
    change: (outputs) => (outputs[OFFICE]!.can_group_with_output_ids = [OFFICE, BATH].map(out))
  });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  core.groupOutputs([OFFICE, BATH].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await waitForMembers(OFFICE, [OFFICE, BATH]);
  // 40, 20 and 50, 30
  t.is(await command(LIVING, "group_volume", { volume: 3 }), 200);
  t.is(await command(OFFICE, "group_volume", { volume: 5 }), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN, OFFICE, BATH), [3, 2, 5, 3]);
  t.is(await command(BATH, "group_volume", { volume: 50 }), 200);
  t.is(await command(KITCHEN, "group_volume", { volume: 40 }), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN, OFFICE, BATH), [40, 20, 50, 30]);

  // the bath moves to the other group: the balance is the one of the current volumes
  t.is(await command(LIVING, "group_volume", { volume: 4 }), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN), [4, 2]);
  t.is(await command(LIVING, "join", { group_members: [BATH] }), 200);
  await waitForMembers(LIVING, [LIVING, BATH, KITCHEN]);
  await delay(300);
  t.is(await command(LIVING, "group_volume", { volume: 60 }), 200);
  await delay(400);
  // 30 is the loudest: 4 -> 8, 2 -> 4, 30 -> 60
  t.deepEqual(volumes(LIVING, KITCHEN, BATH), [8, 4, 60]);
  // the office is alone again
  t.is(await command(OFFICE, "group_volume_up"), 200);
  await delay(400);
  t.deepEqual(volumes(OFFICE), [51]);
});

test.serial("a volume limit set in Roon, or a player changed on its own, starts a new balance", async (t) => {
  const { core, remote, waitForMembers, command, volumes, groupVolume } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  t.is(await command(LIVING, "group_volume", { volume: 20 }), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN), [20, 10]);

  // a volume limit of 25 for the kitchen: 10 is 40 % now, and the kitchen is the loudest member
  core.changeZone(out(KITCHEN), (zone) => {
    zone.outputs.find((o) => o.output_id === out(KITCHEN))!.volume!.hard_limit_max = 25;
  });
  await remote.waitForAttributes(LIVING, (a) => a.group_volume === 40);
  t.is(await command(LIVING, "group_volume_up"), 200);
  await delay(400);
  // one step of the kitchen is 4 %: 10 -> 11, 20 -> 22
  t.deepEqual(volumes(LIVING, KITCHEN), [22, 11]);
  t.is(await groupVolume(LIVING), 44);

  // changed in a Roon app
  core.changeZone(out(LIVING), (zone) => {
    zone.outputs.find((o) => o.output_id === out(LIVING))!.volume!.value = 88;
  });
  await remote.waitForAttributes(KITCHEN, (a) => a.group_volume === 88);
  t.is(await command(KITCHEN, "group_volume_down"), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN), [87, 11]);
  t.is(await groupVolume(LIVING), 87);
});

// --- waiting group commands ---

test.serial("a group command is answered after 3 s at most, also if it waits for other changes", async (t) => {
  // two requests, each with an interruption of 2 s
  const { core, waitForMembers, command } = await start(t, { interruptionMs: 2000 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  const begin = Date.now();
  const answers = await Promise.all([
    command(LIVING, "set_group", { group_members: [BATH] }),
    command(LIVING, "join", { group_members: [KITCHEN] }),
    // fails when it is executed: only logged, the command is already answered
    command(LIVING, "join", { group_members: [OFFICE] })
  ]);
  const ms = Date.now() - begin;
  t.deepEqual(answers, [200, 200, 200]);
  t.true(ms < 3400, `${ms} ms`);
  // both changes are executed
  await waitForMembers(LIVING, [LIVING, KITCHEN, BATH], 9000);
  t.is(core.requestsOf("group_outputs").length, 3);
});

// --- waiting commands ---

test.serial("a waiting command of an added player acts on the group", async (t) => {
  const { core, remote, waitForMembers, command, controls } = await start(t, { interruptionMs: 300 });
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED");
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  // the kitchen is stopped in its own zone at this time
  t.is(await command(KITCHEN, "PLAY"), 200);
  t.deepEqual(controls(), []);
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(800);
  t.is(core.zone(out(LIVING))!.state, "playing");
  t.deepEqual(
    core.requestsOf("control").map((r) => r.body.zone_or_output_id),
    [out(KITCHEN)]
  );
});

test.serial("waiting commands are dropped if the Core connection is lost, later ones work", async (t) => {
  const { core, remote, command, controls } = await start(t, { interruptionMs: 1000 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PAUSE"), 200);
  t.is(await command(LIVING, "next"), 200);
  const since = remote.events.length;
  await core.stop();
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });
  t.is(await command(LIVING, "PAUSE"), 503);
  await delay(300);
  await core.start();
  await remote.waitForAttributes(LIVING, (a) => a.state !== undefined && a.state !== "UNAVAILABLE", { since });
  // longer than the commands wait
  await delay(3200);
  t.deepEqual(controls(), []);
  t.is(await command(LIVING, "PAUSE"), 200);
  t.deepEqual(controls(), ["pause"]);
});

test.serial("a waiting command which Roon doesn't answer delays the next ones for 5 s only", async (t) => {
  const { core, command, controls } = await start(t, { interruptionMs: 300 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  core.unanswered.add("control");
  t.is(await command(LIVING, "PAUSE"), 200);
  await waitUntil(() => controls().length === 1, 2000, "the first command");
  core.unanswered.clear();
  const begin = Date.now();
  // acknowledged at once, executed in order after the timeout of the first one
  t.is(await command(LIVING, "next"), 200);
  t.is(await command(LIVING, "PLAY"), 200);
  // the volume doesn't wait
  t.is(await command(LIVING, "volume_up"), 200);
  t.true(Date.now() - begin < 500);
  t.is(core.requestsOf("change_volume").length, 1);
  t.deepEqual(controls(), ["pause"]);
  await waitUntil(() => controls().length === 3, 6000, "the next commands");
  t.deepEqual(controls(), ["pause", "next", "play"]);
  await delay(100);
  t.is(await command(LIVING, "PAUSE"), 200);
  t.deepEqual(controls(), ["pause", "next", "play", "pause"]);
});

test.serial("a waiting command followed by another group command is not lost", async (t) => {
  const { core, remote, waitForMembers, command } = await start(t, { interruptionMs: 300 });
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED");
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PLAY"), 200);
  t.is(await command(LIVING, "join", { group_members: [BATH] }), 200);
  await waitForMembers(LIVING, [LIVING, BATH, KITCHEN]);
  await delay(800);
  // the command waits for both changes
  const names = core.requests.map((r) => r.name).filter((name) => ["group_outputs", "control"].includes(name));
  t.deepEqual(names, ["group_outputs", "group_outputs", "control"]);
  t.is(core.zone(out(LIVING))!.state, "playing");
});

test.serial("without a group change, playback commands are sent at once and report their result", async (t) => {
  const { core, command, controls } = await start(t);
  t.is(await command(LIVING, "PAUSE"), 200);
  t.deepEqual(controls(), ["pause"]);
  core.onRequest("transport", "control", () => "ZoneNotFound");
  t.is(await command(LIVING, "PLAY"), 503);
  t.is(await command(LIVING, "seek", { media_position: "x" }), 400);
});
