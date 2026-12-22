// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { ConversationTopicFrame } from "@zcode/shared/zcode-protocol-v4";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { useConversation } from "../../../packages/web/src/chat/useConversation.js";
import { headerRow, makeFakeConnection, snapshotFor, textRow } from "../ui-chat/support.js";
import { actCall, deferred, flush, renderHook } from "../web/harness.js";

const target = { workspacePath: "/project", workspaceIdentity: "project:one", sessionId: "sess-1" };
const nextTarget = { ...target, sessionId: "sess-2" };
let unmount: (() => void) | undefined;

function mount(connection: AgentConnection) {
  const view = renderHook(
    (selected: typeof target) => useConversation(connection, selected),
    target,
  );
  unmount = view.unmount;
  return view;
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.unstubAllGlobals();
});

it("旧会话订阅拒绝不会遮盖随后已就绪的会话", async () => {
  const fake = makeFakeConnection();
  const denied = deferred<never>();
  fake.subscribe.mockImplementationOnce(() => denied.promise);
  const view = mount(fake.connection);
  view.rerender(nextTarget);
  await flush();
  const current = snapshotFor([headerRow(), textRow(2, "第二个会话")], {
    sessionId: nextTarget.sessionId,
  });
  fake.emit(fake.snapshotFrame(current));
  await actCall(async () => denied.reject(new Error("旧会话已删除")));
  expect(view.result.ready).toBe(true);
  expect(view.result.error).toBe("");
  expect(view.result.statusSnapshot?.sessionId).toBe(nextTarget.sessionId);
  expect(view.result.rows.at(-1)).toMatchObject({ text: "第二个会话" });
});

it("切换会话后旧历史重同步的拒绝不会隐藏新会话运行态", async () => {
  const fake = makeFakeConnection();
  const recovery = deferred<never>();
  fake.resync.mockImplementationOnce(() => recovery.promise);
  const view = mount(fake.connection);
  await flush();
  fake.emit(fake.snapshotFrame(snapshotFor([headerRow(), textRow(2, "旧会话")])));
  fake.emit(fake.deltaFrame(9, 10, [{ op: "row.appended", row: textRow(10, "跳过的增量") }]));
  expect(fake.resync).toHaveBeenCalledOnce();
  view.rerender(nextTarget);
  await flush();
  fake.emit(
    fake.snapshotFrame(
      snapshotFor([headerRow(), textRow(2, "新会话")], { sessionId: nextTarget.sessionId }),
    ),
  );
  await actCall(async () => recovery.reject(new Error("旧同步连接已关闭")));
  expect(view.result.error).toBe("");
  expect(view.result.phase).toBe("completedSuccess");
  expect(view.result.statusSnapshot?.sessionId).toBe(nextTarget.sessionId);
  expect(view.result.rows.at(-1)).toMatchObject({ text: "新会话" });
});

it("只报告当前订阅的损坏恢复帧；重新加载历史后再次展示运行态", async () => {
  const fake = makeFakeConnection();
  const view = mount(fake.connection);
  await flush();
  const snapshot = snapshotFor([headerRow(), textRow(2, "当前窗口")]);
  fake.emit(fake.snapshotFrame(snapshot));
  const corrupt = (subscriptionId: string) =>
    fake.wire(
      {
        topic: `conversation/${target.sessionId}`,
        subscriptionId,
        fromSeq: 0,
        toSeq: 2,
        sentAt: 1000,
        payload: { kind: "snapshot", snapshot: null },
      } as unknown as ConversationTopicFrame,
      "recovery",
    );
  fake.emit(corrupt("previous-subscription"));
  expect(view.result.ready).toBe(true);
  fake.emit(corrupt(`sub-${target.sessionId}`));
  expect(view.result.error).toBe("会话同步失败，请重新加载历史。");
  expect(view.result.phase).toBeUndefined();
  expect(view.result.rows.at(-1)).toMatchObject({ text: "当前窗口" });
  act(() => view.result.reload());
  await flush();
  expect(view.result.rows).toEqual([]);
  fake.emit(fake.snapshotFrame(snapshotFor([headerRow(), textRow(2, "重载后的窗口")])));
  expect(view.result.error).toBe("");
  expect(view.result.phase).toBe("completedSuccess");
  expect(view.result.rows.at(-1)).toMatchObject({ text: "重载后的窗口" });
});

it("把按当前主题路由的异会话快照挡在历史窗口外", async () => {
  const fake = makeFakeConnection();
  const view = mount(fake.connection);
  await flush();
  const current = snapshotFor([headerRow(), textRow(2, "正确历史")]);
  fake.emit(fake.snapshotFrame(current));
  fake.emit(
    fake.wire(
      {
        topic: `conversation/${target.sessionId}`,
        subscriptionId: `sub-${target.sessionId}`,
        fromSeq: 0,
        toSeq: 3,
        sentAt: 1001,
        payload: {
          kind: "snapshot",
          snapshot: snapshotFor([headerRow(), textRow(2, "不属于此会话"), textRow(3)], {
            sessionId: nextTarget.sessionId,
          }),
        },
      },
      "online",
    ),
  );
  expect(view.result.statusSnapshot?.sessionId).toBe(target.sessionId);
  expect(view.result.rows.at(-1)).toMatchObject({ text: "正确历史" });
  fake.emit(fake.deltaFrame(2, 3, [{ op: "row.appended", row: textRow(3, "正确历史的新消息") }]));
  expect(view.result.rows.at(-1)).toMatchObject({ text: "正确历史的新消息" });
});
