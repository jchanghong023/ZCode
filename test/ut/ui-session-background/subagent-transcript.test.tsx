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
import { clipboardEvent } from "../ui-editor/harness.js";
import { headerRow, makeSnapshot, textRow, userRow } from "../ui-session/fakeTransport.js";
import { flushAsync, until } from "../ui-session/harness.js";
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
  canSend: true,
};
const planner: ZCodeAgentSubagentSummary = {
  id: "assignment-plan",
  name: "规划员",
  status: "success",
  canSend: true,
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
  send: Agent["sendConversationSubagentTextV4"] = async ({ commandId }) => ({
    status: "accepted",
    commandId,
    revisionAtDecision: 1,
  }),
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
    sendConversationSubagentTextV4: vi.fn(send),
    queryConversationCommandsV4: async ({ commands }) => ({
      results: commands.map((key) => ({ key, result: "unknown" as const })),
    }),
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

function editor(root: HTMLElement, name: string) {
  const element = root.querySelector<HTMLElement>(`[role="textbox"][aria-label="发给：${name}"]`);
  if (!element) throw new Error(`找不到 ${name} 的输入框`);
  return element;
}

async function paste(element: HTMLElement, text: string) {
  await act(async () => {
    element.focus();
    const paragraph = element.querySelector("p") ?? element;
    window.getSelection()?.setBaseAndExtent(paragraph, 0, paragraph, 0);
    document.dispatchEvent(new Event("selectionchange"));
  });
  const event = clipboardEvent("paste", {
    types: ["text/plain"],
    files: [],
    items: [],
    getData: (format: string) => (format === "text/plain" ? text : ""),
  });
  await act(async () => {
    element.dispatchEvent(event);
  });
}

it("查看子代理时停用父输入；切换子代理和回主会话不串线，不读未选择的子会话", async () => {
  const initial = snapshot("transcript-switch");
  const slow = Promise.withResolvers<ZCodeAgentSubagentRowsRangeResult>();
  const agent = endpoint(
    async () => [reviewer, planner],
    async ({ agentId }) =>
      agentId === reviewer.id ? slow.promise : transcript("规划员的检查清单"),
  );
  const { container, transport } = await mount(initial, {
    conversationAgentView: scope(agent, initial.sessionId),
  });
  expect(agent.conversationSubagentRowsRangeV4).not.toHaveBeenCalled();
  await select(container, reviewer.name);
  await until(() => hasText(container, "正在读取子代理对话"), "子会话载入态");
  expect(hasText(container, `父会话正文 ${initial.sessionId}`)).toBe(false);
  expect(
    container.querySelector('[inert][aria-hidden="true"] [data-composer-shell]'),
  ).not.toBeNull();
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
  expect(container.querySelector('[inert][aria-hidden="true"] [data-composer-shell]')).toBeNull();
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
  expect(button(container, 'button[aria-label="发送给审阅员"]').disabled).toBe(true);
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
              canSend: false,
              sendDisabledReason: "nativeUnavailable",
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
  expect(hasText(container, "此子代理当前无法继续对话，仍可查看历史。")).toBe(true);
  expect(button(container, 'button[aria-label="发送给审阅员"]').disabled).toBe(true);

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

it("子代理跟进按本次分配投递；权限拒绝保留原稿，恢复权限后重试成功并刷新子对话", async () => {
  const initial = snapshot("transcript-followup");
  const draft = "请补充附件索引";
  const reply = "已补充附件索引";
  let roster = [reviewer, planner];
  const admission = Promise.withResolvers<void>();
  const agent = endpoint(
    async () => roster,
    async ({ agentId }) =>
      transcript(agentId === reviewer.id ? "审阅中的历史内容" : "独立的规划历史"),
    async ({ commandId }) => {
      await admission.promise;
      return {
        commandId,
        status: "rejected",
        revisionAtDecision: 1,
        reasonCode: "fault.conversation.subagentUnavailable",
      };
    },
  );
  const { container, transport, frame } = await mount(initial, {
    conversationAgentView: scope(agent, initial.sessionId),
    showSubagentRecipient: true,
  });
  const send = () => button(container, 'button[aria-label="发送给审阅员"]');
  await select(container, reviewer.name);
  await until(() => hasText(container, "审阅中的历史内容"), "审阅历史已加载");
  await paste(editor(container, reviewer.name), draft);
  await until(() => !send().disabled, "跟进原稿已录入");
  await click(send());
  expect(send().disabled).toBe(true);
  expect(hasText(container, "正在发送")).toBe(true);
  const first = agent.sendConversationSubagentTextV4.mock.calls[0]?.[0];
  expect(first).toMatchObject({
    sessionId: initial.sessionId,
    workspacePath,
    workspaceIdentity,
    text: draft,
    agentId: reviewer.id,
  });
  const readsAtSend = agent.conversationSubagentRowsRangeV4.mock.calls.length;
  await act(async () => {
    admission.resolve();
  });
  await until(() => hasText(container, "消息未发送，草稿已保留"), "拒绝未丢失草稿");
  expect(editor(container, reviewer.name).textContent).toBe(draft);
  expect(agent.conversationSubagentRowsRangeV4).toHaveBeenCalledTimes(readsAtSend);

  roster = [{ ...reviewer, canSend: false, sendDisabledReason: "parentReadOnly" }, planner];
  await frame({ ...initial, seq: 101, revision: 2 });
  await until(() => hasText(container, "当前父会话无发送权限"), "收回写权限并禁用发送");
  expect(send().disabled).toBe(true);
  await click(send());
  expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(1);
  expect(hasText(container, "审阅中的历史内容")).toBe(true);

  await select(container, planner.name);
  await until(() => hasText(container, "独立的规划历史"), "另一分配的历史已加载");
  expect(editor(container, planner.name).textContent).toBe("");
  roster = [reviewer, planner];
  await frame({ ...initial, seq: 102, revision: 3 });
  await select(container, reviewer.name);
  await until(
    () => !send().disabled && editor(container, reviewer.name).textContent === draft,
    "权限恢复后回到原分配的草稿",
  );
  agent.sendConversationSubagentTextV4.mockImplementationOnce(async ({ commandId }) => {
    agent.conversationSubagentRowsRangeV4.mockResolvedValueOnce(
      transcript(undefined, {
        atRevision: 2,
        rows: makeSnapshot("child", [
          headerRow(),
          userRow({ rowId: 2, text: draft }),
          textRow({ rowId: 3, text: reply }),
        ]).rows.window,
      }),
    );
    return { commandId, status: "accepted", revisionAtDecision: 2 };
  });
  await click(send());
  await until(
    () => hasText(container, reply) && editor(container, reviewer.name).textContent === "",
    "已确认发送、清空草稿、显示子对话新结果",
  );
  const second = agent.sendConversationSubagentTextV4.mock.calls[1]?.[0];
  expect(second).toMatchObject({ sessionId: initial.sessionId, text: draft, agentId: reviewer.id });
  expect(second?.commandId).not.toBe(first?.commandId);
  expect(transport.sentCommands).toEqual([]);
  await flushAsync();
});
