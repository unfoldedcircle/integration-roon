/**
 * Tests for media-player entity commands and the Roon call helper.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import { mock } from "node:test";
import * as uc from "@unfoldedcircle/integration-api";
import type { Output, ResultCallback } from "node-roon-api";
import type RoonApiTransport from "node-roon-api-transport";
import {
  findStandbyControl,
  getLoopMode,
  parseSeekPosition,
  RoonMediaPlayer,
  SimpleCommands,
  type RoonDriver
} from "../src/media-player.js";
import { OutputVolumes, VOLUME_RECONCILE_DELAY_MS } from "../src/output-volume.js";
import type { BrowseService } from "../src/roon-browse.js";
import { mapRoonErrorToStatusCode, ROON_CALL_TIMEOUT_MS, roonCall } from "../src/util.js";

type Call = { method: string; args: unknown[] };

/**
 * Fake Roon transport: records every call and answers the callback with `result`.
 * `result === "never"` simulates a lost request: the callback is never called.
 */
function createFakeTransport(result: string | false | "never" = false) {
  const calls: Call[] = [];
  const handler = (method: string) => {
    return (...args: unknown[]) => {
      calls.push({ method, args: args.slice(0, -1) });
      const cb = args[args.length - 1] as ResultCallback;
      if (result !== "never") {
        cb(result);
      }
    };
  };
  const transport = {
    control: handler("control"),
    seek: handler("seek"),
    change_settings: handler("change_settings"),
    change_volume: handler("change_volume"),
    pause_all: handler("pause_all"),
    mute_all: handler("mute_all"),
    mute: handler("mute"),
    standby: handler("standby"),
    convenience_switch: handler("convenience_switch")
  } as unknown as RoonApiTransport;
  return { transport, calls };
}

function createPlayer(options: {
  result?: string | false | "never";
  output?: Output;
  groupedOutputs?: Output[];
  groupVolume?: boolean;
  volumeStep?: number;
  browseService?: Partial<BrowseService>;
}) {
  const { transport, calls } = createFakeTransport(options.result ?? false);
  const attributeUpdates: uc.EntityAttributes[] = [];
  const driver: RoonDriver = {
    roonPaired: true,
    speakerGroups: { waitForChange: () => undefined } as never,
    outputIdOfPlayer: () => undefined,
    roonTransport: transport,
    browseService: (options.browseService ?? null) as BrowseService | null,
    getDefaultZoneOutput: () => options.output,
    getGroupedOutputs: () => options.groupedOutputs ?? [],
    groupVolume: options.groupVolume,
    getZoneOrOutputId: (entityId: string) => entityId,
    setEntityState: () => {},
    outputVolumes: new OutputVolumes({
      get roonTransport() {
        return driver.roonTransport;
      },
      get volumeStep() {
        return options.volumeStep;
      },
      outputVolumeChanged: (outputId, settled) => {
        // like the driver: the entity shows the volume of its own output
        if (outputId !== options.output?.output_id) {
          return;
        }
        const volume = driver.outputVolumes.percentage(options.output);
        if (volume !== undefined && (!settled || attributeUpdates.at(-1)?.volume !== volume)) {
          attributeUpdates.push({ [uc.MediaPlayerAttributes.Volume]: volume });
        }
      }
    })
  };
  const player = new RoonMediaPlayer("zone-1", "Living Room", {}, driver);
  return { player, calls, attributeUpdates, driver };
}

function output(sourceControls?: Output["source_controls"]): Output {
  return {
    output_id: "output-1",
    zone_id: "zone-1",
    display_name: "Output",
    state: "stopped",
    source_controls: sourceControls,
    volume: { type: "number", min: 0, max: 100, step: 1, value: 20, is_muted: false }
  };
}

// --- roonCall -----------------------------------------------------------------------------------------------------

test("roonCall: resolves when the callback reports success", async (t) => {
  await t.notThrowsAsync(roonCall((reply) => reply(false), 50));
});

test("roonCall: rejects with the Roon error name", async (t) => {
  const err = await t.throwsAsync(roonCall((reply) => reply("ZoneNotFound"), 50));
  t.is(err?.message, "ZoneNotFound");
});

test("roonCall: rejects with Timeout if the callback is never called", async (t) => {
  const err = await t.throwsAsync(roonCall(() => {}, 20));
  t.is(err?.message, "Timeout");
});

test("roonCall: ignores a callback after the timeout and settles only once", async (t) => {
  let late: ((error: string | false) => void) | undefined;
  const err = await t.throwsAsync(
    roonCall((cb) => {
      late = cb;
    }, 20)
  );
  t.is(err?.message, "Timeout");
  t.notThrows(() => late?.(false));
  t.notThrows(() => late?.("NetworkError"));
});

test("roonCall: rejects if the invoked function throws", async (t) => {
  const err = await t.throwsAsync(
    roonCall(() => {
      throw new Error("boom");
    }, 50)
  );
  t.is(err?.message, "boom");
});

test("roonCall: default timeout is 5 seconds", (t) => {
  t.is(ROON_CALL_TIMEOUT_MS, 5000);
});

test("mapRoonErrorToStatusCode: Timeout and NetworkError are ServiceUnavailable", (t) => {
  t.is(mapRoonErrorToStatusCode(new Error("Timeout")), uc.StatusCodes.ServiceUnavailable);
  t.is(mapRoonErrorToStatusCode("NetworkError"), uc.StatusCodes.ServiceUnavailable);
  t.is(mapRoonErrorToStatusCode(new Error("NetworkError")), uc.StatusCodes.ServiceUnavailable);
  t.is(mapRoonErrorToStatusCode("InvalidItemKey"), uc.StatusCodes.BadRequest);
  t.is(mapRoonErrorToStatusCode("Something"), uc.StatusCodes.ServerError);
});

// --- command: transport errors and timeouts -----------------------------------------------------------------------

test.serial("command: a lost Roon request returns ServiceUnavailable after the timeout", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { player, calls } = createPlayer({ result: "never" });
    const pending = player.command(uc.MediaPlayerCommands.Next);
    // let the command reach the transport call
    await Promise.resolve();
    await Promise.resolve();
    t.is(calls.length, 1);
    mock.timers.tick(ROON_CALL_TIMEOUT_MS);
    t.is(await pending, uc.StatusCodes.ServiceUnavailable);
  } finally {
    mock.timers.reset();
  }
});

test("command: NetworkError from Roon returns ServiceUnavailable", async (t) => {
  const { player } = createPlayer({ result: "NetworkError" });
  t.is(await player.command(uc.MediaPlayerCommands.Stop), uc.StatusCodes.ServiceUnavailable);
});

test("command: Roon error is not reported as Ok", async (t) => {
  const { player } = createPlayer({ result: "InvalidRequest", output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.Shuffle, { shuffle: true }), uc.StatusCodes.ServerError);
  t.is(await player.command(uc.MediaPlayerCommands.MuteToggle), uc.StatusCodes.ServerError);
});

test("command: volume up is acknowledged without waiting for Roon", async (t) => {
  // Roon errors of queued volume changes are only logged: the command was already acknowledged
  const { player, calls } = createPlayer({ result: "never", output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  // second step is held back while the first request is in flight
  t.is(calls.length, 1);
});

test("command: volume up uses the change_volume transport call", async (t) => {
  const { player, calls, attributeUpdates } = createPlayer({ output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(calls.length, 1);
  t.is(calls[0]?.method, "change_volume");
  t.deepEqual(calls[0]?.args, ["output-1", "relative_step", 1]);
  // optimistic attribute update: 20 + 1 step
  t.deepEqual(attributeUpdates, [{ [uc.MediaPlayerAttributes.Volume]: 21 }]);
});

test("command: volume up uses the automatic step size of the volume control (0.1 dB steps)", async (t) => {
  const out = output();
  out.volume = { type: "db", min: -99.9, max: -10, step: 0.1, value: -40, is_muted: false };
  const { player, calls, attributeUpdates } = createPlayer({ output: out });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  // one key press is 1 dB: 10 device steps
  t.deepEqual(calls[0]?.args, ["output-1", "relative_step", 10]);
  t.deepEqual(attributeUpdates, [{ [uc.MediaPlayerAttributes.Volume]: 68 }]);
});

test("command: volume down uses the configured volume step", async (t) => {
  const { player, calls, attributeUpdates } = createPlayer({ output: output(), volumeStep: 3 });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeDown), uc.StatusCodes.Ok);
  t.deepEqual(calls[0]?.args, ["output-1", "relative_step", -3]);
  t.deepEqual(attributeUpdates, [{ [uc.MediaPlayerAttributes.Volume]: 17 }]);
});

test("command: group volume setting: volume up / down changes all outputs of a grouped zone by their own step size", async (t) => {
  const dbOutput = output();
  dbOutput.output_id = "output-2";
  dbOutput.volume = { type: "db", min: -80, max: 0, step: 0.5, value: -30, is_muted: false };
  const incremental = output();
  incremental.output_id = "output-3";
  incremental.volume = { type: "incremental" };
  const fixed = output();
  fixed.output_id = "output-4";
  fixed.volume = undefined;
  const { player, calls, attributeUpdates } = createPlayer({
    output: output(),
    groupedOutputs: [dbOutput, incremental, fixed],
    groupVolume: true
  });

  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => c.args),
    [
      ["output-1", "relative_step", 1],
      ["output-2", "relative_step", 2],
      ["output-3", "relative", 1]
    ]
  );
  // only the entity's own output is shown
  t.deepEqual(attributeUpdates, [{ [uc.MediaPlayerAttributes.Volume]: 21 }]);

  t.is(await player.command(uc.MediaPlayerCommands.VolumeDown), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.slice(3).map((c) => c.args),
    [
      ["output-1", "relative_step", -1],
      ["output-2", "relative_step", -2],
      ["output-3", "relative", -1]
    ]
  );
});

test("command: without the group volume setting, volume and mute only change the entity's own output", async (t) => {
  const other = output();
  other.output_id = "output-2";
  const { player, calls } = createPlayer({ output: output(), groupedOutputs: [other] });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Volume, { volume: 50 }), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Mute), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => [c.method, c.args[0]]),
    [
      ["change_volume", "output-1"],
      ["change_volume", "output-1"],
      ["mute", "output-1"]
    ]
  );
});

test("command: group volume setting: mute applies to all outputs with volume control, the slider only to its own", async (t) => {
  const other = output();
  other.output_id = "output-2";
  const fixed = output();
  fixed.output_id = "output-3";
  fixed.volume = undefined;
  const { player, calls } = createPlayer({ output: output(), groupedOutputs: [other, fixed], groupVolume: true });
  t.is(await player.command(uc.MediaPlayerCommands.Mute), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Unmute), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Volume, { volume: 50 }), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => c.args),
    [
      ["output-1", "mute"],
      ["output-2", "mute"],
      ["output-1", "unmute"],
      ["output-2", "unmute"],
      ["output-1", "absolute", 50]
    ]
  );
});

test("command: group volume setting: a failed mute of a grouped output is reported", async (t) => {
  const other = output();
  other.output_id = "output-2";
  const { player, driver } = createPlayer({ output: output(), groupedOutputs: [other], groupVolume: true });
  const muted: string[] = [];
  (driver.roonTransport as unknown as { mute: unknown }).mute = (
    outputId: string,
    _how: string,
    reply: ResultCallback
  ) => {
    muted.push(outputId);
    reply(outputId === "output-2" ? "InvalidRequest" : false);
  };
  t.not(await player.command(uc.MediaPlayerCommands.Mute), uc.StatusCodes.Ok);
  t.deepEqual(muted, ["output-1", "output-2"]);
});

test("command: mute and unmute are sent as discrete commands, mute_toggle uses the muted attribute", async (t) => {
  const { player, calls } = createPlayer({ output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.Mute), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Unmute), uc.StatusCodes.Ok);
  // discrete commands don't depend on the current state
  t.is(await player.command(uc.MediaPlayerCommands.Mute), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.MuteToggle), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => [c.method, ...c.args]),
    [
      ["mute", "output-1", "mute"],
      ["mute", "output-1", "unmute"],
      ["mute", "output-1", "mute"],
      ["mute", "output-1", "mute"]
    ]
  );

  const noOutput = createPlayer({});
  t.is(await noOutput.player.command(uc.MediaPlayerCommands.Mute), uc.StatusCodes.ServiceUnavailable);
  t.is(await noOutput.player.command(uc.MediaPlayerCommands.Unmute), uc.StatusCodes.ServiceUnavailable);
});

test("command mute_toggle: the last command decides if Roon doesn't report the mute state", async (t) => {
  const out = output();
  out.volume = { type: "incremental" };
  const { player, calls } = createPlayer({ output: out });
  for (let i = 0; i < 3; i++) {
    t.is(await player.command(uc.MediaPlayerCommands.MuteToggle), uc.StatusCodes.Ok);
  }
  t.is(await player.command(uc.MediaPlayerCommands.Unmute), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.MuteToggle), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => c.args[1]),
    ["mute", "unmute", "mute", "unmute", "mute"]
  );
});

test("simple commands: names follow the simple command rules", (t) => {
  for (const name of Object.values(SimpleCommands)) {
    t.regex(name, /^[A-Z0-9/_.:+#*°@%()?-]{1,20}$/);
  }
});

test("simple commands: play and pause are discrete, Roon Radio changes the zone setting", async (t) => {
  const { player, calls } = createPlayer({ output: output() });
  for (const cmd of [
    SimpleCommands.Play,
    SimpleCommands.Pause,
    SimpleCommands.RoonRadioOn,
    SimpleCommands.RoonRadioOff,
    SimpleCommands.PauseAll,
    SimpleCommands.MuteAll,
    SimpleCommands.UnmuteAll
  ]) {
    t.is(await player.command(cmd), uc.StatusCodes.Ok, cmd);
  }
  t.deepEqual(
    calls.map((c) => [c.method, ...c.args]),
    [
      ["control", "zone-1", "play"],
      ["control", "zone-1", "pause"],
      ["change_settings", "zone-1", { auto_radio: true }],
      ["change_settings", "zone-1", { auto_radio: false }],
      ["pause_all"],
      ["mute_all", "mute"],
      ["mute_all", "unmute"]
    ]
  );
});

test("simple commands: Roon errors and an unpaired Core are reported", async (t) => {
  const failing = createPlayer({ result: "NetworkError", output: output() });
  t.is(await failing.player.command(SimpleCommands.PauseAll), uc.StatusCodes.ServiceUnavailable);
  t.is(await failing.player.command(SimpleCommands.RoonRadioOn), uc.StatusCodes.ServiceUnavailable);

  const unpaired = createPlayer({ output: output() });
  (unpaired.driver as { roonPaired: boolean }).roonPaired = false;
  t.is(await unpaired.player.command(SimpleCommands.Play), uc.StatusCodes.ServiceUnavailable);
  t.is(unpaired.calls.length, 0);

  // lower case names are not simple commands
  const { player } = createPlayer({ output: output() });
  t.is(await player.command("pause_all"), uc.StatusCodes.BadRequest);
});

test("command: volume sets an absolute value and updates the attribute", async (t) => {
  const { player, calls, attributeUpdates } = createPlayer({ output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.Volume, { volume: 42 }), uc.StatusCodes.Ok);
  t.deepEqual(calls[0]?.args, ["output-1", "absolute", 42]);
  t.deepEqual(attributeUpdates, [{ [uc.MediaPlayerAttributes.Volume]: 42 }]);
});

test("command: incremental volume uses relative steps without attribute update", async (t) => {
  const out = output();
  out.volume = { type: "incremental", is_muted: false };
  const { player, calls, attributeUpdates } = createPlayer({ output: out });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeDown), uc.StatusCodes.Ok);
  t.deepEqual(calls[0]?.args, ["output-1", "relative", -1]);
  t.deepEqual(attributeUpdates, []);
});

test("command: volume steps while a request is in flight build on the expected value", async (t) => {
  const { player, calls, attributeUpdates } = createPlayer({ result: "never", output: output() });
  for (let i = 0; i < 3; i++) {
    t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  }
  t.is(calls.length, 1);
  t.deepEqual(
    attributeUpdates.map((a) => a[uc.MediaPlayerAttributes.Volume]),
    [21, 22, 23]
  );
});

test("command: Roon's lagging volume is held back until all changes are sent, then taken over", async (t) => {
  const out = output();
  const { player, attributeUpdates, driver } = createPlayer({ output: out });
  t.false(driver.outputVolumes.pending(out.output_id));

  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  // optimistic values only, and the driver must not send Roon's volume from zone updates yet
  t.true(driver.outputVolumes.pending(out.output_id));
  t.deepEqual(
    attributeUpdates.map((a) => a[uc.MediaPlayerAttributes.Volume]),
    [21, 22]
  );

  // Roon applied a different value than expected, e.g. because of a volume limit
  out.volume!.value = 21;
  await new Promise((resolve) => setTimeout(resolve, VOLUME_RECONCILE_DELAY_MS + 100));
  t.false(driver.outputVolumes.pending(out.output_id));
  t.deepEqual(attributeUpdates.at(-1), { [uc.MediaPlayerAttributes.Volume]: 21 });
});

test("command: volume steps are dropped when Roon is no longer paired", async (t) => {
  const { player, calls, driver } = createPlayer({ result: "never", output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(calls.length, 1);
  (driver as { roonPaired: boolean }).roonPaired = false;
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.ServiceUnavailable);
  (driver as { roonPaired: boolean }).roonPaired = true;
  // the forgotten request doesn't block the queue: a new request is sent right away, without the dropped step
  t.is(await player.command(uc.MediaPlayerCommands.VolumeDown), uc.StatusCodes.Ok);
  t.is(calls.length, 2);
  t.deepEqual(calls[1]?.args, ["output-1", "relative_step", -1]);
});

test("command: volume commands are ignored if the output has no volume control", async (t) => {
  const out = output();
  out.volume = undefined;
  const { player, calls, attributeUpdates } = createPlayer({ output: out });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.VolumeDown), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Volume, { volume: 20 }), uc.StatusCodes.Ok);
  t.is(calls.length, 0);
  t.deepEqual(attributeUpdates, []);
  // an invalid parameter is still an error
  t.is(await player.command(uc.MediaPlayerCommands.Volume, { volume: 101 }), uc.StatusCodes.BadRequest);
});

test("command: setting a volume level is ignored if the output only has + and -", async (t) => {
  const out = output();
  out.volume = { type: "incremental", is_muted: false };
  const { player, calls, attributeUpdates } = createPlayer({ output: out });
  t.is(await player.command(uc.MediaPlayerCommands.Volume, { volume: 20 }), uc.StatusCodes.Ok);
  t.is(calls.length, 0);
  t.deepEqual(attributeUpdates, []);
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.deepEqual(calls[0]?.args, ["output-1", "relative", 1]);
});

test("command: group volume setting: volume steps change the grouped outputs if the own output has no volume control", async (t) => {
  const out = output();
  out.volume = undefined;
  const other = output();
  other.output_id = "output-2";
  const { player, calls, attributeUpdates } = createPlayer({
    output: out,
    groupedOutputs: [other],
    groupVolume: true
  });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => c.args),
    [["output-2", "relative_step", 1]]
  );
  t.deepEqual(attributeUpdates, []);
});

test("command: volume commands without an output return ServiceUnavailable", async (t) => {
  const { player, calls } = createPlayer({});
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.ServiceUnavailable);
  t.is(await player.command(uc.MediaPlayerCommands.MuteToggle), uc.StatusCodes.ServiceUnavailable);
  t.is(calls.length, 0);
});

// --- seek ---------------------------------------------------------------------------------------------------------

test("parseSeekPosition: accepts finite numbers >= 0 only", (t) => {
  t.is(parseSeekPosition(0), 0);
  t.is(parseSeekPosition(42.5), 42.5);
  t.is(parseSeekPosition("12"), 12);
  t.is(parseSeekPosition(undefined), undefined);
  t.is(parseSeekPosition(null), undefined);
  t.is(parseSeekPosition(""), undefined);
  t.is(parseSeekPosition(" "), undefined);
  t.is(parseSeekPosition("abc"), undefined);
  t.is(parseSeekPosition(-1), undefined);
  t.is(parseSeekPosition(Number.NaN), undefined);
  t.is(parseSeekPosition(Number.POSITIVE_INFINITY), undefined);
  t.is(parseSeekPosition(true), undefined);
});

test("command seek: invalid position returns BadRequest without calling Roon", async (t) => {
  const { player, calls } = createPlayer({});
  t.is(await player.command(uc.MediaPlayerCommands.Seek), uc.StatusCodes.BadRequest);
  t.is(await player.command(uc.MediaPlayerCommands.Seek, { media_position: -5 }), uc.StatusCodes.BadRequest);
  t.is(await player.command(uc.MediaPlayerCommands.Seek, { media_position: "abc" }), uc.StatusCodes.BadRequest);
  t.is(calls.length, 0);
});

test("command seek: not possible in a live stream, returns BadRequest without calling Roon", async (t) => {
  const { player, calls } = createPlayer({ output: output() });
  player.attributes = { [uc.MediaPlayerAttributes.MediaType]: uc.KnownMediaContentType.Radio };
  t.is(await player.command(uc.MediaPlayerCommands.Seek, { media_position: 30 }), uc.StatusCodes.BadRequest);
  t.is(calls.length, 0);

  player.attributes = { [uc.MediaPlayerAttributes.MediaType]: uc.KnownMediaContentType.Music };
  t.is(await player.command(uc.MediaPlayerCommands.Seek, { media_position: 30 }), uc.StatusCodes.Ok);
  t.is(calls.length, 1);
});

test("command seek: valid position is sent as absolute seek", async (t) => {
  const { player, calls } = createPlayer({});
  t.is(await player.command(uc.MediaPlayerCommands.Seek, { media_position: 42 }), uc.StatusCodes.Ok);
  t.deepEqual(calls, [{ method: "seek", args: ["zone-1", "absolute", 42] }]);
});

// --- play_pause, repeat, play_media -------------------------------------------------------------------------------

test("command play_pause: uses Roon's playpause control regardless of the cached state", async (t) => {
  const { player, calls } = createPlayer({});
  player.attributes![uc.MediaPlayerAttributes.State] = uc.MediaPlayerStates.Playing;
  t.is(await player.command(uc.MediaPlayerCommands.PlayPause), uc.StatusCodes.Ok);
  player.attributes![uc.MediaPlayerAttributes.State] = uc.MediaPlayerStates.Paused;
  t.is(await player.command(uc.MediaPlayerCommands.PlayPause), uc.StatusCodes.Ok);
  t.deepEqual(calls, [
    { method: "control", args: ["zone-1", "playpause"] },
    { method: "control", args: ["zone-1", "playpause"] }
  ]);
});

test("getLoopMode: maps repeat modes and rejects unknown values", (t) => {
  t.is(getLoopMode(uc.RepeatMode.Off), "disabled");
  t.is(getLoopMode(uc.RepeatMode.All), "loop");
  t.is(getLoopMode(uc.RepeatMode.One), "loop_one");
  t.is(getLoopMode("SHUFFLE"), undefined);
  t.is(getLoopMode(undefined), undefined);
  t.is(getLoopMode(1), undefined);
});

test("command repeat: unknown value returns BadRequest, valid value changes the loop setting", async (t) => {
  const { player, calls } = createPlayer({});
  t.is(await player.command(uc.MediaPlayerCommands.Repeat, { repeat: "FOREVER" }), uc.StatusCodes.BadRequest);
  t.is(await player.command(uc.MediaPlayerCommands.Repeat), uc.StatusCodes.BadRequest);
  t.is(calls.length, 0);

  t.is(await player.command(uc.MediaPlayerCommands.Repeat, { repeat: uc.RepeatMode.One }), uc.StatusCodes.Ok);
  t.deepEqual(calls, [{ method: "change_settings", args: ["zone-1", { loop: "loop_one" }] }]);
});

test("command play_media: missing or non-string media_id returns BadRequest", async (t) => {
  let played = 0;
  const { player } = createPlayer({
    browseService: {
      playItemById: async () => {
        played++;
        return uc.StatusCodes.Ok;
      },
      playItemByPath: async () => {
        played++;
        return uc.StatusCodes.Ok;
      }
    }
  });
  t.is(await player.command(uc.MediaPlayerCommands.PlayMedia), uc.StatusCodes.BadRequest);
  t.is(await player.command(uc.MediaPlayerCommands.PlayMedia, { media_id: 42 }), uc.StatusCodes.BadRequest);
  t.is(await player.command(uc.MediaPlayerCommands.PlayMedia, { media_id: "" }), uc.StatusCodes.BadRequest);
  t.is(await player.command(uc.MediaPlayerCommands.PlayMedia, { media_id: true }), uc.StatusCodes.BadRequest);
  t.is(played, 0);

  t.is(
    await player.command(uc.MediaPlayerCommands.PlayMedia, { media_id: "Library/Albums/X", media_type: "path" }),
    uc.StatusCodes.Ok
  );
  t.is(played, 1);
});

// --- on / off -----------------------------------------------------------------------------------------------------

test("findStandbyControl: requires standby support and a determinate status", (t) => {
  t.is(findStandbyControl(undefined), undefined);
  t.is(findStandbyControl(output()), undefined);
  t.is(
    findStandbyControl(
      output([
        { display_name: "a", status: "indeterminate", supports_standby: true, control_key: "a" },
        { display_name: "b", status: "selected", supports_standby: false, control_key: "b" }
      ])
    ),
    undefined
  );
  t.is(
    findStandbyControl(
      output([
        { display_name: "a", status: "indeterminate", supports_standby: true, control_key: "a" },
        { display_name: "c", status: "standby", supports_standby: true, control_key: "c" }
      ])
    )?.control_key,
    "c"
  );
});

test("command on/off: uses the standby source control of the output", async (t) => {
  const { player, calls } = createPlayer({
    output: output([{ display_name: "Amp", status: "standby", supports_standby: true, control_key: "1" }])
  });
  t.is(await player.command(uc.MediaPlayerCommands.On), uc.StatusCodes.Ok);
  t.is(await player.command(uc.MediaPlayerCommands.Off), uc.StatusCodes.Ok);
  t.deepEqual(calls, [
    { method: "convenience_switch", args: ["output-1", { control_key: "1" }] },
    { method: "standby", args: ["output-1", { control_key: "1" }] }
  ]);
});

test("command toggle: the status of the standby source control decides, not the entity state", async (t) => {
  // a stopped zone has the state STANDBY, also if the device is on
  for (const state of [uc.MediaPlayerStates.Standby, uc.MediaPlayerStates.Playing]) {
    for (const [status, method] of [
      ["selected", "standby"],
      ["standby", "convenience_switch"],
      ["deselected", "convenience_switch"]
    ] as const) {
      const { player, calls } = createPlayer({
        output: output([{ display_name: "Amp", status, supports_standby: true, control_key: "1" }])
      });
      player.attributes = { [uc.MediaPlayerAttributes.State]: state };
      t.is(await player.command(uc.MediaPlayerCommands.Toggle), uc.StatusCodes.Ok);
      t.deepEqual(calls, [{ method, args: ["output-1", { control_key: "1" }] }], `${state} ${status}`);
    }
  }
});

test("command on: Roon answers SourceControlNotFound and switches the device on afterwards", async (t) => {
  const out = output([{ display_name: "Amp", status: "standby", supports_standby: true, control_key: "1" }]);
  const { player, calls } = createPlayer({ result: "SourceControlNotFound", output: out });
  const pending = player.command(uc.MediaPlayerCommands.On);
  setTimeout(() => (out.source_controls![0]!.status = "selected"), 100);
  t.is(await pending, uc.StatusCodes.Ok);
  // already on
  t.is(await player.command(uc.MediaPlayerCommands.On), uc.StatusCodes.Ok);
  t.deepEqual(
    calls.map((c) => c.method),
    ["convenience_switch", "convenience_switch"]
  );
});

test("command on: an error is returned if the device stays off", async (t) => {
  const { player } = createPlayer({
    result: "SourceControlNotFound",
    output: output([{ display_name: "Amp", status: "standby", supports_standby: true, control_key: "1" }])
  });
  t.not(await player.command(uc.MediaPlayerCommands.On), uc.StatusCodes.Ok);
});

test("command toggle: the entity state decides without a usable source control", async (t) => {
  for (const [state, control] of [
    [uc.MediaPlayerStates.Standby, "play"],
    [uc.MediaPlayerStates.Off, "play"],
    [uc.MediaPlayerStates.Playing, "stop"],
    [uc.MediaPlayerStates.Paused, "stop"]
  ] as const) {
    const { player, calls } = createPlayer({
      output: output([{ display_name: "Amp", status: "indeterminate", supports_standby: true, control_key: "1" }])
    });
    player.attributes = { [uc.MediaPlayerAttributes.State]: state };
    t.is(await player.command(uc.MediaPlayerCommands.Toggle), uc.StatusCodes.Ok);
    t.deepEqual(calls, [{ method: "control", args: ["zone-1", control] }], state);
  }
});

test("command on/off: falls back to play/stop without a usable source control", async (t) => {
  for (const out of [
    undefined,
    output(),
    output([{ display_name: "Amp", status: "indeterminate", supports_standby: true, control_key: "1" }])
  ]) {
    const { player, calls } = createPlayer({ output: out });
    // even if the last zone update reported standby support
    player.updateStandbySupport(true);
    t.is(await player.command(uc.MediaPlayerCommands.On), uc.StatusCodes.Ok);
    t.is(await player.command(uc.MediaPlayerCommands.Off), uc.StatusCodes.Ok);
    t.deepEqual(calls, [
      { method: "control", args: ["zone-1", "play"] },
      { method: "control", args: ["zone-1", "stop"] }
    ]);
  }
});

test("command on/off: Roon errors are returned, not Ok", async (t) => {
  const { player } = createPlayer({
    result: "ZoneNotFound",
    output: output([{ display_name: "Amp", status: "selected", supports_standby: true, control_key: "1" }])
  });
  t.is(await player.command(uc.MediaPlayerCommands.On), uc.StatusCodes.ServiceUnavailable);
  t.is(await player.command(uc.MediaPlayerCommands.Off), uc.StatusCodes.ServiceUnavailable);
});

test("command: volume steps are not held back by a request sent over a previous Roon connection", async (t) => {
  const { player, calls, driver } = createPlayer({ result: "never", output: output() });
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(calls.length, 1);
  // re-paired: new transport instance
  const fresh = createFakeTransport(false);
  (driver as { roonTransport: RoonApiTransport | null }).roonTransport = fresh.transport;
  t.is(await player.command(uc.MediaPlayerCommands.VolumeUp), uc.StatusCodes.Ok);
  t.is(fresh.calls.length, 1);
  t.deepEqual(fresh.calls[0]?.args, ["output-1", "relative_step", 1]);
});
