// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import {
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
} from "../../../packages/shared/src/test-ids.js";
import type {
  CommandAck,
  ConversationSnapshot,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import * as notifications from "../../../packages/ui/src/components/ui/toast.js";
import { RemoteConversationAvailability } from "../../../packages/ui/src/v4/RemoteConversationAvailability.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import {
  ack,
  button,
  click,
  emptyCatalog,
  modelSelection,
  queued,
  testId,
} from "../ui-session-actions/support.js";
import { FakeTransport, headerRow, makeSnapshot, userRow } from "../ui-session/fakeTransport.js";
import { flushAsync, SessionHarness, until } from "../ui-session/harness.js";
import { actCall } from "../web/harness.js";

const CHECK = "核对发送结果";
const RETRY = "v4-session-initialization-retry";

async function mount(
  sessionId: string,
  overrides: Partial<ConversationSnapshot> = {},
  props: Partial<SessionPaneProps> = {},
) {
  const transport = new FakeTransport();
  const base = makeSnapshot(sessionId, [
    headerRow(),
    userRow({ rowId: 2, text: "已有的会话记录" }),
  ]);
  const initial = { ...base, config: { ...base.config, modelSelection }, ...overrides };
  transport.setSnapshot(sessionId, initial);
  let currentProps: Partial<SessionPaneProps> = {};
  let available = true;
  let requestId = 0;
  const node = (over: Partial<SessionPaneProps>, available: boolean) => (
    <SessionHarness transport={transport}>
      <RemoteConversationAvailability available={available}>
        <SessionPane
          paneId="resume"
          sessionId={sessionId}
          workspacePath="/same-checkout"
          workspaceIdentity="workspace-a"
          loadConversationCommands={emptyCatalog}
          enableSlashAndAtPanels={false}
          pageOnlyInput
          autoFocusEnabled={false}
          {...props}
          {...over}
        />
      </RemoteConversationAvailability>
    </SessionHarness>
  );
  const view = await actCall(() => render(node({}, true)));
  const named = (name: string) =>
    [...view.container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === name,
    );
  return {
    ...view,
    initial,
    transport,
    async update(over: Partial<SessionPaneProps> = {}, online = true) {
      currentProps = over;
      available = online;
      await act(async () => view.rerender(node(over, online)));
    },
    input: () => testId(view.container, TID_V4_COMPOSER_INPUT),
    send: () => button(view.container, TID_V4_COMPOSER_SEND),
    check: () => named(CHECK),
    async insert(text: string) {
      const externalTextInsertRequest = { text, requestId: ++requestId };
      await act(async () =>
        view.rerender(node({ ...currentProps, externalTextInsertRequest }, available)),
      );
      await until(
        () => testId(view.container, TID_V4_COMPOSER_INPUT)?.textContent === text,
        "正文已写入目标编辑器",
      );
      await act(async () => view.rerender(node(currentProps, available)));
    },
    async submit() {
      await until(
        () => testId(view.container, TID_V4_COMPOSER_SEND)?.matches(":enabled") === true,
        "发送按钮可用",
      );
      await click(button(view.container, TID_V4_COMPOSER_SEND));
    },
    async frame(next: ConversationSnapshot) {
      await act(async () => transport.emitSnapshot(sessionId, next));
    },
  };
}

it("相同会话标识切换至不同工作区时，不会把待确认原文带进可发送的新编辑器", async () => {
  const view = await mount("reused-session-id");
  view.transport.sendCommandImpl = async () => {
    throw new Error("receipt lost");
  };
  await view.insert("只属于 A 的未确认消息");
  await view.submit();
  await until(() => view.check() !== undefined, "A 显示待确认发送");
  expect(view.input()?.textContent).toBe("只属于 A 的未确认消息");

  await view.update({ workspaceIdentity: "workspace-b" });
  await until(
    () => view.check() === undefined && view.input()?.getAttribute("contenteditable") === "true",
    "B 的可编辑会话已就绪，且不显示 A 的回执状态",
  );
  await flushAsync(2);
  await until(() => view.input()?.textContent === "", "B 的编辑器不带入 A 的正文");
  expect(view.send().disabled).toBe(true);
  await view.insert("只在 B 编辑的新草稿");
  expect(view.input()?.textContent).toBe("只在 B 编辑的新草稿");

  await view.update();
  await until(
    () => view.check() !== undefined && view.input()?.textContent === "只属于 A 的未确认消息",
    "返回 A 后恢复自己的待确认消息",
  );
  expect(view.send().disabled).toBe(true);
  expect(view.transport.sentCommands).toHaveLength(1);
});

it("切换会话后旧发送的迟到拒绝不会在新会话显示报错或覆盖草稿", async () => {
  const view = await mount("late-rejection-a");
  const nextSession = "late-rejection-b";
  const next = makeSnapshot(nextSession, [
    headerRow(),
    userRow({ rowId: 2, text: "B 已加载的对话" }),
  ]);
  view.transport.setSnapshot(nextSession, { ...next, config: view.initial.config });
  const delayed = Promise.withResolvers<CommandAck>();
  view.transport.sendCommandImpl = () => delayed.promise;
  await view.insert("被拒绝的是 A 的发送");
  await view.submit();
  await until(() => view.transport.sentCommands.length === 1, "A 已提交，等待回执");
  const old = view.transport.sentCommands[0];
  if (!old) throw new Error("缺少 A 的原始命令");

  await view.update({ sessionId: nextSession });
  await until(
    () => view.container.textContent?.includes("B 已加载的对话") === true,
    "B 的投影已展示",
  );
  expect(testId(view.container, "chat-error-banner")).toBeNull();

  await act(async () =>
    delayed.resolve(ack(old, { status: "rejected", reasonCode: "A 无权发送这条消息" })),
  );
  await flushAsync(2);
  expect(testId(view.container, "chat-error-banner")).toBeNull();
  expect(view.input()?.textContent).toBe("");
  await view.insert("正在 B 中编辑的独立草稿");

  view.transport.sendCommandImpl = async (command) =>
    ack(command, {
      result: { type: "inputAccepted", delivery: "startNow", inputId: "independent-b-input" },
    });
  await view.submit();
  expect(view.transport.sentCommands[1]).toMatchObject({
    sessionId: nextSession,
    type: "sendText",
    payload: { text: "正在 B 中编辑的独立草稿" },
  });
});

it("新会话报错后，旧会话迟到的成功回执不能清除新会话的错误提示", async () => {
  const view = await mount("late-success-a");
  const nextSession = "late-success-b";
  const next = makeSnapshot(nextSession, [
    headerRow(),
    userRow({ rowId: 2, text: "B 的独立历史" }),
  ]);
  view.transport.setSnapshot(nextSession, { ...next, config: view.initial.config });
  const delayed = Promise.withResolvers<CommandAck>();
  view.transport.sendCommandImpl = (command) =>
    command.sessionId === nextSession
      ? Promise.resolve(ack(command, { status: "rejected", reasonCode: "B 的发送被拒绝" }))
      : delayed.promise;

  await view.insert("仍在等待接纳的 A 消息");
  await view.submit();
  await until(() => view.transport.sentCommands.length === 1, "A 已提交，等待接纳");
  const old = view.transport.sentCommands[0];
  if (!old) throw new Error("缺少 A 的原始命令");

  // 宿主可在切换区间先呈现只读视图；这会释放旧输入框，但仍复用同一个会话面板。
  await view.update({ sessionId: nextSession, readOnly: true });
  expect(view.input()).toBeNull();
  await view.update({ sessionId: nextSession });
  await view.insert("B 被拒绝后仍应保留的草稿");
  await view.submit();
  await until(() => testId(view.container, "chat-error-banner") !== null, "B 的失败提示已经显示");

  await act(async () =>
    delayed.resolve(
      ack(old, {
        result: { type: "inputAccepted", delivery: "startNow", inputId: "accepted-in-a" },
      }),
    ),
  );
  await flushAsync(2);
  expect(testId(view.container, "chat-error-banner")).not.toBeNull();
  expect(view.input()?.textContent).toBe("B 被拒绝后仍应保留的草稿");
});

it("断连和交互锁期间不能核对回执；只有匹配的权威排队项能清除恢复草稿", async () => {
  const view = await mount("queue-receipt-identity");
  const { transport, initial } = view;
  transport.sendCommandImpl = async () => {
    throw new Error("receipt lost");
  };
  await view.insert("正在核对的原消息");
  await view.submit();
  await until(() => view.check() !== undefined, "显示未确认发送");
  const original = transport.sentCommands[0];
  if (!original) throw new Error("缺少待确认消息");

  await view.update({}, false);
  const check = view.check();
  if (!check) throw new Error("原工作区未恢复待确认状态");
  expect(view.input()?.textContent).toBe("正在核对的原消息");
  expect(view.container.textContent).toContain("已有的会话记录");
  expect(view.input()?.closest("[inert]")).not.toBeNull();
  expect(check.disabled).toBe(true);
  const queryCount = transport.queryCalls.length;
  await click(check);
  expect(transport.queryCalls).toHaveLength(queryCount);

  const other = queued("other", "正在核对的原消息", 1);
  await view.frame({
    ...initial,
    seq: initial.seq + 1,
    queue: { autoDrain: true, items: [other] },
  });
  await view.update({ interactionEnabled: false });
  expect(view.check()?.disabled).toBe(true);
  expect(view.input()?.textContent).toBe("正在核对的原消息");
  await view.update();
  expect(view.check()?.disabled).toBe(false);

  await view.frame({
    ...initial,
    seq: initial.seq + 2,
    queue: {
      autoDrain: true,
      items: [
        other,
        { ...queued("mine", "正在核对的原消息", 2), sourceCommandId: original.commandId },
      ],
    },
  });
  await until(
    () => view.check() === undefined && view.input()?.textContent === "",
    "队列投影确认原消息并清理恢复草稿",
  );
  expect(transport.sentCommands).toHaveLength(1);

  transport.sendCommandImpl = async (command) =>
    ack(command, {
      result: { type: "inputAccepted", delivery: "startNow", inputId: "next-input" },
    });
  await view.insert("下一条消息");
  await view.submit();
  expect(transport.sentCommands[1]).toMatchObject({
    type: "sendText",
    payload: { text: "下一条消息" },
  });
  expect(view.input()?.textContent).toBe("");
});

it("初始化重试按工作区代际隔离，旧准备失败不报警；当前准备失败后可以再试", async () => {
  const old = Promise.withResolvers<void>();
  const onBeforeReconnect = vi
    .fn<NonNullable<SessionPaneProps["onBeforeReconnect"]>>()
    .mockImplementationOnce(() => old.promise)
    .mockRejectedValueOnce(new Error("prepare failed"))
    .mockResolvedValue(undefined);
  const toast = vi.spyOn(notifications, "toast").mockReturnValue(1);
  try {
    const view = await mount(
      "resume-init-identity",
      {
        runtimeInitialization: {
          status: "failed",
          attemptId: "boot-1",
          reasonCode: "initialization.failed",
          message: "会话初始化失败，请重试。",
        },
      },
      { onBeforeReconnect },
    );
    const { transport, container, initial } = view;
    const retry = () => button(container, RETRY);
    await until(() => testId(container, RETRY) !== null, "显示初始化失败和重试");
    expect(retry().closest('[role="alert"]')).not.toBeNull();
    expect(container.textContent).toContain("已有的会话记录");

    await click(retry());
    await click(retry());
    expect(onBeforeReconnect).toHaveBeenCalledTimes(1);
    const isOld = onBeforeReconnect.mock.calls[0]?.[0];
    expect(isOld?.()).toBe(true);

    await view.update({ workspaceIdentity: "workspace-b" });
    await view.update({ interactionEnabled: false });
    expect(isOld?.()).toBe(false);
    await act(async () => old.reject(new Error("stale workspace preparation")));
    await click(retry());
    expect(onBeforeReconnect).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
    expect(transport.subscribeCalls).toHaveLength(1);
    expect(transport.sentCommands).toEqual([]);

    await view.update({}, false);
    await click(retry());
    expect(onBeforeReconnect).toHaveBeenCalledTimes(1);
    await view.update();
    await click(retry());
    expect(toast).toHaveBeenCalledTimes(1);
    expect(transport.subscribeCalls).toHaveLength(1);
    expect(retry().isConnected).toBe(true);

    transport.setSnapshot(initial.sessionId, {
      ...initial,
      seq: initial.seq + 1,
      runtimeInitialization: { status: "ready", attemptId: "boot-2" },
    });
    await click(retry());
    await until(
      () => testId(container, RETRY) === null && transport.activated.length === 2,
      "用当前初始化标识重连成功",
    );
    expect(transport.subscribeCalls[1]).toMatchObject({
      topic: `conversation/${initial.sessionId}`,
      retryInitialization: "boot-1",
    });
    await view.insert("重试成功后可以继续输入");
    expect(view.input()?.textContent).toBe("重试成功后可以继续输入");
    expect(view.send().disabled).toBe(false);
  } finally {
    toast.mockRestore();
  }
});
