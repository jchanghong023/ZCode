// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  conversationRowSchema,
  type CommandAck,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { findTextNode, rootElement, selectDomRange, typeText } from "../ui-editor/harness.js";
import { headerRow, userRow } from "../ui-session/fakeTransport.js";
import { flushAsync, until } from "../ui-session/harness.js";
import {
  ack,
  button,
  click,
  emptyCatalog,
  key,
  mount,
  running,
  snapshot,
  testId,
} from "./support.js";

const SEND = "v4-composer-send";

describe("SessionPane 输入与提交", () => {
  it("外部写入确认后可在真实编辑器修改和撤销，送出的是撤销后的内容", async () => {
    const onApplied = vi.fn();
    const view = await mount(snapshot("edit-and-undo"), { onExternalTextInsertApplied: onApplied });
    const { container, transport } = view;
    await view.type("保留原稿");
    await until(() => onApplied.mock.calls.length === 1, "外部写入确认");
    expect(onApplied).toHaveBeenCalledWith(1);
    const editor = rootElement(container);
    const tail = findTextNode(editor, "保留原稿");
    await selectDomRange(tail, tail.length, tail, tail.length);
    await typeText(container, "!");
    expect(editor.textContent).toBe("保留原稿!");
    await key(editor, "z", { ctrlKey: true });
    await until(() => editor.textContent === "保留原稿", "撤销草稿编辑");
    expect(transport.sentCommands).toEqual([]);
    await click(button(container, SEND));
    await until(() => editor.textContent === "", "接纳后清空编辑器");
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "sendText",
        sessionId: "edit-and-undo",
        payload: expect.objectContaining({ text: "保留原稿" }),
      }),
    ]);
  });

  it("提交处理中拦截重复提交；回执清草稿，随后权威用户行只出现一次", async () => {
    const initial = snapshot("single-send");
    const { promise, resolve } = Promise.withResolvers<CommandAck>();
    const view = await mount(initial);
    const { container, transport } = view;
    transport.sendCommandImpl = () => promise;
    await view.type("只提交一次的消息");
    const editor = rootElement(container);
    await click(button(container, SEND));
    await until(() => transport.sentCommands.length === 1, "发送进入传输边界");
    expect(editor.textContent).toBe("只提交一次的消息");
    expect(button(container, SEND).disabled).toBe(true);
    await click(button(container, SEND));
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "sendText",
        sessionId: initial.sessionId,
        payload: expect.objectContaining({ text: "只提交一次的消息" }),
      }),
    ]);
    const sent = transport.sentCommands[0];
    if (!sent) throw new Error("缺少发送命令");
    await act(async () => {
      resolve(ack(sent));
    });
    await until(() => editor.textContent === "", "接纳后清空草稿");
    expect(testId(container, "v4-row-2")).toBeNull();
    await view.frame({
      ...initial,
      seq: 101,
      revision: 2,
      rows: {
        window: [
          conversationRowSchema.parse(headerRow()),
          conversationRowSchema.parse(
            userRow({ rowId: 2, sourceCommandId: sent.commandId, text: "只提交一次的消息" }),
          ),
        ],
        firstRowId: 1,
        totalCount: 2,
      },
    });
    await until(() => testId(container, "v4-row-2") !== null, "权威用户消息出现");
    const bubbles = container.querySelectorAll('[data-v4-user-input-bubble="true"]');
    expect(Array.from(bubbles, (bubble) => bubble.textContent)).toEqual([
      expect.stringContaining("只提交一次的消息"),
    ]);
  });

  it("明确拒绝会保留草稿并提示错误；手动修订重发成功后关闭错误", async () => {
    const initial = snapshot("rejected-send");
    const view = await mount(initial);
    const { container, transport } = view;
    transport.sendCommandImpl = async (command) =>
      transport.sentCommands.length === 1
        ? ack(command, { status: "rejected", reasonCode: "发送服务拒绝了原稿" })
        : ack(command);
    await view.type("原始内容");
    await click(button(container, SEND));
    await until(() => testId(container, "chat-error-banner") !== null, "拒绝可见");
    expect(rootElement(container).textContent).toBe("原始内容");
    expect(testId(container, "v4-row-2")).toBeNull();
    expect(transport.sentCommands).toHaveLength(1);
    await view.type("修订后的内容", 2);
    await click(button(container, SEND));
    await until(() => rootElement(container).textContent === "", "重发后清空草稿");
    expect(testId(container, "chat-error-banner")).toBeNull();
    expect(transport.sentCommands.map(({ type, payload }) => ({ type, payload }))).toEqual([
      { type: "sendText", payload: expect.objectContaining({ text: "原始内容" }) },
      { type: "sendText", payload: expect.objectContaining({ text: "修订后的内容" }) },
    ]);
    expect(transport.sentCommands[1]?.commandId).not.toBe(transport.sentCommands[0]?.commandId);
  });

  it("交互禁用期间不确认或覆盖写入，重新启用后应用同一请求", async () => {
    const onApplied = vi.fn();
    const view = await mount(snapshot("paused-writing"), {
      onExternalTextInsertApplied: onApplied,
    });
    await view.type("已有待编辑草稿");
    await until(() => onApplied.mock.calls.length === 1, "已有草稿写入确认");
    const editor = rootElement(view.container);
    const insertRequest = { requestId: 2, text: "准备补充的段落", mode: "append" as const };
    view.rerender({ interactionEnabled: false, externalTextInsertRequest: insertRequest });
    await flushAsync();
    expect(onApplied.mock.calls).toEqual([[1]]);
    expect(editor.textContent).toBe("已有待编辑草稿");
    expect(button(view.container, SEND).disabled).toBe(true);
    await click(button(view.container, SEND));
    expect(view.transport.sentCommands).toEqual([]);
    view.rerender({ interactionEnabled: true, externalTextInsertRequest: insertRequest });
    await until(() => onApplied.mock.calls.length === 2, "重新启用后写入确认");
    expect(onApplied.mock.calls).toEqual([[1], [2]]);
    expect(Array.from(editor.querySelectorAll("p"), (p) => p.textContent)).toEqual([
      "已有待编辑草稿",
      "准备补充的段落",
    ]);
  });

  it("运行中修饰键立即发送只提交一条原子命令，不产生中间排队项", async () => {
    const base = snapshot("take-over-send");
    const onApplied = vi.fn();
    const view = await mount(running(base, "active-run"), {
      onExternalTextInsertApplied: onApplied,
    });
    const { container, transport } = view;
    const reply = Promise.withResolvers<CommandAck>();
    transport.sendCommandImpl = () => reply.promise;
    await view.type("抢占发送的草稿");
    await until(() => onApplied.mock.calls.length === 1, "抢占发送草稿确认");
    const editor = rootElement(container);
    await key(editor, "Enter", { ctrlKey: true });
    await until(() => transport.sentCommands.length === 1, "修饰键发送");
    expect(editor.textContent).toBe("");
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "sendText",
        sessionId: base.sessionId,
        payload: expect.objectContaining({
          text: "抢占发送的草稿",
          requestedDelivery: "startNow",
        }),
      }),
    ]);
    const command = transport.sentCommands[0];
    if (!command) throw new Error("缺少立即发送命令");
    await act(async () => {
      reply.resolve(
        ack(command, {
          result: { type: "inputAccepted", delivery: "startNow", inputId: "accepted-takeover" },
        }),
      );
    });
    await view.frame({
      ...running(base, "replacement-run"),
      seq: 101,
      revision: 2,
      rows: {
        window: [
          conversationRowSchema.parse(headerRow()),
          conversationRowSchema.parse(
            userRow({ rowId: 2, sourceCommandId: command.commandId, text: "抢占发送的草稿" }),
          ),
        ],
        firstRowId: 1,
        totalCount: 2,
      },
    });
    await until(() => testId(container, "v4-row-2") !== null, "立即发送的权威消息出现");
    expect(testId(container, "v4-row-2")?.textContent).toContain("抢占发送的草稿");
    expect(editor.textContent).toBe("");
    expect(container.querySelector("li[data-queue-item-id]")).toBeNull();
    expect(transport.sentCommands).toHaveLength(1);
  });

  it("原生会话显示本地查询结果但不伪造新行；开始下一次发送即收起旧结果", async () => {
    const initial = snapshot("native-local-result");
    const view = await mount(initial, { loadConversationCommands: emptyCatalog });
    const { container, transport } = view;
    const next = Promise.withResolvers<CommandAck>();
    transport.sendCommandImpl = async (command) =>
      transport.sentCommands.length === 1
        ? ack(command, {
            result: { type: "localCommand", name: "session", output: "会话诊断结果" },
          })
        : next.promise;
    await view.type("/session");
    await click(button(container, SEND));
    await until(
      () => container.querySelector("pre")?.textContent === "会话诊断结果",
      "本地查询结果",
    );
    expect(rootElement(container).textContent).toBe("");
    expect(testId(container, "v4-row-2")).toBeNull();
    await view.type("后续问题", 2);
    await click(button(container, SEND));
    expect(container.querySelector("pre")).toBeNull();
    expect(rootElement(container).textContent).toBe("后续问题");
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "sendText",
        sessionId: initial.sessionId,
        payload: expect.objectContaining({ text: "/session" }),
      }),
      expect.objectContaining({
        type: "sendText",
        sessionId: initial.sessionId,
        payload: expect.objectContaining({ text: "后续问题" }),
      }),
    ]);
    const command = transport.sentCommands[1];
    if (!command) throw new Error("缺少后续命令");
    await act(async () => {
      next.resolve(ack(command, { status: "rejected", reasonCode: "guard.chat.queueFull" }));
    });
    expect(rootElement(container).textContent).toBe("后续问题");
    expect(testId(container, "chat-error-banner")?.textContent).toContain("待交付消息过多");
  });

  it("传输回执丢失时保留原文并阻止重复发送，权威用户行到达后结算同一次提交", async () => {
    const initial = snapshot("lost-send-ack");
    const view = await mount(initial, { loadConversationCommands: emptyCatalog });
    const { container, transport } = view;
    transport.sendCommandImpl = async () => {
      throw new Error("ECONNRESET");
    };
    await view.type("仍待核实的消息");
    await click(button(container, SEND));
    await until(() => container.textContent.includes("上一次发送尚未确认"), "未确认输入提示");
    expect(rootElement(container).textContent).toBe("仍待核实的消息");
    expect(button(container, SEND).disabled).toBe(true);
    await click(button(container, SEND));
    const sent = transport.sentCommands[0];
    if (!sent) throw new Error("缺少待核实命令");
    expect(transport.sentCommands).toHaveLength(1);
    expect(testId(container, "v4-row-2")).toBeNull();
    await view.frame({
      ...initial,
      seq: 101,
      revision: 2,
      rows: {
        window: [
          conversationRowSchema.parse(headerRow()),
          conversationRowSchema.parse(
            userRow({
              rowId: 2,
              sourceCommandId: sent.commandId,
              text: "仍待核实的消息",
            }),
          ),
        ],
        firstRowId: 1,
        totalCount: 2,
      },
    });
    await until(() => rootElement(container).textContent === "", "权威回执清除旧草稿");
    expect(container.textContent).not.toContain("上一次发送尚未确认");
    expect(testId(container, "v4-row-2")?.textContent).toContain("仍待核实的消息");
    expect(transport.sentCommands).toHaveLength(1);
  });

  it("会话切换后撤销不会取回另一个会话的草稿", async () => {
    const view = await mount(snapshot("undo-origin"));
    await view.type("原会话私有草稿");
    view.transport.setSnapshot("undo-destination", snapshot("undo-destination"));
    view.rerender({ sessionId: "undo-destination" });
    await until(() => rootElement(view.container).textContent === "", "新会话空草稿");
    await key(rootElement(view.container), "z", { ctrlKey: true });
    await flushAsync();
    expect(rootElement(view.container).textContent).toBe("");
    expect(button(view.container, SEND).disabled).toBe(true);
    expect(view.transport.sentCommands).toEqual([]);
  });

  it("停止后归还的原输入只前置一次，并确认原命令而非重新发送", async () => {
    const initial = snapshot("returned-input");
    const view = await mount(initial, { loadConversationCommands: emptyCatalog });
    await view.type("还未发送的新草稿");
    const returned = {
      ...initial,
      seq: 101,
      revision: 2,
      queue: {
        items: [],
        autoDrain: false,
        returnedInputs: [
          { sourceCommandId: "pending-original", text: "停止后退回的消息", attachments: [] },
        ],
      },
    };
    await view.frame(returned);
    const editor = rootElement(view.container);
    await until(() => view.transport.sentCommands.length === 1, "确认归还输入");
    expect(Array.from(editor.querySelectorAll("p"), (p) => p.textContent)).toEqual([
      "停止后退回的消息",
      "还未发送的新草稿",
    ]);
    expect(view.transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "acknowledgeReturnedInputs",
        sessionId: initial.sessionId,
        payload: { commandIds: ["pending-original"] },
      }),
    ]);
    await view.frame({ ...returned, seq: 102, revision: 3 });
    expect(Array.from(editor.querySelectorAll("p"), (p) => p.textContent)).toEqual([
      "停止后退回的消息",
      "还未发送的新草稿",
    ]);
  });
});
