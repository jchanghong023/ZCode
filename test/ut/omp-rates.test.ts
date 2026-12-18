import { expect, it } from "vitest";
import type { OmpAgentRef, OmpRateMessage } from "../../packages/server/src/production/omp-native-events.js";
import { addOmpTaskWorkerRates } from "../../packages/server/src/production/omp-rates.js";

const rootFile = "/chat/root.jsonl";
const rootId = "root";

function worker(id: string, rate: number | null, options: Partial<OmpAgentRef> = {}): OmpAgentRef {
  return {
    id,
    kind: "sub",
    status: "running",
    history: { rootSessionId: rootId },
    sessionFile: `/chat/root/${id}.jsonl`,
    session: {
      isStreaming: true,
      messages: rate === null ? [] : [{ role: "assistant", usage: { output: rate } }],
    },
    ...options,
  };
}

// Isolate selection and composition from the SDK's message timing arithmetic.
const ratePolicy = {
  calculateTokensPerSecond: (messages: readonly OmpRateMessage[]) =>
    messages[0]?.usage?.output ?? null,
  isSessionTreeRef: (ref: { sessionFile: string | null }) =>
    ref.sessionFile?.startsWith("/chat/root/") === true,
};

it("adds observed Task, workpool and nested workers, but excludes idle, unobserved and foreign streams", () => {
  const workers = [
    worker("task", 19, { parentSessionKey: "parent" }),
    worker("workpool-without-tool-call", 24),
    worker("nested", 31, { parentSessionKey: "task-parent" }),
    worker("advisor", 100, { kind: "advisor" }),
    worker("idle", 100, {
      session: { isStreaming: false, messages: [{ role: "assistant", usage: { output: 100 } }] },
    }),
    worker("unobserved", 100),
    worker("other-root", 100, { history: { rootSessionId: "other-root" } }),
  ];
  expect(
    addOmpTaskWorkerRates(37, workers, rootId, rootFile, (id) => id !== "unobserved", ratePolicy),
  ).toBe(111);
});

it("uses the native journal-tree check only when a registered worker has no root ID", () => {
  const workers = [
    worker("legacy-local", 17, { history: undefined }),
    worker("legacy-foreign", 100, { history: undefined, sessionFile: "/chat/root2/legacy.jsonl" }),
    worker("known-local", 11, { sessionFile: "/relocated/worker.jsonl" }),
  ];
  expect(addOmpTaskWorkerRates(null, workers, rootId, rootFile, () => true, ratePolicy)).toBe(28);
});

it("has no reading without generation evidence and loses a worker's contribution when its stream ends", () => {
  const pending = worker("pending", null);
  const live = worker("finishing", 29);
  const settled = worker("finishing", 29, {
    status: "idle",
    session: { isStreaming: false, messages: [{ role: "assistant", usage: { output: 29 } }] },
  });
  expect(addOmpTaskWorkerRates(null, [pending], rootId, rootFile, () => true, ratePolicy)).toBeNull();
  expect(addOmpTaskWorkerRates(41, [pending, live], rootId, rootFile, () => true, ratePolicy)).toBe(70);
  expect(addOmpTaskWorkerRates(41, [pending, settled], rootId, rootFile, () => true, ratePolicy)).toBe(41);
});
