import { readFile, rename, utimes } from "node:fs/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  tuiChatFileVersion,
  TuiChatConflict,
} from "../../../packages/server/src/production/tui-chat-history.js";
import { makeSession, userRow } from "../server-native/helpers.js";
import { collect, createJournalFixture, input, sendText } from "./journal-fixture.js";

let fixture: Awaited<ReturnType<typeof createJournalFixture>>;
beforeEach(async () => {
  fixture = await createJournalFixture();
});
afterEach(async () => {
  await fixture.cleanup();
});

async function onlyTarget() {
  const groups = await fixture.service.listRecentChatSessions();
  const entry = groups[0]?.sessions[0];
  if (!entry) throw new Error("Expected an indexed journal");
  return fixture.targetFor(entry.sessionId);
}

it("coalesces concurrent reopens, broadcasts one new epoch to existing readers, and leaves unchanged readers on that epoch after restart", async () => {
  const journal = await fixture.journal("plan", [input("p1", "Compare release plans")]);
  const target = await onlyTarget();
  const other = await fixture.journal(
    "separate",
    [input("o1", "Independent discussion")],
    fixture.otherProject,
  );
  await fixture.service.listChatMentionDirectories();
  const otherSource = (await fixture.history.list(Infinity, Infinity)).find(
    (entry) => entry.file === other.file,
  );
  if (!otherSource) throw new Error("Expected separate journal");
  await fixture.service.subscribeConversationV4(
    fixture.targetFor(otherSource.sessionId, fixture.otherProject),
  );
  const first = await fixture.service.subscribeConversationV4(target);
  const refreshed = collect(fixture.service, target);

  const at = 1_725_276_601_000;
  await journal.append(
    { type: "session_info", id: "rename", name: "  Release   preparation " },
    { type: "model_change", id: "model", provider: "local", modelId: "history-model" },
    { type: "thinking_level_change", id: "thought", thinkingLevel: "high" },
    { type: "mode_change", id: "team", mode: "vibe", data: { workModeId: "team" } },
    {
      type: "message",
      id: "call",
      message: {
        role: "assistant",
        timestamp: at - 1,
        content: [{ type: "toolCall", id: "todo-call", name: "todo" }],
      },
    },
    {
      type: "message",
      id: "result",
      message: {
        role: "toolResult",
        toolCallId: "todo-call",
        toolName: "todo",
        timestamp: at,
        isError: false,
        details: {
          phases: [{ tasks: [{ content: "Validate migration", status: "in_progress" }] }],
        },
      },
    },
  );

  const started = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  fixture.beforeRead(async () => {
    started.resolve();
    await proceed.promise;
  });
  const one = fixture.service.subscribeConversationV4(target);
  await started.promise;
  const two = fixture.service.subscribeConversationV4(target);
  proceed.resolve();
  const [{ ack: a }, { ack: b }] = await Promise.all([one, two]);
  expect(a.logEpoch).not.toBe(first.ack.logEpoch);
  expect(b.logEpoch).toBe(a.logEpoch);
  expect(refreshed.snapshots().map(({ frame }) => frame.subscriptionId)).toEqual([
    first.ack.subscriptionId,
    a.subscriptionId,
    b.subscriptionId,
  ]);
  for (const { snapshot, frame } of refreshed.snapshots()) {
    expect({ from: frame.fromSeq, to: frame.toSeq }).toEqual({ from: 0, to: 0 });
    expect(snapshot).toMatchObject({
      sessionId: target.sessionId,
      logEpoch: a.logEpoch,
      revision: 1,
      meta: { title: "Release preparation", titleSource: "custom" },
      config: {
        provider: "local",
        model: "history-model",
        thought: "high",
        team: { enabled: true },
      },
      plan: { items: [{ content: "Validate migration", status: "inProgress" }], updatedAt: at },
    });
  }
  const online = refreshed.snapshots()[1]?.snapshot;
  refreshed.listener.dispose();

  fixture.reopen();
  const reopened = collect(fixture.service, target);
  await fixture.service.subscribeConversationV4(target);
  expect(reopened.snapshots()[0]?.snapshot).toEqual(online);
  await journal.replace(
    input("p1", "Compare release plans"),
    input("p2", "Record the revised schedule", at + 1),
  );
  await fixture.service.conversationRowsRangeV4({ ...target, limit: 20 });
  expect(reopened.snapshots()[1]?.snapshot).toMatchObject({
    revision: 2,
    plan: null,
    meta: { title: "Compare release plans", titleSource: "generated" },
    config: { team: { enabled: false } },
    rows: {
      window: expect.arrayContaining([
        expect.objectContaining({ kind: "userInput", text: "Record the revised schedule" }),
      ]),
    },
  });
  reopened.listener.dispose();
});

it("keeps the full same-project mention index when the discussion sidebar is capped and rejects foreign journal targets", async () => {
  const local = await Promise.all(
    Array.from({ length: 21 }, async (_, index) => {
      const journal = await fixture.journal(`discussion-${index}`, [
        input(`entry-${index}`, `Discussion ${index}`),
      ]);
      await utimes(
        journal.file,
        new Date(1_700_000_000_000 + index * 1000),
        new Date(1_700_000_000_000 + index * 1000),
      );
      return journal;
    }),
  );
  const foreign = await fixture.journal(
    "foreign",
    [input("other", "Confidential unrelated project")],
    fixture.otherProject,
  );
  const resident = await fixture.journal(
    "already-open",
    [input("res", "Previously opened in Chat")],
    fixture.otherProject,
  );
  const summaries = await fixture.history.list(Infinity, Infinity);
  const oldest = summaries.find(({ file }) => file === local[0]?.file);
  const foreignSummary = summaries.find(({ file }) => file === foreign.file);
  const residentSummary = summaries.find(({ file }) => file === resident.file);
  if (!oldest || !foreignSummary || !residentSummary) throw new Error("Expected indexed journals");
  let scope: string | undefined;
  const discussion = fixture.makeService(() => scope);
  await discussion.listChatMentionDirectories();
  await discussion.subscribeConversationV4(
    fixture.targetFor(residentSummary.sessionId, fixture.otherProject),
  );
  scope = fixture.project;
  const mentions = (await discussion.listChatMentionDirectories()).flatMap(({ sessions }) =>
    sessions.map(({ entry }) => entry),
  );
  expect(mentions.map(({ title }) => title)).toEqual(
    Array.from({ length: 21 }, (_, i) => `Discussion ${20 - i}`),
  );
  expect(
    mentions.every(
      ({ workspacePath, workspaceIdentity }) =>
        workspacePath === fixture.project &&
        workspaceIdentity === fixture.targetFor("").workspaceIdentity,
    ),
  ).toBe(true);
  const recent = (await discussion.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
  expect(recent.map(({ sessionId }) => sessionId)).toEqual(
    mentions.slice(0, 20).map(({ sessionId }) => sessionId),
  );
  const page = await discussion.conversationRowsRangeV4({
    workspacePath: fixture.project,
    sessionId: oldest.sessionId,
    limit: 5,
  });
  expect(page.rows).toContainEqual(
    expect.objectContaining({ kind: "userInput", text: "Discussion 0" }),
  );
  await expect(
    discussion.subscribeConversationV4(
      fixture.targetFor(foreignSummary.sessionId, fixture.otherProject),
    ),
  ).rejects.toThrow(/会话不存在/);
  await expect(
    discussion.subscribeConversationV4(fixture.targetFor(foreignSummary.sessionId)),
  ).rejects.toThrow(/会话不存在/);
  await expect(
    discussion.subscribeConversationV4(fixture.targetFor(residentSummary.sessionId)),
  ).rejects.toThrow(/会话不存在/);
});

it("keeps a restored team-mode draft open but out of recent history when it has no delivered input", async () => {
  const journal = await fixture.journal("mode-only", [
    { type: "mode_change", id: "mode", mode: "vibe", data: { workModeId: "team" } },
  ]);
  const target = fixture.targetFor("sess-team-draft");
  const draft = makeSession(target, {
    sessionId: target.sessionId,
    chatDirectory: fixture.project,
    tuiSource: { root: fixture.history.root, file: journal.file, nativeId: "mode-only" },
    teamEntryId: "mode",
  });
  draft.config.team = { enabled: true, version: "team-draft-version" };
  fixture.storage.saveSession(draft);
  fixture.reopen();
  await rename(journal.file, `${journal.file}.parked`);
  const frames = collect(fixture.service, target);
  const { ack } = await fixture.service.subscribeConversationV4(target);
  expect(frames.snapshots()).toMatchObject([
    {
      snapshot: {
        sessionId: target.sessionId,
        logEpoch: ack.logEpoch,
        rows: { window: [], totalCount: 0 },
        config: { team: { enabled: true, version: "team-draft-version" } },
      },
    },
  ]);
  const recent = (await fixture.service.listRecentChatSessions()).flatMap(
    ({ sessions }) => sessions,
  );
  expect(recent.map(({ sessionId }) => sessionId)).not.toContain(target.sessionId);
  frames.listener.dispose();
});

it("preserves browser input and legacy attachment identities by native entry across restart and branch changes", async () => {
  const journal = await fixture.journal("bound", [
    input("direct", '{"attachment":"review.md","content":"private review"}'),
    input("legacy", '{"attachment":"legacy.md","content":"older attachment"}'),
    input("mismatch", "Unrelated native entry"),
  ]);
  const target = fixture.targetFor("sess-browser");
  const source = { root: fixture.history.root, file: journal.file, nativeId: "bound" };
  const blobs = [
    { ref: "att_direct", fileName: "review.md", mime: "text/markdown", bytes: 6 },
    { ref: "att_legacy", fileName: "legacy.md", mime: "text/markdown", bytes: 6 },
    { ref: "att_wrong", fileName: "private.md", mime: "text/markdown", bytes: 6 },
  ] as const;
  const browserRows = [
    userRow(1, "Review the changes", {
      attachments: [blobs[0]],
      conversationQuotes: [{ text: "Existing decision" }],
    }),
    userRow(2, "", { attachments: [blobs[1]] }),
    userRow(3, "Do not adopt this private draft", { attachments: [blobs[2]] }),
    userRow(4, "Removed native branch"),
  ];
  const session = makeSession(target, {
    sessionId: target.sessionId,
    chatDirectory: fixture.project,
    rows: browserRows,
    tuiSource: { ...source, version: "v13:previous" },
  });
  const { storage } = fixture;
  storage.saveSession(session);
  storage.bindChatInput(target.sessionId, "bound", "entity-1", "direct");
  storage.bindChatInput(target.sessionId, "bound", "entity-4", "deleted-branch");
  for (const [index, blob] of blobs.entries()) {
    storage.saveAttachment(blob.ref, {
      actor: "writer",
      sessionId: target.sessionId,
      workspaceKey: session.workspaceKey,
      fileName: blob.fileName,
      mime: blob.mime,
      bytes: Buffer.from(`bytes${index}`),
    });
  }
  storage.bindChatAttachment(blobs[0].ref, {
    nativeId: "bound",
    entryId: "direct",
    commandId: "cmd-row-1",
  });
  storage.bindChatAttachment(blobs[1].ref, {
    nativeId: "bound",
    entryId: "legacy",
    commandId: "cmd-row-2",
  });
  storage.bindChatAttachment(blobs[2].ref, {
    nativeId: "bound",
    entryId: "mismatch",
    commandId: "another-command",
  });
  fixture.reopen();
  const recent = (await fixture.service.listRecentChatSessions()).flatMap(
    ({ sessions }) => sessions,
  );
  expect(recent).toMatchObject([
    { sessionId: target.sessionId, title: "Review the changes", running: false },
  ]);

  const readRows = async () =>
    (await fixture.service.conversationRowsRangeV4({ ...target, limit: 30 })).rows.filter(
      (row) => row.kind === "userInput",
    );
  const rows = await readRows();
  expect(rows).toMatchObject([
    {
      text: "Review the changes",
      entityId: "entity-1",
      clientId: "client-1",
      sourceCommandId: "cmd-row-1",
      attachments: [blobs[0]],
      conversationQuotes: [{ text: "Existing decision" }],
    },
    {
      text: "",
      entityId: "entity-2",
      clientId: "client-1",
      sourceCommandId: "cmd-row-2",
      attachments: [blobs[1]],
    },
    { text: "Unrelated native entry" },
  ]);
  expect(rows[2]).not.toHaveProperty("attachments");
  fixture.reopen();
  fixture.setActor("reader");
  expect(await readRows()).toEqual(rows);
  const legacy = rows[1];
  if (!legacy?.entityId) throw new Error("Expected preserved legacy input identity");
  await expect(
    fixture.service.attachmentReadV4({
      ...target,
      ref: blobs[1].ref,
      offset: 0,
      limit: 6,
      target: { rowId: legacy.rowId, entityId: legacy.entityId },
    }),
  ).resolves.toMatchObject({
    dataBase64: Buffer.from("bytes1").toString("base64"),
    mediaType: "text/markdown",
  });
  await expect(
    fixture.service.attachmentReadV4({ ...target, ref: blobs[2].ref, offset: 0, limit: 6 }),
  ).rejects.toThrow(/Markdown 历史/);
  await journal.replace(input("direct", "Native format of first input"));
  expect(await readRows()).toMatchObject([{ text: "Review the changes", attachments: [blobs[0]] }]);
  await expect(
    fixture.service.attachmentReadV4({ ...target, ref: blobs[1].ref, offset: 0, limit: 6 }),
  ).rejects.toThrow(/Markdown 历史/);
});

it("preserves live usage through a projection-only upgrade, but replaces it once the journal changes", async () => {
  const journal = await fixture.journal("usage", [input("u1", "Audit token usage")]);
  const target = fixture.targetFor("sess-usage");
  const { key } = await tuiChatFileVersion(journal.file);
  const oldVersion = `v13:${key.slice(4)}`;
  const usage = {
    contextWindow: { usedTokens: 450, maxTokens: 8000, autoCompactThresholdTokens: 7000 },
    cumulative: { inputTokens: 200, outputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 1 },
    tokensPerSecond: 24,
  };
  fixture.storage.saveSession(
    makeSession(target, {
      sessionId: target.sessionId,
      chatDirectory: fixture.project,
      usage,
      tuiSource: {
        root: fixture.history.root,
        file: journal.file,
        nativeId: "usage",
        version: oldVersion,
        statusVersion: oldVersion,
      },
      rows: [userRow(1, "Old rendering")],
    }),
  );
  fixture.reopen();
  const upgraded = collect(fixture.service, target);
  await fixture.service.subscribeConversationV4(target);
  expect(upgraded.snapshots()[0]?.snapshot).toMatchObject({
    revision: 1,
    usage,
    meta: { title: "Audit token usage" },
  });
  upgraded.listener.dispose();
  fixture.reopen();
  const afterRestart = collect(fixture.service, target);
  await fixture.service.subscribeConversationV4(target);
  expect(afterRestart.snapshots()[0]?.snapshot.usage).toEqual(usage);
  await journal.append({
    type: "model_usage",
    id: "counts",
    usage: { input: 9, output: 4, cacheRead: 3, cacheWrite: 0 },
  });
  await fixture.service.conversationRowsRangeV4({ ...target, limit: 10 });
  expect(afterRestart.snapshots()[1]?.snapshot).toMatchObject({
    revision: 2,
    usage: {
      contextWindow: { usedTokens: null, maxTokens: null, cache: { hitRate: 0.25 } },
      cumulative: { inputTokens: 9, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 0 },
    },
  });
  expect(afterRestart.snapshots()[1]?.snapshot.usage).not.toHaveProperty("tokensPerSecond");
  afterRestart.listener.dispose();
});

it("rejects shared-journal writes with a durable busy receipt while readonly history and local commands stay available", async () => {
  const journal = await fixture.journal("busy", [input("u1", "Inspect backlog")]);
  const target = await onlyTarget();
  const owner = await fixture.acquireNativeWriter(journal.file);
  const frames = collect(fixture.service, target);
  const request = sendText(target, "busy-request", { text: "Keep this as a draft" });
  const before = await readFile(journal.file, "utf8");
  try {
    const busy = await fixture.service.sendConversationCommandV4(request);
    expect(busy).toMatchObject({
      status: "rejected",
      reasonCode: "guard.session.busy",
      message: TuiChatConflict.busyMessage,
    });
    const opened = await fixture.service.subscribeConversationV4(target);
    expect(frames.snapshots()).toMatchObject([
      {
        frame: { subscriptionId: opened.ack.subscriptionId },
        snapshot: {
          logEpoch: opened.ack.logEpoch,
          rows: {
            window: expect.arrayContaining([
              expect.objectContaining({ kind: "userInput", text: "Inspect backlog" }),
            ]),
          },
        },
      },
    ]);
    await expect(
      fixture.service.sendConversationCommandV4(
        sendText(target, "local-request", { text: "/session" }),
      ),
    ).resolves.toMatchObject({
      status: "accepted",
      result: { type: "localCommand", name: "session" },
    });
    await expect(
      fixture.service.sendConversationCommandV4(
        sendText(target, "stale-request", {
          text: "Not for another turn",
          expectedForegroundExecutionId: "expired-turn",
        }),
      ),
    ).resolves.toMatchObject({ status: "rejected", reasonCode: "guard.chat.executionChanged" });
    await expect(
      fixture.service.sendConversationCommandV4(sendText(target, "empty-request", { text: "  " })),
    ).resolves.toMatchObject({ status: "rejected", reasonCode: "fault.command.emptyInput" });
    expect(await readFile(journal.file, "utf8")).toBe(before);

    fixture.reopen();
    const key = { sessionId: target.sessionId, commandId: request.envelope.commandId };
    const { sessionId: _, ...workspace } = target;
    await expect(
      fixture.service.queryConversationCommandsV4({ ...workspace, commands: [key] }),
    ).resolves.toEqual({ results: [{ key, result: busy }] });
    await owner.close();
    await expect(fixture.service.sendConversationCommandV4(request)).resolves.toEqual(busy);
  } finally {
    frames.listener.dispose();
    await owner.close();
  }
});

it("reads the latest journal when a write acquires the lease, then releases the unused writer on an invalid attachment", async () => {
  const journal = await fixture.journal("write", [input("u1", "A Web reader is open")]);
  const target = await onlyTarget();
  const frames = collect(fixture.service, target);
  const { ack } = await fixture.service.subscribeConversationV4(target);
  await journal.append(input("u2", "The terminal appended this meanwhile"));
  const before = await readFile(journal.file, "utf8");
  try {
    const command = sendText(target, "attachment-request", {
      text: "",
      attachments: [{ ref: "att_missing", fileName: "notes.md", mime: "text/markdown", bytes: 5 }],
    });
    const result = await fixture.service.sendConversationCommandV4(command);
    expect(result).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidAttachment",
      revisionAtDecision: 1,
    });
    const recovery = frames.snapshots()[1];
    expect(recovery?.frame.subscriptionId).toBe(ack.subscriptionId);
    expect(recovery?.snapshot.logEpoch).not.toBe(ack.logEpoch);
    expect(
      recovery?.snapshot.rows.window
        .filter((row) => row.kind === "userInput")
        .map((row) => row.text),
    ).toEqual(["A Web reader is open", "The terminal appended this meanwhile"]);
    expect(await readFile(journal.file, "utf8")).toBe(before);
    const backInTui = await fixture.acquireNativeWriter(journal.file);
    await backInTui.close();
  } finally {
    frames.listener.dispose();
  }
});

it("turns a missing cached journal into a recoverable busy rejection without leaking its private path", async () => {
  const journal = await fixture.journal("gone", [
    input("u1", "The session still has a Web reader"),
  ]);
  const target = await onlyTarget();
  await fixture.service.subscribeConversationV4(target);
  const parked = `${journal.file}.parked`;
  await rename(journal.file, parked);
  const result = await fixture.service.sendConversationCommandV4(
    sendText(target, "missing-journal", { text: "Preserve this draft" }),
  );
  expect(result).toMatchObject({
    status: "rejected",
    reasonCode: "guard.session.busy",
    revisionAtDecision: 0,
  });
  expect(result.message).toMatch(/重新打开历史/);
  expect(result.message).not.toContain(journal.file);
  await rename(parked, journal.file);
  const frames = collect(fixture.service, target);
  const { ack } = await fixture.service.subscribeConversationV4(target);
  const restored = frames
    .snapshots()
    .find(({ frame }) => frame.subscriptionId === ack.subscriptionId)?.snapshot;
  expect(restored).toMatchObject({
    sessionId: target.sessionId,
    rows: {
      window: expect.arrayContaining([
        expect.objectContaining({ kind: "userInput", text: "The session still has a Web reader" }),
      ]),
    },
  });
  frames.listener.dispose();
});
