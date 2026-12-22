// @vitest-environment jsdom
import { act, type ReactNode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  conversationRowSchema,
  type ConversationRow,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  CONVERSATION_SELECTION_MAX_TEXT_LENGTH,
  recordSentConversationSelections,
  removeConversationSelectionReferenceFromScope,
  setConversationSelectionReferenceScope,
  setHoveredConversationAnnotation,
  type ConversationSelectionReference,
  type MessageSelectionReference,
} from "../../../packages/ui/src/lib/conversationSelectionReference.js";
import { ConversationAnnotationMarks } from "../../../packages/ui/src/selection-comment/ConversationAnnotationMarks.js";
import type { AnnotationMarkItem } from "../../../packages/ui/src/selection-comment/contract.js";
import { ConversationSelectionTooltip } from "../../../packages/ui/src/v4/ConversationSelectionTooltip.js";
import { ConversationSelectionReferenceChip } from "../../../packages/ui/src/v4/composer/ConversationSelectionReferenceChip.js";
import { render } from "../support/render.js";

const SESSION = "selection-timeline";
const WORKSPACE = "selection-annotation-workspace";
const MARKS = "[data-conversation-annotation-marks]";
const MENU = "[data-conversation-selection-tooltip]";
const SELECTABLE = "[data-conversation-selectable]";
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
let selectionRect: DOMRect;
let rectsForRange: (range: Range) => DOMRect[];
let originalClientRects: PropertyDescriptor | undefined;
let originalBoundingRect: PropertyDescriptor | undefined;

beforeEach(() => {
  selectionRect = new DOMRect(40, 90, 120, 18);
  rectsForRange = () => [selectionRect];
  originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
  originalBoundingRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
  // jsdom does not lay text out; the range and its offsets still come from the real DOM.
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value(this: Range) {
      return rectsForRange(this);
    },
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value() {
      return selectionRect;
    },
  });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
});

afterEach(() => {
  act(() => {
    setConversationSelectionReferenceScope(SESSION, WORKSPACE, []);
    setHoveredConversationAnnotation(null);
    window.getSelection()?.removeAllRanges();
  });
  frames.clear();
  if (originalClientRects)
    Object.defineProperty(Range.prototype, "getClientRects", originalClientRects);
  else Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (originalBoundingRect)
    Object.defineProperty(Range.prototype, "getBoundingClientRect", originalBoundingRect);
  else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function flushFrame() {
  const scheduled = [...frames.values()];
  frames.clear();
  act(() => {
    for (const callback of scheduled) callback(performance.now());
  });
}

function element<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string) {
  const result = root.querySelector<T>(selector);
  if (!result) throw new Error(`找不到 ${selector}`);
  return result;
}

function button(label: string) {
  const result = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.getAttribute("aria-label") === label || node.textContent?.trim() === label,
  );
  if (!result) throw new Error(`找不到按钮：${label}`);
  return result;
}

function click(target: HTMLElement) {
  act(() => target.click());
}
function hover(target: HTMLElement, enters: boolean) {
  act(() =>
    target.dispatchEvent(
      new MouseEvent(enters ? "mouseover" : "mouseout", {
        bubbles: true,
        relatedTarget: document.body,
      }),
    ),
  );
}

function row(rowId: number, data: Record<string, unknown>): ConversationRow {
  return conversationRowSchema.parse({
    rowId,
    turnId: "release",
    createdAt: 100,
    createdAtSeq: rowId,
    ...data,
  });
}

function tool(rowId: number, toolName: string, input?: unknown) {
  return row(rowId, {
    kind: "toolCall",
    toolCallId: `tool-${rowId}`,
    toolName,
    status: "success",
    inputText: "",
    input,
  });
}

function child(rowId: number, parent: string, subagentType: string, turnId = "release") {
  return row(rowId, {
    kind: "subagent",
    turnId,
    parentToolCallId: parent,
    subagentType,
    status: "success",
    summaryText: "已检查",
  });
}

function Timeline({
  rows,
  children,
  onAdd,
  session = SESSION,
  enabled = true,
  workspace,
}: {
  rows: readonly ConversationRow[];
  children: ReactNode;
  onAdd: (reference: ConversationSelectionReference) => void;
  session?: string;
  enabled?: boolean;
  workspace?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} data-timeline>
      <div data-v4-timeline-message-layer="true">{children}</div>
      <ConversationSelectionTooltip
        rootRef={root}
        rows={rows}
        sourceSessionId={session}
        enabled={enabled}
        {...(workspace === undefined ? {} : { annotationWorkspaceKey: workspace })}
        onAddToCurrentTask={onAdd}
      />
    </div>
  );
}

function message(id: number, content: ReactNode) {
  return (
    <div key={id} data-row-id={id}>
      <p data-conversation-selectable>{content}</p>
    </div>
  );
}

function region(root: ParentNode, rowId: number) {
  return element(root, `[data-row-id="${rowId}"] ${SELECTABLE}`);
}

function select(
  eventTarget: HTMLElement,
  start: Node,
  startOffset: number,
  end: Node,
  endOffset: number,
) {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  act(() => eventTarget.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
  flushFrame();
}

function selectContents(eventTarget: HTMLElement, target: Node) {
  select(eventTarget, target, 0, target, target.childNodes.length);
}

function reference(
  id: string,
  text: string,
  start: number,
  extra: Partial<MessageSelectionReference> = {},
): MessageSelectionReference {
  return {
    id,
    text,
    sourceSessionId: SESSION,
    sourceRowId: 1,
    contentType: "assistant",
    anchor: { regionIndex: 0, start, end: start + text.length },
    ...extra,
  };
}

function localized(node: ReactNode) {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

describe("对话选区操作", () => {
  it("把有嵌套样式的原文、精确重复位置和每种来源送入当前任务", () => {
    const rows = [
      row(1, { kind: "userInput", origin: "realUser", text: "上线" }),
      row(2, { kind: "assistantText", state: "complete", text: "上线 / 上线" }),
      row(3, { kind: "reasoning", state: "complete", text: "先验收" }),
      tool(4, "vibe_spawn", { subagent_type: "输入默认类型" }),
      child(5, "tool-4", "其他轮次", "old-release"),
      child(6, "other-tool", "其他工具"),
      child(7, "tool-4", "验收员"),
      tool(8, "Task", { subagent_type: "发布员" }),
      tool(9, "subagent", { subagent_type: "" }),
      tool(10, "Read", { subagent_type: "不是子代理" }),
    ];
    const expected: Array<[number, MessageSelectionReference["contentType"], string, string?]> = [
      [1, "user", "上线"],
      [2, "assistant", "上线"],
      [3, "reasoning", "先验收"],
      [4, "tool", "验收摘要", "验收员"],
      [8, "tool", "发布摘要", "发布员"],
      [9, "tool", "无来源摘要"],
      [10, "tool", "文档内容"],
    ];
    const onAdd = vi.fn<(ref: ConversationSelectionReference) => void>();
    const view = render(
      localized(
        <Timeline rows={rows} onAdd={onAdd}>
          {expected.map(([id, , text]) =>
            message(
              id,
              id === 2 ? (
                <>
                  上线 / <strong>{text}</strong>
                </>
              ) : (
                text
              ),
            ),
          )}
        </Timeline>,
      ),
    );
    const root = element(view.container, "[data-timeline]");
    for (const [id, contentType, text, agent] of expected) {
      const selectable = region(root, id);
      if (id === 2) {
        const repeated = element(selectable, "strong").firstChild!;
        select(root, repeated, 0, repeated, text.length);
      } else selectContents(root, selectable);
      click(button("添加到当前任务"));
      const added = onAdd.mock.lastCall?.[0];
      const start = id === 2 ? "上线 / ".length : 0;
      expect(added).toMatchObject({
        sourceSessionId: SESSION,
        sourceRowId: id,
        contentType,
        text,
        anchor: { regionIndex: 0, start, end: start + text.length, rangeText: text },
      });
      expect(added?.agent).toBe(agent);
      expect(document.querySelector(MENU)).toBeNull();
    }
  });

  it("阻止跨行、跨可选区域、控件端点、时间线外及不可布局的选区，超长只提示且切换任务关闭旧操作", () => {
    const long = "字".repeat(CONVERSATION_SELECTION_MAX_TEXT_LENGTH);
    const rows = [
      row(1, { kind: "assistantText", state: "complete", text: long }),
      row(2, { kind: "assistantText", state: "complete", text: "另一条回复" }),
      child(3, "tool-1", "不支持作为来源"),
    ];
    const onAdd = vi.fn<(ref: ConversationSelectionReference) => void>();
    const screen = (session = SESSION, enabled = true) =>
      localized(
        <>
          <Timeline rows={rows} session={session} enabled={enabled} onAdd={onAdd}>
            <div data-row-id={1}>
              <div data-conversation-selectable>
                {long}
                <b>超</b>
                <button>表格控件</button>
              </div>
              <p data-conversation-selectable>另一区域</p>
            </div>
            {message(2, "另一条回复")}
            {message(3, "不支持作为来源")}
            {message(99, "未投影行")}
            <p data-outside-row>没有行包装</p>
          </Timeline>
          <div data-external data-row-id={2}>
            <p data-conversation-selectable>时间线外</p>
          </div>
        </>,
      );
    const view = render(screen());
    const root = element(view.container, "[data-timeline]");
    const primary = region(root, 1);
    const mainText = primary.firstChild!;
    const otherRegion = primary.nextElementSibling!;
    const second = region(root, 2);
    select(root, mainText, 0, mainText, long.length);
    expect(button("添加到当前任务")).toBeTruthy();
    view.rerender(screen("next-session"));
    expect(document.querySelector(MENU)).toBeNull();
    const overflow = element(primary, "b").firstChild!;
    select(root, mainText, 0, overflow, 1);
    expect(element(document, MENU).textContent).toContain("单条注释原文最多 8,000 个字符。");
    expect(element(document, MENU).querySelector("button")).toBeNull();

    select(root, mainText, long.length - 1, second, 1);
    expect(document.querySelector(MENU)).toBeNull();
    select(root, mainText, long.length - 1, otherRegion, 1);
    expect(document.querySelector(MENU)).toBeNull();
    const control = element(primary, "button").firstChild!;
    select(root, overflow, 0, control, 1);
    expect(document.querySelector(MENU)).toBeNull();
    for (const target of [
      region(root, 3),
      region(root, 99),
      element(root, "[data-outside-row]"),
      element(view.container, `[data-external] ${SELECTABLE}`),
    ]) {
      selectContents(root, target);
      expect(document.querySelector(MENU)).toBeNull();
    }
    select(root, second, 0, second, 0);
    expect(document.querySelector(MENU)).toBeNull();
    selectionRect = new DOMRect();
    selectContents(root, second);
    expect(document.querySelector(MENU)).toBeNull();
    selectionRect = new DOMRect(40, 90, 120, 18);
    view.rerender(screen("next-session", false));
    selectContents(root, second);
    expect(document.querySelector(MENU)).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe("正文标记与引用 chip", () => {
  it("待发注释覆盖同位置的旧标记，列表与正文双向悬停；移除并补位后恢复最新已发标记", () => {
    const once = reference("older", "重复", 0);
    const newer = reference("newer", "重复", 0, { comment: "最新版" });
    const sentOther = reference("earlier-position", "旧记录", 3);
    const sentForeign = reference("sent-other-session", "尾部", 11, { sourceSessionId: "other" });
    const draft = reference("draft", "重复", 0, { comment: "  请验收  " });
    const quote = reference("quote", "重复", 8, { contentType: "tool", agent: "验收员" });
    const markdown: ConversationSelectionReference = {
      id: "file",
      text: "参见步骤",
      contentType: "markdown",
      sourceKey: "guide",
      sourceTitle: "发布手册",
    };
    const unanchored = {
      id: "old-client",
      text: "旧端保存的选区",
      sourceSessionId: SESSION,
      sourceRowId: 1,
      contentType: "user",
    } as const;
    const foreign = reference("other-draft-session", "尾部", 11, { sourceSessionId: "other" });
    recordSentConversationSelections(SESSION, WORKSPACE, [once, sentOther, newer, sentForeign]);
    const initial = [draft, markdown, quote, unanchored, foreign];
    setConversationSelectionReferenceScope(SESSION, WORKSPACE, initial);
    const rows = [
      row(1, { kind: "assistantText", state: "complete", text: "重复 /旧记录 重复 尾部" }),
    ];
    const body = "重复 旧记录  重复 尾部";
    function screen(references: readonly ConversationSelectionReference[], workspace?: string) {
      return localized(
        <>
          <Timeline
            rows={rows}
            {...(workspace === undefined ? {} : { workspace })}
            onAdd={() => {}}
          >
            {message(1, body)}
          </Timeline>
          <ConversationSelectionReferenceChip
            references={references}
            numbered
            onRemove={(id) => {
              removeConversationSelectionReferenceFromScope(SESSION, WORKSPACE, id);
              view.rerender(
                screen(
                  references.filter((entry) => entry.id !== id),
                  workspace,
                ),
              );
            }}
            onRemoveAll={() => {
              setConversationSelectionReferenceScope(SESSION, WORKSPACE, []);
              view.rerender(screen([], workspace));
            }}
          />
        </>,
      );
    }
    const view = render(screen(initial));
    expect(view.container.querySelector(MARKS)).toBeNull();
    view.rerender(screen(initial, WORKSPACE));
    const marks = () =>
      [...element(view.container, MARKS).querySelectorAll("[data-annotation-mark]")].map((mark) => [
        mark.getAttribute("data-annotation-mark"),
        mark.textContent,
      ]);
    expect(marks()).toEqual([
      ["sent:earlier-position", "1"],
      ["draft", "1"],
      ["quote", "3"],
    ]);
    click(button("5 条注释"));
    expect(document.body.textContent).toContain("下一条消息将携带 5 条注释");
    expect(document.body.textContent).toContain("编号对应正文");
    expect(document.body.textContent).toContain("发布手册");
    expect(document.body.textContent).toContain("工具结果 · #1 · 验收员");
    const comment = element(document, "[data-conversation-selection-comment]");
    expect(comment.textContent).toBe("请验收");
    expect(element(document, '[title="重复"]').textContent).toBe("重复");
    const chipRow = comment.parentElement!.parentElement!;
    const bubble = element(view.container, '[data-annotation-mark-id="draft"]');
    hover(bubble, true);
    expect(chipRow.classList.contains("bg-menu-hover")).toBe(true);
    hover(bubble, false);
    expect(chipRow.classList.contains("bg-menu-hover")).toBe(false);
    hover(chipRow, true);
    expect(
      element(view.container, '[data-annotation-mark="draft"] > div').classList.contains(
        "bg-icon-blue/15",
      ),
    ).toBe(true);
    hover(chipRow, false);
    expect(
      element(view.container, '[data-annotation-mark="draft"] > div').classList.contains(
        "bg-icon-blue/15",
      ),
    ).toBe(false);

    click(element(chipRow, '[aria-label="删除注释"]'));
    expect(marks()).toEqual([
      ["sent:earlier-position", "1"],
      ["sent:newer", "2"],
      ["quote", "2"],
    ]);
    expect(document.body.textContent).toContain("下一条消息将携带 4 条引用");
    expect(document.querySelector("[data-conversation-selection-comment]")).toBeNull();
    click(button("移除全部引用"));
    expect(
      view.container.querySelector("[data-conversation-selection-reference-count]"),
    ).toBeNull();
    expect(marks()).toEqual([
      ["sent:earlier-position", "1"],
      ["sent:newer", "2"],
    ]);
  });

  it("单文件 pill 显示跨平台文件名；历史混合引用保留完整路径、署名、时间及匿名来源，不提供逐条删除", async () => {
    const time = "2026-01-04T13:06:00Z";
    const file = {
      text: "说明原文",
      path: "D:\\工作区\\文档/发布.md",
      senderName: "值班同事",
      sentAt: time,
    };
    const anonymous = { text: "检查已完成", senderId: "0123456789abcdefghijk", agent: "检查员" };
    const timestampOnly = { text: "后续确认", sentAt: time };
    const view = render(
      localized(<ConversationSelectionReferenceChip references={[file]} contentAlign="end" />),
    );
    expect(element(view.container, '[role="button"]').getAttribute("aria-label")).toBe(
      "发布.md · 引用",
    );
    view.rerender(
      localized(
        <ConversationSelectionReferenceChip references={[file, anonymous, timestampOnly]} />,
      ),
    );
    const trigger = element(view.container, '[role="button"]');
    expect(trigger.getAttribute("aria-label")).toBe("3 条引用");
    vi.useFakeTimers();
    try {
      act(() => trigger.focus());
      await act(async () => vi.runOnlyPendingTimersAsync());
    } finally {
      vi.useRealTimers();
    }
    const details = element(document, '[title="说明原文"]').parentElement!;
    expect(details.textContent).toContain(file.path);
    expect(details.textContent).toContain(
      `值班同事 · ${new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`,
    );
    const agentDetails = element(document, '[title="检查已完成"]').parentElement!;
    expect(agentDetails.textContent).toContain("01234567…hijk");
    expect(agentDetails.textContent).toContain("检查员");
    expect(element(document, '[title="后续确认"]').parentElement?.textContent).toContain("·");
    expect(document.querySelector('[aria-label="移除引用"]')).toBeNull();
    expect(document.querySelector("[data-annotation-number-variant]")).toBeNull();
  });

  it("布局随真实文字范围、重排、流式变化及消息层卸载而更新，已发气泡不可交互", async () => {
    let x = 110;
    let top = 64;
    rectsForRange = (range) =>
      range.toString() === "第二段"
        ? [
            new DOMRect(x + 60, top + 19, 20, 10),
            new DOMRect(x, top, 45, 10),
            new DOMRect(x, top, 80, 32),
            new DOMRect(x, top, 0, 10),
          ]
        : range.toString() === "第一段"
          ? [new DOMRect(x, top, 36, 10)]
          : [];
    let notifyResize: ResizeObserverCallback | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          notifyResize = callback;
        }
        observe() {}
        disconnect() {
          notifyResize = undefined;
        }
      },
    );
    const items: AnnotationMarkItem[] = [
      {
        id: "comment",
        number: 1,
        variant: "comment",
        rowId: 1,
        text: "第二段",
        anchor: { regionIndex: 0, start: 4, end: 7 },
      },
      {
        id: "sent-quote",
        number: 2,
        variant: "sent-quote",
        rowId: 1,
        text: "第一段",
        anchor: { regionIndex: 0, start: 0, end: 3 },
      },
      {
        id: "wrong-text",
        number: 3,
        variant: "quote",
        rowId: 1,
        text: "不同段",
        anchor: { regionIndex: 0, start: 0, end: 3 },
      },
      {
        id: "unmounted",
        number: 4,
        variant: "quote",
        rowId: 90,
        text: "第二段",
        anchor: { regionIndex: 0, start: 4, end: 7 },
      },
      {
        id: "unmeasurable",
        number: 5,
        variant: "quote",
        rowId: 1,
        text: "无尺寸",
        anchor: { regionIndex: 1, start: 0, end: 3 },
      },
    ];
    const onHover = vi.fn<(id: string | null) => void>();
    function Layer({ hoveredId }: { hoveredId: string | null }) {
      const root = useRef<HTMLDivElement>(null);
      return (
        <>
          <div ref={root}>
            <div
              data-v4-timeline-message-layer="true"
              ref={(node) => {
                if (node) node.getBoundingClientRect = () => new DOMRect(100, 50, 400, 200);
              }}
            >
              <div data-row-id="1">
                <p data-conversation-selectable>
                  第一段 <b>第二段</b>
                </p>
                <p data-conversation-selectable>无尺寸</p>
              </div>
            </div>
          </div>
          <ConversationAnnotationMarks
            rootRef={root}
            items={items}
            hoveredId={hoveredId}
            onHover={onHover}
          />
        </>
      );
    }
    const view = render(<Layer hoveredId="sent-quote" />);
    const overlay = element(view.container, MARKS);
    expect(overlay.parentElement?.matches("[data-v4-timeline-message-layer]")).toBe(true);
    const current = element(overlay, '[data-annotation-mark="comment"]');
    const sent = element(overlay, '[data-annotation-mark="sent-quote"]');
    const lines = () => [...current.querySelectorAll<HTMLElement>(":scope > div")];
    const coordinates = () =>
      lines().map(({ style }) => [style.left, style.top, style.width, style.height]);
    const bubble = element(current, '[role="img"]');
    expect(coordinates()).toEqual([
      ["10px", "14px", "45px", "10px"],
      ["70px", "33px", "20px", "10px"],
    ]);
    expect(bubble.getAttribute("aria-label")).toBe("1");
    expect([bubble.style.left, bubble.style.top]).toEqual(["91px", "27px"]);
    expect(lines()[0]?.firstElementChild?.classList.contains("border-solid")).toBe(true);
    expect(element(sent, ".border-dotted").classList.contains("border-foreground-subtlest")).toBe(
      true,
    );
    expect(element(sent, '[data-annotation-number-variant="sent-quote"]').textContent).toBe("2");
    expect(sent.querySelector('[role="img"], .bg-icon-blue\\/15')).toBeNull();
    expect(overlay.querySelectorAll("[data-annotation-mark]")).toHaveLength(2);
    hover(bubble, true);
    hover(bubble, false);
    expect(onHover.mock.calls).toEqual([["comment"], [null]]);
    view.rerender(<Layer hoveredId="comment" />);
    expect(lines().every((line) => line.classList.contains("bg-icon-blue/15"))).toBe(true);

    x += 8;
    top += 4;
    act(() => {
      notifyResize?.([], {} as ResizeObserver);
      window.dispatchEvent(new Event("resize"));
    });
    flushFrame();
    expect(coordinates()).toEqual([
      ["18px", "18px", "45px", "10px"],
      ["78px", "37px", "20px", "10px"],
    ]);
    act(() => window.dispatchEvent(new Event("resize")));
    flushFrame();
    expect(element(current, '[role="img"]')).toBe(bubble);

    const text = element(view.container, "b").firstChild as Text;
    await act(async () => {
      text.data = "已改变";
    });
    flushFrame();
    expect(overlay.querySelector('[data-annotation-mark="comment"]')).toBeNull();
    expect(overlay.contains(sent)).toBe(true);
    await act(async () => {
      text.data = "第二段";
    });
    flushFrame();
    expect(overlay.querySelector('[data-annotation-mark="comment"]')).not.toBeNull();
    const host = overlay.parentElement!;
    await act(async () => host.remove());
    flushFrame();
    expect(view.container.querySelector(MARKS)).toBeNull();
    await act(async () => element(view.container, ":scope > div").append(host));
    flushFrame();
    expect(element(view.container, MARKS).querySelectorAll("[data-annotation-mark]")).toHaveLength(
      2,
    );
    act(() => window.dispatchEvent(new Event("resize")));
    view.unmount();
    flushFrame();
    expect(document.querySelector(MARKS)).toBeNull();
  });
});
