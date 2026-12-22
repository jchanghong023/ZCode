// @vitest-environment jsdom
import { act, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  CodeViewer,
  findCodeViewerLineElement,
} from "../../../packages/ui/src/components/ui/code-viewer.js";
import { render } from "../support/render.js";

const code = "const first = 1;\nconst second = 2;\nconst third = 3;";
const file = { code, language: "typescript", firstLineNumber: 41, enableSyntaxHighlighting: false };

beforeEach(() => {
  if (typeof ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function required<T>(node: T | null | undefined): T {
  if (node == null) throw new Error("Expected a rendered code viewer target");
  return node;
}

async function gutter(root: HTMLElement, row: number) {
  return vi.waitFor(() => {
    const line = required(findCodeViewerLineElement(root, row));
    const shadow = line.getRootNode();
    if (!(shadow instanceof ShadowRoot)) throw new Error("Expected the native code renderer");
    return required(shadow.querySelector<HTMLElement>(`[data-column-number="${row}"]`));
  });
}

function pointer(node: Element, type: string) {
  node.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
    }),
  );
}

function select(from: Element, to = from) {
  act(() => {
    pointer(from, "pointerdown");
    if (from !== to) pointer(to, "pointermove");
    pointer(to, "pointerup");
  });
}

function draft(container: HTMLElement) {
  return required(container.querySelector<HTMLTextAreaElement>("textarea"));
}

function input(field: HTMLTextAreaElement, value: string) {
  const setter = required(
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set,
  );
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
}

function keydown(field: HTMLTextAreaElement, key: string, modifiers?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  act(() => {
    field.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("Code viewer review interactions", () => {
  it("submits a reverse line drag in document coordinates and keeps plain Enter available for editing", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
    const submit = vi.fn();
    const { container } = render(
      <CodeViewer {...file} enableLineSelection onSubmitCodeComment={submit} />,
    );
    const first = await gutter(container, 1);
    const second = await gutter(container, 2);
    select(second, first);

    const field = draft(container);
    expect(container.textContent).toContain("Lines 41-42");
    expect(document.activeElement).toBe(field);
    input(field, "  Explain the ordering\nwith an example.  ");
    expect(keydown(field, "Enter")).toBe(false);
    expect(keydown(field, "Enter", { metaKey: true })).toBe(false);
    expect(submit).not.toHaveBeenCalled();

    expect(keydown(field, "Enter", { ctrlKey: true })).toBe(true);
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      range: { startLine: 41, endLine: 42 },
      selectedText: "const first = 1;\nconst second = 2;",
      comment: "Explain the ordering\nwith an example.",
    });
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("labels the hover-created gutter action, keeps a whitespace-only line from submitting, and clears a cancelled draft", async () => {
    const submit = vi.fn();
    const label = "Start a review on this line";
    const { container } = render(
      <CodeViewer
        {...file}
        code={"const first = 1;\n   \nconst third = 3;"}
        enableGutterUtility
        labels={{ addCommentTooltip: label, submitComment: "Publish review" }}
        onSubmitCodeComment={submit}
      />,
    );
    const addOn = async (row: number) => {
      const number = await gutter(container, row);
      act(() => pointer(number, "pointermove"));
      return vi.waitFor(() =>
        required(number.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)),
      );
    };
    select(await addOn(2));
    const whitespaceDraft = draft(container);
    expect(container.textContent).toContain("Line 42");
    input(whitespaceDraft, "Not an actionable selection");
    const publish = required(
      container.querySelector<HTMLButtonElement>('button[aria-label^="Publish review"]'),
    );
    act(() => publish.click());
    expect(submit).not.toHaveBeenCalled();
    expect(whitespaceDraft.value).toBe("Not an actionable selection");

    expect(keydown(whitespaceDraft, "Escape")).toBe(true);
    expect(container.querySelector("textarea")).toBeNull();
    select(await addOn(3));
    expect(draft(container).value).toBe("");
    expect(container.textContent).toContain("Line 43");
    act(() =>
      required(
        container.querySelector<HTMLButtonElement>('button[aria-label="Cancel (Esc)"]'),
      ).click(),
    );
    expect(container.querySelector("textarea")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("opens no draft when the viewer has no review permission, even with both interaction options enabled", async () => {
    const { container } = render(<CodeViewer {...file} enableGutterUtility enableLineSelection />);
    const first = await gutter(container, 1);
    const second = await gutter(container, 2);
    act(() => pointer(first, "pointermove"));
    expect(first.querySelector("button")).toBeNull();
    select(first, second);
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("does not open a draft when deselecting a focused line, and still accepts a fresh selection", async () => {
    const submit = vi.fn();
    const { container } = render(
      <CodeViewer
        {...file}
        focusedRange={{ startLine: 41, endLine: 41 }}
        enableLineSelection
        onSubmitCodeComment={submit}
      />,
    );
    const first = await gutter(container, 1);
    const second = await gutter(container, 2);
    await vi.waitFor(() => expect(first.hasAttribute("data-selected-line")).toBe(true));
    select(first);
    expect(container.querySelector("textarea")).toBeNull();

    select(second);
    expect(draft(container).value).toBe("");
    expect(container.textContent).toContain("Line 42");
  });

  it("centres a requested line, then reveals its attached review without changing horizontal scroll", async () => {
    const onDeleteCodeComment = vi.fn();
    const scrollContainerRef = createRef<HTMLDivElement>();
    const comment = {
      id: "review-42",
      startLine: 42,
      endLine: 42,
      comment: "Review the initial state",
      sourceTitle: "script.ts",
      selectedText: "const second = 2;",
    };
    const old = {
      ...comment,
      id: "review-35",
      startLine: 35,
      endLine: 35,
      comment: "Outside the excerpt",
    };
    const props = { ...file, comments: [old, comment], scrollContainerRef, onDeleteCodeComment };
    const { container, rerender, unmount } = render(<CodeViewer {...props} />);
    const scroll = required(scrollContainerRef.current);
    await gutter(container, 2);
    const line = required(findCodeViewerLineElement(container, 2));
    const annotation = required(container.querySelector('[data-code-comment-id="review-42"]'));
    expect(line.textContent).toBe("const second = 2;");
    expect(annotation.textContent).toContain(comment.comment);
    expect(container.textContent).not.toContain(old.comment);

    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 300, 100));
    vi.spyOn(line, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 210, 240, 20));
    vi.spyOn(annotation, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 215, 280, 65));
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 100 });
    scroll.scrollTop = 20;
    scroll.scrollLeft = 65;
    const focusedRange = { startLine: 42, endLine: 42 };
    rerender(<CodeViewer {...props} focusedRange={focusedRange} focusRequestId="only-a-line" />);
    await vi.waitFor(() => expect(scroll.scrollTop).toBe(90));
    expect(scroll.scrollLeft).toBe(65);

    rerender(<CodeViewer {...props} focusedRange={focusedRange} focusRequestId={comment.id} />);
    await vi.waitFor(() => expect(scroll.scrollTop).toBe(182));
    expect(scroll.scrollLeft).toBe(65);
    act(() =>
      required(
        annotation.querySelector<HTMLButtonElement>('button[aria-label="Delete comment"]'),
      ).click(),
    );
    expect(onDeleteCodeComment).toHaveBeenCalledExactlyOnceWith(comment.id);

    const callbackRef = vi.fn<(node: HTMLDivElement | null) => void>();
    rerender(<CodeViewer {...props} scrollContainerRef={callbackRef} />);
    expect(scrollContainerRef.current).toBeNull();
    expect(callbackRef).toHaveBeenLastCalledWith(scroll);
    unmount();
    expect(callbackRef).toHaveBeenLastCalledWith(null);
  });
});
