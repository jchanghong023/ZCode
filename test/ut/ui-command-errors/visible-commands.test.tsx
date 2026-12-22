// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "bun:test";
import { goalStateSchema } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import * as notifications from "../../../packages/ui/src/components/ui/toast.js";
import {
  ack,
  button,
  click,
  key,
  modelSelection,
  mount,
  queued,
  running,
  snapshot,
  testId,
} from "../ui-session-actions/support.js";
import { until } from "../ui-session/harness.js";

const SEND = "v4-composer-send";
const CONFIRMATION = "v4-paused-queue-send-dialog";
const editorText = (container: HTMLElement) =>
  container.querySelector("[contenteditable]")?.textContent;

beforeEach(() => {
  const toast = vi.spyOn(notifications, "toast");
  onTestFinished(async () => {
    await act(async () => {
      for (const result of toast.mock.results) {
        if (result.type === "return") notifications.dismissToast(result.value);
      }
    });
    toast.mockRestore();
  });
});

it.each([
  ["compactOperationLock", "已有压缩任务正在运行或排队。"],
  ["activeTurn", "运行中不能压缩上下文，请等待当前任务结束。"],
] as const)(
  "压缩被 %s 拒绝时显示明确原因，新的压缩请求仍能进入队列",
  async (reasonCode, message) => {
    const view = await mount(running(snapshot(`compact-${reasonCode}`), "running-turn"));
    const { container, transport } = view;
    transport.sendCommandImpl = async (command) =>
      transport.sentCommands.length === 1
        ? ack(command, { status: "rejected", reasonCode })
        : ack(command, {
            result: { type: "inputAccepted", delivery: "queue", inputId: "queued-compact" },
          });

    await view.type("/compress");
    await click(button(container, SEND));
    await until(
      () => document.querySelector("#zcode-toast-host")?.textContent?.includes(message) === true,
      "压缩拒绝原因",
    );
    expect(document.querySelector("#zcode-toast-host")?.textContent).not.toContain(
      "已加入队列，将按顺序压缩上下文。",
    );
    expect(transport.sentCommands).toHaveLength(1);

    await view.type("/compact", 2);
    await click(button(container, SEND));
    await until(
      () =>
        document
          .querySelector("#zcode-toast-host")
          ?.textContent?.includes("已加入队列，将按顺序压缩上下文。") === true,
      "压缩队列回执",
    );
    expect(
      transport.sentCommands.map(({ type, sessionId, payload }) => ({ type, sessionId, payload })),
    ).toEqual([
      { type: "compact", sessionId: `compact-${reasonCode}`, payload: { modelSelection } },
      { type: "compact", sessionId: `compact-${reasonCode}`, payload: { modelSelection } },
    ]);
    expect(transport.sentCommands[1]?.commandId).not.toBe(transport.sentCommands[0]?.commandId);
  },
);

it("计划模式拦住目标命令并保留正文，关闭计划即可提交同一目标", async () => {
  for (const prototype of [Range.prototype, Text.prototype]) {
    if ("getBoundingClientRect" in prototype) continue;
    Object.defineProperty(prototype, "getBoundingClientRect", {
      value: () => new DOMRect(),
      configurable: true,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(prototype, "getBoundingClientRect");
    });
  }
  const initial = snapshot("plan-goal-guard");
  const view = await mount(initial);
  const { container, transport } = view;
  await key(button(container, "chat-mode-select-trigger"), "ArrowDown");
  const planOption = testId(document, "chat-mode-select-item-plan");
  if (!(planOption instanceof HTMLElement)) throw new Error("缺少计划模式选项");
  await click(planOption);
  await until(() => testId(container, "v4-composer-plan-marker") !== null, "计划模式已启用");

  const draft = "/target replace 为发布准备验证清单";
  await view.type(draft);
  await click(button(container, SEND));
  await until(
    () =>
      document
        .querySelector("#zcode-toast-host")
        ?.textContent?.includes("Goal 无法在 Plan 模式下使用，请切换模式。") === true,
    "计划模式阻止目标命令",
  );
  expect(editorText(container)).toBe(draft);
  expect(transport.sentCommands).toEqual([]);

  const removePlan = testId(container, "v4-composer-plan-marker")?.querySelector("button");
  if (!removePlan) throw new Error("缺少关闭计划模式按钮");
  await click(removePlan);
  await click(button(container, SEND));
  await until(() => editorText(container) === "", "目标被接纳后清空正文");
  expect(transport.sentCommands).toEqual([
    expect.objectContaining({
      type: "sendGoalCommand",
      sessionId: initial.sessionId,
      payload: {
        text: "为发布准备验证清单",
        displayText: draft,
        modelSelection,
        mode: "build",
        planEnabled: false,
      },
    }),
  ]);
});

it("恢复原目标不需要暂停队列确认，用当前会话版本发送控制命令", async () => {
  const initial = {
    ...snapshot("resume-with-held-queue"),
    revision: 13,
    goal: goalStateSchema.parse({
      targetId: "target-1",
      objective: "继续发布检查",
      status: "paused",
      iteration: 1,
      verifications: [],
    }),
    inputRouting: { mode: "choice" as const },
    queue: { items: [queued("held", "还没有交付的原消息", 1)], autoDrain: false },
  };
  const { container, transport, type } = await mount(initial);
  await type("/goal resume");
  await click(button(container, SEND));
  await until(() => editorText(container) === "", "恢复目标接纳");
  expect(testId(document, CONFIRMATION)).toBeNull();
  expect(testId(container, "v4-queue-item-held")?.textContent).toContain("还没有交付的原消息");
  expect(transport.sentCommands).toEqual([
    expect.objectContaining({
      type: "resumeGoal",
      sessionId: initial.sessionId,
      baseRevision: 13,
      payload: {},
    }),
  ]);
});

it("更新目标时旧队列确认作废，须明确以最新队列重新确认", async () => {
  const original = queued("old", "原暂停项", 1);
  const initial = {
    ...snapshot("goal-held-queue"),
    inputRouting: { mode: "choice" as const },
    queue: { items: [original], autoDrain: false },
  };
  const view = await mount(initial);
  const { container, transport } = view;
  transport.sendCommandImpl = async (command) =>
    transport.sentCommands.length === 1
      ? ack(command, { status: "rejected", reasonCode: "guard.heldQueueConfirmationStale" })
      : ack(command);
  const draft = "/goal 完成发布验收";
  await view.type(draft);
  await click(button(container, SEND));
  await until(() => testId(document, CONFIRMATION) !== null, "更新目标先确认暂停队列");
  expect(transport.sentCommands).toEqual([]);
  await view.frame({
    ...initial,
    revision: 2,
    seq: 101,
    queue: { items: [original, queued("new", "新增暂停项", 2)], autoDrain: false },
  });
  await click(button(document, "v4-composer-clear-queue-send"));
  await until(() => transport.sentCommands.length === 1, "服务端裁决旧确认");
  expect(editorText(container)).toBe(draft);
  expect(testId(document, CONFIRMATION)).not.toBeNull();

  await click(button(document, "v4-composer-keep-queue-send"));
  await until(
    () => editorText(container) === "" && testId(document, CONFIRMATION) === null,
    "仅在新确认接纳后清空草稿",
  );
  expect(transport.sentCommands.map(({ type, payload }) => ({ type, payload }))).toEqual([
    {
      type: "sendGoalCommand",
      payload: expect.objectContaining({
        text: "完成发布验收",
        displayText: draft,
        heldQueueDisposition: "clearQueueAndSend",
        expectedHeldQueueItemIds: ["old"],
      }),
    },
    {
      type: "sendGoalCommand",
      payload: expect.objectContaining({
        text: "完成发布验收",
        displayText: draft,
        heldQueueDisposition: "keepQueueAndSend",
        expectedHeldQueueItemIds: ["old", "new"],
      }),
    },
  ]);
  expect(testId(container, "v4-queue-item-new")?.textContent).toContain("新增暂停项");
});
