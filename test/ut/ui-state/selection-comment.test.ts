// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  describeSelectionTextAnchor,
  getSelectionLineRects,
  normalizeSelectionText,
  resolveSelectionTextAnchor,
} from "../../../packages/ui/src/selection-comment/textAnchor.js";
import { deleteConversationAnnotationWithUndo } from "../../../packages/ui/src/selection-comment/annotationActions.js";
import {
  getConversationSelectionReferenceScope,
  setConversationSelectionReferenceScope,
  type ConversationSelectionReference,
  type MessageSelectionReference,
} from "../../../packages/ui/src/lib/conversationSelectionReference.js";

const toastMock = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui/toast.js", () => ({ toast: toastMock }));

interface ToastCallOptions {
  variant?: string;
  durationMs?: number;
  actionLabel?: string;
  dedupeKey?: string;
  onAction: () => void;
}

/** The toast double is ours, so its call shape is known: read it through one typed seam. */
function toastCall(index: number): { message: string; options: ToastCallOptions } {
  const call: unknown = toastMock.mock.calls[index];
  const [message, options] = call as [string, ToastCallOptions];
  return { message, options };
}

function reference(
  overrides: Partial<MessageSelectionReference> = {},
): ConversationSelectionReference {
  const ref: MessageSelectionReference = {
    id: "ref-1",
    sourceSessionId: "session-1",
    sourceRowId: 7,
    contentType: "assistant",
    text: "被选中的文字",
    ...overrides,
  };
  return ref;
}

/** Two selectable regions; region 2 has three text nodes: "hello " | "world 选区" | "！". */
function buildRow(): { row: HTMLDivElement; regionTexts: Text[] } {
  const row = document.createElement("div");
  row.innerHTML =
    `<div data-conversation-selectable>甲乙丙</div>` +
    `<div data-conversation-selectable><span>hello </span><span>world 选区</span>！</div>` +
    `<div>不可选区域</div>`;
  document.body.append(row);
  const second = row.querySelectorAll("[data-conversation-selectable]")[1]!;
  const texts: Text[] = [];
  const walker = document.createTreeWalker(second, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  return { row, regionTexts: texts };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("normalizeSelectionText", () => {
  it("removes every whitespace run, including newlines, tabs and NBSP", () => {
    expect(normalizeSelectionText(" a\nb\tc\r\nd\u00a0e ")).toBe("abcde");
    expect(normalizeSelectionText("")).toBe("");
    expect(normalizeSelectionText("没有空白")).toBe("没有空白");
  });
});

describe("describe/resolve selection text anchor", () => {
  it("describes a selection spanning text nodes by region index and concatenated offsets", () => {
    const { row, regionTexts } = buildRow();
    const range = document.createRange();
    range.setStart(regionTexts[0]!, 2);
    range.setEnd(regionTexts[1]!, 2);
    expect(describeSelectionTextAnchor(range, row)).toEqual({
      regionIndex: 1,
      start: 2,
      end: 8,
      rangeText: "llowo",
    });
  });

  it("resolves the anchor on a rebuilt identical row and honors the stored rangeText over the expected text", () => {
    const first = buildRow();
    const range = document.createRange();
    range.setStart(first.regionTexts[0]!, 2);
    range.setEnd(first.regionTexts[1]!, 2);
    const anchor = describeSelectionTextAnchor(range, first.row)!;

    const rebuilt = buildRow();
    // expectedText 与锚点文字不一致，但锚点自带 rangeText 时以锚点为准。
    const restored = resolveSelectionTextAnchor(rebuilt.row, anchor, "完全无关的期望");
    expect(restored?.toString()).toBe("llo wo");
  });

  it("falls back to the normalized expected text when the anchor carries no rangeText", () => {
    const { row } = buildRow();
    const anchor = { regionIndex: 1, start: 2, end: 8 };
    expect(resolveSelectionTextAnchor(row, anchor, "llo\nwo")?.toString()).toBe("llo wo");
    expect(resolveSelectionTextAnchor(row, anchor, "hello")).toBeNull();
  });

  it("fails closed (null) when the underlying text changed, the region is gone, or offsets run past the text", () => {
    const { row } = buildRow();
    const anchor = { regionIndex: 1, start: 2, end: 8, rangeText: "llowo" };
    // 同一偏移处文字被改写：宁可不画标记，也不能画到别的内容上。
    const region = row.querySelectorAll("[data-conversation-selectable]")[1]!;
    region.textContent = "完全改写过的内容文本";
    expect(resolveSelectionTextAnchor(row, anchor, "x")).toBeNull();

    const fresh = buildRow().row;
    expect(resolveSelectionTextAnchor(fresh, { ...anchor, regionIndex: 9 }, "x")).toBeNull();
    expect(resolveSelectionTextAnchor(fresh, { ...anchor, start: 999, end: 1000 }, "x")).toBeNull();
    expect(resolveSelectionTextAnchor(fresh, { ...anchor, start: 0, end: 999 }, "x")).toBeNull();
  });

  it("refuses selections outside a selectable region, crossing regions, or with zero length", () => {
    const { row, regionTexts } = buildRow();
    const plain = row.lastElementChild!.firstChild as Text;

    const outside = document.createRange();
    outside.setStart(plain, 0);
    outside.setEnd(plain, 2);
    expect(describeSelectionTextAnchor(outside, row)).toBeNull();

    const crossing = document.createRange();
    crossing.setStart(regionTexts[0]!, 1);
    crossing.setEnd(plain, 1);
    expect(describeSelectionTextAnchor(crossing, row)).toBeNull();

    const empty = document.createRange();
    empty.setStart(regionTexts[0]!, 2);
    empty.setEnd(regionTexts[0]!, 2);
    expect(describeSelectionTextAnchor(empty, row)).toBeNull();
  });

  it("accepts element-node endpoints by converting them to preceding text length", () => {
    const { row } = buildRow();
    const region = row.querySelectorAll("[data-conversation-selectable]")[1]!;
    const range = document.createRange();
    // 第 1 个子节点之前 = 第一个 span 的全部文本（"hello " 共 6 个字符）之后。
    range.setStart(region, 1);
    range.setEnd(regionTextsOf(region)[1]!, 2);
    expect(describeSelectionTextAnchor(range, row)).toEqual({
      regionIndex: 1,
      start: 6,
      end: 8,
      rangeText: "wo",
    });
  });
});

function regionTextsOf(region: Element): Text[] {
  const texts: Text[] = [];
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  return texts;
}

describe("getSelectionLineRects", () => {
  const rect = (left: number, top: number, width: number, height: number) => ({
    left,
    right: left + width,
    top,
    bottom: top + height,
    width,
    height,
  });
  const rangeOf = (rects: ReturnType<typeof rect>[]): Range => {
    // Duck-typed stand-in: getSelectionLineRects only reads getClientRects().
    const fakeRange: unknown = { getClientRects: () => rects };
    return fakeRange as Range;
  };

  it("drops hairline/zero rects, discards tall border boxes, and sorts top-to-bottom then left-to-right", () => {
    const result = getSelectionLineRects(
      rangeOf([
        rect(50, 40, 100, 20),
        rect(10, 40, 30, 20),
        rect(0, 0, 500, 200), // 整块容器 border box：高度远超文字行，应剔除
        rect(5, 10, 0, 20), // 零宽
        rect(5, 10, 80, 0.4), // 近零高
        rect(20, 10, 90, 20),
      ]),
    );
    expect(result).toEqual([
      { left: 20, right: 110, top: 10, bottom: 30 },
      { left: 10, right: 40, top: 40, bottom: 60 },
      { left: 50, right: 150, top: 40, bottom: 60 },
    ]);
  });

  it("returns [] when every rect is degenerate", () => {
    expect(getSelectionLineRects(rangeOf([rect(0, 0, 0, 0), rect(1, 1, 0.5, 30)]))).toEqual([]);
    expect(getSelectionLineRects(rangeOf([]))).toEqual([]);
  });
});

describe("deleteConversationAnnotationWithUndo", () => {
  const formatMessage = (id: string) => `msg:${id}`;

  beforeEach(() => {
    toastMock.mockClear();
  });

  function seed(workspaceKey: string, refs: ConversationSelectionReference[]): void {
    setConversationSelectionReferenceScope("session-1", workspaceKey, refs);
  }

  function idsIn(workspaceKey: string): string[] {
    return getConversationSelectionReferenceScope("session-1", workspaceKey).map((ref) => ref.id);
  }

  it("deletes from the shared scope and its toast action restores the annotation at its original position", () => {
    const ws = "ws-delete-restore";
    seed(ws, [
      reference({ id: "keep-1", text: "第一段" }),
      reference({ id: "target", text: "被删的段", sourceRowId: 8 }),
      reference({ id: "keep-2", text: "第三段", sourceRowId: 9 }),
    ]);

    deleteConversationAnnotationWithUndo({
      sessionId: "session-1",
      workspaceKey: ws,
      id: "target",
      formatMessage,
    });

    expect(idsIn(ws)).toEqual(["keep-1", "keep-2"]);
    expect(toastMock).toHaveBeenCalledTimes(1);
    const { message, options } = toastCall(0);
    expect(message).toBe("msg:chat.selections.commentDeleted");
    expect(options.variant).toBe("info");
    expect(options.durationMs).toBe(6000);
    expect(options.actionLabel).toBe("msg:chat.selections.commentUndo");
    expect(options.dedupeKey).toBe(
      "conversation-annotation-delete:ws-delete-restore:session-1:target",
    );

    options.onAction();
    expect(idsIn(ws)).toEqual(["keep-1", "target", "keep-2"]);
  });

  it("does nothing (and shows no toast) when the annotation is already gone", () => {
    const ws = "ws-delete-missing";
    seed(ws, [reference({ id: "only" })]);
    deleteConversationAnnotationWithUndo({
      sessionId: "session-1",
      workspaceKey: ws,
      id: "already-gone",
      formatMessage,
    });
    expect(idsIn(ws)).toEqual(["only"]);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("undo gives up with a limit warning instead of evicting newer annotations when the scope filled up", () => {
    const ws = "ws-delete-full";
    seed(ws, [reference({ id: "target", text: "原注释" })]);
    deleteConversationAnnotationWithUndo({
      sessionId: "session-1",
      workspaceKey: ws,
      id: "target",
      formatMessage,
    });
    const onAction = toastCall(0).options.onAction;

    const fillers = Array.from({ length: 8 }, (_, index) =>
      reference({ id: `filler-${index}`, text: `新注释 ${index}`, sourceRowId: 100 + index }),
    );
    seed(ws, fillers);
    onAction();

    expect(idsIn(ws)).toEqual(fillers.map((ref) => ref.id));
    expect(toastMock).toHaveBeenCalledTimes(2);
    const { message, options } = toastCall(1);
    expect(message).toBe("msg:chat.selections.limit.count");
    expect(options.variant).toBe("warning");
  });

  it("undo merges the original comment back when the same text was re-selected without one during the window", () => {
    const ws = "ws-delete-merge";
    seed(ws, [
      reference({ id: "with-comment", text: "同一段文字", comment: "原始批注" }),
      reference({ id: "sibling", text: "另一段", sourceRowId: 11 }),
    ]);
    deleteConversationAnnotationWithUndo({
      sessionId: "session-1",
      workspaceKey: ws,
      id: "with-comment",
      formatMessage,
    });
    const onAction = toastCall(0).options.onAction;

    // 撤销窗口内对同一段重新加了无批注引用：恢复必须把原批注合并进去，而不是静默丢失或生成两条。
    seed(ws, [
      reference({ id: "readded", text: "同一段文字" }),
      reference({ id: "sibling", text: "另一段", sourceRowId: 11 }),
    ]);
    onAction();

    const scope = getConversationSelectionReferenceScope("session-1", ws);
    expect(scope).toHaveLength(2);
    expect(scope[0]).toMatchObject({ text: "同一段文字", comment: "原始批注" });
    expect(scope[1]?.id).toBe("sibling");
  });
});
