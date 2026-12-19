import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type {
  RecentChatChange,
  RecentChatDirectory,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import type { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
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

it("keeps recent listeners bound to their discussion directory and refuses foreign indexed history", async ({
  onTestFinished,
}) => {
  const h = createTuiHarness();
  onTestFinished(h.cleanup);
  const { service } = h;
  type Standalone = NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[2]>;
  const { standalone } = service as unknown as { standalone: Standalone };
  let directory: string | undefined;
  standalone.discussionDirectory = () => directory;
  const a = archivedChat(h, h.root, "local-history");
  const b = archivedChat(h, join(h.root, "other-project"), "other-history");
  const chatOnly = makeSession(workspaceFor(h.root), {
    sessionId: "web-only",
    chatDirectory: h.root,
    rows: [userRow(1, "Chat only")],
  });
  h.runtime.sessions.set(chatOnly.sessionId, chatOnly);
  await service.listChatMentionDirectories(); // Populate the shared index in Chat, before entering a discussion.
  const everyone = vi.fn<(change: RecentChatChange) => void>();
  const all = service.onDynamicRecentChatSessionsChanged()(everyone);
  onTestFinished(() => all.dispose());

  directory = a.target.workspacePath;
  const left = vi.fn<(change: RecentChatChange) => void>();
  const onlyA = service.onDynamicRecentChatSessionsChanged()(left);
  onTestFinished(() => onlyA.dispose());
  expect(() => service.onDynamicChatTurnState(a.target.sessionId)).toThrow(unavailable);
  h.listSpy.mockResolvedValueOnce([a.summary]); // Native history applies the requested directory before returning summaries.
  await expect(service.listRecentChatSessions()).resolves.toEqual([
    {
      sessions: [
        {
          ...workspaceFor(h.root),
          sessionId: a.target.sessionId,
          title: a.summary.title,
          running: false,
          lastActivityAt: a.summary.lastActivityAt,
        },
      ],
    },
  ]);
  const scopedTarget = { workspacePath: h.root, sessionId: a.target.sessionId };
  await expect(
    service.subscribeConversationV4({ ...scopedTarget, sessionId: b.target.sessionId }),
  ).rejects.toThrow(unavailable);
  await expect(
    service.subscribeConversationV4({ ...scopedTarget, sessionId: chatOnly.sessionId }),
  ).rejects.toThrow(unavailable);
  await expect(
    service.subscribeConversationV4({
      ...scopedTarget,
      workspaceIdentity: b.target.workspaceIdentity,
    }),
  ).rejects.toThrow(unavailable);
  expect(h.openSpy).not.toHaveBeenCalled();
  const { ack } = await service.subscribeConversationV4(scopedTarget);
  await expect(
    service.conversationRowsRangeV4({ ...scopedTarget, limit: 5 }),
  ).resolves.toMatchObject({
    atLogEpoch: ack.logEpoch,
    rows: [{ text: "local-history original message" }],
  });

  directory = b.target.workspacePath;
  const right = vi.fn<(change: RecentChatChange) => void>();
  const onlyB = service.onDynamicRecentChatSessionsChanged()(right);
  onTestFinished(() => onlyB.dispose());
  await service.subscribeConversationV4(b.target);
  expect(everyone).not.toHaveBeenCalled();
  expect(left).not.toHaveBeenCalled();
  expect(right).not.toHaveBeenCalled();

  directory = undefined;
  const rename = ({ sessionId, ...workspace }: typeof a.target, commandId: string) => {
    const envelope = h.envelope({
      type: "sendText",
      sessionId,
      commandId,
      payload: { text: `/rename ${commandId}` },
    });
    return service.sendConversationCommandV4({
      ...workspace,
      envelope: {
        ...envelope,
        workspace: { ...workspace, workspaceKey: workspace.workspaceIdentity },
      },
    });
  };
  await expect(rename(a.target, "rename-local")).resolves.toMatchObject({ status: "accepted" });
  expect(left.mock.calls).toEqual([[undefined]]);
  expect(right).not.toHaveBeenCalled();
  onlyA.dispose();
  await expect(rename(a.target, "rename-local-again")).resolves.toMatchObject({
    status: "accepted",
  });
  await expect(rename(b.target, "rename-other")).resolves.toMatchObject({ status: "accepted" });
  expect(left.mock.calls).toEqual([[undefined]]);
  expect(right.mock.calls).toEqual([[undefined]]);
  expect(everyone.mock.calls).toEqual([[undefined], [undefined], [undefined]]);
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
