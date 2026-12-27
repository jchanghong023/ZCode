import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "bun:test";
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

it("publishes a committed message before invalidating recent history, and stays silent on rollback and replay", async () => {
  const h = createHarness("chat");
  onTestFinished(h.cleanup);
  const { service, workspace } = h;
  const sessionId = await createDraftSession(h, "empty-draft", "create-empty-draft");
  const target = { ...workspace, sessionId };
  const delivery: string[] = [];
  const recentAtNotification: Promise<RecentChatDirectory[]>[] = [];
  const sub = service.onDynamicConversationFrame(workspace)((frame) => {
    for (const { payload } of logicalFrames([frame])) {
      if (payload.kind !== "deltas") continue;
      for (const delta of payload.deltas) {
        if (delta.op === "row.appended" && delta.row.kind === "userInput")
          delivery.push(delta.row.text);
      }
    }
  });
  const recent = service.onDynamicFreeDiscussionChanged()(() => {
    delivery.push("recent");
    recentAtNotification.push(service.listRecentChatSessions());
  });
  await service.subscribeConversationV4(target);
  const text = "第一条已保存的消息";
  const command = h.envelope({
    type: "sendText",
    sessionId,
    commandId: "publish-discussion",
    payload: { text },
  });
  const pending = Promise.withResolvers<string>();
  void pending.promise.catch(() => {});
  h.engine.run.mockReturnValue(pending.promise);
  try {
    h.store.db.exec(`CREATE TEMP TRIGGER reject_chat_receipt BEFORE INSERT ON records
      WHEN NEW.name LIKE 'native:discussion:receipt:%' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END;`);
    await expect(h.send(command)).rejects.toThrow("receipt unavailable");
    expect(delivery).toEqual([]);
    await expect(service.listRecentChatSessions()).resolves.toEqual([]);
    h.store.db.exec("DROP TRIGGER reject_chat_receipt");

    const accepted = await h.send(command);
    expect(accepted.status).toBe("accepted");
    await expect(h.send(command)).resolves.toEqual(accepted);
    expect(delivery).toEqual([text, "recent"]);
    expect(await Promise.all(recentAtNotification)).toMatchObject([
      [{ sessions: [{ sessionId, title: text, running: true }] }],
    ]);
  } finally {
    recent.dispose();
    sub.dispose();
    pending.reject(modelUnavailable());
    await service.stop();
  }
});

it("keeps free-discussion scopes and subscriptions separate", async () => {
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

  const send = (
    service: typeof a.service,
    { sessionId, ...workspace }: typeof leftTarget,
    commandId: string,
  ) => service.sendConversationCommandV4({
    ...workspace,
    envelope: {
      ...h.envelope({ type: "sendText", sessionId, commandId, payload: { text: commandId } }),
      workspace: { ...workspace, workspaceKey: workspace.workspaceIdentity },
    },
  });
  const pending = Promise.withResolvers<string>();
  void pending.promise.catch(() => {});
  h.engine.run.mockReturnValue(pending.promise);
  try {
    await expect(send(a.service, leftTarget, "本区追加消息")).resolves.toMatchObject({ status: "accepted" });
    expect(left.mock.calls).toEqual([[undefined]]);
    expect(right).not.toHaveBeenCalled();

    onlyA.dispose();
    await expect(send(b.service, rightTarget, "另一区追加消息")).resolves.toMatchObject({ status: "accepted" });
    expect(left.mock.calls).toEqual([[undefined]]);
    expect(right.mock.calls).toEqual([[undefined]]);
  } finally {
    onlyA.dispose();
    onlyB.dispose();
    pending.reject(modelUnavailable());
    await Promise.all([a.service.stop(), b.service.stop()]);
  }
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
