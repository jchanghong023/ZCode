import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { CommandAck, QueueItem, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { QueuedInput, SessionRecord } from "../../../packages/server/src/native/runtime.js";
import {
  NativeStorage,
  type NativeAttachment,
  type NativeUpload,
} from "../../../packages/server/src/production/native-storage.js";
import { makeActiveTurn, makeSession, userRow } from "../server-native/helpers.js";

let root: string;
let store: ProductionStore;
let storage: NativeStorage;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "aireq-native-storage-"));
  store = new ProductionStore("yellow", join(root, "data"), join(root, "exchange"));
  storage = new NativeStorage(store, "team");
});

afterEach(() => {
  store.db.close();
  rmSync(root, { recursive: true, force: true });
});

function restoreAll(target = storage) {
  const sessions = new Map<string, SessionRecord>();
  const receipts = new Map<string, { digest: string; ack: CommandAck }>();
  const uploads = new Map<string, NativeUpload>();
  const attachments = new Map<string, NativeAttachment>();
  target.restore(sessions, receipts, uploads, attachments);
  return { sessions, receipts, uploads, attachments };
}

function queued(
  actor: string,
  text: string,
  attachments: QueueItem["attachments"] = [],
): QueuedInput {
  return {
    actor,
    item: {
      sourceCommandId: `cmd-${text}`,
      queueItemId: `input-${text}`,
      clientId: actor,
      kind: "sendText",
      text,
      attachments,
      delivery: { requested: "queue", admitted: "queue" },
      order: { admissionSeq: 1 },
      steer: { state: "notRequested" },
      dispatch: { state: "queued" },
      admittedAt: 1_700_000_000_000,
    },
  };
}

const timestamp = 1_700_000_000_000;
const rowBase = { turnId: "turn-1", createdAt: timestamp, createdAtSeq: 1 };
const attachment = (sessionId: string): NativeAttachment => ({
  actor: "actor-a",
  sessionId,
  workspaceKey: "workspace-fixture",
  fileName: "result.txt",
  mime: "text/plain",
  bytes: Buffer.from([0, 0xff, 0x42]),
});
const receipt = {
  digest: "payload-digest",
  ack: { commandId: "cmd-1", revisionAtDecision: 2, status: "accepted" },
} satisfies { digest: string; ack: CommandAck };

it("defers nested transaction notifications until the outer write commits", async () => {
  const events: string[] = [];
  await expect(storage.waitForCommit()).resolves.toBeUndefined();
  storage.afterCommit(() => events.push("outside"));
  const committed = storage.transaction(() => {
    storage.transaction(() => {
      storage.saveReceipt("cmd-1", receipt);
      storage.afterCommit(() => events.push("notify"));
    });
    expect(events).toEqual(["outside"]);
    return storage.waitForCommit().then(() => restoreAll().receipts.get("cmd-1"));
  });
  await expect(committed).resolves.toEqual(receipt);
  expect(events).toEqual(["outside", "notify"]);
});

it("recovers parent receipt decisions without retired slash results or child input receipts", () => {
  const chat = new NativeStorage(store, "discussion");
  const current = {
    digest: "current-parent",
    ack: {
      commandId: "current",
      status: "accepted",
      revisionAtDecision: 9,
      result: { type: "inputAccepted", delivery: "startNow", inputId: "input-1" },
    },
  } satisfies { digest: string; ack: CommandAck };
  chat.saveReceipt("current", current);

  const legacy = {
    digest: "legacy-parent",
    ack: { commandId: "legacy", status: "accepted", revisionAtDecision: 6 },
  } satisfies { digest: string; ack: CommandAck };
  store.set("native:discussion:receipt:legacy", {
    ...legacy,
    ack: {
      ...legacy.ack,
      result: { type: "localCommand", name: "session", output: "Old command output" },
    },
  });
  store.set("native:discussion:receipt:child", {
    ...legacy,
    digest: "subagent:legacy-child",
    ack: { ...legacy.ack, commandId: "child" },
  });

  const { receipts } = restoreAll(chat);
  expect(receipts.get("current")).toEqual(current);
  expect(receipts.get("legacy")).toEqual(legacy);
  expect(receipts.has("child")).toBe(false);
});

it("rollback restores admitted in-memory state and disk state, aborts abandoned work, and rejects waiting callers", async () => {
  const initial = userRow(1, "Already accepted");
  const turn = makeActiveTurn();
  const session = makeSession(
    { workspacePath: root },
    { rows: [initial], returnedInputs: new Map() },
  );
  const queue = queued("actor-a", "new input");
  const originalConfig = { ...session.config };
  const error = new Error("write failed");
  const observed: unknown[] = [];
  const notifications: string[] = [];
  let finished: Promise<unknown> | undefined;
  storage.saveSession(session);

  expect(() =>
    storage.transaction(() => {
      storage.checkpoint(session);
      storage.onRollback((cause) => observed.push(cause));
      storage.afterCommit(() => notifications.push("admitted"));
      finished = storage.waitForCommit().catch((cause: unknown) => cause);
      session.rows.push(userRow(2, "Not yet committed"));
      session.config.model = "proposed-model";
      session.queuedInputs.push(queue);
      session.returnedInputs?.set("actor-a", [{ ...queue.item }]);
      session.composerPrediction = { turnId: "turn-1", choices: ["abandoned prediction"] };
      session.activeTurn = turn;
      storage.saveSession(session);
      storage.saveReceipt("cmd-1", receipt);
      throw error;
    }),
  ).toThrow(error);

  expect(observed).toEqual([error]);
  expect(notifications).toEqual([]);
  await expect(finished).resolves.toBe(error);
  expect(turn.controller.signal.aborted).toBe(true);
  expect(session.activeTurn).toBeNull();
  expect(session.rows).toEqual([initial]);
  expect(session.config).toEqual(originalConfig);
  expect(session.queuedInputs).toEqual([]);
  expect(session.returnedInputs).toEqual(new Map());
  expect(session).not.toHaveProperty("composerPrediction");
  const restored = restoreAll();
  expect(restored.sessions.get(session.sessionId)).toMatchObject({
    rows: [initial],
    config: originalConfig,
  });
  expect(restored.receipts.has("cmd-1")).toBe(false);
});

it("persists incremental stream updates and removes abandoned branch rows including an empty full projection", () => {
  const streaming = {
    ...rowBase,
    rowId: 2,
    kind: "assistantText",
    state: "streaming",
    text: "Start",
  } satisfies WireConversationRow;
  const first = userRow(1, "Original");
  const session = makeSession({ workspacePath: root }, { rows: [first, streaming] });
  storage.saveSession(session);

  const edited = userRow(1, "Edited");
  const appended = userRow(3, "Followup");
  session.rows = [edited, { ...streaming, text: "Start continued" }, appended];
  storage.saveSession(session, [
    { op: "row.upserted", row: edited },
    { op: "row.appended", row: appended },
    { op: "row.delta", rowId: 2, path: "text", append: " continued" },
    { op: "row.delta", rowId: 99, path: "text", append: "no such row" },
    { op: "state.updated", patch: {} },
  ]);
  expect(restoreAll().sessions.get(session.sessionId)?.rows).toEqual([
    edited,
    { ...streaming, text: "Start continued", state: "interrupted" },
    appended,
  ]);

  session.rows = [edited];
  storage.saveSession(session, [{ op: "row.removed", fromRowId: 2 }]);
  expect(restoreAll().sessions.get(session.sessionId)?.rows).toEqual([edited]);
  session.rows = [];
  storage.saveSession(session);
  expect(restoreAll().sessions.get(session.sessionId)?.rows).toEqual([]);
});

it("reopens interrupted rows as terminal and returns only durable inputs to their respective owners", () => {
  const session = makeSession({ workspacePath: root });
  const file = attachment(session.sessionId);
  const att = { ref: "att-q", fileName: file.fileName, mime: file.mime, bytes: file.bytes.length };
  const previous = { sourceCommandId: "cmd-older", text: "Previously returned", attachments: [] };
  const alice = queued("actor-a", "second", [att]);
  const bob = queued("actor-b", "first");
  const review: QueuedInput = {
    ...queued("actor-a", "review request"),
    documentReview: {
      sessionId: session.sessionId,
      workspace: { workspacePath: root, workspaceIdentity: session.workspaceKey },
      clientId: "actor-a",
      title: "Document review",
      version: 1,
      id: "review-1",
      async prepareOmp() {
        throw new Error("storage must not execute reviews");
      },
      settle() {
        throw new Error("storage must not settle reviews");
      },
    },
  };
  const toolRows = (["running", "inputStreaming", "pendingApproval", "success"] as const).map(
    (status, index) =>
      ({
        ...rowBase,
        rowId: index + 4,
        kind: "toolCall",
        toolCallId: `tool-${index}`,
        toolName: "read",
        status,
        inputText: "{}",
      }) satisfies WireConversationRow,
  );
  Object.assign(session, {
    phase: "running",
    activeTurn: makeActiveTurn(),
    composerPrediction: { turnId: "turn-1", choices: ["in-flight prediction"] },
    returnedInputs: new Map([["actor-a", [previous]]]),
    queuedInputs: [alice, bob, review],
    rows: [
      {
        ...rowBase,
        rowId: 0,
        kind: "turnHeader",
        startedAt: timestamp,
        origin: "userInput",
        state: "running",
      },
      userRow(1, "User text"),
      { ...rowBase, rowId: 2, kind: "assistantText", state: "streaming", text: "partial" },
      { ...rowBase, rowId: 3, kind: "reasoning", state: "streaming", text: "reasoning" },
      ...toolRows,
      {
        ...rowBase,
        rowId: 8,
        kind: "subagent",
        subagentType: "explore",
        summaryText: "in progress",
        status: "running",
      },
      {
        ...rowBase,
        rowId: 9,
        kind: "subagent",
        subagentType: "explore",
        summaryText: "done",
        status: "success",
      },
    ],
  } satisfies Partial<SessionRecord>);
  storage.saveAttachment(att.ref, file);
  storage.saveSession(session);
  store.db.close();
  store = new ProductionStore("yellow", join(root, "data"), join(root, "exchange"));
  storage = new NativeStorage(store, "team");

  const first = restoreAll();
  const recovered = first.sessions.get(session.sessionId);
  expect(recovered).toMatchObject({
    phase: "completedInterrupted",
    revision: session.revision + 1,
    seq: session.seq + 1,
    activeTurn: null,
    queuedInputs: [],
  });
  expect(recovered).not.toHaveProperty("composerPrediction");
  expect(recovered?.rows).toMatchObject([
    { state: "completedInterrupted", endedAt: expect.any(Number) },
    { text: "User text" },
    { state: "interrupted", text: "partial" },
    { state: "interrupted", text: "reasoning" },
    { status: "cancelled", endedAt: expect.any(Number) },
    { status: "cancelled", endedAt: expect.any(Number) },
    { status: "cancelled", endedAt: expect.any(Number) },
    { status: "success" },
    { status: "unknown" },
    { status: "success" },
  ]);
  expect(recovered?.returnedInputs).toEqual(
    new Map([
      [
        "actor-a",
        [previous, { sourceCommandId: "cmd-second", text: "second", attachments: [att] }],
      ],
      ["actor-b", [{ sourceCommandId: "cmd-first", text: "first", attachments: [] }]],
    ]),
  );
  expect(first.attachments.get(att.ref)).toMatchObject({
    bytes: file.bytes,
    returnedToDraft: true,
  });
  const second = restoreAll();
  expect(second.sessions.get(session.sessionId)).toEqual(recovered);
  expect(second.attachments.get(att.ref)).toEqual(first.attachments.get(att.ref));
});

it("rolls back earlier attachment returns and keeps the queue recoverable if a later write fails", () => {
  const session = makeSession({ workspacePath: root });
  const file = attachment(session.sessionId);
  const refs = ["first", "second"].map((ref) => ({
    ref, fileName: file.fileName, mime: file.mime, bytes: file.bytes.length,
  }));
  for (const { ref } of refs) storage.saveAttachment(ref, file);
  const primary = {
    sourceCommandId: "primary", text: "/skill:review", attachments: refs.slice(0, 1),
    conversationQuotes: [{ text: "原始引用" }],
  };
  session.activeTurn = { ...makeActiveTurn(), pendingInput: { actor: "actor-a", item: primary } };
  session.queuedInputs.push(queued("actor-a", "pending", refs.slice(1)));
  storage.saveSession(session);

  const write = store.set.bind(store);
  const fault = vi.spyOn(store, "set").mockImplementation((key, value) => {
    if (key === "native:team:attachment:second") throw new Error("attachment write failed");
    return write(key, value);
  });
  try {
    expect(() => restoreAll()).toThrow("attachment write failed");
  } finally {
    fault.mockRestore();
  }
  expect(store.get("native:team:attachment:first")).not.toHaveProperty("returnedToDraft");
  const recovered = restoreAll();
  expect(recovered.sessions.get(session.sessionId)?.returnedInputs?.get("actor-a")).toEqual([
    primary,
    { sourceCommandId: "cmd-pending", text: "pending", attachments: refs.slice(1) },
  ]);
  for (const { ref } of refs) expect(recovered.attachments.get(ref)?.returnedToDraft).toBe(true);
});

it("closes orphaned work without turning a completed parent into a failure or guessing child success", () => {
  const session = makeSession({ workspacePath: root }, {
    phase: "completedSuccess",
    rows: [
      { ...rowBase, rowId: 1, kind: "turnHeader", origin: "userInput", startedAt: timestamp, state: "completedSuccess" },
      { ...rowBase, rowId: 2, kind: "subagent", subagentType: "explore", status: "running", summaryText: "" },
      { ...rowBase, rowId: 3, kind: "toolCall", toolCallId: "tool", toolName: "task", status: "running", inputText: "" },
    ],
  });
  storage.saveSession(session);
  const recovered = restoreAll().sessions.get(session.sessionId);
  expect(recovered).toMatchObject({
    phase: "completedSuccess",
    rows: [{ state: "completedSuccess" }, { status: "unknown" }, { status: "cancelled" }],
  });
  expect(restoreAll().sessions.get(session.sessionId)).toEqual(recovered);
});

it("returns queued-only drafts without rewriting completed rows or recreating absent attachments", () => {
  const missing = { ref: "missing", fileName: "gone.txt", mime: "text/plain", bytes: 0 };
  const rows = [
    {
      ...rowBase,
      rowId: 1,
      kind: "turnHeader",
      startedAt: timestamp,
      endedAt: timestamp + 1,
      origin: "userInput",
      state: "completedSuccess",
    },
    { ...rowBase, rowId: 2, kind: "assistantText", state: "complete", text: "Finished" },
  ] satisfies WireConversationRow[];
  const session = makeSession(
    { workspacePath: root },
    { rows, queuedInputs: [queued("actor-a", "queued", [missing])] },
  );
  storage.saveSession(session);
  const restored = restoreAll();
  const recovered = restored.sessions.get(session.sessionId);
  expect(recovered?.phase).toBe("completedInterrupted");
  expect(recovered?.rows).toEqual(rows);
  expect(recovered?.returnedInputs?.get("actor-a")).toEqual([
    { sourceCommandId: "cmd-queued", text: "queued", attachments: [missing] },
  ]);
  expect(restored.attachments.has(missing.ref)).toBe(false);
});

it("isolates team and free-discussion rows and binary uploads, even when IDs are reused", () => {
  const chat = new NativeStorage(store, "discussion");
  const teamRow = userRow(1, "Team");
  const chatRow = userRow(1, "Chat");
  const session = makeSession({ workspacePath: root }, { rows: [teamRow] });
  const id = session.sessionId;
  storage.saveSession(session);
  chat.saveSession({ ...session, rows: [chatRow] });
  const bytes = Buffer.from([0, 255, 61, 77]);
  chat.saveUpload("up", {
    ...attachment(id),
    totalBytes: bytes.length,
    totalChunks: 2,
    checksum: "fixture",
    chunks: [],
  });
  chat.saveChunk("up", 1, bytes.subarray(2));
  chat.saveChunk("up", 0, bytes.subarray(0, 2));
  chat.saveAttachment("att", attachment(id));
  const binding = { nativeId: "native:a", entryId: "chat-entry", commandId: "cmd-1" };
  chat.bindChatAttachment("att", binding);
  chat.bindChatAttachment("missing", binding);
  chat.returnAttachment("att");
  chat.returnAttachment("att");
  chat.returnAttachment("missing");

  const team = restoreAll();
  const discussion = restoreAll(chat);
  expect(team.sessions.get(id)?.rows).toEqual([teamRow]);
  expect(team.uploads.has("up")).toBe(false);
  expect(team.attachments.has("att")).toBe(false);
  expect(discussion.sessions.get(id)?.rows).toEqual([chatRow]);
  expect(discussion.uploads.get("up")?.chunks).toEqual([bytes.subarray(0, 2), bytes.subarray(2)]);
  expect(discussion.attachments.get("att")).toMatchObject({
    nativeChatMessage: binding,
    returnedToDraft: true,
  });
  expect(discussion.attachments.has("missing")).toBe(false);
});

it("recovers legacy committed uploads without loading a second copy of the attachment", () => {
  const { bytes, ...meta } = attachment("session");
  storage.saveAttachment("att", { ...meta, bytes });
  store.set("native:team:upload:up", {
    ...meta, totalBytes: bytes.length, totalChunks: 2, checksum: "fixture", ref: "att",
  });
  storage.saveChunk("up", 0, bytes.subarray(0, 2));
  storage.saveChunk("up", 1, bytes.subarray(2));
  const restored = restoreAll();
  expect(restored.attachments.get("att")?.bytes).toEqual(bytes);
  expect(restored.uploads.get("up")).toMatchObject({ ref: "att", chunkEnds: [2, 3], chunks: [] });
  expect(store.db.query("SELECT count(*) AS n FROM native_bytes WHERE owner = 'upload:up'").get())
    .toEqual({ n: 0 });
  expect(restoreAll().uploads).toEqual(restored.uploads);
});

it("fails recovery if a committed attachment has no bytes", () => {
  storage.saveAttachment("att", attachment("sess-test"));
  store.db
    .query("DELETE FROM native_bytes WHERE scope=? AND owner=?")
    .run("team", "attachment:att");
  expect(() => restoreAll()).toThrow("无法恢复已提交附件");
});
