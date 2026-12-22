// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type {
  CommandAck,
  CommandEnvelope,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import { rootElement } from "../ui-editor/harness.js";
import { FakeTransport } from "../ui-session/fakeTransport.js";
import { SessionHarness, flushAsync, makeFakeServices, until } from "../ui-session/harness.js";
import { actCall } from "../web/harness.js";
import { ack, button, click, emptyCatalog, snapshot, testId } from "./support.js";

type Extension = NonNullable<SessionPaneProps["conversationExtension"]>;
const message = "把现有草稿登记为讨论";

async function draft(id: string, native = true) {
  const initial = snapshot(id);
  const transport = new FakeTransport();
  transport.setSnapshot(id, initial);
  const receive = vi.fn(async (command: CommandEnvelope) => ack(command));
  transport.sendCommandImpl = async (command) =>
    command.type === "createSession"
      ? ack(command, { result: { type: "createSession", sessionId: id } })
      : receive(command);
  const prepare = vi.fn<Extension["prepareFirstSend"]>(async (_text, _options, session) => session);
  const accepted = vi.fn<Extension["onFirstSendAccepted"]>();
  const services = makeFakeServices();
  const pane = (text?: string) => (
    <SessionHarness transport={transport} services={services}>
      <SessionPane
        paneId={id}
        sessionId={null}
        workspacePath={`/ws/${id}`}
        autoFocusEnabled={false}
        loadConversationCommands={native ? emptyCatalog : undefined}
        conversationExtension={{ prepareFirstSend: prepare, onFirstSendAccepted: accepted }}
        externalTextInsertRequest={text ? { text, requestId: 1 } : undefined}
      />
    </SessionHarness>
  );
  const view = await actCall(() => render(pane()));
  const { container } = view;
  await until(
    () =>
      container.querySelector('[data-session-id="draft"]')?.getAttribute("data-projection-seq") ===
      String(initial.seq),
    "预热快照",
  );
  view.rerender(pane(message));
  const send = () => button(container, "v4-composer-send");
  const editor = rootElement(container);
  await until(() => editor.textContent === message && !send().disabled, "预热草稿可提交");
  return {
    ...view,
    transport,
    prepare,
    accepted,
    receive,
    editor,
    submit: () => click(send()),
    async rejected() {
      await until(
        () => testId(container, "chat-error-banner") !== null && !send().disabled,
        "明确提示失败并允许重试",
      );
      expect(editor.textContent).toBe(message);
      expect(accepted).not.toHaveBeenCalled();
    },
  };
}

it("首发复用已预热会话，登记和提交期间不发布；接纳后只提升一次", async () => {
  const view = await draft("first-business");
  const prepared = Promise.withResolvers<string>();
  const decision = Promise.withResolvers<CommandAck>();
  view.prepare.mockReturnValueOnce(prepared.promise);
  view.receive.mockReturnValueOnce(decision.promise);
  await view.submit();
  await until(() => view.prepare.mock.calls.length === 1, "业务已发起登记");
  expect(view.prepare).toHaveBeenCalledWith(
    message,
    expect.objectContaining({ submittedDraftText: message }),
    "first-business",
  );
  expect(view.transport.sentCommands.map((c) => c.type)).toEqual(["createSession"]);
  await act(async () => {
    prepared.resolve("first-business");
  });
  await until(() => view.receive.mock.calls.length === 1, "原生提交");
  const sent = view.receive.mock.calls[0]![0];
  expect(sent).toMatchObject({
    type: "sendText",
    sessionId: "first-business",
    payload: { text: message, attachments: [] },
  });
  expect(view.accepted).not.toHaveBeenCalled();
  expect(view.editor.textContent).toBe(message);
  await act(async () => {
    decision.resolve(ack(sent));
  });
  await until(() => view.accepted.mock.calls.length === 1, "发布预热会话");
  expect(view.editor.textContent).toBe("");
  expect(view.accepted).toHaveBeenCalledWith("first-business");
  view.unmount();
  await flushAsync();
  expect(view.transport.sentCommands.map((c) => c.type)).toEqual(["createSession", "sendText"]);
});

it("业务返回其他会话时拒绝跨会话发送；主动重试保留正文和原生选择", async () => {
  const view = await draft("original-owner", false);
  view.prepare.mockResolvedValueOnce("other-owner");
  await view.submit();
  await view.rejected();
  expect(view.receive).not.toHaveBeenCalled();
  await view.submit();
  await until(() => view.accepted.mock.calls.length === 1, "登记修正后发布");
  expect(view.receive).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      sessionId: "original-owner",
      type: "sendText",
      payload: expect.objectContaining({
        text: message,
        modelSelection: expect.objectContaining({ modelId: "model-1" }),
      }),
    }),
  );
  expect(view.accepted).toHaveBeenCalledWith("original-owner");
  expect(testId(view.container, "chat-error-banner")).toBeNull();
});

it("原生明确拒绝不提升会话；用户重试以新的命令提交，同一会话只登记成功一次", async () => {
  const view = await draft("first-reject");
  view.receive.mockImplementationOnce(async (c) =>
    ack(c, { status: "rejected", reasonCode: "讨论暂时不可写" }),
  );
  await view.submit();
  await view.rejected();
  const first = view.receive.mock.calls[0]![0];
  await view.submit();
  await until(() => view.accepted.mock.calls.length === 1, "重试成功");
  expect(view.receive.mock.calls.map(([c]) => [c.type, c.sessionId, c.payload])).toEqual([
    ["sendText", "first-reject", first.payload],
    ["sendText", "first-reject", first.payload],
  ]);
  expect(view.receive.mock.calls[1]![0].commandId).not.toBe(first.commandId);
  expect(view.accepted).toHaveBeenCalledWith("first-reject");
});

it("登记未完成时关闭草稿页，迟到的登记结果不能代替用户继续提交", async () => {
  const view = await draft("closed-before-registration");
  const prepared = Promise.withResolvers<string>();
  view.prepare.mockReturnValueOnce(prepared.promise);
  await view.submit();
  await until(() => view.prepare.mock.calls.length === 1, "登记在途");
  view.unmount();
  await flushAsync();
  await act(async () => {
    prepared.resolve("closed-before-registration");
  });
  expect(view.transport.sentCommands.map((c) => c.type)).toEqual(["createSession"]);
  expect(view.accepted).not.toHaveBeenCalled();
});
