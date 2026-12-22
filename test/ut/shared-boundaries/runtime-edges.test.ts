import { expect, it, vi } from "bun:test";
import { createLocalTtftLogQueue } from "../../../packages/shared/src/local-ttft/contract.js";
import { normalizeRemoteConnectionError } from "../../../packages/shared/src/source-server/connectionErrors.js";
import { sanitizeRemoteConnectionLog } from "../../../packages/shared/src/source-server/connectionLog.js";
import {
  appendZCodeStreamingToolInputDelta,
  buildZCodeStreamingToolInputPreview,
  markZCodeStreamingToolInputPreviewMaterialized,
  shouldMaterializeZCodeStreamingToolInputPreview,
  ZCODE_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
  ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
} from "../../../packages/shared/src/streaming-tool-input-preview.js";

it("does not lose timing records enqueued in the microtask between drain completion and queue cleanup", async () => {
  const written: string[] = [];
  const writeStarted = Promise.withResolvers<void>();
  const firstWrite = Promise.withResolvers<void>();
  const first = { path: "ttft.ndjson", line: '{"observationId":"follow-up","stage":"command"}' };
  const late = { ...first, line: '{"observationId":"follow-up","stage":"first_output"}' };
  const queue = createLocalTtftLogQueue(async (entries) => {
    written.push(...entries.map((entry) => entry.line));
    if (written.length === 1) {
      writeStarted.resolve();
      await firstWrite.promise;
    }
  });
  queue.enqueue(first);
  await writeStarted.promise;
  firstWrite.resolve();
  // The first microtask finishes the writer; the next finishes the active drain.
  await Promise.resolve();
  await Promise.resolve();
  queue.enqueue(late);
  await queue.flush();
  expect(written).toEqual([first.line, late.line]);
});

it.each([
  [
    "Write",
    ZCODE_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
    '{"path":"notes.md","content":"Draft',
    " ready",
    { path: "notes.md", content: "Draft ready" },
  ],
  [
    undefined,
    ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
    '{"command":"git diff',
    " --stat",
    { command: "git diff --stat" },
  ],
] as const)(
  "uses the default clock to refresh a small %s preview only at its deadline",
  (toolName, interval, firstChunk, lastChunk, input) => {
    const timestamp = 50_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(timestamp);
    try {
      let state = appendZCodeStreamingToolInputDelta(undefined, firstChunk.slice(0, -8));
      expect(shouldMaterializeZCodeStreamingToolInputPreview(state)).toBe(true);
      markZCodeStreamingToolInputPreviewMaterialized(state);
      for (const part of firstChunk.slice(-8))
        state = appendZCodeStreamingToolInputDelta(state, part);
      state = appendZCodeStreamingToolInputDelta(state, lastChunk);
      const options = toolName ? { toolName } : undefined;
      clock.mockReturnValue(timestamp + interval - 1);
      expect(shouldMaterializeZCodeStreamingToolInputPreview(state, options)).toBe(false);
      clock.mockReturnValue(timestamp + interval);
      expect(shouldMaterializeZCodeStreamingToolInputPreview(state, options)).toBe(true);
      expect(buildZCodeStreamingToolInputPreview(state.rawInput)).toMatchObject({
        complete: false,
        input,
      });
    } finally {
      clock.mockRestore();
    }
  },
);

it("preserves reconnect eligibility from a system error and supplies a readable message for an explicit code without one", () => {
  const retryable = normalizeRemoteConnectionError(
    { code: "ECONNRESET", retryable: true, message: "Connection reset by peer" },
    "preflight",
  );
  const blocked = normalizeRemoteConnectionError(
    { code: "remote-host-key-changed", retryable: false },
    "preflight",
  );
  expect(retryable).toEqual({
    code: "remote-host-unreachable",
    retryable: true,
    message: "Connection reset by peer",
  });
  expect(blocked).toEqual({
    code: "remote-host-key-changed",
    retryable: false,
    message: "Remote connection failed",
  });
});

it("redacts known connection secrets beginning or ending with punctuation without removing adjacent log context", () => {
  expect(
    sanitizeRemoteConnectionLog("step+private lost connection after hidden!retry", [
      "+private",
      "hidden!",
    ]),
  ).toBe("step[redacted] lost connection after [redacted]retry");
});
