// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, expect, it, vi } from "bun:test";
import { ConversationRowView } from "../../../packages/ui/src/v4/ConversationRowView.js";
import type { ConversationTransport } from "../../../packages/ui/src/v4/transport.js";
import {
  click,
  dispatch,
  makeContext,
  makePlatform,
  reasoning,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  text,
  until,
  user,
  wrap,
} from "../ui-rows/helpers.js";

beforeAll(() => {
  stubMatchMedia();
  stubResizeObserver();
});

it("群聊合批后，第二名发送者只展示自己的引用并能按原附件引用读取内容", async () => {
  const readAttachment = vi.fn<ConversationTransport["attachmentRead"]>().mockResolvedValue({
    bytes: new TextEncoder().encode("乙粘贴的发布记录"),
    mediaType: "text/plain",
  });
  const row = user({
    entityId: "topic-batch",
    attachments: [
      { ref: "first-pdf", fileName: "onboarding.pdf", mime: "application/pdf", bytes: 20 },
      {
        ref: "second-paste",
        fileName: "release.txt",
        mime: "text/plain",
        bytes: 32,
        sourceKind: "clipboard-text",
      },
    ],
    botGroupSource: {
      botId: "topic",
      provider: "feishu",
      chatId: "group",
      threadId: "thread",
      messageId: "second",
      senderId: "b",
      senderName: "乙",
      messages: [
        {
          messageId: "first",
          senderId: "a",
          senderName: "甲",
          text: "请看入职文档",
          attachmentIndexes: [0],
        },
        {
          messageId: "second",
          senderId: "b",
          senderName: "乙",
          text: "这是发布记录",
          attachmentIndexes: [1],
          conversationQuotes: [{ text: "上次的发布约定" }],
        },
      ],
    },
  });
  const { container } = renderWith(
    <ConversationRowView row={row} context={makeContext({ readAttachment })} />,
  );
  const first = container.querySelector('[data-topic-message-id="first"]')!;
  const second = container.querySelector('[data-topic-message-id="second"]')!;
  const chip = second.querySelector('[data-conversation-selection-reference-count="1"]')!;
  expect(first.textContent).toContain("onboarding.pdf");
  expect(first.textContent).not.toContain("release.txt");
  expect(first.querySelector("[data-conversation-selection-reference-count]")).toBeNull();
  expect(second.querySelectorAll("[data-conversation-selection-reference-count]")).toHaveLength(1);
  expect(second.querySelector("[data-v4-user-input-bubble]")?.textContent).toBe("这是发布记录");
  await dispatch(chip, new MouseEvent("pointerover", { bubbles: true, cancelable: true }));
  await until(() => expect(document.body.textContent).toContain("上次的发布约定"));

  await click(second.querySelector('[aria-label="打开文本附件"]')!);
  expect(readAttachment).toHaveBeenCalledExactlyOnceWith({
    sessionId: "session-1",
    ref: "second-paste",
    mediaType: "text/plain",
    signal: expect.any(AbortSignal),
  });
  expect(document.querySelector("[data-text-attachment-preview]")?.textContent).toBe(
    "乙粘贴的发布记录",
  );
});

it("复制反馈只在宿主确认后出现，且不会串到另一条消息上或在提示到期后残留", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<void>();
  const writeClipboardText = vi
    .fn<(value: string) => Promise<void>>()
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue(undefined);
  const platform = { ...makePlatform().service, writeClipboardText };
  const context = makeContext();
  const { container, unmount } = renderWith(
    <>
      <ConversationRowView row={user({ rowId: 10, text: "用户的版本号" })} context={context} />
      <ConversationRowView row={text({ rowId: 11, text: "助手的核对结果" })} context={context} />
    </>,
    platform,
  );
  try {
    const [first, second] = container.querySelectorAll('[role="status"]');
    await click(container.querySelector('[data-testid="v4-copy-10"]')!);
    expect(first?.textContent).toBe("");
    await act(async () => pending.resolve());
    expect(first?.textContent).toBe("已复制");
    expect(second?.textContent).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    await click(container.querySelector('[data-testid="v4-copy-11"]')!);
    expect(second?.textContent).toBe("已复制");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    expect(first?.textContent).toBe("");
    expect(second?.textContent).toBe("已复制");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    expect(second?.textContent).toBe("");
    expect(writeClipboardText.mock.calls).toEqual([["用户的版本号"], ["助手的核对结果"]]);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it("手动展开流式思考后，完成帧保留用户选择并显示实际耗时", async () => {
  const context = makeContext({ messageStreamShowReasoning: true });
  const row = reasoning({ rowId: 12, state: "streaming", text: "检查目标版本。" });
  const { container, rerender } = renderWith(<ConversationRowView row={row} context={context} />);
  const trigger = container.querySelector('[aria-expanded="false"]')!;
  expect(trigger.textContent).toContain("正在思考");
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  rerender(
    wrap(
      <ConversationRowView
        row={{ ...row, state: "complete", durationMs: 1001, text: "已完成版本核对。" }}
        context={context}
      />,
    ),
  );
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.textContent).toContain("持续了 2 秒");
  expect(container.querySelector("[data-conversation-selectable]")?.textContent).toContain(
    "已完成版本核对。",
  );
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.querySelector("[data-reasoning-label]")?.textContent).toContain("持续了 2 秒");
});
