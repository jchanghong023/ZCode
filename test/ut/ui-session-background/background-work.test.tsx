// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type {
  BackgroundWorkSummary,
  CommandAck,
  CommandEnvelope,
  RunningSubagentSummary,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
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

const backgroundTrigger = '[data-testid="v4-composer-background-work-trigger"]';
const agentSection = '[data-status-section-trigger="agent"]';
const terminalSection = '[data-status-section-trigger="terminal"]';
const stopSelector = '[data-testid="v4-running-subagent-stop"]';
const childRow = '[data-child-session-id="child-a"]';
const stopFailed = "未能停止智能体，请重试。";

const bash: BackgroundWorkSummary = {
  workId: "terminal-a",
  kind: "bash",
  title: "整理输出文件",
  status: "running",
  startedAt: 1000,
  anchorRowId: null,
};
const child: RunningSubagentSummary = {
  childSessionId: "child-a",
  subagentType: "explorer",
  title: "检查附件目录",
  status: "running",
  startedAt: 1000,
  stopControl: { taskId: "task-a", executionId: "exec-a" },
};

function projection(revision: number, ...running: RunningSubagentSummary[]) {
  return {
    revision,
    running,
    childSessionIds: [child.childSessionId],
    endedTotal: running.length ? 0 : 1,
  };
}

function ack(
  command: CommandEnvelope,
  status: CommandAck["status"],
  reasonCode?: string,
): CommandAck {
  return { commandId: command.commandId, status, revisionAtDecision: 1, reasonCode };
}

it("Composer 展开终端和子代理入口；过时的后台子代理记录不会伪造停止入口", async () => {
  const initial = snapshot("activity-parent", {
    backgroundWorks: [bash],
    subagents: projection(1, child),
  });
  const openBash = vi.fn();
  const openAgent = vi.fn();
  const { container, frame, rerender, transport } = await mount(initial, {
    rootSessionId: "activity-root",
    remoteSessionId: "remote-a",
    onOpenBackgroundBash: openBash,
    onOpenSubagentSession: openAgent,
  });
  await click(button(container, backgroundTrigger));
  expect(button(container, terminalSection).getAttribute("aria-expanded")).toBe("true");
  expect(button(container, agentSection).getAttribute("aria-expanded")).toBe("true");
  await click(button(container, '[data-testid="background-bash-open"]'));
  expect(openBash).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    workspaceIdentity,
    remoteSessionId: "remote-a",
    rootSessionId: "activity-root",
    sessionId: initial.sessionId,
    workId: bash.workId,
    title: bash.title,
  });
  await click(button(container, `${childRow} [data-running-subagent-session-trigger]`));
  expect(openAgent).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    workspaceIdentity,
    remoteSessionId: "remote-a",
    rootSessionId: "activity-root",
    parentSessionId: initial.sessionId,
    childSessionId: child.childSessionId,
    subagentType: child.subagentType,
    title: child.title,
  });

  rerender({ readOnly: true });
  expect(container.querySelector(stopSelector)).toBeNull();
  expect(container.querySelector('button[aria-label="停止运行中的后台任务"]')).toBeNull();
  await click(button(container, `${childRow} [data-running-subagent-session-trigger]`));
  expect(openAgent).toHaveBeenCalledTimes(2);
  expect(transport.sentCommands).toEqual([]);
  rerender({});

  await frame({
    ...initial,
    seq: 101,
    revision: 2,
    subagents: projection(2),
    backgroundWorks: [
      {
        ...bash,
        kind: "subagent",
        workId: "fallback-a",
        childSessionId: child.childSessionId,
        title: "仍在整理附件",
      },
      { ...bash, status: "resultPending" },
    ],
  });
  expect(container.querySelector(terminalSection)).toBeNull();
  expect(hasText(container, "仍在整理附件")).toBe(false);
  expect(container.querySelector(stopSelector)).toBeNull();
  expect(container.querySelector(backgroundTrigger)).toBeNull();
});

it.each(["accepted", "noop"] as const)(
  "终端收到 %s 后，等待投影结算，不会误开终端或影响其他工作",
  async (status) => {
    const other = { ...bash, workId: "terminal-b", title: "独立日志输出" };
    const initial = snapshot(`bash-${status}`, { backgroundWorks: [bash, other] });
    const open = vi.fn();
    const { container, transport, frame } = await mount(initial, { onOpenBackgroundBash: open });
    transport.sendCommandImpl = async (command) =>
      ack(command, status, status === "noop" ? "proto.alreadyResolved" : undefined);
    await click(button(container, backgroundTrigger));
    await click(
      button(container, '[data-work-id="terminal-a"] button[aria-label="停止运行中的后台任务"]'),
    );
    expect(transport.sentCommands).toMatchObject([
      {
        sessionId: initial.sessionId,
        type: "cancelBackgroundWork",
        payload: { workId: "terminal-a" },
      },
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(hasText(container, bash.title)).toBe(true);

    await frame({
      ...initial,
      seq: 101,
      revision: 2,
      backgroundWorks: [{ ...bash, status: "cancelled" }, other],
    });
    expect(hasText(container, bash.title)).toBe(false);
    expect(hasText(container, other.title)).toBe(true);
    expect(container.querySelector(backgroundTrigger)).not.toBeNull();
  },
);

it("终端取消被拒或传输失败均可重试；断连仅关闭写入口，保留终端查看", async () => {
  const initial = snapshot("bash-denied", { backgroundWorks: [bash] });
  const open = vi.fn();
  const { container, transport, rerender } = await mount(initial, { onOpenBackgroundBash: open });
  const cancel = '[data-work-id="terminal-a"] button[aria-label="停止运行中的后台任务"]';
  await click(button(container, backgroundTrigger));
  transport.sendCommandImpl = async (command) =>
    ack(command, "rejected", "fault.command.sessionNotFound");
  await click(button(container, cancel));
  await until(() => hasText(document.body, "会话暂不可用，请重新连接。"), "取消拒绝的用户反馈");
  expect(button(container, cancel).disabled).toBe(false);

  transport.sendCommandImpl = async () => {
    throw new Error("background transport closed");
  };
  await click(button(container, cancel));
  await until(() => hasText(document.body, "操作未完成"), "传输失败的用户反馈");
  expect(hasText(container, bash.title)).toBe(true);
  expect(transport.sentCommands).toHaveLength(2);

  rerender({}, false);
  expect(container.querySelector(cancel)).toBeNull();
  await click(button(container, '[data-testid="background-bash-open"]'));
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workId: bash.workId }));
  expect(transport.sentCommands).toHaveLength(2);
});

it("子代理停止 ACK 不提前解锁；同一执行等待权威投影，新执行可以独立停止", async () => {
  const initial = snapshot("stop-projection", { subagents: projection(3, child) });
  const { container, transport, frame } = await mount(initial);
  const gate = Promise.withResolvers<CommandAck>();
  transport.sendCommandImpl = () => gate.promise;
  await click(button(container, backgroundTrigger));
  const stop = button(container, stopSelector);
  await act(async () => {
    stop.click();
    stop.click();
  });
  expect(transport.sentCommands).toMatchObject([
    { sessionId: initial.sessionId, type: "stopSubagent", payload: child.stopControl },
  ]);
  const command = transport.sentCommands[0]!;
  await act(async () => {
    gate.resolve(ack(command, "accepted"));
  });
  expect(stop.disabled).toBe(true);
  expect(stop.getAttribute("aria-busy")).toBe("true");

  await frame({ ...initial, seq: 101, revision: 2 });
  expect(button(container, stopSelector).disabled).toBe(true);
  await frame({ ...initial, seq: 102, revision: 3, subagents: projection(4, child) });
  expect(button(container, stopSelector).disabled).toBe(true);

  const next = { ...child, stopControl: { taskId: "task-a", executionId: "exec-b" } };
  await frame({ ...initial, seq: 103, revision: 4, subagents: projection(5, next) });
  expect(button(container, stopSelector).disabled).toBe(false);
  transport.sendCommandImpl = async (command) => ack(command, "accepted");
  await click(button(container, stopSelector));
  expect(transport.sentCommands[1]).toMatchObject({
    type: "stopSubagent",
    payload: next.stopControl,
  });
  expect(button(container, stopSelector).disabled).toBe(true);
  await frame({ ...initial, seq: 104, revision: 5, subagents: projection(6) });
  expect(container.querySelector(childRow)).toBeNull();
  expect(container.querySelector(backgroundTrigger)).toBeNull();
});

it("当前子代理停止拒绝恢复按钮；切换会话后旧拒绝不污染新的停止状态", async () => {
  const initial = snapshot("stop-old", { subagents: projection(1, child) });
  const target = snapshot("stop-new", { subagents: projection(1, child) });
  const { container, transport, rerender } = await mount(initial);
  transport.setSnapshot(target.sessionId, target);
  const stopErrors = () =>
    [...document.querySelectorAll("#zcode-toast-host div")].filter(
      (el) => el.textContent === stopFailed && el.childElementCount === 0,
    ).length;
  const previousErrors = stopErrors();
  transport.sendCommandImpl = async (command) =>
    ack(command, "rejected", "guard.chat.executionChanged");
  await click(button(container, backgroundTrigger));
  await click(button(container, stopSelector));
  await until(() => stopErrors() > previousErrors, "当前停止拒绝的提示");
  expect(button(container, stopSelector).disabled).toBe(false);

  const old = Promise.withResolvers<CommandAck>();
  transport.sendCommandImpl = () => old.promise;
  await click(button(container, stopSelector));
  const oldCommand = transport.sentCommands.at(-1)!;
  expect(button(container, stopSelector).disabled).toBe(true);
  rerender({ sessionId: target.sessionId });
  await until(() => hasText(container, `父会话正文 ${target.sessionId}`), "新会话正文已加载");
  await click(button(container, backgroundTrigger));
  transport.sendCommandImpl = async (command) => ack(command, "accepted");
  expect(button(container, stopSelector).disabled).toBe(false);
  await click(button(container, stopSelector));
  expect(transport.sentCommands.at(-1)).toMatchObject({
    sessionId: target.sessionId,
    type: "stopSubagent",
    payload: child.stopControl,
  });
  const errorsBeforeLateAck = stopErrors();
  await act(async () => {
    old.resolve(ack(oldCommand, "rejected", "guard.chat.executionChanged"));
  });
  await flushAsync();
  expect(stopErrors()).toBe(errorsBeforeLateAck);
  expect(button(container, stopSelector).disabled).toBe(true);
});
