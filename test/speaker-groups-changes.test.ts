/**
 * Speaker groups: commands during a group change, failures in the middle of a change, and the volume balance.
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
    createZone("living", "Living Room", {
      state: "playing",
      now_playing: nowPlayingTrack("Heart of Gold", "Neil Young", "Harvest", 187, 12) as Zone["now_playing"]
    }),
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
  options: {
    change?: (outputs: Record<string, Output>) => void;
    configured?: string[];
    settings?: Record<string, unknown>;
    interruptionMs?: number;
  } = {}
) {
  const all = zones();
  options.change?.(Object.fromEntries(all.map((zone) => [zone.zone_id, zone.outputs[0]!])));
  const core = new FakeRoonCore({ zones: all });
  core.interruptionMs = options.interruptionMs ?? 40;
  await core.start();
  const configured = options.configured ?? [LIVING, KITCHEN, BATH, OFFICE];
  const driver = await startDriver(core, {
    zones: all.filter((zone) => configured.includes(zone.zone_id)),
    settings: options.settings,
    driver: { transferSourcesDelayMs: 100 }
  });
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
  const requests = () =>
    core.requests
      .filter((r) => ["group_outputs", "ungroup_outputs", "transfer_zone", "control"].includes(r.name))
      .map((r) => [r.name, ...((r.body.output_ids as string[]) ?? Object.values(r.body))]);
  const volumes = (...entityIds: string[]) => entityIds.map((id) => core.output(out(id))?.volume?.value);
  return { core, driver, remote, ids, members, waitForMembers, command, requests, volumes };
}

const standby = (status: string) => [{ control_key: "1", display_name: "Bath", supports_standby: true, status }];

// --- commands right after a group command ---
//
// A real Core reports a zone as stopped for 0.5 to 1.6 s after a group change, and then restores the state from before
// the change. A transport command in this time is answered with Success, but is lost: recorded in
// Core 2.76. The fake Core does the same.

test.serial("PLAY right after a join starts the playback", async (t) => {
  const { core, remote, waitForMembers, command } = await start(t, { interruptionMs: 300 });
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED");
  // an activity: group the players, then play
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PLAY"), 200);
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(1000);
  t.is(core.zone(out(LIVING))!.state, "playing");
  t.is((await remote.entityStates())[KITCHEN]!.state, "PLAYING");
});

test.serial("PLAY right after a set_group with two Roon requests starts the playback", async (t) => {
  const { core, remote, waitForMembers, command } = await start(t, { interruptionMs: 300 });
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  await remote.waitForState(LIVING, "PAUSED");
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(400);
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  t.is(await command(LIVING, "PLAY"), 200);
  await waitForMembers(LIVING, [LIVING, BATH]);
  await delay(1000);
  t.is(core.zone(out(LIVING))!.state, "playing");
});

test.serial("PAUSE right after a join stops the playback", async (t) => {
  const { core, waitForMembers, command } = await start(t, { interruptionMs: 300 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "PAUSE"), 200);
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(1000);
  t.is(core.zone(out(LIVING))!.state, "paused");
});

test.serial(
  "playback commands during a group change are acknowledged at once and sent in order afterwards",
  async (t) => {
    const { core, remote, command } = await start(t, { interruptionMs: 600 });
    core.changeZone(LIVING, (zone) => (zone.state = "paused"));
    await remote.waitForState(LIVING, "PAUSED");
    const controls = () => core.requestsOf("control").map((r) => r.body.control);

    t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
    const begin = Date.now();
    // pressed again because nothing happens: the playback must not be paused again
    t.is(await command(LIVING, "play_pause"), 200);
    t.is(await command(LIVING, "play_pause"), 200);
    t.is(await command(LIVING, "next"), 200);
    t.is(await command(LIVING, "next"), 200);
    // neither the volume nor the players of other zones wait
    t.is(await command(LIVING, "volume_up"), 200);
    t.is(await command(OFFICE, "play_pause"), 200);
    t.true(Date.now() - begin < 400, `${Date.now() - begin} ms`);
    t.is(core.requestsOf("change_volume").length, 1);
    t.deepEqual(controls(), ["playpause"]);

    await waitUntil(() => controls().length === 4, 2000, "commands after the change");
    t.deepEqual(controls().slice(1), ["playpause", "next", "next"]);
    await delay(100);
    t.is(core.zone(out(LIVING))!.state, "playing");
    // nothing is held back anymore
    t.is(await command(LIVING, "play_pause"), 200);
    t.is(controls().length, 5);
  }
);

test.serial("a playback command waits 3 s at most for a group change", async (t) => {
  const { core, command } = await start(t, { interruptionMs: 4000 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  const begin = Date.now();
  t.is(await command(LIVING, "PAUSE"), 200);
  t.true(Date.now() - begin < 500);
  await waitUntil(() => core.requestsOf("control").length === 1, 4000, "the command");
  const waited = Date.now() - begin;
  t.true(waited >= 2900 && waited < 3600, `${waited} ms`);
});

// --- group volume, attributes and set_group ---

test.serial("one group volume step after a switched-off member is switched on is one step", async (t) => {
  const { core, remote, waitForMembers, command, volumes } = await start(t, {
    change: (outputs) => {
      outputs[BATH]!.source_controls = standby("standby") as Output["source_controls"];
      outputs[BATH]!.volume!.value = 80;
    }
  });
  core.groupOutputs([LIVING, BATH].map(out));
  await waitForMembers(LIVING, [LIVING, BATH]);
  // the bath is louder, but switched off: the group volume is the one of the living room
  t.is((await remote.entityStates())[LIVING]!.group_volume, 40);
  t.is(await command(LIVING, "group_volume_up"), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, BATH), [41, 80]);

  // the bath is switched on: it is the loudest member now
  core.changeZone(out(BATH), (zone) => {
    zone.outputs.find((o) => o.output_id === out(BATH))!.source_controls = standby("selected") as never;
  });
  await remote.waitForAttributes(LIVING, (a) => a.group_volume === 80);

  t.is(await command(LIVING, "group_volume_up"), 200);
  await delay(400);
  // one step of the loudest member: 80 -> 81. The living room moves proportionally towards 100: 41 -> 44
  t.deepEqual(volumes(LIVING, BATH), [44, 81]);
  t.is((await remote.entityStates())[LIVING]!.group_volume, 81);
});

test.serial("one group volume step after the loudest member is switched off is one step", async (t) => {
  const { core, remote, waitForMembers, command, volumes } = await start(t, {
    change: (outputs) => {
      outputs[BATH]!.source_controls = standby("selected") as Output["source_controls"];
      outputs[BATH]!.volume!.value = 80;
    }
  });
  core.groupOutputs([LIVING, BATH].map(out));
  await waitForMembers(LIVING, [LIVING, BATH]);
  t.is((await remote.entityStates())[LIVING]!.group_volume, 80);
  t.is(await command(LIVING, "group_volume_down"), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, BATH), [40, 79]); // 39.5 is rounded up

  core.changeZone(out(BATH), (zone) => {
    zone.outputs.find((o) => o.output_id === out(BATH))!.source_controls = standby("standby") as never;
  });
  await remote.waitForAttributes(LIVING, (a) => a.group_volume === 40);

  t.is(await command(LIVING, "group_volume_down"), 200);
  await delay(400);
  // one step of the living room, which is the loudest member which is switched on: 40 -> 39 (39.5 -> 38.5)
  t.deepEqual(volumes(LIVING), [39]);
});

test.serial("the balance of a group survives a group volume command of another player", async (t) => {
  const { core, waitForMembers, command, volumes } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  t.is(await command(LIVING, "group_volume", { volume: 20 }), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN), [20, 10]);
  // "A button can always use the group volume commands": the volume keys of a player which is not grouped
  t.is(await command(OFFICE, "group_volume_up"), 200);
  await delay(400);
  // back to the volume before: without the command of the office it is 40 and 20
  t.is(await command(LIVING, "group_volume", { volume: 40 }), 200);
  await delay(400);
  t.deepEqual(volumes(LIVING, KITCHEN), [40, 20]);
});

test.serial("set_group removes the other members if the only requested player is offline", async (t) => {
  const { core, waitForMembers, command, members } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  core.removeZone(BATH);
  await delay(50);
  // an activity: "living room and bath". The bath is switched off.
  const code = await command(LIVING, "set_group", { group_members: [BATH] });
  await delay(300);
  t.deepEqual({ code, members: await members(LIVING) }, { code: 200, members: [] });
});

test.serial("the group volume of another player follows while a group is changed", async (t) => {
  // a real Core needs 3 to 6 s for a change with two requests while playing
  const { core, remote, waitForMembers, command } = await start(t, { interruptionMs: 1500 });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await remote.waitForState(LIVING, "PLAYING", { since: remote.events.length, timeoutMs: 3000 });

  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  t.is(await command(OFFICE, "group_volume", { volume: 60 }), 200);
  await delay(500);
  const office = (await remote.entityStates())[OFFICE]!;
  t.deepEqual([office.volume, office.group_volume], [60, 60]);
});

// --- failures in the middle of a change ---

test.serial("the Core connection is lost between the two requests of a set_group", async (t) => {
  const { core, driver, remote, waitForMembers, command, requests, members } = await start(t, {
    interruptionMs: 600
  });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await remote.waitForState(LIVING, "PLAYING", { since: remote.events.length - 1, timeoutMs: 2000 }).catch(() => {});
  await delay(700);

  // replace the kitchen by the bath: group_outputs, wait for the playback, ungroup_outputs
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  await delay(100);
  t.deepEqual(requests(), [["group_outputs", out(LIVING), out(BATH)]]);
  const since = remote.events.length;
  // longer than the driver polls the playback state: with a shorter interruption the change just continues
  await core.stop();
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });
  await delay(300);
  await core.start();
  await remote.waitForAttributes(LIVING, (a) => a.state !== undefined && a.state !== "UNAVAILABLE", { since });
  await delay(900);

  // the second request was not sent: the group is reported as it is
  t.deepEqual(await members(LIVING), [LIVING, BATH, KITCHEN]);
  t.deepEqual(await members(KITCHEN), [LIVING, BATH, KITCHEN]);
  t.is(driver.driver.speakerGroups["change"], undefined);

  // the queue is not blocked: the next command is executed right away
  const started = Date.now();
  t.is(await command(LIVING, "unjoin", { group_members: [KITCHEN] }), 200);
  t.true(Date.now() - started < 1000);
  await waitForMembers(LIVING, [LIVING, BATH]);
});

test.serial("a group request which is never answered fails after 5 s, the next command works", async (t) => {
  const { core, driver, waitForMembers, command } = await start(t);
  core.unanswered.add("group_outputs");
  const started = Date.now();
  const first = command(LIVING, "join", { group_members: [KITCHEN] }, 8000);
  // waits for the first one
  const second = command(BATH, "group_mute", undefined, 8000);
  const third = command(LIVING, "unjoin", undefined, 8000);
  t.is(await second, 200);
  t.true(Date.now() - started < 1000, "group volume and mute don't wait for group changes");
  t.is(await first, 503);
  t.true(Date.now() - started >= 4900);
  t.is(await third, 200);
  core.unanswered.clear();
  t.is(driver.driver.speakerGroups["change"], undefined);
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
});

test.serial("the second request of a set_group is never answered", async (t) => {
  const { core, driver, remote, waitForMembers, command, members } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  core.unanswered.add("ungroup_outputs");
  const since = remote.events.length;
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  // no intermediate group is reported while the change runs
  await delay(1000);
  t.true(driver.driver.speakerGroups["change"]?.intermediate);
  t.deepEqual(await members(LIVING), [LIVING, KITCHEN]);
  // the volume of another player changes in the meantime
  core.changeZone(OFFICE, (zone) => (zone.outputs[0]!.volume!.value = 55));
  await remote.waitForAttributes(OFFICE, (a) => a.volume === 55, { since });
  await delay(4500);
  t.is(driver.driver.speakerGroups["change"], undefined);
  t.deepEqual(await members(LIVING), [LIVING, BATH, KITCHEN]);
  t.is((await remote.entityStates())[OFFICE]!.group_volume, 55);
  core.unanswered.clear();
  t.is(await command(LIVING, "unjoin", { group_members: [KITCHEN] }), 200);
  await waitForMembers(LIVING, [LIVING, BATH]);
});

test.serial("the Remote goes to standby during a set_group and wakes up again", async (t) => {
  const { core, driver, remote, waitForMembers, command, members } = await start(t, { interruptionMs: 600 });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(700);
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  await delay(100);
  remote.sendEvent("enter_standby");
  await delay(1500);
  t.is(driver.driver.speakerGroups["change"], undefined);
  const since = remote.events.length;
  remote.sendEvent("exit_standby");
  await remote.waitForAttributes(LIVING, (a) => a.state !== undefined && a.state !== "UNAVAILABLE", { since });
  await delay(300);
  t.deepEqual(await members(LIVING), [LIVING, BATH, KITCHEN]);
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  await waitForMembers(LIVING, [LIVING, BATH]);
  await waitForMembers(KITCHEN, []);
});

test.serial("an output disappears between the two requests of a set_group", async (t) => {
  const { core, driver, waitForMembers, command, members } = await start(t, { interruptionMs: 300 });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  await delay(400);
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  await delay(50);
  // the kitchen is switched off: Roon removes it from the group
  const group = core.zone(out(LIVING))!;
  group.outputs = group.outputs.filter((o) => o.output_id !== out(KITCHEN));
  core.changeZone(out(LIVING), () => {});
  await delay(1500);
  t.is(driver.driver.speakerGroups["change"], undefined);
  t.deepEqual(await members(LIVING), [LIVING, BATH]);
  t.is(await command(LIVING, "set_group", { group_members: [] }), 200);
  await waitForMembers(LIVING, []);
});

// --- other checks ---

test.serial("group volume, player volume and the group volume setting at the same time", async (t) => {
  const { core, remote, waitForMembers, command, volumes } = await start(t, { settings: { group_volume: true } });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);
  core.volumeDelayMs = 100;
  const since = remote.events.length;
  t.is(await command(KITCHEN, "group_volume", { volume: 20 }), 200); // 20, 10
  t.is(await command(KITCHEN, "volume_up"), 200); // setting: both outputs, 21 and 11
  t.is(await command(LIVING, "group_volume_up"), 200); // new balance: 22 and 12
  t.is(await command(KITCHEN, "group_mute"), 200);
  await delay(900);
  t.deepEqual(volumes(LIVING, KITCHEN), [22, 12]);
  t.deepEqual(
    [LIVING, KITCHEN].map((id) => core.output(out(id))!.volume!.is_muted),
    [true, true]
  );
  const states = await remote.entityStates();
  t.deepEqual(
    [LIVING, KITCHEN].map((id) => [states[id]!.volume, states[id]!.group_volume, states[id]!.group_muted]),
    [
      [22, 22, true],
      [12, 22, true]
    ]
  );
  // never more than one request at a time per output: every request replaces the previous ones
  const sent = (id: string) =>
    core
      .requestsOf("change_volume")
      .filter((r) => r.body.output_id === out(id))
      .map((r) => [r.body.how, r.body.value]);
  t.deepEqual(sent(LIVING), [
    ["absolute", 20],
    ["absolute", 22]
  ]);
  // the shown group volume never jumps back
  const shown = remote
    .entityChanges(LIVING, since)
    .flatMap((a) => (a.group_volume === undefined ? [] : [a.group_volume]));
  t.deepEqual(shown, [20, 21, 22]);
});

test.serial("groups changed in Roon while the Core connection was lost", async (t) => {
  const { core, remote, command, members, ids } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await remote.waitForAttributes(KITCHEN, (a) => ids(a.group_members)?.length === 2);
  let since = remote.events.length;
  await core.stop();
  await remote.waitForState(LIVING, "UNAVAILABLE", { since });
  // the lists are kept while the players are not available
  t.deepEqual(await members(KITCHEN), [LIVING, KITCHEN]);
  core.ungroupOutputs([out(KITCHEN)]);
  core.groupOutputs([BATH, KITCHEN].map(out));
  since = remote.events.length;
  await core.start();
  await remote.waitForAttributes(LIVING, (a) => a.state !== undefined && a.state !== "UNAVAILABLE", { since });
  await delay(300);
  t.deepEqual(await members(LIVING), []);
  t.deepEqual(await members(KITCHEN), [BATH, KITCHEN]);
  t.deepEqual(await members(BATH), [BATH, KITCHEN]);
  const states = await remote.entityStates();
  t.deepEqual(ids(states[LIVING]!.group_candidates), [BATH, KITCHEN]);
  t.deepEqual(ids(states[OFFICE]!.transfer_sources), [LIVING]);
  t.is(await command(KITCHEN, "unjoin"), 200);
});

test.serial("a member is deselected in the setup while it is grouped", async (t) => {
  const { core, remote, command, ids, waitForMembers } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await waitForMembers(LIVING, [LIVING, KITCHEN]);

  const setupEvent = (since: number) =>
    remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.event_type !== "START", { since });
  let since = remote.events.length;
  await remote.request("setup_driver", { setup_data: {}, reconfigure: true });
  await setupEvent(since);
  since = remote.events.length;
  await remote.request("set_driver_user_data", { input_values: { action: "zones" } });
  await setupEvent(since);
  since = remote.events.length;
  await remote.request("set_driver_user_data", { input_values: { [`zone_${KITCHEN}`]: false } });
  const stop = await remote.waitForEvent((e) => e.msg === "driver_setup_change" && e.msg_data.event_type === "STOP", {
    since
  });
  t.is(stop.msg_data.state, "OK");
  await delay(200);

  const states = await remote.entityStates();
  // still a member with its former ID and name, but not offered for new groups or as a transfer source
  t.deepEqual(states[LIVING]!.group_members, [
    { entity_id: LIVING, name: "Living Room" },
    { entity_id: KITCHEN, name: "Kitchen" }
  ]);
  t.deepEqual(ids(states[BATH]!.group_candidates), [LIVING]);
  t.deepEqual(ids(states[LIVING]!.group_candidates), [BATH]);
  t.is(await command(BATH, "join", { group_members: [KITCHEN] }), 200);
  await delay(300);
  t.is(await command(LIVING, "unjoin", { group_members: [KITCHEN] }), 200);
});
