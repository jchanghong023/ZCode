import { expect, it } from "bun:test";
import { genUiReferenceSchema } from "../../../packages/shared/src/gen-ui/contract.js";
import { hostResponseMessageSchema } from "../../../packages/shared/src/validation.js";
import { conversationInputIntentSchema } from "../../../packages/shared/src/zcode-protocol-v4/input-intent.js";

it("retains a widget's display metadata but rejects directories and unrecognized reference fields", () => {
  const widget = {
    path: "/workspace/widgets/weekly-review.html",
    title: "Weekly review",
    mode: "wide",
  };
  expect(genUiReferenceSchema.parse(widget)).toEqual<typeof widget>(widget);
  expect(
    genUiReferenceSchema.safeParse({ ...widget, path: `${widget.path}/` }).error?.issues[0]?.path,
  ).toEqual(["path"]);
  expect(
    genUiReferenceSchema.safeParse({ ...widget, state: { sort: "date" } }).error?.issues[0],
  ).toMatchObject({ code: "unrecognized_keys", keys: ["state"] });
});

it("restores explicit null widget state on queued input but rejects metadata that lost its state", () => {
  const path = "/workspace/widgets/weekly-review.html";
  const intent = {
    kind: "sendText",
    text: "Summarize the selected rows",
    sourceCommandId: "command-31",
    queueItemId: "queue-31",
    clientId: "desktop-31",
    delivery: { requested: "queue", admitted: "queue" },
    order: { admissionSeq: 31, queuePosition: 1 },
    dispatch: { state: "queued" },
    steer: { state: "notRequested" },
    admittedAt: 1_764_000_000_000,
  };
  const valid = conversationInputIntentSchema.parse({
    ...intent,
    genUiContext: [{ path, state: null }],
  });
  expect(valid).toMatchObject({ text: intent.text, genUiContext: [{ path, state: null }] });
  const result = conversationInputIntentSchema.safeParse({ ...intent, genUiContext: [{ path }] });
  expect(result.error?.issues[0]).toMatchObject({ path: ["genUiContext", 0, "state"] });
});

it("preserves grouped host resource samples and pinpoints a malformed process reading", () => {
  const task = {
    pid: 537,
    name: "Task worker",
    category: "task",
    groupKey: "session-31",
    groupLabel: "Reports",
    cpuPercent: 12.5,
    memoryBytes: 4_194_304,
  };
  const plugin = {
    ...task,
    pid: 618,
    name: "Preview renderer",
    category: "community-plugin",
    groupKey: "document-preview@market",
    groupLabel: "Document preview",
    cpuPercent: 0,
  };
  const message = {
    type: "resource-usage-snapshot-result",
    requestId: "sample-31",
    sampledAt: 1_764_000_000_000,
    processes: [task, plugin],
  };
  expect(hostResponseMessageSchema.parse(message)).toEqual<typeof message>(message);
  const invalid = hostResponseMessageSchema.safeParse({
    ...message,
    processes: [task, { ...plugin, memoryBytes: -1 }],
  });
  expect(invalid.error?.issues.map((issue) => issue.path)).toEqual([
    ["processes", 1, "memoryBytes"],
  ]);
});
