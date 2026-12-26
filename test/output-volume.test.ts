import test, { type ExecutionContext } from "ava";
import type { Output, Volume } from "node-roon-api";
import type RoonApiTransport from "node-roon-api-transport";
import { OutputVolumes, VOLUME_RECONCILE_DELAY_MS } from "../src/output-volume.js";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SETTLED_MS = VOLUME_RECONCILE_DELAY_MS + 50;

function createOutput(id: string, volume?: Partial<Volume>): Output {
  return {
    output_id: id,
    zone_id: `zone-${id}`,
    display_name: id,
    volume: { type: "number", min: 0, max: 100, step: 1, value: 20, is_muted: false, ...volume }
  } as Output;
}

/** Volume requests are answered with `complete`, the remaining ones at the end of the test. */
function create(t: ExecutionContext, volumeStep?: number) {
  const requests: { transport: string; id: string; how: string; value: number }[] = [];
  const callbacks: ((error: string | false) => void)[] = [];
  const changes: [string, boolean][] = [];
  const createTransport = (name: string) =>
    ({
      change_volume: (id: string, how: string, value: number, cb: (error: string | false) => void) => {
        requests.push({ transport: name, id, how, value });
        callbacks.push(cb);
      }
    }) as unknown as RoonApiTransport;
  const driver = {
    roonTransport: createTransport("first") as RoonApiTransport | null,
    volumeStep,
    outputVolumeChanged: (id: string, settled: boolean) => {
      changes.push([id, settled]);
    }
  };
  const complete = async (error: string | false = false) => {
    callbacks.shift()!(error);
    await delay(1);
  };
  t.teardown(() => callbacks.forEach((reply) => reply(false)));
  const sent = () => requests.map((r) => [r.id, r.how, r.value]);
  return { volumes: new OutputVolumes(driver), driver, requests, sent, changes, complete, createTransport };
}

test("without a change, the volume reported by Roon is used", (t) => {
  const { volumes } = create(t);
  t.is(volumes.value(createOutput("a")), 20);
  t.is(volumes.percentage(createOutput("a", { max: 40 })), 50);
  t.false(volumes.pending("a"));
  t.is(volumes.percentage(createOutput("a", { type: "incremental" })), undefined);
  t.is(volumes.percentage({ ...createOutput("a"), volume: undefined }), undefined);
});

test("one request at a time: changes are expected right away, and sent together with the next request", async (t) => {
  const { volumes, sent, changes, complete } = create(t);
  const output = createOutput("a");
  volumes.step(output, 1);
  volumes.step(output, 1);
  volumes.setPercentage(output, 50);
  volumes.step(output, -1);
  t.deepEqual(sent(), [["a", "relative_step", 1]]);
  t.is(volumes.value(output), 49);
  t.true(volumes.pending("a"));

  output.volume!.value = 21;
  t.is(volumes.value(output), 49, "Roon's volume is held back");
  await complete();
  await complete();
  t.deepEqual(sent().slice(1), [
    ["a", "absolute", 50],
    ["a", "relative_step", -1]
  ]);
  await complete();

  // Roon applied something else, e.g. the volume was also changed on the device
  output.volume!.value = 45;
  t.true(volumes.pending("a"));
  await delay(SETTLED_MS);
  t.false(volumes.pending("a"));
  t.is(volumes.value(output), 45);
  t.deepEqual(changes.at(-1), ["a", true]);
  t.is(changes.filter(([, settled]) => settled).length, 1);
});

test("outputs don't wait for each other", async (t) => {
  const { volumes, sent, complete } = create(t);
  const [a, b] = [createOutput("a"), createOutput("b", { value: 60 })];
  volumes.step(a, 1);
  volumes.step(b, -1);
  t.deepEqual(sent(), [
    ["a", "relative_step", 1],
    ["b", "relative_step", -1]
  ]);
  await complete();
  a.volume!.value = 21;
  await delay(SETTLED_MS);
  t.false(volumes.pending("a"));
  t.true(volumes.pending("b"));
  t.is(volumes.value(b), 59);
});

test("several outputs: all volumes are known before the driver is notified", (t) => {
  const { volumes, driver, sent } = create(t);
  const [a, b] = [createOutput("a"), createOutput("b", { value: 60, max: 50 })];
  const seen: [string, number | undefined, number | undefined][] = [];
  driver.outputVolumeChanged = (id) => {
    seen.push([id, volumes.value(a), volumes.value(b)]);
  };
  volumes.setPercentages([
    { output: a, percentage: 10 },
    { output: b, percentage: 50 }
  ]);
  t.deepEqual(seen, [
    ["a", 10, 25],
    ["b", 10, 25]
  ]);

  // nothing is changed if one of them has no volume level
  const incremental = createOutput("c", { type: "incremental" });
  t.throws(() =>
    volumes.setPercentages([
      { output: a, percentage: 30 },
      { output: incremental, percentage: 30 }
    ])
  );
  t.is(volumes.value(a), 10);
  t.is(sent().length, 2);
});

test("the configured number of steps is used, and the volume limits are respected", (t) => {
  const { volumes, sent } = create(t, 3);
  const output = createOutput("a", { value: 38, hard_limit_max: 40, soft_limit: 30 });
  volumes.step(output, 1);
  t.deepEqual(sent(), [["a", "relative_step", 3]]);
  t.is(volumes.value(output), 40);
  t.is(volumes.percentage(output), 100);
});

test("a failed request drops the pending changes and takes over the volume of Roon", async (t) => {
  const { volumes, sent, complete } = create(t);
  const output = createOutput("a");
  volumes.step(output, 1);
  volumes.step(output, 1);
  await complete("OutputNotFound");
  await delay(SETTLED_MS);
  t.is(sent().length, 1);
  t.is(volumes.value(output), 20);
  t.false(volumes.pending("a"));
});

test("changes of a previous Roon connection are forgotten", async (t) => {
  const { volumes, driver, requests, createTransport } = create(t);
  const output = createOutput("a");
  volumes.step(output, 1);
  volumes.step(output, 1);

  driver.roonTransport = createTransport("second");
  t.false(volumes.pending("a"));
  t.is(volumes.value(output), 20);
  volumes.step(output, 1);
  t.deepEqual(
    requests.map((r) => [r.transport, r.value]),
    [
      ["first", 1],
      ["second", 1]
    ]
  );

  volumes.clear();
  t.false(volumes.pending("a"));
});

test("the type of the volume control can change", async (t) => {
  const { volumes, sent, changes, complete } = create(t);
  volumes.step(createOutput("a"), 1);
  await complete();
  await delay(SETTLED_MS);
  changes.length = 0;

  // changed in the audio settings of Roon
  const incremental = createOutput("a", { type: "incremental" });
  volumes.step(incremental, -1);
  t.deepEqual(sent().at(-1), ["a", "relative", -1]);
  t.deepEqual(changes, [], "no volume to show");
  t.true(volumes.pending("a"));

  // no volume control
  volumes.step({ ...incremental, volume: undefined }, 1);
  t.throws(() => volumes.setPercentage({ ...incremental, volume: undefined }, 10));
  t.is(sent().length, 2);
});
