import { expect, it } from "bun:test";
import {
  calibrateLocalTtftClock,
  createLocalTtftLogQueue,
  localTtftBatchSchema,
} from "../../../packages/shared/src/local-ttft/contract.js";
import { conversationTopicFrameSchema } from "../../../packages/shared/src/zcode-protocol-v4/transport.js";

it("aligns CLI timestamps using round-trip time excluding CLI processing", () => {
  const clock = { instanceId: "child-1", receivedAt: 480, sentAt: 510 };
  const calibration = calibrateLocalTtftClock(500, 550, clock);
  expect(calibration).toEqual({
    instanceId: "child-1",
    offsetMs: 30,
    errorMs: 10,
    measuredAt: 550,
  });
  expect(calibrateLocalTtftClock(500, 530, clock)?.errorMs).toBe(0);
  for (const [start, end, sample] of [
    [500, 551, clock],
    [500, 529, clock],
    [500, 499, clock],
    [500, 530, { ...clock, sentAt: 479 }],
    [500, 530, { ...clock, receivedAt: Number.NaN }],
  ] as const) {
    expect(calibrateLocalTtftClock(start, end, sample)).toBeUndefined();
  }
});

const observation = {
  version: 1,
  observationId: "960d3b09-157a-4cfc-a9f5-11661d60e7e7",
  localOnly: true,
};
const detail = {
  id: "attempt-1",
  stage: "attempt",
  start: 20,
  end: 25,
  source: "cli",
  outcome: "first_output",
};

it("retains local-only first-output facts in conversation frames while bounding related diagnostics", () => {
  const frame = {
    topic: "conversation/session-1",
    subscriptionId: "sub-1",
    fromSeq: 1,
    toSeq: 1,
    sentAt: 30,
    payload: { kind: "deltas", deltas: [] },
  };
  const ttft = {
    ...observation,
    instanceId: "cli-1",
    commandId: "command-2",
    receivedAt: 10,
    outputAt: 25,
    outputKind: "tool",
    details: [detail],
  };
  const ttftRelated = [
    { ...ttft, observationId: "5548f1a0-b871-479f-9caa-3b97e74462d9", commandId: "command-3" },
  ];
  expect(conversationTopicFrameSchema.parse({ ...frame, ttft, ttftRelated })).toEqual<unknown>({
    ...frame,
    ttft,
    ttftRelated,
  });
  for (const [update, path] of [
    [{ ttft: { ...ttft, details: [{ ...detail, end: 19 }] } }, ["ttft", "details", 0]],
    [{ ttft: { ...ttft, localOnly: false } }, ["ttft", "localOnly"]],
    [{ ttft: { ...ttft, details: Array.from({ length: 65 }, () => detail) } }, ["ttft", "details"]],
    [{ ttftRelated: Array.from({ length: 17 }, () => ttft) }, ["ttftRelated"]],
  ] as const) {
    expect(
      conversationTopicFrameSchema.safeParse({ ...frame, ttft, ...update }).error?.issues[0]?.path,
    ).toEqual<typeof path>(path);
  }
});

it("rejects impossible intervals or oversized renderer batches before logging", () => {
  const interval = { stage: "output_return", start: 25, end: 30, source: "aligned" };
  const record = {
    ...observation,
    kind: "first_output",
    outcome: "success",
    start: 10,
    end: 30,
    quality: "complete",
    firstOutputKind: "tool",
    intervals: [interval],
  };
  const batch = { version: 1, rendererInstanceId: "renderer-4", sequence: 2, dropped: 1 };
  expect(localTtftBatchSchema.parse({ ...batch, records: [record] })).toEqual<unknown>({
    ...batch,
    records: [record],
  });
  for (const [records, path] of [
    [[{ ...record, end: 9 }], ["records", 0]],
    [[{ ...record, intervals: [{ ...interval, end: 24 }] }], ["records", 0, "intervals", 0]],
    [Array.from({ length: 33 }, () => record), ["records"]],
  ] as const) {
    expect(localTtftBatchSchema.safeParse({ ...batch, records }).error?.issues[0]?.path).toEqual<typeof path>(
      path,
    );
  }
});

it("flush waits for records enqueued during a write and reports capacity drops only once", async () => {
  type Entry = { path: string; line: string };
  const writes: { entries: readonly Entry[]; dropped: number }[] = [];
  const firstWrite = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const queue = createLocalTtftLogQueue((entries, dropped) => {
    writes.push({ entries, dropped });
    if (writes.length !== 1) return Promise.resolve();
    started.resolve();
    return firstWrite.promise;
  }, 4);
  const entry = (line: string) => ({ path: "ttft.ndjson", line });
  queue.enqueue(entry("1234"));
  queue.enqueue(entry("X"));
  await started.promise;
  queue.enqueue(entry("ab"));
  queue.enqueue(entry("cd"));
  const flushed = queue.flush();
  firstWrite.resolve();
  await flushed;
  queue.enqueue(entry("late"));
  await queue.flush();
  expect(writes).toEqual([
    { entries: [entry("1234")], dropped: 1 },
    { entries: [entry("ab"), entry("cd")], dropped: 0 },
    { entries: [entry("late")], dropped: 0 },
  ]);
  expect(queue.dropped).toBe(1);
});

it("adds failed-write records to the next successful batch's drop delta without replaying them", async () => {
  const writes: { lines: string[]; dropped: number }[] = [];
  const queue = createLocalTtftLogQueue(async (entries, dropped) => {
    writes.push({ lines: entries.map(({ line }) => line), dropped });
    if (writes.length === 1) throw new Error("Diagnostic sink unavailable");
  }, 4);
  const entry = (line: string) => ({ path: "ttft.ndjson", line });
  queue.enqueue(entry("a"));
  queue.enqueue(entry("bb"));
  queue.enqueue(entry("cc"));
  await queue.flush();
  queue.enqueue(entry("ok"));
  await queue.flush();
  queue.enqueue(entry("next"));
  await queue.flush();
  expect(writes).toEqual([
    { lines: ["a", "bb"], dropped: 1 },
    { lines: ["ok"], dropped: 3 },
    { lines: ["next"], dropped: 0 },
  ]);
  expect(queue.dropped).toBe(3);
});
