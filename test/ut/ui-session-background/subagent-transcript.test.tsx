// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type {
  ZCodeAgentSubagentRowsRangeResult,
  ZCodeAgentSubagentSummary,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import {
  V4_WIRE_PROTOCOL_VERSION,
  conversationTopic,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { focusEditor, typeText } from "../ui-editor/harness.js";
import { headerRow, makeSnapshot, textRow } from "../ui-session/fakeTransport.js";
import { until } from "../ui-session/harness.js";
import {
  button,
  click,
  hasText,
  mount,
  snapshot,
  workspaceIdentity,
  workspacePath,
} from "./support.js";

type Agent = NonNullable<NonNullable<SessionPaneProps["conversationAgentView"]>["agent"]>;
const reviewer: ZCodeAgentSubagentSummary = {
  id: "assignment-review",
  name: "审阅员",
  status: "success",
};
const planner: ZCodeAgentSubagentSummary = {
  id: "assignment-plan",
  name: "规划员",
  status: "success",
};

function transcript(
  answer?: string,
  more: Partial<ZCodeAgentSubagentRowsRangeResult> = {},
): ZCodeAgentSubagentRowsRangeResult {
  return {
    atLogEpoch: "child-epoch",
    atRevision: 1,
    rows: answer
      ? makeSnapshot("child", [headerRow(), textRow({ rowId: 2, text: answer })]).rows.window
      : [],
    hasMore: false,
    status: "success",
    ...more,
  };
}

function endpoint(
  list: Agent["listConversationSubagentsV4"],
  read: Agent["conversationSubagentRowsRangeV4"],
) {
  return {
    helloConversationV4: async () => ({
      kind: "hello" as const,
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      capabilities: { historyFirst: true },
    }),
    initializeConversationV4: async () => {},
    listConversationSubagentsV4: vi.fn(list),
    conversationSubagentRowsRangeV4: vi.fn(read),
  } satisfies Agent;
}

function scope(
  agent: Agent,
  sessionId: string,
): NonNullable<SessionPaneProps["conversationAgentView"]> {
  return { agent, target: { sessionId, workspacePath, workspaceIdentity } };
}

async function select(root: HTMLElement, name: string) {
  const selector = `button[aria-pressed][aria-label^="${name}"]`;
  await until(() => root.querySelector(selector) !== null, `代理切换入口：${name}`);
  await click(button(root, selector));
}

it("子代理对话只读；跨代理切换不串线，返回主会话后恢复父草稿", async () => {
  const initial = snapshot("transcript-switch");
  const slow = Promise.withResolvers<ZCodeAgentSubagentRowsRangeResult>();
  const agent = endpoint(
    async () => [reviewer, planner],
    async ({ agentId }) =>
      agentId === reviewer.id ? slow.promise : transcript("规划员的检查清单"),
  );
  const { container, transport } = await mount(initial, {
    pageOnlyInput: true,
    conversationAgentView: scope(agent, initial.sessionId),
  });
  focusEditor(container);
  await typeText(container, "父会话未发送的草稿");
  expect(agent.conversationSubagentRowsRangeV4).not.toHaveBeenCalled();
  await select(container, reviewer.name);
  await until(() => hasText(container, "正在读取子代理对话"), "子会话载入态");
  expect(hasText(container, `父会话正文 ${initial.sessionId}`)).toBe(false);
  expect(container.querySelector('[role="textbox"]:not([hidden] *)')).toBeNull();
  expect(agent.conversationSubagentRowsRangeV4).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: initial.sessionId, agentId: reviewer.id }),
  );

  await select(container, planner.name);
  await until(() => hasText(container, "规划员的检查清单"), "第二个子会话正文");
  await act(async () => {
    slow.resolve(transcript("已切走的审阅正文"));
  });
  expect(hasText(container, "已切走的审阅正文")).toBe(false);
  expect(hasText(container, "规划员的检查清单")).toBe(true);
  expect(transport.subscribeCalls.map(({ topic }) => topic)).toEqual([
    conversationTopic(initial.sessionId),
  ]);
  await select(container, "主代理");
  await until(() => hasText(container, `父会话正文 ${initial.sessionId}`), "返回父会话正文");
  expect(hasText(container, "规划员的检查清单")).toBe(false);
  expect(container.querySelector('[role="textbox"]:not([hidden] *)')?.textContent).toBe(
    "父会话未发送的草稿",
  );
});

it("选中子会话经历读取失败、空回复、断线重连；错误不泄露内部诊断", async () => {
  const initial = snapshot("transcript-retry");
  const agent = endpoint(
    async () => [reviewer],
    async () => {
      throw new Error("private transcript error");
    },
  );
  const { container, rerender } = await mount(initial, {
    conversationAgentView: scope(agent, initial.sessionId),
  });
  await select(container, reviewer.name);
  await until(() => hasText(container, "无法读取子代理对话"), "子会话读取失败");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("无法读取子代理对话。");
  expect(hasText(container, "private transcript error")).toBe(false);
  const retryButton = () => {
    const item = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "重试",
    );
    if (!item) throw new Error("找不到子会话重试按钮");
    return item;
  };
  agent.conversationSubagentRowsRangeV4.mockResolvedValueOnce(null);
  await click(retryButton());
  await until(() => hasText(container, "子代理对话暂不可用"), "子会话暂不可用");
  agent.conversationSubagentRowsRangeV4.mockResolvedValueOnce(transcript());
  await click(retryButton());
  await until(() => hasText(container, "此子代理对话尚无消息"), "成功但尚无消息");

  rerender({}, false);
  expect(hasText(container, "连接已断开，重连后可继续读取子代理对话")).toBe(true);
  expect(hasText(container, "此子代理对话尚无消息")).toBe(false);
  expect(agent.conversationSubagentRowsRangeV4).toHaveBeenCalledTimes(3);
  agent.conversationSubagentRowsRangeV4.mockResolvedValue(transcript("重连后读取的审阅记录"));
  rerender({});
  await until(() => hasText(container, "重连后读取的审阅记录"), "重连仍选中原子代理");
  expect(hasText(container, "连接已断开")).toBe(false);
});

it("子代理失败说明留在可读历史上；换父会话后同名分配不会自动打开", async () => {
  const initial = snapshot("failed-child-parent");
  const target = snapshot("other-failed-child-parent");
  const agent = endpoint(
    async ({ sessionId }) =>
      sessionId === initial.sessionId
        ? [
            {
              ...reviewer,
              status: "failed",
              failureReason: "modelUnavailable",
            },
          ]
        : [reviewer],
    async ({ sessionId }) =>
      transcript(sessionId === initial.sessionId ? "失败前的审阅记录" : "另一父会话的审阅记录"),
  );
  const { container, transport, rerender } = await mount(initial, {
    conversationAgentView: scope(agent, initial.sessionId),
  });
  transport.setSnapshot(target.sessionId, target);
  await select(container, reviewer.name);
  await until(() => hasText(container, "失败前的审阅记录"), "失败前的历史仍可查看");
  expect(hasText(container, "子代理模型不可用。请检查模型配置后重新分配。")).toBe(true);

  rerender({ sessionId: target.sessionId, conversationAgentView: scope(agent, target.sessionId) });
  await until(() => hasText(container, `父会话正文 ${target.sessionId}`), "换父会话退回主代理");
  expect(hasText(container, "失败前的审阅记录")).toBe(false);
  expect(hasText(container, "子代理模型不可用")).toBe(false);
  expect(agent.conversationSubagentRowsRangeV4).toHaveBeenCalledTimes(1);
  await select(container, reviewer.name);
  await until(() => hasText(container, "另一父会话的审阅记录"), "打开新父会话的分配");
  expect(agent.conversationSubagentRowsRangeV4).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sessionId: target.sessionId,
      agentId: reviewer.id,
    }),
  );
});

