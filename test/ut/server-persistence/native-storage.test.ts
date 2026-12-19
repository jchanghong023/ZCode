import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CommandAck, QueueItem, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { QueuedInput, SessionRecord } from "../../../packages/server/src/native/runtime.js";
import {
  NativeStorage,
  type NativeAttachment,
  type NativeUpload,
} from "../../../packages/server/src/production/native-storage.js";
import {
  publishedFileResponse,
  publishFile,
} from "../../../packages/server/src/production/published-files.js";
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
  expect(restoreAll().sessions.get(session.sessionId)?.rows).toEqual(session.rows);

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

it("isolates scopes, chat bindings, and binary uploads, even when IDs are reused", () => {
  const chat = new NativeStorage(store, "chat");
  const teamRow = userRow(1, "Team");
  const chatRow = userRow(1, "Chat");
  const session = makeSession({ workspacePath: root }, { rows: [teamRow] });
  const id = session.sessionId;
  storage.saveSession(session);
  chat.saveSession({ ...session, rows: [chatRow] });
  storage.bindChatInput(id, "native:a", "entity", "team-entry");
  chat.bindChatInput(id, "native:a", "entity", "chat-entry");
  chat.bindChatInput(`${id}:suffix`, "native:a", "entity", "other-session");
  chat.bindChatInput(id, "native:b", "entity", "other-native");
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
  const personal = restoreAll(chat);
  expect(team.sessions.get(id)?.rows).toEqual([teamRow]);
  expect(team.uploads.has("up")).toBe(false);
  expect(team.attachments.has("att")).toBe(false);
  expect(personal.sessions.get(id)?.rows).toEqual([chatRow]);
  expect(personal.uploads.get("up")?.chunks).toEqual([bytes.subarray(0, 2), bytes.subarray(2)]);
  expect(personal.attachments.get("att")).toMatchObject({
    nativeChatMessage: binding,
    returnedToDraft: true,
  });
  expect(personal.attachments.has("missing")).toBe(false);
  expect(storage.chatInputEntries(id, "native:a")).toEqual(new Map([["entity", "team-entry"]]));
  expect(chat.chatInputEntries(id, "native:a")).toEqual(new Map([["entity", "chat-entry"]]));
});

it("fails recovery if a committed attachment has no bytes", () => {
  storage.saveAttachment("att", attachment("sess-test"));
  store.db
    .query("DELETE FROM native_bytes WHERE scope=? AND owner=?")
    .run("team", "attachment:att");
  expect(() => restoreAll()).toThrow("无法恢复已提交附件");
});

it("keeps published files and upload bytes on rollback, deletes only the target session on commit, and retains receipts", async () => {
  const rows = [userRow(1, "Entry")];
  const session = makeSession({ workspacePath: root }, { rows });
  const id = session.sessionId;
  const independentId = `${id}:other`;
  const input = join(root, "source.txt");
  writeFileSync(input, "download payload");
  const file = await publishFile(store, id, root, input);
  const otherFile = await publishFile(store, independentId, root, input);
  const copy = join(store.root, "published-files", file.id, "content");
  storage.saveSession(session);
  storage.saveSession({ ...session, sessionId: independentId });
  storage.bindChatInput(id, "native", "entity", "first");
  storage.bindChatInput(independentId, "native", "entity", "other");
  const att = attachment(id);
  storage.saveAttachment("att", att);
  storage.saveUpload("up", {
    ...att,
    totalBytes: att.bytes.length,
    totalChunks: 1,
    checksum: "fixture",
    chunks: [],
  });
  storage.saveChunk("up", 0, att.bytes);
  storage.saveReceipt("cmd-1", receipt);

  expect(() =>
    storage.transaction(() => {
      storage.deleteSession(id, ["att"], ["up"]);
      expect(existsSync(copy)).toBe(true);
      throw new Error("abort delete");
    }),
  ).toThrow("abort delete");
  const before = restoreAll();
  expect(before.sessions.get(id)?.rows).toEqual(rows);
  expect(before.attachments.get("att")?.bytes).toEqual(att.bytes);
  expect(before.uploads.get("up")?.chunks).toEqual([att.bytes]);
  expect(await (await publishedFileResponse(store, file.id))?.text()).toBe("download payload");

  storage.transaction(() => storage.deleteSession(id, ["att"], ["up"]));
  const after = restoreAll();
  expect(after.sessions.has(id)).toBe(false);
  expect(after.sessions.get(independentId)?.rows).toEqual(rows);
  expect(after.attachments.has("att")).toBe(false);
  expect(after.uploads.has("up")).toBe(false);
  expect(storage.chatInputEntries(id, "native").size).toBe(0);
  expect(storage.chatInputEntries(independentId, "native").get("entity")).toBe("other");
  expect(after.receipts.get("cmd-1")).toEqual(receipt);
  expect(existsSync(copy)).toBe(false);
  await expect(publishedFileResponse(store, file.id)).resolves.toBeUndefined();
  expect(await (await publishedFileResponse(store, otherFile.id))?.text()).toBe("download payload");
});
