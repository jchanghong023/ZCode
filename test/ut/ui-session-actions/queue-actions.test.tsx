// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "bun:test";
import type { CommandAck } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { rootElement } from "../ui-editor/harness.js";
import { flushAsync, until } from "../ui-session/harness.js";
import { ack, button, click, key, mount, queued, snapshot, testId } from "./support.js";

const DIALOG = "v4-paused-queue-send-dialog";
const RESUME = "v4-queue-resume";

function payloads(commands: readonly { type: string; baseRevision?: number; payload: unknown }[]) {
  return commands.map(({ type, baseRevision, payload }) => ({ type, baseRevision, payload }));
}

describe("SessionPane 队列", () => {
  it("编辑锁释放需等投影；传输失败时仍保留该项，之后可按新版本删除", async () => {
    const base = snapshot("locked-queue");
    const locked = {
      ...queued("locked", "待修订的排队稿", 1),
      editLock: { editorId: "second-editor", clientId: "second-client" },
    };
    const initial = { ...base, queue: { ...base.queue, items: [locked] } };
    const view = await mount(initial);
    const { container, transport } = view;
    transport.sendCommandImpl = async (command) => {
      if (transport.sentCommands.length === 1) throw new Error("编辑锁释放时传输断开");
      return ack(command);
    };
    expect(testId(container, "v4-queue-item-send-now-locked")).toBeNull();
    expect(testId(container, "v4-queue-item-delete-locked")).toBeNull();
    await click(button(container, "v4-queue-item-release-edit-locked"));
    expect(testId(container, "v4-queue-item-locked")?.textContent).toContain("待修订的排队稿");
    expect(testId(container, "v4-queue-item-delete-locked")).toBeNull();
    await click(button(container, "v4-queue-item-release-edit-locked"));
    expect(testId(container, "v4-queue-item-edit-lock-locked")).not.toBeNull();
    const unlocked = {
      ...initial,
      seq: 101,
      revision: 12,
      queue: { ...base.queue, items: [queued("locked", "已保存的队列编辑", 1)] },
    };
    await view.frame(unlocked);
    expect(testId(container, "v4-queue-item-locked")?.textContent).toContain("已保存的队列编辑");
    expect(testId(container, "v4-queue-item-release-edit-locked")).toBeNull();
    await click(button(container, "v4-queue-item-delete-locked"));
    expect(testId(container, "v4-queue-item-locked")).not.toBeNull();
    await view.frame({ ...unlocked, seq: 102, revision: 13, queue: base.queue });
    expect(testId(container, "v4-queue-item-locked")).toBeNull();
    expect(payloads(transport.sentCommands)).toEqual<unknown>([
      { type: "releaseQueueItemEdit", payload: { queueItemId: "locked" } },
      { type: "releaseQueueItemEdit", payload: { queueItemId: "locked" } },
      { type: "deleteQueueItem", baseRevision: 12, payload: { queueItemId: "locked" } },
    ]);
  });

  it("正在提升的项不能被重复发送或删除，立即发送只针对可调度的那一项", async () => {
    const base = snapshot("send-queue-now");
    const first = queued("first", "首项待发送", 1);
    const second = queued("second", "第二项正在提升", 2);
    const view = await mount({
      ...base,
      revision: 7,
      queue: { ...base.queue, items: [first, { ...second, dispatch: { state: "promoting" } }] },
    });
    const { container, transport } = view;
    await click(button(container, "v4-queue-item-send-now-second"));
    await click(button(container, "v4-queue-item-delete-second"));
    expect(transport.sentCommands).toEqual([]);
    await click(button(container, "v4-queue-item-send-now-first"));
    expect(payloads(transport.sentCommands)).toEqual([
      { type: "sendQueuedNow", baseRevision: 7, payload: { queueItemId: "first" } },
    ]);
    await view.frame({ ...base, seq: 101, revision: 8, queue: { ...base.queue, items: [second] } });
    expect(testId(container, "v4-queue-item-first")).toBeNull();
    expect(testId(container, "v4-queue-item-second")?.textContent).toContain("第二项正在提升");
  });

  it("键盘取消排序不发送，确认后按锚点提交并等权威顺序更新", async () => {
    const base = snapshot("keyboard-reorder");
    const first = queued("one", "第一个", 1);
    const second = queued("two", "第二个", 2);
    const third = queued("three", "第三个", 3);
    const initial = {
      ...base,
      revision: 9,
      queue: { ...base.queue, items: [first, second, third] },
    };
    const view = await mount(initial);
    const { container, transport } = view;
    // jsdom 没有布局；仅给原生拖拽传感器提供这三个可见列表项的位置。
    const rows = [...container.querySelectorAll<HTMLElement>("li[data-queue-item-id]")];
    const list = rows[0]?.parentElement;
    if (!list) throw new Error("缺少队列列表");
    list.getBoundingClientRect = () => new DOMRect(0, 0, 240, 160);
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () => new DOMRect(0, index * 40, 240, 36);
    });
    const handle = rows[0]?.querySelector<HTMLButtonElement>("[data-v4-queue-drag-handle]");
    if (!handle) throw new Error("缺少拖拽手柄");
    act(() => handle.focus());
    await key(handle, " ", { code: "Space" });
    await flushAsync();
    await key(handle, "ArrowDown", { code: "ArrowDown" });
    await key(handle, "Escape", { code: "Escape" });
    expect(transport.sentCommands).toEqual([]);
    await key(handle, " ", { code: "Space" });
    await flushAsync();
    await key(handle, "ArrowDown", { code: "ArrowDown" });
    await key(handle, " ", { code: "Space" });
    expect(payloads(transport.sentCommands)).toEqual([
      {
        type: "reorderQueueItem",
        baseRevision: 9,
        payload: { queueItemId: "one", beforeQueueItemId: "three" },
      },
    ]);
    expect(list.firstElementChild?.textContent).toContain("第一个");
    await view.frame({
      ...initial,
      seq: 101,
      revision: 10,
      queue: { ...base.queue, items: [second, first, third] },
    });
    expect(Array.from(list.children, (child) => child.getAttribute("data-queue-item-id"))).toEqual([
      "two",
      "one",
      "three",
    ]);
  });

  it("暂停恢复中禁止双击；拒绝原因显示在队列中，重试直到投影恢复", async () => {
    const base = snapshot("resume-queue");
    const queue = { items: [queued("only", "暂停的消息", 1)], autoDrain: false };
    const initial = { ...base, revision: 6, queue };
    const view = await mount(initial);
    const { container, transport } = view;
    const reply = Promise.withResolvers<CommandAck>();
    transport.sendCommandImpl = async (command) =>
      transport.sentCommands.length === 1 ? reply.promise : ack(command);
    const resume = button(container, RESUME);
    await click(resume);
    expect(resume.disabled).toBe(true);
    await click(resume);
    const command = transport.sentCommands[0];
    if (!command) throw new Error("缺少恢复队列命令");
    expect(payloads(transport.sentCommands)).toEqual([
      { type: "setAutoDrain", baseRevision: 6, payload: { autoDrain: true } },
    ]);
    await act(async () => {
      reply.resolve(
        ack(command, { status: "rejected", reasonCode: "fault.command.sessionNotFound" }),
      );
    });
    const banner = testId(container, "v4-queue-paused-banner");
    expect(banner?.querySelector('[role="alert"]')?.textContent).toBe("会话暂不可用，请重新连接。");
    expect(resume.disabled).toBe(false);
    await view.frame({ ...initial, seq: 101, revision: 7 });
    await click(resume);
    expect(payloads(transport.sentCommands).at(-1)).toEqual({
      type: "setAutoDrain",
      baseRevision: 7,
      payload: { autoDrain: true },
    });
    expect(banner?.querySelector('[role="alert"]')).toBeNull();
    expect(resume.isConnected).toBe(true);
    await view.frame({ ...initial, seq: 102, revision: 8, queue: { ...queue, autoDrain: true } });
    expect(testId(container, RESUME)).toBeNull();
    expect(testId(container, "v4-queue-item-only")?.textContent).toContain("暂停的消息");
  });

  it("确认框可取消；清空确认遇到跨端变更后必须用新队列显式重确认", async () => {
    const base = snapshot("held-send");
    const originalItems = [queued("original", "原本暂停项", 1)];
    const initial = {
      ...base,
      inputRouting: { mode: "choice" as const },
      queue: { items: originalItems, autoDrain: false },
    };
    const view = await mount(initial);
    const { container, transport } = view;
    await view.type("现在提交这条");
    await click(button(container, "v4-composer-send"));
    await until(() => testId(document, DIALOG) !== null, "首次请求确认");
    const cancelTarget = testId(document, DIALOG);
    if (!cancelTarget) throw new Error("缺少暂停队列确认框");
    await key(cancelTarget, "Escape");
    await until(() => testId(document, DIALOG) === null, "取消队列确认");
    expect(rootElement(container).textContent).toBe("现在提交这条");
    expect(transport.sentCommands).toEqual([]);

    await click(button(container, "v4-composer-send"));
    await until(() => testId(document, DIALOG) !== null, "再次请求确认");
    await view.frame({
      ...initial,
      seq: 101,
      revision: 2,
      queue: { ...initial.queue, items: [...originalItems, queued("new", "跨端新暂停项", 2)] },
    });
    transport.sendCommandImpl = async (command) =>
      transport.sentCommands.length === 1
        ? ack(command, { status: "rejected", reasonCode: "guard.heldQueueConfirmationStale" })
        : ack(command);
    await click(button(document, "v4-composer-clear-queue-send"));
    expect(rootElement(container).textContent).toBe("现在提交这条");
    expect(testId(document, DIALOG)).not.toBeNull();
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        type: "sendText",
        payload: expect.objectContaining({
          heldQueueDisposition: "clearQueueAndSend",
          expectedHeldQueueItemIds: ["original"],
        }),
      }),
    ]);
    await click(button(document, "v4-composer-keep-queue-send"));
    await until(() => testId(document, DIALOG) === null, "最新队列确认后提交");
    expect(transport.sentCommands).toHaveLength(2);
    expect(transport.sentCommands[1]).toMatchObject({
      type: "sendText",
      payload: {
        text: "现在提交这条",
        heldQueueDisposition: "keepQueueAndSend",
        expectedHeldQueueItemIds: ["original", "new"],
      },
    });
    expect(rootElement(container).textContent).toBe("");
    expect(testId(container, "v4-queue-item-new")?.textContent).toContain("跨端新暂停项");
  });
});
