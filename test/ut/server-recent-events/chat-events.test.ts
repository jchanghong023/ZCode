import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type {
  RecentChatChange,
  RecentChatDirectory,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import { modelUnavailable } from "../../../packages/server/src/production/omp-errors.js";
import {
  createTuiHarness,
  fakeSnapshot,
  tuiSummary,
  type TuiHarness,
} from "../server-history/harness.js";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeSession,
  userRow,
} from "../server-native/helpers.js";

const unavailable = /会话不存在或当前无法访问/;

function workspaceFor(workspacePath: string) {
  return { workspacePath, workspaceIdentity: workspaceKeyOf({ workspacePath }) };
}

function archivedChat(h: TuiHarness, directory: string, sessionId: string) {
  const summary = tuiSummary({ sessionId, nativeId: `${sessionId}-journal`, directory });
  const snapshot = fakeSnapshot({
    tuiRoot: h.tuiRoot,
    nativeId: summary.nativeId,
    rows: [userRow(1, `${sessionId} original message`)],
  });
  h.summaries.push(summary);
  h.snapshots.set(sessionId, snapshot);
  return { summary, snapshot, target: { ...workspaceFor(directory), sessionId } };
}

it("publishes the committed conversation rename before invalidating recent history, and stays silent on rollback and replay", async ({
  onTestFinished,
}) => {
  const h = createHarness("chat");
  onTestFinished(h.cleanup);
  const { service, workspace } = h;
  const session = makeSession(workspace, {
    sessionId: "visible-chat",
    chatDirectory: h.root,
    rows: [userRow(1, "Original question")],
    meta: { title: "Original title", titleSource: "generated" },
  });
  h.runtime.sessions.set(session.sessionId, session);
  const target = { ...workspace, sessionId: session.sessionId };
  const delivery: string[] = [];
  const frames: ConversationTopicWireCandidate[] = [];
  const sub = service.onDynamicConversationFrame(workspace)((frame) => {
    frames.push(frame);
    delivery.push("conversation");
  });
  onTestFinished(() => sub.dispose());
  const { ack } = await service.subscribeConversationV4(target);
  frames.length = 0;
  delivery.length = 0;

  const recentAtNotification: Promise<RecentChatDirectory[]>[] = [];
  const recent = service.onDynamicRecentChatSessionsChanged()((change) => {
    delivery.push(change ? `completed:${change.completedSessionId}` : "recent");
    recentAtNotification.push(service.listRecentChatSessions());
  });
  onTestFinished(() => recent.dispose());
  expect(delivery).toEqual([]);

  const draftId = await createDraftSession(h, "empty-draft", "create-empty-draft");
  const rename = (sessionId: string, title: string, commandId: string) =>
    h.envelope({
      type: "sendText",
      sessionId,
      commandId,
      payload: { text: `/rename ${title}` },
    });
  await expect(h.send(rename(draftId, "Draft title", "rename-draft"))).resolves.toMatchObject({
    status: "accepted",
  });
  expect(delivery).toEqual([]);

  const command = rename(session.sessionId, "Saved title", "rename-visible");
  h.store.db.exec(`CREATE TEMP TRIGGER reject_chat_receipt BEFORE INSERT ON records
    WHEN NEW.name LIKE 'native:chat:receipt:%' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END;`);
  await expect(h.send(command)).rejects.toThrow("receipt unavailable");
  expect(delivery).toEqual([]);
  await expect(service.listRecentChatSessions()).resolves.toMatchObject([
    { sessions: [{ sessionId: session.sessionId, title: "Original title" }] },
  ]);
  h.store.db.exec("DROP TRIGGER reject_chat_receipt");

  const accepted = await h.send(command);
  expect(accepted).toMatchObject({ status: "accepted" });
  await expect(h.send(command)).resolves.toEqual(accepted);
  expect(delivery).toEqual(["conversation", "recent"]);
  expect(logicalFrames(frames)).toMatchObject([
    {
      subscriptionId: ack.subscriptionId,
      fromSeq: 0,
      toSeq: 1,
      payload: {
        kind: "deltas",
        deltas: [{ op: "state.updated", patch: { meta: { title: "Saved title" } } }],
      },
    },
  ]);
  expect(await Promise.all(recentAtNotification)).toMatchObject([
    [{ sessions: [{ sessionId: session.sessionId, title: "Saved title", running: false }] }],
  ]);
});

it("keeps team and personal recent events and subscriptions separate in the same work directory", async ({
  onTestFinished,
}) => {
  const h = createTuiHarness();
  onTestFinished(h.cleanup);
  const personal = h.service;
  const native = archivedChat(h, h.root, "local-tui-history");
  const chatOnly = makeSession(workspaceFor(h.root), {
    sessionId: "web-only",
    chatDirectory: h.root,
    rows: [userRow(1, "Chat only")],
  });
  h.runtime.sessions.set(chatOnly.sessionId, chatOnly);
  await personal.listChatMentionDirectories();
  await personal.subscribeConversationV4(native.target);

  const otherDirectory = join(h.root, "other-discussion");
  const a = h.openDiscussion(h.root);
  const b = h.openDiscussion(otherDirectory);
  const leftTarget = { ...workspaceFor(h.root), sessionId: "local-discussion" };
  const rightTarget = { ...workspaceFor(otherDirectory), sessionId: "other-discussion" };
  for (const [side, target] of [[a, leftTarget], [b, rightTarget]] as const) {
    side.runtime.sessions.set(target.sessionId, makeSession(target, {
      sessionId: target.sessionId,
      chatDirectory: target.workspacePath,
      meta: { title: target.sessionId, titleSource: "generated" },
      rows: [userRow(1, `${target.sessionId} original message`)],
    }));
  }

  const everyone = vi.fn<(change: RecentChatChange) => void>();
  const left = vi.fn<(change: RecentChatChange) => void>();
  const right = vi.fn<(change: RecentChatChange) => void>();
  const all = personal.onDynamicRecentChatSessionsChanged()(everyone);
  const onlyA = a.service.onDynamicRecentChatSessionsChanged()(left);
  const onlyB = b.service.onDynamicRecentChatSessionsChanged()(right);
  onTestFinished(() => { all.dispose(); onlyA.dispose(); onlyB.dispose(); });

  await expect(a.service.listRecentChatSessions()).resolves.toEqual([{
    sessions: [{
      ...leftTarget,
      title: "local-discussion",
      running: false,
      lastActivityAt: a.runtime.sessions.get(leftTarget.sessionId)!.lastActivityAt,
    }],
  }]);
  expect(() => a.service.onDynamicChatTurnState(leftTarget.sessionId)).toThrow(unavailable);
  for (const target of [
    native.target,
    { ...leftTarget, sessionId: chatOnly.sessionId },
    { ...leftTarget, sessionId: rightTarget.sessionId },
    { ...leftTarget, workspaceIdentity: rightTarget.workspaceIdentity },
  ])
    await expect(a.service.subscribeConversationV4(target)).rejects.toThrow(unavailable);
  await expect(personal.subscribeConversationV4(leftTarget)).rejects.toThrow(unavailable);

  const { ack } = await a.service.subscribeConversationV4(leftTarget);
  await expect(a.service.conversationRowsRangeV4({ ...leftTarget, limit: 5 }))
    .resolves.toMatchObject({
      atLogEpoch: ack.logEpoch,
      rows: [{ text: "local-discussion original message" }],
    });
  await b.service.subscribeConversationV4(rightTarget);
  expect(everyone).not.toHaveBeenCalled();
  expect(left).not.toHaveBeenCalled();
  expect(right).not.toHaveBeenCalled();

  const rename = (
    service: typeof personal,
    { sessionId, ...workspace }: typeof leftTarget,
    commandId: string,
  ) => service.sendConversationCommandV4({
    ...workspace,
    envelope: {
      ...h.envelope({ type: "sendText", sessionId, commandId, payload: { text: `/rename ${commandId}` } }),
      workspace: { ...workspace, workspaceKey: workspace.workspaceIdentity },
    },
  });
  await expect(rename(a.service, leftTarget, "rename-local")).resolves.toMatchObject({ status: "accepted" });
  expect(left.mock.calls).toEqual([[undefined]]);
  expect(right).not.toHaveBeenCalled();
  expect(everyone).not.toHaveBeenCalled();

  onlyA.dispose();
  await expect(rename(a.service, leftTarget, "rename-local-again")).resolves.toMatchObject({ status: "accepted" });
  await expect(rename(b.service, rightTarget, "rename-other")).resolves.toMatchObject({ status: "accepted" });
  expect(left.mock.calls).toEqual([[undefined]]);
  expect(right.mock.calls).toEqual([[undefined]]);
  expect(everyone).not.toHaveBeenCalled();
  await expect(rename(personal, native.target, "rename-tui")).resolves.toMatchObject({ status: "accepted" });
  expect(everyone.mock.calls).toEqual([[undefined]]);
});

it.each([false, true])("invalidates a published first turn on model failure (discussion=%s)", async (discussion) => {
  const h = createTuiHarness({ discussion });
  onTestFinished(h.cleanup);
  const { service } = h;
  const failure = Promise.withResolvers<string>();
  void failure.promise.catch(() => {});
  h.engine.run.mockReturnValueOnce(failure.promise);
  const deliveries: { change: RecentChatChange; list: Promise<RecentChatDirectory[]> }[] = [];
  const listener = service.onDynamicRecentChatSessionsChanged()((change) => {
    deliveries.push({ change, list: service.listRecentChatSessions() });
  });
  onTestFinished(() => listener.dispose());

  const sessionId = "first-model-unavailable";
  const target = { ...workspaceFor(h.root), sessionId };
  const text = "原发送者未交付的正文";
  const create = h.envelope({
    type: "createSession",
    sessionId: null,
    commandId: "first-input",
    payload: { sessionId, firstInput: { text } },
  });
  try {
    await expect(h.send(create)).resolves.toMatchObject({ status: "accepted" });
    await expect(deliveries[0]?.list).resolves.toMatchObject([
      { sessions: [{ sessionId, running: true }] },
    ]);
    await expect(service.listRecentChatSessions()).resolves.toMatchObject([
      { sessions: [{ sessionId, running: true }] },
    ]);
  } finally {
    failure.reject(modelUnavailable());
    await vi.waitFor(() => expect(h.runtime.sessions.get(sessionId)?.phase).toBe("error"));
    await service.stop();
  }
  expect(deliveries.map(({ change }) => change)).toEqual([undefined, undefined]);
  await expect(deliveries[1]?.list).resolves.toEqual([]);
  const frames: ConversationTopicWireCandidate[] = [];
  const frameListener = service.onDynamicConversationFrame(target)((frame) => frames.push(frame));
  onTestFinished(() => frameListener.dispose());
  await service.subscribeConversationV4(target);
  expect(logicalFrames(frames)).toMatchObject([{
    payload: {
      kind: "snapshot",
      snapshot: {
        control: { phase: "error", canStop: false },
        queue: { returnedInputs: [{ text, sourceCommandId: create.commandId }] },
      },
    },
  }]);
  h.setActor("other");
  if (discussion) await expect(service.subscribeConversationV4(target)).rejects.toThrow(unavailable);
  await expect(service.listRecentChatSessions()).resolves.toEqual([]);
});

it("blocks history reads while deletion is pending, then restores reads on failure without notifying recent listeners", async ({
  onTestFinished,
}) => {
  const h = createTuiHarness();
  onTestFinished(h.cleanup);
  const { service } = h;
  const { target } = archivedChat(h, h.root, "deletable-history");
  await service.listRecentChatSessions();
  await service.subscribeConversationV4(target);
  const { atRevision } = await service.conversationRowsRangeV4({ ...target, limit: 5 });
  const recent = vi.fn<(change: RecentChatChange) => void>();
  const listener = service.onDynamicRecentChatSessionsChanged()(recent);
  onTestFinished(() => listener.dispose());
  const pending = Promise.withResolvers<void>();
  h.engine.deleteChat.mockReturnValueOnce(pending.promise);
  const remove = (commandId: string) =>
    h.envelope({
      type: "deleteSession",
      sessionId: target.sessionId,
      commandId,
      baseRevision: atRevision,
      payload: {},
    });
  const first = remove("delete-try");
  const deleting = h.send(first);
  try {
    await expect(service.subscribeConversationV4(target)).rejects.toThrow(unavailable);
    await expect(service.conversationRowsRangeV4({ ...target, limit: 5 })).rejects.toThrow(
      unavailable,
    );
    expect(recent).not.toHaveBeenCalled();
  } finally {
    pending.reject(new Error("Journal busy"));
  }
  const rejected = await deleting;
  expect(rejected).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
  await expect(h.send(first)).resolves.toEqual(rejected);
  await expect(service.conversationRowsRangeV4({ ...target, limit: 5 })).resolves.toMatchObject({
    rows: [{ text: "deletable-history original message" }],
  });
  expect(recent).not.toHaveBeenCalled();

  h.engine.deleteChat.mockImplementationOnce(async () => {
    h.summaries.length = 0;
  });
  await expect(h.send(remove("delete-retry"))).resolves.toMatchObject({ status: "accepted" });
  expect(recent.mock.calls).toEqual([[undefined]]);
  await expect(service.listRecentChatSessions()).resolves.toEqual([]);
  await expect(service.subscribeConversationV4(target)).rejects.toThrow(unavailable);
});

it("retried concurrent history opens share one projection and emit one initial snapshot per subscriber", async ({
  onTestFinished,
}) => {
  const h = createTuiHarness();
  onTestFinished(h.cleanup);
  const { service } = h;
  const { target, snapshot } = archivedChat(h, h.root, "shared-history");
  await service.listRecentChatSessions();
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = service.onDynamicConversationFrame(workspaceFor(h.root))((frame) =>
    frames.push(frame),
  );
  onTestFinished(() => listener.dispose());
  const recent = vi.fn<(change: RecentChatChange) => void>();
  const historyListener = service.onDynamicRecentChatSessionsChanged()(recent);
  onTestFinished(() => historyListener.dispose());

  h.setOpenError(new Error("Journal temporarily unavailable"));
  const failed = await Promise.allSettled([
    service.subscribeConversationV4(target),
    service.subscribeConversationV4(target),
  ]);
  for (const result of failed) {
    expect(result).toMatchObject({
      status: "rejected",
      reason: { message: "会话不存在或当前无法访问。" },
    });
  }
  expect(frames).toEqual([]);
  h.setOpenError(undefined);
  h.openSpy.mockClear();

  const read = Promise.withResolvers<{ snapshot: typeof snapshot }>();
  h.openSpy.mockReturnValueOnce(read.promise);
  const first = service.subscribeConversationV4(target);
  const second = service.subscribeConversationV4(target);
  expect(frames).toEqual([]);
  read.resolve({ snapshot });
  const [{ ack: a }, { ack: b }] = await Promise.all([first, second]);
  expect(b.subscriptionId).not.toBe(a.subscriptionId);
  expect(b.logEpoch).toBe(a.logEpoch);
  expect(h.openSpy).toHaveBeenCalledTimes(1);
  const snapshots = logicalFrames(frames);
  expect(snapshots).toHaveLength(2);
  for (const { subscriptionId, logEpoch } of [a, b]) {
    expect(snapshots.find((frame) => frame.subscriptionId === subscriptionId)).toMatchObject({
      fromSeq: 0,
      toSeq: 0,
      payload: {
        kind: "snapshot",
        snapshot: {
          logEpoch,
          sessionId: target.sessionId,
          rows: { totalCount: 1, window: [{ text: "shared-history original message" }] },
        },
      },
    });
  }
  expect(recent).not.toHaveBeenCalled();
});
