// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import { conversationRowSchema } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { rootElement } from "../ui-editor/harness.js";
import { headerRow, textRow, userRow } from "../ui-session/fakeTransport.js";
import { until } from "../ui-session/harness.js";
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

describe("SessionPane 停止与行命令", () => {
  it("有草稿时仍可用 pane 内的 Esc 停止；外部、已消费事件、对话框不得误停", async () => {
    const base = snapshot("escape-stop");
    const view = await mount(running(base, "foreground-1"), {
      composerTools: () => (
        <div role="dialog">
          <button data-testid="dialog-button">继续编辑</button>
        </div>
      ),
    });
    const { container, transport } = view;
    await view.type("等待当前轮停止前仍可编辑");
    const editor = rootElement(container);
    expect(testId(container, "v4-stop")).toBeNull();
    await key(document.body, "Escape");
    await key(button(container, "dialog-button"), "Escape");
    editor.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    await key(editor, "Escape");
    expect(transport.sentCommands).toEqual([]);
    const handled = await key(editor, "Escape");
    expect(handled.defaultPrevented).toBe(true);
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "stop",
        sessionId: base.sessionId,
        payload: { expectedForegroundExecutionId: "foreground-1" },
      }),
    ]);
    expect(editor.textContent).toBe("等待当前轮停止前仍可编辑");
    await view.frame({ ...base, seq: 101, revision: 2 });
    expect((await key(editor, "Escape")).defaultPrevented).toBe(false);
    expect(transport.sentCommands).toHaveLength(1);
  });

  it("只有宿主明确允许时才接收 pane 外的 Esc，失焦后也不接管", async () => {
    const base = snapshot("authorized-global-stop");
    const view = await mount(running(base, "foreground-2"), { allowEscapeStopOutsidePane: true });
    view.rerender({ focused: false });
    expect((await key(document.body, "Escape")).defaultPrevented).toBe(false);
    expect(view.transport.sentCommands).toEqual([]);
    view.rerender({ focused: true });
    expect((await key(document.body, "Escape")).defaultPrevented).toBe(true);
    expect(view.transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "stop",
        sessionId: base.sessionId,
        payload: { expectedForegroundExecutionId: "foreground-2" },
      }),
    ]);
  });

  it("绑定输入缺少前台执行标识时不能停止；拒绝可见，重试绑定到新的执行标识", async () => {
    const base = snapshot("bound-stop");
    const view = await mount(running(base), {
      loadConversationCommands: emptyCatalog,
    });
    const { container, transport } = view;
    expect(testId(container, "v4-stop")).toBeNull();
    await key(rootElement(container), "Escape");
    expect(transport.sentCommands).toEqual([]);
    await view.frame(running({ ...base, seq: 101, revision: 2 }, "old-run"));
    transport.sendCommandImpl = async (command) =>
      transport.sentCommands.length === 1
        ? ack(command, { status: "rejected", reasonCode: "guard.chat.executionChanged" })
        : ack(command);
    await click(button(container, "v4-stop"));
    await until(
      () => document.body.textContent.includes("当前执行已结束或变化，草稿已保留。"),
      "停止拒绝提示",
    );
    expect(testId(container, "v4-stop")).not.toBeNull();
    await view.frame(running({ ...base, seq: 102, revision: 3 }, "new-run"));
    await click(button(container, "v4-stop"));
    expect(
      transport.sentCommands.map(({ type, sessionId, payload }) => ({ type, sessionId, payload })),
    ).toEqual([
      {
        type: "stop",
        sessionId: base.sessionId,
        payload: { expectedForegroundExecutionId: "old-run" },
      },
      {
        type: "stop",
        sessionId: base.sessionId,
        payload: { expectedForegroundExecutionId: "new-run" },
      },
    ]);
  });

  it("行级重试用最新投影 revision 和实体；失去权限后保留原行且不可再发", async () => {
    const base = snapshot("retry-row");
    const previous = textRow({
      rowId: 3,
      text: "未完成的第一版",
      state: "failed",
      entityId: "assistant-old",
      actions: { canRetry: true },
    });
    const rows = (text: ReturnType<typeof textRow>) => ({
      window: [headerRow({ rowId: 1, state: "failed" }), userRow({ rowId: 2 }), text].map((row) =>
        conversationRowSchema.parse(row),
      ),
      firstRowId: 1,
      totalCount: 3,
    });
    const view = await mount({ ...base, rows: rows(previous) });
    const { container, transport } = view;
    await until(() => testId(container, "v4-retry-3") !== null, "失败行允许重试");
    const updated = textRow({
      rowId: 3,
      text: "未完成的权威版本",
      state: "failed",
      entityId: "assistant-current",
      actions: { canRetry: true },
    });
    await view.frame({ ...base, seq: 101, revision: 16, rows: rows(updated) });
    await click(button(container, "v4-retry-3"));
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "retryTurn",
        sessionId: base.sessionId,
        baseRevision: 16,
        payload: { target: { rowId: 3, entityId: "assistant-current" } },
      }),
    ]);
    view.rerender({ readOnly: true });
    expect(testId(container, "v4-retry-3")).toBeNull();
    expect(container.textContent).toContain("未完成的权威版本");
    expect(container.textContent).not.toContain("未完成的第一版");
  });
});
