// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "bun:test";
import { ZCODE_AGENT_PROVIDER_NOT_READY_CODE } from "../../../packages/shared/src/model-selection-types.js";
import { conversationRowSchema } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import {
  clearV4ComposerDraft,
  persistV4ComposerDraft,
} from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import { render } from "../support/render.js";
import {
  ack,
  button,
  click,
  emptyCatalog,
  mount,
  running,
  snapshot,
  testId,
} from "../ui-session-actions/support.js";
import { FakeTransport, headerRow, userRow } from "../ui-session/fakeTransport.js";
import { flushAsync, makeFakeServices, SessionHarness, until } from "../ui-session/harness.js";

const SEND = "v4-composer-send";
const BANNER = "chat-error-banner";
const editorText = (container: HTMLElement) =>
  container.querySelector("[contenteditable]")?.textContent;

it("发送遇到过期权威且原订阅已被回收时保留输入，恢复新投影后才由用户重发", async () => {
  const initial = snapshot("stale-send-authority");
  const view = await mount(initial);
  const { container, transport } = view;
  const originalSubscription = transport.subscriptionIdFor(initial.sessionId);
  expect(originalSubscription).not.toBeNull();
  const resync = vi
    .spyOn(transport, "resync")
    .mockRejectedValueOnce(new Error("fault.subscription.notOwned"));
  transport.setSnapshot(initial.sessionId, { ...initial, seq: 101, revision: 2 });
  transport.sendCommandImpl = async (command) =>
    transport.sentCommands.length === 1
      ? ack(command, {
          status: "rejected",
          reasonCode: "proto.staleRevision",
          revisionAtDecision: 2,
        })
      : ack(command, {
          result: { type: "inputAccepted", inputId: "after-recovery", delivery: "startNow" },
        });
  const draft = "提交发布验收结果";
  await view.type(draft);
  await click(button(container, SEND));
  await until(
    () =>
      Boolean(container.querySelector('[data-projection-seq="101"]')) &&
      testId(container, BANNER) !== null,
    "重新订阅应用新投影且保留拒绝提示",
  );
  expect(resync).toHaveBeenCalledExactlyOnceWith({
    subscriptionId: originalSubscription,
    base: { logEpoch: initial.logEpoch, seq: initial.seq },
  });
  expect(transport.subscriptionIdFor(initial.sessionId)).not.toBe(originalSubscription);
  expect(editorText(container)).toBe(draft);
  expect(transport.sentCommands).toHaveLength(1);
  expect(container.textContent).not.toContain("上一次发送尚未确认");

  await click(button(container, SEND));
  await until(
    () => editorText(container) === "" && testId(container, BANNER) === null,
    "手动重发接纳后清除错误和原稿",
  );
  expect(transport.sentCommands).toHaveLength(2);
  expect(transport.sentCommands[1]).toMatchObject({
    sessionId: initial.sessionId,
    type: "sendText",
    payload: { text: draft },
  });
  expect(transport.sentCommands[1]?.commandId).not.toBe(transport.sentCommands[0]?.commandId);
});

async function mountDraft(id: string) {
  const transport = new FakeTransport();
  const initial = snapshot(id);
  transport.setSnapshot(id, initial);
  const services = makeFakeServices();
  let providersAvailable = true;
  const getView = services.modelSelectionService.getView.bind(services.modelSelectionService);
  const serviceView = {
    ...services,
    modelSelectionService: {
      ...services.modelSelectionService,
      async getView() {
        const view = await getView();
        return providersAvailable ? view : { ...view, providers: [] };
      },
    },
  };
  const onSessionCreated = vi.fn();
  const onOpenModelSettings = vi.fn();
  let hostRejection: Error | null = null;
  transport.sendCommandImpl = async (command) => {
    if (command.type === "createSession")
      return ack(command, { result: { type: "createSession", sessionId: id } });
    if (command.type === "sendText" && hostRejection) throw hostRejection;
    return ack(command);
  };
  const node = (over: Partial<SessionPaneProps> = {}) => (
    <SessionHarness transport={transport} services={serviceView}>
      <SessionPane
        paneId={id}
        sessionId={null}
        workspacePath={`/ws/${id}`}
        autoFocusEnabled={false}
        onSessionCreated={onSessionCreated}
        onOpenModelSettings={onOpenModelSettings}
        {...over}
      />
    </SessionHarness>
  );
  let pane: Partial<SessionPaneProps> = {};
  const view = render(node(pane));
  await until(
    () =>
      Boolean(
        view.container.querySelector(
          `[data-session-id="draft"][data-projection-seq="${initial.seq}"]`,
        ),
      ),
    "草稿预热投影就绪",
  );
  await flushAsync();
  return {
    ...view,
    transport,
    onSessionCreated,
    onOpenModelSettings,
    setProvidersAvailable(value: boolean) {
      providersAvailable = value;
    },
    rejectFirstSend(error: Error) {
      hostRejection = error;
    },
    openSession(sessionId: string) {
      pane = { sessionId };
      view.rerender(node(pane));
    },
    async type(text: string) {
      view.rerender(node({ ...pane, externalTextInsertRequest: { text, requestId: 1 } }));
      await until(() => editorText(view.container) === text, "正文写入草稿");
    },
  };
}

it.each(["提交前重查", "Host 接纳前"] as const)(
  "%s发现 provider 不可用时保留首发草稿并提供模型设置入口",
  async (stage) => {
    const id =
      stage === "提交前重查" ? "provider-lost-before-dispatch" : "provider-lost-at-admission";
    const view = await mountDraft(id);
    const { container, transport } = view;
    const draft = "首次提交的完整工作内容";
    await view.type(draft);
    await until(() => !button(container, SEND).disabled, "草稿可发送");
    if (stage === "提交前重查") view.setProvidersAvailable(false);
    else
      view.rejectFirstSend(
        Object.assign(new Error("Provider registry not ready"), {
          code: ZCODE_AGENT_PROVIDER_NOT_READY_CODE,
        }),
      );
    await click(button(container, SEND));
    await until(
      () => Boolean(testId(container, BANNER)?.querySelector("button[aria-label='配置']")),
      "可见的模型设置提示",
    );
    expect(editorText(container)).toBe(draft);
    expect(view.onSessionCreated).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("上一次发送尚未确认");
    const sends = transport.sentCommands.filter(({ type }) => type === "sendText");
    if (stage === "提交前重查") expect(sends).toEqual([]);
    else
      expect(sends).toEqual([
        expect.objectContaining({
          type: "sendText",
          sessionId: id,
          payload: expect.objectContaining({ text: draft }),
        }),
      ]);
    const modelSettings = testId(container, BANNER)?.querySelector("button[aria-label='配置']");
    if (!(modelSettings instanceof HTMLButtonElement)) throw new Error("缺少模型设置入口");
    await click(modelSettings);
    expect(view.onOpenModelSettings).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [
    "sendGoalCommand",
    "/goal 列出本次发布需要补齐的证据",
    { text: "列出本次发布需要补齐的证据", displayText: "/goal 列出本次发布需要补齐的证据" },
  ],
  ["sendText", "检查今天的验收结果", { text: "检查今天的验收结果" }],
] as const)("草稿首发 %s 复用预热会话，仅在接纳后晋升并清空原稿", async (type, draft, payload) => {
  const id = `draft-admitted-${type}`;
  const view = await mountDraft(id);
  const { container, transport, onSessionCreated } = view;
  const held = Promise.withResolvers<void>();
  transport.sendCommandImpl = async (command) => {
    if (command.type === type) await held.promise;
    return ack(command);
  };
  await view.type(draft);
  await until(() => !button(container, SEND).disabled, "首发可提交");
  await click(button(container, SEND));
  await until(
    () => transport.sentCommands.some((command) => command.type === type),
    "首发命令已发送",
  );
  expect(onSessionCreated).not.toHaveBeenCalled();
  expect(editorText(container)).toBe(draft);
  await act(async () => {
    held.resolve();
  });
  await until(
    () => editorText(container) === "" && onSessionCreated.mock.calls.length === 1,
    "首发接纳后晋升并结算原稿",
  );
  expect(onSessionCreated).toHaveBeenCalledExactlyOnceWith(id, "draft-promotion");
  expect(transport.sentCommands.map((command) => command.type)).toEqual(["createSession", type]);
  expect(transport.sentCommands[1]).toMatchObject({ sessionId: id, payload });
});

it("运行中引导消息丢失回执后，迟到的权威消息只结算原发送，不抹掉后续编辑", async () => {
  const initial = {
    ...running(snapshot("steer-delayed-receipt"), "active-turn"),
    inputRouting: { mode: "streamingChoice" as const },
  };
  const view = await mount(initial, { loadConversationCommands: emptyCatalog });
  const { container, transport } = view;
  const lostReceipt = Promise.withResolvers<never>();
  transport.sendCommandImpl = () => lostReceipt.promise;
  const draft = "用于引导当前轮次但暂未确认的内容";
  const newerDraft = "确认原消息期间写的新问题";
  await view.type(draft);
  await click(button(container, SEND));
  await until(() => transport.sentCommands.length === 1, "引导消息进入上行");
  const original = transport.sentCommands[0];
  if (!original) throw new Error("缺少引导命令");
  expect(original).toMatchObject({
    type: "sendText",
    payload: {
      text: draft,
      streamingBehavior: "steer",
      expectedForegroundExecutionId: "active-turn",
    },
  });

  await act(async () => {
    lostReceipt.reject(new Error("ECONNRESET"));
  });
  await until(() => container.textContent.includes("上一次发送尚未确认"), "用户看见原发送仍待核实");
  expect(editorText(container)).toBe(draft);
  expect(button(container, SEND).disabled).toBe(true);

  await view.type(newerDraft, 2);
  await view.frame({
    ...initial,
    seq: 101,
    revision: 2,
    rows: {
      window: [
        conversationRowSchema.parse(headerRow()),
        conversationRowSchema.parse(
          userRow({ rowId: 2, sourceCommandId: original.commandId, text: draft }),
        ),
      ],
      firstRowId: 1,
      totalCount: 2,
    },
  });
  await until(
    () =>
      !container.textContent.includes("上一次发送尚未确认") && !button(container, SEND).disabled,
    "原发送核实后可继续编辑和发送",
  );
  expect(editorText(container)).toBe(newerDraft);
  expect(testId(container, "v4-row-2")?.textContent).toContain(draft);
  expect(transport.sentCommands).toEqual([original]);
});

it("离开草稿后才到达的首发接纳不能抢回导航或清掉当前会话的输入", async () => {
  const id = "draft-late-admission";
  const opened = snapshot("opened-while-draft-pending");
  const currentText = "当前会话里之前保留的内容";
  persistV4ComposerDraft(`/ws/${id}`, undefined, opened.sessionId, { text: currentText });
  onTestFinished(() => {
    clearV4ComposerDraft(`/ws/${id}`, undefined, opened.sessionId);
  });
  const view = await mountDraft(id);
  const { container, transport, onSessionCreated } = view;
  transport.setSnapshot(opened.sessionId, opened);
  const delayed = Promise.withResolvers<void>();
  transport.sendCommandImpl = async (command) => {
    if (command.type !== "sendText") return ack(command);
    await delayed.promise;
    return ack(command, {
      result: { type: "inputAccepted", inputId: "late-first-input", delivery: "startNow" },
    });
  };

  const originalText = "发送后切换到另一个现有会话";
  await view.type(originalText);
  await until(() => !button(container, SEND).disabled, "草稿可提交");
  await click(button(container, SEND));
  await until(
    () => transport.sentCommands.some(({ type }) => type === "sendText"),
    "原草稿已经上行",
  );
  expect(transport.sentCommands.find(({ type }) => type === "sendText")).toMatchObject({
    sessionId: id,
    payload: { text: originalText },
  });

  view.openSession(opened.sessionId);
  await until(
    () =>
      Boolean(
        container.querySelector(
          `[data-session-id="${opened.sessionId}"][data-projection-seq="${opened.seq}"]`,
        ),
      ) && editorText(container) === currentText,
    "新会话投影及原有草稿已显示",
  );
  await act(async () => {
    delayed.resolve();
  });
  await flushAsync();

  expect(onSessionCreated).not.toHaveBeenCalled();
  expect(container.querySelector(`[data-session-id="${opened.sessionId}"]`)).not.toBeNull();
  expect(editorText(container)).toBe(currentText);
  expect(transport.sentCommands.filter(({ type }) => type === "sendText")).toHaveLength(1);
});
