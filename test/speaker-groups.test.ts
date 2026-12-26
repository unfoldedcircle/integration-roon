/**
 * Tests of speaker groups and playback transfer: the complete driver between a simulated Remote and a fake Roon Core,
 * which changes groups like a real Core.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test, { type ExecutionContext } from "ava";
import type { Output, Volume, Zone } from "node-roon-api";
import { scaleGroupLevel } from "../src/speaker-groups.js";
import { startDriver } from "./helpers/driver-harness.js";
import { createZone, FakeRoonCore, nowPlayingTrack } from "./helpers/fake-roon-core.js";
import { RemoteClient } from "./helpers/remote-client.js";

const LIVING = "1601living";
const KITCHEN = "1601kitchen";
const BATH = "1601bath";
const OFFICE = "1601office";
const NAMES: Record<string, string> = {
  [LIVING]: "Living Room",
  [KITCHEN]: "Kitchen",
  [BATH]: "Bath",
  [OFFICE]: "Office"
};
const out = (entityId: string) => entityId.replace("1601", "1701");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(condition: () => boolean, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error("Timeout");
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
  /** Wait until the groups have the expected members, and exactly the expected players are playing. */
  const expectGroups = async (groups: string[][], playing: string[]) => {
    const current = async () => {
      const states = await remote.entityStates();
      return {
        members: Object.fromEntries(configured.map((id) => [id, ids(states[id]!.group_members)])),
        playing: configured.filter((id) => states[id]!.state === "PLAYING")
      };
    };
    const expected = {
      members: Object.fromEntries(configured.map((id) => [id, groups.find((group) => group.includes(id)) ?? []])),
      playing: configured.filter((id) => playing.includes(id))
    };
    const end = Date.now() + 3000;
    let actual = await current();
    while (JSON.stringify(actual) !== JSON.stringify(expected) && Date.now() < end) {
      await delay(20);
      actual = await current();
    }
    t.deepEqual(actual, expected);
  };
  const command = (id: string, cmd: string, params?: Record<string, unknown>) => remote.command(id, cmd, params);
  const requests = () =>
    core.requests
      .filter((r) => ["group_outputs", "ungroup_outputs", "transfer_zone", "control"].includes(r.name))
      .map((r) => [r.name, ...((r.body.output_ids as string[]) ?? Object.values(r.body))]);
  return { core, driver, remote, ids, expectGroups, command, requests };
}

test.serial("attributes: members, candidates and transfer sources with names", async (t) => {
  const { core, remote, ids, expectGroups, command } = await start(t);
  const member = (id: string) => ({ entity_id: id, name: NAMES[id] });

  let states = await remote.entityStates();
  t.deepEqual(states[LIVING]!.group_members, []);
  t.deepEqual(states[LIVING]!.group_candidates, [member(BATH), member(KITCHEN)]);
  t.deepEqual(states[OFFICE]!.group_candidates, []);
  t.deepEqual(states[LIVING]!.transfer_sources, []);
  t.deepEqual(states[OFFICE]!.transfer_sources, [member(LIVING)]);
  t.is(states[LIVING]!.group_volume, 40);
  t.is(states[LIVING]!.group_muted, false);

  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  await delay(150);
  states = await remote.entityStates();
  t.deepEqual(states[KITCHEN]!.group_members, [member(LIVING), member(KITCHEN)]);
  t.deepEqual(states[KITCHEN]!.group_candidates, [member(BATH)]);
  t.deepEqual(ids(states[BATH]!.group_candidates), [KITCHEN, LIVING]);
  // only the primary has a playback of its own, the follower can take it over
  t.deepEqual(ids(states[KITCHEN]!.transfer_sources), [LIVING]);
  t.deepEqual(ids(states[LIVING]!.transfer_sources), []);

  // changes of other zones: only the changed lists are sent, and not the interruption by the group change
  let since = remote.events.length;
  core.removeZone(BATH);
  await remote.waitForAttributes(LIVING, (a) => ids(a.group_candidates)?.length === 0, { since });
  await delay(150);
  t.deepEqual(remote.entityChanges(LIVING, since), [{ group_candidates: [] }]);
  since = remote.events.length;
  t.is(await command(KITCHEN, "unjoin"), 200);
  await expectGroups([], [LIVING]);
  await delay(200);
  const sources = remote.entityChanges(OFFICE, since).filter((a) => a.transfer_sources);
  t.deepEqual(
    sources.map((a) => ids(a.transfer_sources)),
    [[KITCHEN, LIVING]] // the kitchen is paused with the queue of the group
  );
});

test.serial("join: the primary stays the first member, also if the command is sent to a follower", async (t) => {
  const { expectGroups, command, requests } = await start(t);
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  t.is(await command(KITCHEN, "join", { group_members: [BATH, LIVING, KITCHEN] }), 200);
  await expectGroups([[LIVING, BATH, KITCHEN]], [LIVING, BATH, KITCHEN]);
  t.deepEqual(requests(), [
    ["group_outputs", out(LIVING), out(KITCHEN)],
    ["group_outputs", out(LIVING), out(BATH)]
  ]);
  // already a member
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  t.is(requests().length, 2);
});

test.serial("unjoin: the player itself, or members of its group only", async (t) => {
  const { core, expectGroups, command, requests } = await start(t);
  t.is(await command(LIVING, "unjoin"), 200);
  t.deepEqual(requests(), []);

  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  // not a member of the group of the bath
  t.is(await command(BATH, "unjoin", { group_members: [KITCHEN] }), 200);
  t.is(await command(LIVING, "unjoin", { group_members: [BATH] }), 200);
  t.deepEqual(requests(), []);
  t.is(await command(LIVING, "unjoin", { group_members: [KITCHEN, BATH] }), 200);
  await expectGroups([], [LIVING]);
  t.deepEqual(requests(), [["ungroup_outputs", out(KITCHEN)]]);
});

test.serial("set_group: the playback continues, and no intermediate group is reported", async (t) => {
  const { remote, ids, expectGroups, command, requests } = await start(t);
  const setGroup = async (id: string, members: string[], groups: string[][], playing: string[]) => {
    const since = remote.events.length;
    t.is(await command(id, "set_group", { group_members: members }), 200);
    await expectGroups(groups, playing);
    for (const entityId of [LIVING, KITCHEN, BATH]) {
      const lists = remote.entityChanges(entityId, since).filter((a) => a.group_members);
      t.true(lists.length <= 1, `${entityId}: ${JSON.stringify(lists.map((a) => ids(a.group_members)))}`);
    }
  };
  await setGroup(LIVING, [KITCHEN], [[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  // replace a member
  await setGroup(LIVING, [BATH], [[LIVING, BATH]], [LIVING, BATH]);
  t.deepEqual(requests().slice(1), [
    ["group_outputs", out(LIVING), out(BATH)],
    ["ungroup_outputs", out(KITCHEN)]
  ]);
  // sent to the follower, the primary leaves: the follower takes over
  await setGroup(BATH, [KITCHEN], [[BATH, KITCHEN]], [BATH, KITCHEN]);
  // unchanged
  const count = requests().length;
  await setGroup(BATH, [KITCHEN, BATH], [[BATH, KITCHEN]], [BATH, KITCHEN]);
  t.is(requests().length, count);
  // the primary plays alone
  await setGroup(BATH, [], [], [BATH]);
  // a follower leaves, the others keep playing together
  await setGroup(BATH, [KITCHEN, LIVING], [[BATH, KITCHEN, LIVING]], [BATH, KITCHEN, LIVING]);
  await setGroup(KITCHEN, [], [[BATH, LIVING]], [BATH, LIVING]);
});

test.serial("a paused group is changed without starting the playback", async (t) => {
  const { core, expectGroups, command, requests } = await start(t);
  core.changeZone(LIVING, (zone) => (zone.state = "paused"));
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], []);
  const started = Date.now();
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  await expectGroups([[LIVING, BATH]], []);
  t.true(Date.now() - started < 1500);
  t.false(requests().some(([name]) => name === "control"));
});

test.serial("the playback is started again if Roon leaves it paused after several changes", async (t) => {
  const { core, expectGroups, command, requests } = await start(t, { interruptionMs: 200 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  // changed in a Roon app at the same time: the playback stays paused
  core.groupOutputs([LIVING, OFFICE].map(out));
  await waitUntil(() => requests().some(([name, , control]) => name === "control" && control === "play"), 7000);
  await expectGroups([[LIVING, OFFICE, BATH]], [LIVING, OFFICE, BATH]);
});

test.serial("a playback paused by the user during several changes is not started again", async (t) => {
  const { core, expectGroups, command, requests } = await start(t, { interruptionMs: 200 });
  t.is(await command(LIVING, "join", { group_members: [KITCHEN] }), 200);
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  await delay(300);
  t.is(await command(LIVING, "set_group", { group_members: [BATH] }), 200);
  t.is(await command(LIVING, "PAUSE"), 200);
  // as in the test before: Roon leaves the playback paused
  core.groupOutputs([LIVING, OFFICE].map(out));
  await delay(6500);
  t.deepEqual(
    requests().filter(([name]) => name === "control"),
    [["control", out(LIVING), "pause"]]
  );
  t.is(core.zone(out(LIVING))!.state, "paused");
});

test.serial("commands sent at the same time are executed one after the other", async (t) => {
  const { expectGroups, command } = await start(t);
  const codes = await Promise.all([
    command(LIVING, "join", { group_members: [KITCHEN] }),
    command(LIVING, "set_group", { group_members: [BATH] }),
    command(KITCHEN, "transfer_playback", { source: BATH })
  ]);
  t.deepEqual(codes, [200, 200, 200]);
  // the kitchen has taken over the playback of the group
  await expectGroups([[LIVING, BATH]], [KITCHEN]);
});

test.serial("transfer_playback: from a player, without a source, and a follower from its own group", async (t) => {
  const { core, expectGroups, command, requests } = await start(t);
  // also between players which can't be grouped
  t.is(await command(OFFICE, "transfer_playback", { source: LIVING }), 200);
  await expectGroups([], [OFFICE]);
  t.is(await command(LIVING, "transfer_playback"), 200);
  await expectGroups([], [LIVING]);
  // the player is the only one which is playing
  t.is(await command(LIVING, "transfer_playback"), 400);
  t.is(await command(LIVING, "transfer_playback", { source: LIVING }), 200);
  t.is(requests().length, 2);

  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  t.is(await command(LIVING, "transfer_playback", { source: KITCHEN }), 200);
  t.is(requests().length, 2);
  t.is(await command(KITCHEN, "transfer_playback"), 200);
  await expectGroups([], [KITCHEN]);
  t.deepEqual(requests().slice(2), [
    ["ungroup_outputs", out(KITCHEN)],
    ["transfer_zone", out(LIVING), out(KITCHEN)]
  ]);

  // a paused playback stays paused
  t.is(await command(KITCHEN, "PAUSE"), 200);
  await expectGroups([], []);
  t.is(await command(BATH, "transfer_playback", { source: KITCHEN }), 200);
  await delay(150);
  t.is(core.zone(BATH)?.state, "paused");
  t.is(await command(BATH, "transfer_playback"), 400);
});

test.serial("players which are not configured: new outputs are offered, deselected ones only as members", async (t) => {
  const { core, remote, ids, command } = await start(t, {
    configured: [LIVING],
    settings: { ignored_outputs: { [out(BATH)]: BATH } }
  });
  await remote.waitForAttributes(LIVING, (a) => ids(a.group_candidates)?.length === 1);
  t.deepEqual((await remote.entityStates())[LIVING]!.group_candidates, [
    { entity_id: out(KITCHEN), name: NAMES[KITCHEN] }
  ]);
  t.is(await command(LIVING, "join", { group_members: [out(KITCHEN)] }), 200);
  await remote.waitForAttributes(LIVING, (a) => ids(a.group_members)?.length === 2);
  // grouped in Roon: the deselected output is shown and can be removed
  const since = remote.events.length;
  core.groupOutputs([LIVING, BATH].map(out));
  await remote.waitForAttributes(LIVING, (a) => ids(a.group_members)?.includes(BATH) === true, { since });
  t.is(await command(LIVING, "unjoin", { group_members: [BATH] }), 200);
  await remote.waitForAttributes(LIVING, (a) => ids(a.group_members)?.length === 2, {
    since: remote.events.length - 1
  });
});

test.serial("invalid group commands", async (t) => {
  const { core, command, expectGroups, requests } = await start(t);
  t.is(await command(LIVING, "join"), 400);
  t.is(await command(LIVING, "join", { group_members: [] }), 400);
  t.is(await command(LIVING, "join", { group_members: KITCHEN }), 400);
  t.is(await command(LIVING, "join", { group_members: [5] }), 400);
  t.is(await command(LIVING, "unjoin", { group_members: [] }), 400);
  t.is(await command(LIVING, "set_group"), 400);
  t.is(await command(LIVING, "join", { group_members: [KITCHEN, "unknown"] }), 404);
  t.is(await command(LIVING, "unjoin", { group_members: ["unknown"] }), 404);
  t.is(await command(LIVING, "transfer_playback", { source: "unknown" }), 404);
  // not compatible
  t.is(await command(LIVING, "join", { group_members: [KITCHEN, OFFICE] }), 400);
  t.is(await command(LIVING, "group_volume"), 400);
  t.is(await command(LIVING, "group_volume", { volume: 101 }), 400);
  t.deepEqual(requests(), []);

  // offline players are left out, unless all of them are offline
  core.removeZone(BATH);
  await delay(30);
  t.is(await command(LIVING, "join", { group_members: [BATH] }), 503);
  t.is(await command(LIVING, "set_group", { group_members: [BATH, KITCHEN] }), 200);
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);

  // an error of the first request is returned
  for (const [error, status] of [
    ["NotSupported", 400],
    ["OutputNotFound", 503],
    ["UnexpectedError", 500]
  ] as const) {
    core.onRequest("transport", "ungroup_outputs", () => error);
    t.is(await command(LIVING, "unjoin"), status);
  }
});

test("scaleGroupLevel: the same factor for all members", (t) => {
  t.is(scaleGroupLevel(20, 40, 20), 10);
  t.is(scaleGroupLevel(20, 40, 0), 0);
  t.is(scaleGroupLevel(20, 40, 100), 50);
  // louder than the group: switched off
  t.is(scaleGroupLevel(60, 40, 80), 100);
  t.is(scaleGroupLevel(60, 0, 30), 60);
  t.is(scaleGroupLevel(20, 40, 70), 35);
  t.is(scaleGroupLevel(40, 40, 70), 70);
  t.is(scaleGroupLevel(0, 0, 30), 30);
  t.is(scaleGroupLevel(100, 100, 50), 50);
  t.is(scaleGroupLevel(0, 0, 0), 0);
});

const volumes = (core: FakeRoonCore, ...entityIds: string[]) =>
  entityIds.map((id) => core.output(out(id))?.volume?.value);

test.serial("group volume: the balance is kept for all members, also after 0", async (t) => {
  const { core, remote, expectGroups, command } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  const expectVolumes = async (living: number, kitchen: number) => {
    await delay(350); // until the reported volume is used again
    t.deepEqual(volumes(core, LIVING, KITCHEN), [living, kitchen]);
    const states = await remote.entityStates();
    t.deepEqual(
      [LIVING, KITCHEN].map((id) => states[id]!.group_volume),
      [living, living]
    );
    t.deepEqual(
      [LIVING, KITCHEN].map((id) => states[id]!.volume),
      [living, kitchen]
    );
  };
  t.is((await remote.entityStates())[KITCHEN]!.group_volume, 40);
  t.is(await command(KITCHEN, "group_volume", { volume: 20 }), 200);
  await expectVolumes(20, 10);
  for (let i = 0; i < 5; i++) {
    t.is(await command(LIVING, "group_volume_down"), 200);
  }
  await expectVolumes(15, 8);
  t.is(await command(LIVING, "group_volume", { volume: 0 }), 200);
  await expectVolumes(0, 0);
  t.is(await command(LIVING, "group_volume", { volume: 40 }), 200);
  await expectVolumes(40, 20);
  t.is(await command(LIVING, "group_volume", { volume: 100 }), 200);
  await expectVolumes(100, 50);
  t.is(await command(LIVING, "group_volume", { volume: 40 }), 200);
  await expectVolumes(40, 20);

  // the volume of a member is changed: this is the new balance
  t.is(await command(KITCHEN, "volume", { volume: 30 }), 200);
  await expectVolumes(40, 30);
  t.is(await command(LIVING, "group_volume", { volume: 20 }), 200);
  await expectVolumes(20, 15);
  // the bath isn't in the group
  t.deepEqual(volumes(core, BATH), [30]);
  t.is(await command(BATH, "group_volume", { volume: 10 }), 200);
  await delay(50);
  t.deepEqual(volumes(core, BATH, LIVING), [10, 20]);
});

test.serial("group volume: the volume limit of a player set in Roon is its 100 %", async (t) => {
  const { core, remote, expectGroups, command } = await start(t, {
    change: (outputs) => {
      // the comfort limit can be exceeded
      Object.assign(outputs[LIVING]!.volume!, { hard_limit_max: 50, soft_limit: 30 });
    }
  });
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  const expectVolumes = async (group: number, living: number, kitchen: number) => {
    await delay(350); // until the reported volume is used again
    t.deepEqual(volumes(core, LIVING, KITCHEN), [living, kitchen]);
    const states = await remote.entityStates();
    t.deepEqual(
      [LIVING, KITCHEN].map((id) => states[id]!.group_volume),
      [group, group]
    );
    // the group and the player use the same range
    t.is(states[LIVING]!.volume, group);
  };
  await expectVolumes(80, 40, 20);
  t.is(await command(KITCHEN, "group_volume", { volume: 40 }), 200);
  await expectVolumes(40, 20, 10);
  t.is(await command(LIVING, "group_volume", { volume: 100 }), 200);
  await expectVolumes(100, 50, 25);
  t.is(await command(LIVING, "group_volume_up"), 200);
  await expectVolumes(100, 50, 25);
  t.is(await command(LIVING, "group_volume", { volume: 80 }), 200);
  await expectVolumes(80, 40, 20);

  // the limit is removed: another level with the same volume
  core.changeZone(core.output(out(LIVING))!.zone_id, (zone) => {
    zone.outputs.forEach((o) => delete o.volume!.hard_limit_max);
  });
  await expectVolumes(40, 40, 20);
  t.is(await command(LIVING, "group_volume", { volume: 20 }), 200);
  await expectVolumes(20, 20, 10);
});

test.serial("group volume: changes of the group and of a player at the same time", async (t) => {
  const { core, remote, expectGroups, command } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  // a real Core applies volume changes on a 500 ms tick
  core.volumeDelayMs = 100;

  const since = remote.events.length;
  t.is(await command(KITCHEN, "group_volume", { volume: 20 }), 200);
  t.is(await command(LIVING, "volume_up"), 200);
  t.is(await command(LIVING, "volume_up"), 200);
  t.is(await command(KITCHEN, "group_volume", { volume: 11 }), 200);
  await delay(700);
  t.deepEqual(volumes(core, LIVING, KITCHEN), [11, 5]);

  // one request at a time for each output, the volume steps in between are replaced by the new group volume
  const requests = (id: string) =>
    core
      .requestsOf("change_volume")
      .filter((r) => r.body.output_id === out(id))
      .map((r) => [r.body.how, r.body.value]);
  t.deepEqual(requests(LIVING), [
    ["absolute", 20],
    ["absolute", 11]
  ]);
  t.deepEqual(requests(KITCHEN), [
    ["absolute", 10],
    ["absolute", 5]
  ]);

  // all volumes follow right away, and never jump back
  const sent = (id: string, name: "volume" | "group_volume") =>
    remote.entityChanges(id, since).flatMap((a) => (a[name] === undefined ? [] : [a[name]]));
  t.deepEqual(sent(LIVING, "volume"), [20, 21, 22, 11]);
  t.deepEqual(sent(KITCHEN, "volume"), [10, 5]);
  t.deepEqual(sent(LIVING, "group_volume"), [20, 21, 22, 11]);
  t.deepEqual(sent(KITCHEN, "group_volume"), [20, 21, 22, 11]);
});

test.serial("group volume: players with +/- only, without volume control and in standby", async (t) => {
  const { core, remote, expectGroups, command } = await start(t, {
    change: (outputs) => {
      outputs[KITCHEN]!.volume = { type: "incremental" } as Volume;
      outputs[BATH]!.source_controls = [
        { control_key: "1", display_name: "Bath", supports_standby: true, status: "standby" }
      ];
      outputs[BATH]!.volume!.value = 80;
      delete outputs[OFFICE]!.volume;
    }
  });
  let states = await remote.entityStates();
  t.is(states[KITCHEN]!.group_volume, undefined);
  t.is(states[OFFICE]!.group_volume, undefined);
  t.is(await command(KITCHEN, "group_volume", { volume: 10 }), 400);
  t.is(await command(OFFICE, "group_volume_up"), 400);
  t.is(await command(OFFICE, "group_mute"), 400);

  core.groupOutputs([LIVING, KITCHEN, BATH].map(out));
  await expectGroups([[LIVING, KITCHEN, BATH]], [LIVING, KITCHEN]);
  states = await remote.entityStates();
  // the loudest one is switched off
  t.is(states[KITCHEN]!.group_volume, 40);

  t.is(await command(KITCHEN, "group_volume_up"), 200);
  await delay(50);
  const requests = core.requestsOf("change_volume").map((r) => r.body);
  t.like(
    requests.find((r) => r.output_id === out(KITCHEN)),
    { how: "relative", value: 1 }
  );
  t.like(
    requests.find((r) => r.output_id === out(LIVING)),
    { how: "absolute", value: 41 }
  );
  t.is(core.requestsOf("change_volume").length, 3);
});

test.serial("group mute: muted if all members are muted, the toggle mutes all in a mixed state", async (t) => {
  const { core, remote, expectGroups, command } = await start(t);
  core.groupOutputs([LIVING, KITCHEN].map(out));
  await expectGroups([[LIVING, KITCHEN]], [LIVING, KITCHEN]);
  const muted = async () => {
    await delay(50);
    const states = await remote.entityStates();
    return [LIVING, KITCHEN].map((id) => [states[id]!.muted, states[id]!.group_muted]);
  };
  t.is(await command(KITCHEN, "mute"), 200);
  t.deepEqual(await muted(), [
    [false, false],
    [true, false]
  ]);
  t.is(await command(KITCHEN, "group_mute_toggle"), 200);
  t.deepEqual(await muted(), [
    [true, true],
    [true, true]
  ]);
  t.is(await command(LIVING, "group_mute_toggle"), 200);
  t.deepEqual(await muted(), [
    [false, false],
    [false, false]
  ]);
  t.is(await command(LIVING, "group_mute"), 200);
  t.is(await command(LIVING, "group_unmute"), 200);
  t.deepEqual(await muted(), [
    [false, false],
    [false, false]
  ]);
  t.false(core.output(out(BATH))!.volume!.is_muted!);
});
