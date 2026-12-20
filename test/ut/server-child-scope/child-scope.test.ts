import { appendFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  PROTOCOL_V4_LIMITS,
  type ConversationTopicWireCandidate,
  type SubagentRow,
  type ToolCallRow,
} from "@zcode/shared/zcode-protocol-v4";
import type {
  ZCodeAgentSessionTarget,
  ZCodeAgentSubagentSummary,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import {
  SessionRuntime,
  workspaceKeyOf,
  type SessionRecord,
} from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import type { OmpJournal } from "../../../packages/server/src/production/omp.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";
import { engineHarness } from "../server-engine/harness.js";
import { tuiSummary } from "../server-history/harness.js";
import { logicalFrames, makeActiveTurn, makeSession, userRow } from "../server-native/helpers.js";

type Scope = "chat" | "aireq";
type Business = NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[1]>;
type NativeJournal = OmpJournal & { nativeId: string };
const unavailable = "fault.conversation.subagentUnavailable";

function child(rowId: number, props: Partial<SubagentRow> = {}): SubagentRow {
  return {
    rowId,
    kind: "subagent",
    turnId: "turn-work",
    createdAt: 1_700_000_000_000 + rowId,
    createdAtSeq: rowId,
    summaryText: "检查资料",
    subagentType: "资料检查",
    status: "success",
    ...props,
  };
}

function tool(rowId: number, toolCallId: string, props: Partial<ToolCallRow> = {}): ToolCallRow {
  return {
    rowId,
    kind: "toolCall",
    turnId: "turn-work",
    createdAt: 1_700_000_000_000 + rowId,
    createdAtSeq: rowId,
    toolCallId,
    toolName: "vibe_spawn",
    status: "success",
    inputText: "{}",
    ...props,
  };
}

function byName(roster: ZCodeAgentSubagentSummary[], name: string) {
  const match = roster.find((summary) => summary.name === name);
  if (!match) throw new Error(`Missing child ${name}`);
  return match;
}

async function fixture(scope: Scope = "chat") {
  const harness = await engineHarness();
  const { cwd, engine, store, sessions, journal } = harness;
  const workspace = {
    workspacePath: cwd,
    workspaceIdentity: workspaceKeyOf({ workspacePath: cwd }),
  };
  const history = engine.tuiChatHistory();
  const readable = new Set<string>();
  let actor = "operator";
  const unexpectedMutation = () => {
    throw new Error("Child scope tests must not write or provision an AIReq parent");
  };
  const business: Business = {
    assertNativeWritable: unexpectedMutation,
    prepareNativeInput: unexpectedMutation,
    prepareOmpTurn: unexpectedMutation,
    registerNativeDraft: unexpectedMutation,
    getNativeBinding: () => undefined,
    getDiscussionSkillDirectory: () => undefined,
    getDiscussionWorkspace: () => undefined,
    recentDiscussionTarget: () => undefined,
    captureNativeReadPermission: (sessionId) => {
      const reader = actor;
      return () => reader === "operator" && readable.has(sessionId);
    },
    isPublishedNativeSession: (id) => readable.has(id),
    actorKey: () => actor,
  };
  function connect(
    options?: NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[2]>,
  ) {
    const runtime = new SessionRuntime();
    const service = new NativeZCodeAgentService(
      runtime,
      scope === "aireq" ? business : undefined,
      scope === "chat"
        ? (options ?? {
            tuiHistory: history,
            actorKey: () => actor,
            resolveDirectory: async (directory) => directory,
          })
        : undefined,
      { engine, store },
    );
    return { runtime, service };
  }
  const { runtime, service } = connect();
  function parent(overrides: Partial<SessionRecord> = {}) {
    const session = makeSession(workspace, {
      sessionId: "web-parent",
      phase: "completedSuccess",
      revision: 12,
      seq: 12,
      chatDirectory: cwd,
      ...overrides,
    });
    runtime.sessions.set(session.sessionId, session);
    readable.add(session.sessionId);
    return { session, target: { ...workspace, sessionId: session.sessionId } };
  }
  async function parentJournal(name = "parent", tui = false) {
    const nativeId = `native-${name}`;
    const file = await journal(
      join(tui ? sessions : join(store.root, "omp-sessions", scope), `${name}.jsonl`),
      { id: nativeId, cwd },
      [
        {
          type: "message",
          id: "parent-user",
          message: { role: "user", content: "父对话独有内容" },
        },
      ],
    );
    return { file, nativeId };
  }
  async function childJournal(
    root: NativeJournal,
    name: string,
    options: {
      call?: string;
      model?: string;
      parentRef?: string;
      nativeId?: string;
      conclusion?: string;
    } = {},
  ) {
    return journal(
      join(root.file.slice(0, -".jsonl".length), `${name}.jsonl`),
      {
        id: options.nativeId ?? `native-${name}`,
        cwd,
        parentSession: options.parentRef ?? root.nativeId,
      },
      [
        ...(options.call
          ? [{ type: "session_init" as const, id: "init", parentToolCallId: options.call }]
          : []),
        { type: "message", id: "u1", message: { role: "user", content: "读取材料" } },
        {
          type: "message",
          id: "a1",
          message: { role: "assistant", content: "初步结论", model: "older-model" },
        },
        { type: "message", id: "u2", message: { role: "user", content: "检查结论依据" } },
        {
          type: "message",
          id: "a2",
          message: {
            role: "assistant",
            content: options.conclusion ?? "复核依据完毕",
            model: options.model ?? "journal-model",
          },
        },
      ],
    );
  }
  function bindTurn(sessionId: string, turnId: string, root: NativeJournal) {
    store.set("omp-turn-journal:" + JSON.stringify([scope, sessionId, turnId]), root);
  }
  async function snapshot(connection: NativeZCodeAgentService, target: ZCodeAgentSessionTarget) {
    const frames: ConversationTopicWireCandidate[] = [];
    const listener = connection.onDynamicConversationFrame(workspace)((frame) =>
      frames.push(frame),
    );
    try {
      const { ack } = await connection.subscribeConversationV4(target);
      await connection.unsubscribeConversationV4({
        ...workspace,
        subscriptionId: ack.subscriptionId,
      });
      const payload = logicalFrames(frames).find(
        (frame) => frame.subscriptionId === ack.subscriptionId,
      )?.payload;
      if (payload?.kind !== "snapshot") throw new Error("Child parent snapshot was not delivered");
      return payload.snapshot;
    } finally {
      listener.dispose();
    }
  }
  return {
    ...harness,
    runtime,
    service,
    parent,
    parentJournal,
    childJournal,
    bindTurn,
    connect,
    snapshot,
    setActor(next: string) {
      actor = next;
    },
  };
}

it("combines an active chat's projected assignments with read-only TUI history and bounds older rows to the selected child", async () => {
  const f = await fixture();
  const root = await f.parentJournal("personal", true);
  await f.childJournal(root, "worker-1", { call: "call-1", model: "child-current" });
  const {
    directory,
    file: parentFile,
    nativeId,
  } = tuiSummary({
    ...root,
    directory: f.cwd,
    sessionId: "web-parent",
  });
  const { target, session } = f.parent({
    phase: "running",
    activeTurn: makeActiveTurn("turn-work"),
    tuiSource: { root: f.sessions, file: parentFile, nativeId },
    chatDirectory: directory,
    rows: [
      userRow(1, "父对话独有内容"),
      child(2, { agentId: "worker-1", parentToolCallId: "call-1", status: "running" }),
      child(3, { agentId: "worker-1", parentToolCallId: "call-1", subagentType: "重复分配" }),
      child(4, {
        agentId: "worker-1",
        parentToolCallId: "call-2",
        subagentType: "其他调用",
        status: "failed",
        failureReason: "nameConflict",
      }),
      child(5, { agentId: "worker.pool", subagentType: "工作池", actualModel: "pool-model" }),
      child(6, { subagentType: "没有原生 ID 的旧行" }),
      tool(7, "not-a-personal-assignment"),
    ],
  });
  const roster = await f.service.listConversationSubagentsV4(target);
  expect(roster).toMatchObject([
    {
      name: "资料检查",
      status: "running",
      taskName: "worker-1",
      actualModel: "child-current",
      canSend: false,
    },
    { name: "其他调用", status: "failed", failureReason: "nameConflict", canSend: false },
    {
      name: "工作池",
      status: "success",
      actualModel: "pool-model",
      canSend: false,
      sendDisabledReason: "nativeUnavailable",
    },
  ]);
  const [selected, conflicting, pool] = roster;
  if (!selected || !conflicting || !pool) throw new Error("Missing expected worker assignments");
  expect(selected.id).not.toBe(conflicting.id);
  expect(pool).not.toHaveProperty("taskName");
  const childTarget = { ...target, agentId: selected.id };
  const tail = await f.service.conversationSubagentRowsRangeV4({ ...childTarget, limit: 2 });
  if (!tail?.rows[0]) throw new Error("Missing child rows");
  expect(tail).toMatchObject({
    status: "running",
    hasMore: true,
    rows: [
      { kind: "userInput", text: "检查结论依据" },
      { kind: "assistantText", text: "复核依据完毕" },
    ],
  });
  const older = await f.service.conversationSubagentRowsRangeV4({
    ...childTarget,
    limit: 4,
    beforeRowId: tail.rows[0].rowId,
  });
  expect(older).toMatchObject({
    status: "running",
    hasMore: false,
    atLogEpoch: tail.atLogEpoch,
    atRevision: tail.atRevision,
    rows: [
      { kind: "turnHeader" },
      { kind: "userInput", text: "读取材料" },
      { kind: "assistantText", text: "初步结论" },
      { kind: "turnHeader" },
    ],
  });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...childTarget, limit: 2, beforeRowId: 0 }),
  ).resolves.toMatchObject({ rows: [], hasMore: false });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: conflicting.id, limit: 4 }),
  ).resolves.toBeNull();
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: pool.id, limit: 4 }),
  ).resolves.toBeNull();
  await f.childJournal(root, "worker-1", { nativeId: "new-child-generation" });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...childTarget, limit: 2 }),
  ).resolves.toBeNull();
  await f.childJournal(root, "worker-1", { call: "call-1", nativeId: "new-child-generation" });
  if (session.rows[1]?.kind !== "subagent") throw new Error("Missing parent assignment row");
  session.rows[1].status = "success";
  const settled = await f.service.conversationSubagentRowsRangeV4({ ...childTarget, limit: 2 });
  expect(settled).toMatchObject({
    status: "success",
    rows: tail.rows.map(({ kind }) => ({ kind })),
  });
  expect(settled?.atLogEpoch).not.toBe(tail.atLogEpoch);
});

it("keeps reused personal task IDs readable when their old transcripts belong to different native roots", async () => {
  const f = await fixture();
  const prior = await f.parentJournal("prior");
  const current = await f.parentJournal("current");
  await f.childJournal(prior, "reused-task", {
    nativeId: "prior-child",
    model: "prior-model",
    conclusion: "第一次检查的结论",
  });
  await f.childJournal(current, "reused-task", {
    nativeId: "current-child",
    model: "current-model",
    conclusion: "第二次检查的结论",
  });
  const { target } = f.parent({
    rows: [
      child(1, {
        agentId: "reused-task",
        turnId: "old-turn",
        parentToolCallId: "old-call",
        subagentType: "旧任务",
      }),
      child(2, {
        agentId: "reused-task",
        turnId: "new-turn",
        parentToolCallId: "new-call",
        subagentType: "新任务",
      }),
    ],
  });
  f.bindTurn(target.sessionId, "old-turn", prior);
  f.bindTurn(target.sessionId, "new-turn", current);
  const roster = await f.service.listConversationSubagentsV4(target);
  const old = byName(roster, "旧任务");
  const newer = byName(roster, "新任务");
  expect([old.actualModel, newer.actualModel]).toEqual(["prior-model", "current-model"]);
  const [olderRows, newerRows] = await Promise.all(
    [old, newer].map(({ id }) =>
      f.service.conversationSubagentRowsRangeV4({ ...target, agentId: id, limit: 1 }),
    ),
  );
  expect(olderRows?.rows[0]).toMatchObject({ text: "第一次检查的结论" });
  expect(newerRows?.rows[0]).toMatchObject({ text: "第二次检查的结论" });
  expect(olderRows?.atLogEpoch).not.toBe(newerRows?.atLogEpoch);
});

it("restores verified child models in the first snapshot and does not rewrite native logs or guess from a wrong parent", async () => {
  const f = await fixture();
  const root = await f.parentJournal();
  const trusted = await f.childJournal(root, "captured", {
    call: "call-ok",
    model: "recovered-model",
  });
  await f.childJournal(root, "wrong-parent", {
    call: "call-foreign",
    parentRef: "another-native-parent",
  });
  const { session, target } = f.parent({
    rows: [
      userRow(1, "保存的父问题"),
      child(2, { agentId: "captured", parentToolCallId: "call-ok" }),
      child(3, { agentId: "wrong-parent", parentToolCallId: "call-foreign" }),
      child(4, { agentId: "already-recorded", actualModel: "original-model" }),
      child(5, { agentId: "unbound", turnId: "unbound-turn", parentToolCallId: "call-unbound" }),
    ],
  });
  f.bindTurn(target.sessionId, "turn-work", root);
  new NativeStorage(f.store, "chat").saveSession(session);
  const logsBefore = await Promise.all([readFile(root.file, "utf8"), readFile(trusted, "utf8")]);
  const reopened = f.connect();
  const before = reopened.runtime.sessions.get(target.sessionId);
  expect(before?.rows[1]).not.toHaveProperty("actualModel");
  const snapshot = await f.snapshot(reopened.service, target);
  expect(snapshot.rows.window).toMatchObject([
    { text: "保存的父问题" },
    { actualModel: "recovered-model", agentId: "captured" },
    { agentId: "wrong-parent" },
    { actualModel: "original-model", agentId: "already-recorded" },
    { agentId: "unbound" },
  ]);
  expect(snapshot.rows.window[2]).not.toHaveProperty("actualModel");
  expect(snapshot.rows.window[4]).not.toHaveProperty("actualModel");
  expect(await Promise.all([readFile(root.file, "utf8"), readFile(trusted, "utf8")])).toEqual(
    logsBefore,
  );
  expect((await f.snapshot(f.connect().service, target)).rows.window[1]).toMatchObject({
    actualModel: "recovered-model",
  });
});

it("publishes only AIReq scout and review assignments proven by the selected turn, call and native parent", async () => {
  const f = await fixture("aireq");
  const root = await f.parentJournal("requirement");
  const reviewId = `review-${"a".repeat(64)}`;
  await f.childJournal(root, reviewId, { parentRef: root.file, model: "review-archive" });
  await f.childJournal(root, "scan-1", { call: "scout-ok", model: "scout-archive" });
  await f.childJournal(root, "scan-unproven", { call: "unproven", model: "private-model" });
  await appendFile(
    root.file,
    JSON.stringify({
      type: "custom",
      customType: "vibe-session-lifecycle",
      id: "spawn-entry",
      data: {
        version: 1,
        id: "scan-1",
        parentSessionId: root.nativeId,
        ownerId: "vibe-owner",
        action: "spawn",
        cli: "scout",
        agent: "scout",
        childSessionFile: "scan-1.jsonl",
      },
    }) + "\n",
  );
  const { target } = f.parent({
    rows: [
      userRow(1, "需求正文"),
      tool(2, "scout-ok"),
      child(3, { parentToolCallId: "scout-ok", subagentType: "旧版调查卡" }),
      tool(4, "unproven"),
      tool(5, "wrong-native"),
      tool(6, "failed-tool", { status: "running" }),
      tool(7, "not-vibe", { toolName: "Bash" }),
      tool(8, "no-assignment"),
      child(9, { turnId: "review-turn", agentId: reviewId, subagentType: "需求评审" }),
      child(10, { turnId: "review-turn", agentId: "wrong-review", subagentType: "未登记评审" }),
      child(11, {
        turnId: "review-turn",
        agentId: reviewId,
        parentToolCallId: "other-call",
        actualModel: "not-the-review-model",
      }),
      tool(12, "scout-without-row"),
      tool(13, "cached-scout"),
      child(14, { parentToolCallId: "cached-scout", actualModel: "recorded-model" }),
    ],
  });
  f.bindTurn(target.sessionId, "turn-work", root);
  f.bindTurn(target.sessionId, "review-turn", root);
  f.store.set("omp-review-journal:" + JSON.stringify([target.sessionId, "review-turn"]), {
    agentId: reviewId,
    journal: root,
  });
  function scout(
    call: string,
    agentId: string,
    props: { nativeId?: string; status?: string; agent?: string } = {},
  ) {
    f.store.set("omp-scout:" + JSON.stringify([target.sessionId, "turn-work", call]), {
      turnId: "turn-work",
      agentId,
      parentToolCallId: call,
      status: "success",
      nativeId: root.nativeId,
      ...props,
    });
  }
  scout("scout-ok", "scan-1");
  scout("unproven", "scan-unproven", { status: "running", agent: "scout" });
  scout("wrong-native", "scan-1", { nativeId: "old-parent" });
  scout("failed-tool", "scan-1");
  scout("not-vibe", "scan-1");
  scout("scout-without-row", "no-row");
  scout("cached-scout", "cached");
  const snap = await f.snapshot(f.service, target);
  expect(snap.rows.window).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ rowId: 3, actualModel: "scout-archive" }),
      expect.objectContaining({ rowId: 9, actualModel: "review-archive" }),
      expect.objectContaining({ rowId: 14, actualModel: "recorded-model" }),
    ]),
  );
  const roster = await f.service.listConversationSubagentsV4(target);
  expect(roster).toHaveLength(5);
  const verified = roster.find(({ taskName }) => taskName === "scan-1");
  const unproven = roster.find(({ taskName }) => taskName === "scan-unproven");
  const review = byName(roster, "需求评审");
  if (!verified || !unproven) throw new Error("Missing persisted scout assignment");
  expect(verified).toMatchObject({
    name: "scout",
    actualModel: "scout-archive",
    status: "success",
    canSend: false,
    sendDisabledReason: "nativeUnavailable",
  });
  expect(unproven).toMatchObject({
    status: "unknown",
    canSend: false,
    sendDisabledReason: "nativeUnavailable",
  });
  expect(unproven.actualModel).toBeUndefined();
  expect(review).toMatchObject({
    actualModel: "review-archive",
    status: "success",
    canSend: false,
    sendDisabledReason: "nativeUnavailable",
  });
  expect(review).not.toHaveProperty("taskName");
  expect(roster.find(({ taskName }) => taskName === "cached")).toMatchObject({
    actualModel: "recorded-model",
  });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: verified.id, limit: 1 }),
  ).resolves.toMatchObject({ rows: [{ text: "复核依据完毕" }], status: "success" });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: review.id, limit: 2 }),
  ).resolves.toMatchObject({
    rows: [{ text: "检查结论依据" }, { text: "复核依据完毕" }],
    status: "success",
  });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: unproven.id, limit: 2 }),
  ).resolves.toBeNull();
  await expect(
    f.service.sendConversationSubagentTextV4({
      ...target,
      agentId: review.id,
      commandId: "review-archived",
      text: "继续评审",
    }),
  ).resolves.toMatchObject({
    status: "rejected",
    reasonCode: unavailable,
    revisionAtDecision: snap.revision,
  });
  // Scout lifecycle proof establishes a worker in the native root, not a tool call.
  // If another successful call claims the same worker, neither can expose the journal.
  scout("no-assignment", "scan-1");
  const colliding = (await f.service.listConversationSubagentsV4(target)).filter(
    ({ taskName }) => taskName === "scan-1",
  );
  expect(colliding).toHaveLength(2);
  for (const { id } of colliding)
    await expect(
      f.service.conversationSubagentRowsRangeV4({ ...target, agentId: id, limit: 1 }),
    ).resolves.toBeNull();
  f.setActor("different-operator");
  await expect(f.service.listConversationSubagentsV4(target)).rejects.toThrow(/会话不存在/);
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: review.id, limit: 2 }),
  ).rejects.toThrow(/会话不存在/);
  await expect(
    f.service.sendConversationSubagentTextV4({
      ...target,
      agentId: review.id,
      commandId: "review-foreign",
      text: "继续评审",
    }),
  ).resolves.toMatchObject({ status: "rejected", reasonCode: unavailable, revisionAtDecision: 0 });
});

it("keeps rejected subagent input out of both journals and replayable only in the owning parent and actor scope", async () => {
  const f = await fixture();
  const root = await f.parentJournal();
  const file = await f.childJournal(root, "archived", { call: "closed" });
  const { target, session } = f.parent({
    rows: [child(1, { agentId: "archived", parentToolCallId: "closed" })],
  });
  f.bindTurn(target.sessionId, "turn-work", root);
  const { target: another } = f.parent({ sessionId: "another-parent", rows: [] });
  const roster = await f.service.listConversationSubagentsV4(target);
  const { id: agentId } = byName(roster, "资料检查");
  await expect(f.service.listConversationSubagentsV4(another)).resolves.toEqual([]);
  for (const other of [
    another,
    { ...target, workspaceIdentity: "wrong-workspace" },
    { ...target, sessionId: "missing" },
  ]) {
    await expect(
      f.service.conversationSubagentRowsRangeV4({ ...other, agentId, limit: 2 }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      f.service.sendConversationSubagentTextV4({
        ...other,
        agentId,
        text: "不应投送",
        commandId: "foreign-input",
      }),
    ).resolves.toMatchObject({
      status: "rejected",
      reasonCode: unavailable,
      revisionAtDecision: 0,
    });
  }
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: "archived", limit: 2 }),
  ).rejects.toThrow(/会话不存在/);
  const logs = await Promise.all([readFile(root.file, "utf8"), readFile(file, "utf8")]);
  const input = { ...target, agentId, text: "不应写进历史", commandId: "archived-input" };
  const [first, replay] = await Promise.all([
    f.service.sendConversationSubagentTextV4(input),
    f.service.sendConversationSubagentTextV4(input),
  ]);
  expect(first).toMatchObject({
    status: "rejected",
    reasonCode: unavailable,
    revisionAtDecision: 12,
    message: "当前无法向此子对话发送消息。",
  });
  expect(replay).toEqual(first);
  await expect(
    f.service.sendConversationSubagentTextV4({ ...input, text: "不能替换已经决定的正文" }),
  ).rejects.toThrow(/不能用于不同输入/);
  const team = { ...input, commandId: "team-input", text: " /team status " };
  const teamAck = await f.service.sendConversationSubagentTextV4(team);
  expect(teamAck).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.unsupportedSlashCommand",
  });
  await expect(
    f.service.sendConversationSubagentTextV4({
      ...input,
      commandId: "oversized-input",
      text: "界".repeat(Math.ceil(PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes / 12)),
    }),
  ).resolves.toMatchObject({ status: "rejected", reasonCode: "fault.chat.inputTooLarge" });
  await expect(
    f.service.sendConversationSubagentTextV4({ ...input, commandId: "blank-input", text: "  \n" }),
  ).rejects.toThrow();
  const query = {
    ...target,
    commands: ["archived-input", "team-input", "oversized-input", "blank-input"].map(
      (commandId) => ({ sessionId: target.sessionId, commandId }),
    ),
  };
  new NativeStorage(f.store, "chat").saveSession(session);
  const reopened = f.connect();
  await expect(reopened.service.sendConversationSubagentTextV4(team)).resolves.toEqual(teamAck);
  const { results } = await reopened.service.queryConversationCommandsV4(query);
  expect(results.map(({ result }) => result)).toEqual([
    first,
    teamAck,
    expect.objectContaining({ status: "rejected", reasonCode: "fault.chat.inputTooLarge" }),
    "unknown",
  ]);
  f.setActor("different-operator");
  const foreign = await reopened.service.queryConversationCommandsV4(query);
  expect(foreign.results.map(({ result }) => result)).toEqual([
    "unknown",
    "unknown",
    "unknown",
    "unknown",
  ]);
  expect(await Promise.all([readFile(root.file, "utf8"), readFile(file, "utf8")])).toEqual(logs);
});

// Pause a real read at its I/O boundary so the runtime can change while the
// journal resolution is in flight; the manager and entries remain unmodified.
function pauseChildRead(sdk: SdkModules, file: string) {
  const opened = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const open = sdk.SessionManager.open;
  sdk.SessionManager.open = async (...args) => {
    const manager = await open(...args);
    if (args[0] === file) {
      opened.resolve();
      await resume.promise;
    }
    return manager;
  };
  return {
    async between<T>(result: Promise<T>, mutate: () => void): Promise<T> {
      try {
        if (await Promise.race([opened.promise.then(() => true), result.then(() => false)]))
          mutate();
        else throw new Error("Operation finished before reading the child journal");
      } finally {
        sdk.SessionManager.open = open;
        resume.resolve();
      }
      return result;
    },
  };
}

it.each([
  [
    "row window replaced",
    (session: SessionRecord) => {
      session.rows = session.rows.slice();
    },
  ],
  [
    "new revision admitted",
    (session: SessionRecord) => {
      session.revision += 1;
    },
  ],
  [
    "foreground turn started",
    (session: SessionRecord) => {
      session.activeTurn = makeActiveTurn("new-turn");
    },
  ],
] as const)(
  "does not backfill an obsolete projection when %s during model recovery",
  async (_label, mutate) => {
    const f = await fixture();
    const root = await f.parentJournal();
    const file = await f.childJournal(root, "model-worker", {
      call: "model-call",
      model: "delayed-model",
    });
    const { session, target } = f.parent({
      rows: [child(1, { agentId: "model-worker", parentToolCallId: "model-call" })],
    });
    f.bindTurn(target.sessionId, "turn-work", root);
    const gate = pauseChildRead(f.sdk, file);
    const snapshot = await gate.between(f.snapshot(f.service, target), () => mutate(session));
    expect(snapshot.rows.window[0]).toMatchObject({ kind: "subagent", agentId: "model-worker" });
    expect(snapshot.rows.window[0]).not.toHaveProperty("actualModel");
    expect(snapshot.revision).toBe(session.revision);
    session.activeTurn = null;
    expect((await f.snapshot(f.service, target)).rows.window[0]).toMatchObject({
      actualModel: "delayed-model",
    });
  },
);

it.each(["roster", "range"] as const)(
  "never publishes a stale child %s after the selected parent changes during I/O",
  async (operation) => {
    const f = await fixture();
    const root = await f.parentJournal();
    const file = await f.childJournal(root, "stale-worker", { call: "old-call" });
    const { session, target } = f.parent({
      rows: [child(1, { agentId: "stale-worker", parentToolCallId: "old-call" })],
    });
    f.bindTurn(target.sessionId, "turn-work", root);
    const { id } = byName(await f.service.listConversationSubagentsV4(target), "资料检查");
    const gate = pauseChildRead(f.sdk, file);
    const reading =
      operation === "roster"
        ? f.service.listConversationSubagentsV4(target)
        : f.service.conversationSubagentRowsRangeV4({ ...target, agentId: id, limit: 1 });
    const rejection = gate.between<unknown>(reading, () => {
      if (operation === "roster") session.logEpoch = "changed-epoch";
      else f.parent({ logEpoch: session.logEpoch, rows: [userRow(1, "新的父会话内容")] });
    });
    await expect(rejection).rejects.toThrow(/会话不存在/);
    if (operation === "range") {
      await expect(f.service.listConversationSubagentsV4(target)).resolves.toEqual([]);
    } else {
      await expect(
        f.service.conversationSubagentRowsRangeV4({ ...target, agentId: id, limit: 1 }),
      ).resolves.toMatchObject({ rows: [{ text: "复核依据完毕" }] });
    }
  },
);

it("opens a previously nonresident TUI worker using recorded Team ownership, not a browser-supplied native ID", async () => {
  const f = await fixture();
  const root = await f.parentJournal("team-history", true);
  const worker = "discoverable-worker";
  const file = await f.childJournal(root, worker, { model: "terminal-model" });
  const decoy = await f.childJournal(root, "unassigned", { model: "unassigned-model" });
  const createdAt = 1_700_000_000_000;
  const init = {
    type: "session_init",
    id: "init",
    agent: "检查员",
    timestamp: new Date(createdAt).toISOString(),
  };
  const spawn = {
    type: "custom",
    id: "spawn",
    customType: "vibe-session-lifecycle",
    data: {
      action: "spawn",
      version: 1,
      parentSessionId: root.nativeId,
      ownerId: "team-owner",
      id: worker,
      childSessionFile: `${worker}.jsonl`,
      agent: init.agent,
      createdAt,
    },
  };
  const append = (target: string, ...entries: unknown[]) =>
    appendFile(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  await Promise.all([
    append(
      root.file,
      { type: "mode_change", id: "team", mode: "vibe", data: { workModeId: "team" } },
      spawn,
    ),
    append(file, init),
    append(decoy, init),
  ]);
  const directories = await f.service.listRecentChatSessions();
  const sessionId = directories[0]?.sessions[0]?.sessionId;
  if (!sessionId) throw new Error("Missing TUI parent in recent chats");
  const target = { workspacePath: f.cwd, sessionId };
  expect(f.runtime.sessions.has(sessionId)).toBe(false);
  await expect(
    f.service.listConversationSubagentsV4({ ...target, workspacePath: f.root }),
  ).rejects.toThrow(/会话不存在/);
  expect(f.runtime.sessions.has(sessionId)).toBe(false);
  const roster = await f.service.listConversationSubagentsV4(target);
  expect(roster).toMatchObject([
    {
      name: "检查员",
      taskName: worker,
      actualModel: "terminal-model",
      canSend: false,
      status: "unknown",
      sendDisabledReason: "nativeUnavailable",
    },
  ]);
  const { id } = byName(roster, "检查员");
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: id, limit: 1 }),
  ).resolves.toMatchObject({ rows: [{ text: "复核依据完毕" }], status: "unknown" });
  await expect(
    f.service.conversationSubagentRowsRangeV4({ ...target, agentId: worker, limit: 1 }),
  ).rejects.toThrow(/会话不存在/);
  await expect(
    f.service.sendConversationSubagentTextV4({
      ...target,
      agentId: id,
      commandId: "team-worker-offline",
      text: "修改状态",
    }),
  ).resolves.toMatchObject({ status: "rejected", reasonCode: unavailable });
});

it("uses a readable journal to authorize a root-external history project, not an ID from a different directory", async () => {
  const f = await fixture();
  const root = await f.parentJournal("external-project", true);
  const blocked = new Error("不属于可选择的工作区");
  const options = {
    tuiHistory: f.engine.tuiChatHistory(),
    actorKey: () => "operator",
    resolveDirectory: async (_directory: string) => {
      throw blocked;
    },
  };
  const { service } = f.connect(options);
  const target = { workspacePath: f.cwd };
  const directories = await service.listRecentChatSessions();
  const historyProjectSessionId = directories[0]?.sessions[0]?.sessionId;
  if (!historyProjectSessionId) throw new Error("Missing external history project");
  await expect(service.getConversationCommandCatalog(target)).rejects.toBe(blocked);
  await expect(
    service.getConversationCommandCatalog({ ...target, historyProjectSessionId: "not-indexed" }),
  ).rejects.toBe(blocked);
  await expect(
    service.getConversationCommandCatalog({
      ...target,
      workspacePath: f.root,
      historyProjectSessionId,
    }),
  ).rejects.toBe(blocked);
  await expect(
    service.getConversationCommandCatalog({ ...target, historyProjectSessionId }),
  ).resolves.toMatchObject({ commands: [{ name: "team" }] });

  const { target: existing } = f.parent({ sessionId: "local-web-same-project" });
  const local = new NativeZCodeAgentService(f.runtime, undefined, options, {
    store: f.store,
    engine: f.engine,
  });
  await expect(
    local.getConversationCommandCatalog({ ...target, historyProjectSessionId: existing.sessionId }),
  ).resolves.toMatchObject({ commands: [{ name: "team" }] });
  await rm(root.file);
  await expect(
    service.getConversationCommandCatalog({ ...target, historyProjectSessionId }),
  ).rejects.toBe(blocked);

  const discussion = f.connect({
    actorKey: options.actorKey,
    discussionDirectory: () => f.cwd,
  }).service;
  await expect(discussion.getConversationCommandCatalog({ workspacePath: "." })).resolves.toEqual({
    commands: [],
  });
  await expect(
    discussion.getConversationCommandCatalog({ ...target, historyProjectSessionId }),
  ).rejects.toThrow(/会话不存在/);
  await expect(discussion.getConversationCommandCatalog({ workspacePath: f.root })).rejects.toThrow(
    /会话不存在/,
  );
});
