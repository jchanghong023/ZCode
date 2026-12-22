import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type {
  RecentChatChange,
  RecentChatDirectory,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import { createFreeDiscussionHarness } from "../server-history/harness.js";
import { modelUnavailable } from "../../../packages/server/src/production/omp-errors.js";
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
  const recent = service.onDynamicFreeDiscussionChanged()((change) => {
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
    WHEN NEW.name LIKE 'native:discussion:receipt:%' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END;`);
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

it("keeps free-discussion scopes and subscriptions separate", async ({
  onTestFinished,
}) => {
  const h = createFreeDiscussionHarness();
  onTestFinished(h.cleanup);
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

  const left = vi.fn<(change: RecentChatChange) => void>();
  const right = vi.fn<(change: RecentChatChange) => void>();
  const onlyA = a.service.onDynamicFreeDiscussionChanged()(left);
  const onlyB = b.service.onDynamicFreeDiscussionChanged()(right);
  onTestFinished(() => { onlyA.dispose(); onlyB.dispose(); });

  await expect(a.service.listRecentChatSessions()).resolves.toEqual([{
    sessions: [{
      ...leftTarget,
      title: "local-discussion",
      running: false,
      lastActivityAt: a.runtime.sessions.get(leftTarget.sessionId)!.lastActivityAt,
    }],
  }]);
  for (const target of [
    { ...leftTarget, sessionId: rightTarget.sessionId },
    { ...leftTarget, workspaceIdentity: rightTarget.workspaceIdentity },
  ])
    await expect(a.service.subscribeConversationV4(target)).rejects.toThrow(unavailable);
  await expect(b.service.subscribeConversationV4(leftTarget)).rejects.toThrow(unavailable);

  const { ack } = await a.service.subscribeConversationV4(leftTarget);
  await expect(a.service.conversationRowsRangeV4({ ...leftTarget, limit: 5 }))
    .resolves.toMatchObject({
      atLogEpoch: ack.logEpoch,
      rows: [{ text: "local-discussion original message" }],
    });
  await b.service.subscribeConversationV4(rightTarget);
  expect(left).not.toHaveBeenCalled();
  expect(right).not.toHaveBeenCalled();

  const rename = (
    service: typeof a.service,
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

  onlyA.dispose();
  await expect(rename(a.service, leftTarget, "rename-local-again")).resolves.toMatchObject({ status: "accepted" });
  await expect(rename(b.service, rightTarget, "rename-other")).resolves.toMatchObject({ status: "accepted" });
  expect(left.mock.calls).toEqual([[undefined]]);
  expect(right.mock.calls).toEqual([[undefined]]);
});

it("invalidates a published discussion first turn on model failure", async () => {
  const h = createFreeDiscussionHarness();
  onTestFinished(h.cleanup);
  const { service } = h;
  const failure = Promise.withResolvers<string>();
  void failure.promise.catch(() => {});
  h.engine.run.mockReturnValueOnce(failure.promise);
  const deliveries: { change: RecentChatChange; list: Promise<RecentChatDirectory[]> }[] = [];
  const listener = service.onDynamicFreeDiscussionChanged()((change) => {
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
  await expect(service.subscribeConversationV4(target)).rejects.toThrow(unavailable);
  await expect(service.listRecentChatSessions()).resolves.toEqual([]);
});
