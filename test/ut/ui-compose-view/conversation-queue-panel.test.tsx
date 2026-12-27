// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import type { QueueState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  TID_V4_QUEUE,
  TID_V4_QUEUE_ITEM,
  TID_V4_QUEUE_ITEM_DELETE,
  TID_V4_QUEUE_ITEM_RELEASE_EDIT,
  TID_V4_QUEUE_ITEM_SEND_NOW,
  TID_V4_QUEUE_PAUSED_BANNER,
  TID_V4_QUEUE_RESUME,
  testId,
} from "../../../packages/shared/src/test-ids.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  ConversationQueuePanel,
  resolveV4QueueReorderAnchor,
} from "../../../packages/ui/src/v4/ConversationQueuePanel.js";
import { render } from "../support/render.js";

type QueueItem = QueueState["items"][number];

function item(id: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    sourceCommandId: `cmd-${id}`,
    queueItemId: id,
    clientId: "client-1",
    kind: "sendText",
    text: `消息 ${id}`,
    attachments: [],
    delivery: { requested: "queue", admitted: "queue" },
    order: { admissionSeq: 1 },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: 1_700_000_000_000,
    ...overrides,
  };
}
function queue(items: QueueItem[], overrides: Partial<QueueState> = {}): QueueState {
  return { items, autoDrain: true, ...overrides };
}
function mount(node: React.ReactNode) {
  return render(
    <ZCodeIntlProvider>
      <TooltipProvider>{node}</TooltipProvider>
    </ZCodeIntlProvider>,
  );
}
function click(el: HTMLElement) {
  act(() => {
    el.click();
  });
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
function byTestId(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!el) throw new Error(`testid ${id} not found`);
  return el;
}
function buttonByTestId(container: HTMLElement, id: string): HTMLButtonElement {
  const el = byTestId(container, id);
  if (!(el instanceof HTMLButtonElement)) throw new Error(`testid ${id} is not a button`);
  return el;
}

describe("resolveV4QueueReorderAnchor", () => {
  const items = [item("a"), item("b"), item("c"), item("d")];

  it("moving down anchors before the item after the target", () => {
    expect(resolveV4QueueReorderAnchor(items, "a", "b")).toEqual({
      queueItemId: "a",
      beforeQueueItemId: "c",
    });
    expect(resolveV4QueueReorderAnchor(items, "b", "c")).toEqual({
      queueItemId: "b",
      beforeQueueItemId: "d",
    });
    expect(resolveV4QueueReorderAnchor(items, "a", "c")).toEqual({
      queueItemId: "a",
      beforeQueueItemId: "d",
    });
  });

  it("moving to the last position anchors at the queue tail (null)", () => {
    expect(resolveV4QueueReorderAnchor(items, "a", "d")).toEqual({
      queueItemId: "a",
      beforeQueueItemId: null,
    });
    expect(resolveV4QueueReorderAnchor(items, "c", "d")).toEqual({
      queueItemId: "c",
      beforeQueueItemId: null,
    });
  });

  it("moving up anchors before the drop target", () => {
    expect(resolveV4QueueReorderAnchor(items, "d", "a")).toEqual({
      queueItemId: "d",
      beforeQueueItemId: "a",
    });
    expect(resolveV4QueueReorderAnchor(items, "c", "a")).toEqual({
      queueItemId: "c",
      beforeQueueItemId: "a",
    });
    expect(resolveV4QueueReorderAnchor(items, "d", "b")).toEqual({
      queueItemId: "d",
      beforeQueueItemId: "b",
    });
  });

  it("returns null for a no-op drop and for unknown ids", () => {
    expect(resolveV4QueueReorderAnchor(items, "b", "b")).toBeNull();
    expect(resolveV4QueueReorderAnchor(items, "missing", "a")).toBeNull();
    expect(resolveV4QueueReorderAnchor(items, "a", "missing")).toBeNull();
    expect(resolveV4QueueReorderAnchor([], "a", "b")).toBeNull();
  });
});

describe("ConversationQueuePanel empty state", () => {
  it("renders nothing when the queue is empty even if paused", () => {
    const { container } = mount(<ConversationQueuePanel queue={queue([], { autoDrain: false })} />);
    expect(container.textContent).toBe("");
    expect(container.querySelector(`[data-testid="${TID_V4_QUEUE}"]`)).toBeNull();
  });
});

describe("ConversationQueuePanel rows", () => {
  it("renders each item with send-now and delete actions wired to its id", () => {
    const onDeleteItem = vi.fn();
    const onSendNow = vi.fn();
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([item("q1"), item("q2")])}
        onDeleteItem={onDeleteItem}
        onSendNow={onSendNow}
      />,
    );
    const panel = byTestId(container, TID_V4_QUEUE);
    expect(panel.getAttribute("data-queue-count")).toBe("2");
    expect(panel.getAttribute("data-queue-auto-drain")).toBe("true");
    expect(container.textContent).toContain("消息 q1");
    const row = byTestId(container, testId(TID_V4_QUEUE_ITEM, "q2"));
    expect(row.getAttribute("data-index")).toBe("1");
    expect(row.getAttribute("data-kind")).toBe("sendText");

    click(byTestId(container, testId(TID_V4_QUEUE_ITEM_SEND_NOW, "q1")));
    expect(onSendNow).toHaveBeenCalledWith("q1");
    click(byTestId(container, testId(TID_V4_QUEUE_ITEM_DELETE, "q2")));
    expect(onDeleteItem).toHaveBeenCalledWith("q2");
  });

  it("omits action buttons whose callbacks are not provided", () => {
    const { container } = mount(<ConversationQueuePanel queue={queue([item("q1")])} />);
    expect(
      container.querySelector(`[data-testid="${testId(TID_V4_QUEUE_ITEM_SEND_NOW, "q1")}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="${testId(TID_V4_QUEUE_ITEM_DELETE, "q1")}"]`),
    ).toBeNull();
    expect(container.textContent).toContain("消息 q1");
    expect(container.querySelector('[data-v4-queue-drag-handle="true"]')).toBeNull();
  });

  it("shows /compact for compact items instead of their raw text", () => {
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([item("c1", { kind: "compact", text: "原始文本" })])}
        onSendNow={vi.fn()}
      />,
    );
    const row = byTestId(container, testId(TID_V4_QUEUE_ITEM, "c1"));
    expect(row.textContent).toContain("/compact");
    expect(row.textContent).not.toContain("原始文本");
    expect(row.getAttribute("data-kind")).toBe("compact");
  });

  it("lists attachment names and expands topic-history attachments into a count label", () => {
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([
          item("q1", {
            attachments: [
              { ref: "r1", fileName: "report.pdf", mime: "application/pdf", bytes: 10 },
              {
                ref: "r2",
                fileName: "history",
                mime: "text/plain",
                bytes: 10,
                sourceKind: "topic-history",
                messageCount: 3,
              },
            ],
          }),
        ])}
      />,
    );
    expect(container.textContent).toContain("report.pdf");
    expect(container.textContent).toContain("话题历史 · 3 条消息");
  });

  it("labels items with a conversation quote reference", () => {
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([item("q1", { conversationQuotes: [{ text: "被引用的原文" }] })])}
      />,
    );
    expect(container.textContent).toContain("1 条引用");
  });

  it("shows the bot group source label for group-sourced items", () => {
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([
          item("q1", {
            botGroupSource: {
              botId: "bot-1",
              provider: "feishu",
              chatId: "chat-1",
              senderId: "user-abcdef",
              senderName: "Alice",
              messageId: "message-1",
            },
          }),
        ])}
      />,
    );
    expect(container.textContent).toContain("飞书");
    expect(container.textContent).toContain("Alice");
  });
});

describe("ConversationQueuePanel locked rows", () => {
  it("edit-locked rows show the lock notice, offer release, and hide send/delete", () => {
    const onReleaseEditLock = vi.fn();
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([item("q1", { editLock: { editorId: "ed-1", clientId: "c-1" } })])}
        onDeleteItem={vi.fn()}
        onSendNow={vi.fn()}
        onReleaseEditLock={onReleaseEditLock}
        onMoveItem={vi.fn()}
      />,
    );
    const row = byTestId(container, testId(TID_V4_QUEUE_ITEM, "q1"));
    expect(row.getAttribute("data-edit-locked")).toBe("true");
    expect(row.textContent).toContain("正在其他窗口或设备编辑");
    expect(
      container.querySelector(`[data-testid="${testId(TID_V4_QUEUE_ITEM_SEND_NOW, "q1")}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="${testId(TID_V4_QUEUE_ITEM_DELETE, "q1")}"]`),
    ).toBeNull();
    click(byTestId(container, testId(TID_V4_QUEUE_ITEM_RELEASE_EDIT, "q1")));
    expect(onReleaseEditLock).toHaveBeenCalledWith("q1");
    const drag = container.querySelector<HTMLButtonElement>('[data-v4-queue-drag-handle="true"]')!;
    expect(drag.disabled).toBe(true);
  });

  it("edit-locked rows without a release callback show no release button", () => {
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([item("q1", { editLock: { editorId: "ed-1", clientId: "c-1" } })])}
      />,
    );
    expect(
      container.querySelector(`[data-testid="${testId(TID_V4_QUEUE_ITEM_RELEASE_EDIT, "q1")}"]`),
    ).toBeNull();
    expect(container.textContent).toContain("正在其他窗口或设备编辑");
  });

  it("non-queued dispatch rows disable send, delete and drag", () => {
    const { container } = mount(
      <ConversationQueuePanel
        queue={queue([item("q1", { dispatch: { state: "reserved" } })])}
        onDeleteItem={vi.fn()}
        onSendNow={vi.fn()}
        onMoveItem={vi.fn()}
      />,
    );
    const row = byTestId(container, testId(TID_V4_QUEUE_ITEM, "q1"));
    expect(row.getAttribute("data-dispatch-state")).toBe("reserved");
    expect(buttonByTestId(container, testId(TID_V4_QUEUE_ITEM_SEND_NOW, "q1")).disabled).toBe(true);
    expect(buttonByTestId(container, testId(TID_V4_QUEUE_ITEM_DELETE, "q1")).disabled).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[data-v4-queue-drag-handle="true"]')!.disabled,
    ).toBe(true);
  });

  it("drag handles are enabled for queued rows when a move callback is provided", () => {
    const { container } = mount(
      <ConversationQueuePanel queue={queue([item("q1")])} onMoveItem={vi.fn()} />,
    );
    const drag = container.querySelector<HTMLButtonElement>('[data-v4-queue-drag-handle="true"]')!;
    expect(drag.disabled).toBe(false);
    expect(drag.getAttribute("aria-label")).toBe("拖拽排序");
  });
});

describe("ConversationQueuePanel paused banner and resume", () => {
  const paused = (overrides: Partial<QueueState> = {}) =>
    queue([item("q1")], { autoDrain: false, ...overrides });

  it("shows the reason-specific paused copy", () => {
    const cases: [QueueState["pauseReason"], string][] = [
      ["stopped", "由于你中断了当前响应，队列已暂停"],
      ["error", "由于当前响应出错，队列已暂停（内容未丢失）"],
      ["manual", "队列已暂停"],
      [undefined, "队列已暂停"],
    ];
    for (const [reason, copy] of cases) {
      const { container, unmount } = mount(
        <ConversationQueuePanel queue={paused(reason ? { pauseReason: reason } : {})} />,
      );
      expect(
        byTestId(container, TID_V4_QUEUE_PAUSED_BANNER).textContent,
        `reason=${reason}`,
      ).toContain(copy);
      unmount();
    }
  });

  it("hides the resume button without an onResume callback", () => {
    const { container } = mount(<ConversationQueuePanel queue={paused()} />);
    expect(container.querySelector(`[data-testid="${TID_V4_QUEUE_RESUME}"]`)).toBeNull();
  });

  it("resuming awaits the callback once and clears the pending state", async () => {
    const gate = Promise.withResolvers<void>();
    const onResume = vi.fn().mockReturnValue(gate.promise);
    const { container } = mount(<ConversationQueuePanel queue={paused()} onResume={onResume} />);
    const btn = buttonByTestId(container, TID_V4_QUEUE_RESUME);
    click(btn);
    expect(btn.disabled).toBe(true);
    click(btn);
    expect(onResume).toHaveBeenCalledTimes(1);
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await flush();
    expect(btn.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows the rejection message in the banner and re-enables resume", async () => {
    const onResume = vi.fn().mockRejectedValue(new Error("服务暂时不可用"));
    const { container } = mount(<ConversationQueuePanel queue={paused()} onResume={onResume} />);
    click(byTestId(container, TID_V4_QUEUE_RESUME));
    await flush();
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("服务暂时不可用");
    expect(buttonByTestId(container, TID_V4_QUEUE_RESUME).disabled).toBe(false);
  });

  it("falls back to the generic failure copy for empty or non-Error rejections", async () => {
    for (const rejection of [new Error("  "), "plain string failure", 42]) {
      const onResume = vi.fn().mockRejectedValue(rejection);
      const { container, unmount } = mount(
        <ConversationQueuePanel queue={paused()} onResume={onResume} />,
      );
      click(byTestId(container, TID_V4_QUEUE_RESUME));
      await flush();
      expect(container.querySelector('[role="alert"]')!.textContent).toContain(
        "操作未完成，请稍后重试。",
      );
      unmount();
    }
  });

  it("clears a previous resume error once the projection resumes draining", async () => {
    const onResume = vi.fn().mockRejectedValue(new Error("服务暂时不可用"));
    const { container, rerender } = mount(
      <ConversationQueuePanel queue={paused()} onResume={onResume} />,
    );
    click(byTestId(container, TID_V4_QUEUE_RESUME));
    await flush();
    expect(container.textContent).toContain("服务暂时不可用");
    rerender(
      <ZCodeIntlProvider>
        <TooltipProvider>
          <ConversationQueuePanel queue={queue([item("q1")])} onResume={onResume} />
        </TooltipProvider>
      </ZCodeIntlProvider>,
    );
    rerender(
      <ZCodeIntlProvider>
        <TooltipProvider>
          <ConversationQueuePanel queue={paused()} onResume={onResume} />
        </TooltipProvider>
      </ZCodeIntlProvider>,
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("a second resume after failure is allowed", async () => {
    const onResume = vi
      .fn()
      .mockRejectedValueOnce(new Error("服务暂时不可用"))
      .mockResolvedValueOnce(undefined);
    const { container } = mount(<ConversationQueuePanel queue={paused()} onResume={onResume} />);
    click(byTestId(container, TID_V4_QUEUE_RESUME));
    await flush();
    expect(container.textContent).toContain("服务暂时不可用");
    click(byTestId(container, TID_V4_QUEUE_RESUME));
    await flush();
    expect(onResume).toHaveBeenCalledTimes(2);
  });
});
