// @vitest-environment jsdom
import { act, type MutableRefObject } from "react";
import type * as ReactModule from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";

function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ZCodeIntlProvider>
      <TooltipProvider>{children}</TooltipProvider>
    </ZCodeIntlProvider>
  );
}
import { render } from "../support/render.js";

vi.mock("@/LexicalChatInput.js", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  interface Handle {
    getMarkdown: () => string;
    setText: (t: string) => void;
    focus: () => void;
  }
  function LexicalChatInput(props: Record<string, unknown>) {
    const [text, setTextState] = React.useState("");
    const textRef = React.useRef("");
    const areaRef = React.useRef<HTMLDivElement | null>(null);
    const apiRef = props.editorApiRef as MutableRefObject<Handle | null>;
    React.useEffect(() => {
      if (!apiRef) return;
      apiRef.current = {
        getMarkdown: () => textRef.current,
        setText: (t: string) => {
          textRef.current = t;
          setTextState(t);
        },
        focus: () => areaRef.current?.focus(),
      };
    }, [apiRef]);
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(
        "div",
        {
          ref: areaRef,
          contentEditable: !props.disabled,
          suppressContentEditableWarning: true,
          tabIndex: 0,
          role: "textbox",
          "aria-label": props.inputLabel as string,
          "data-testid": props.inputTestId as string,
          "data-placeholder": (props.placeholder as string | undefined) ?? "",
          "data-disabled": String(Boolean(props.disabled)),
          "data-submit-disabled": String(Boolean(props.submitDisabled)),
          onInput: (e: React.FormEvent<HTMLDivElement>) => {
            const v = e.currentTarget.textContent ?? "";
            textRef.current = v;
            (props.onChange as ((v: string) => void) | undefined)?.(v);
          },
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key === "Enter" && props.enterSubmits && !props.submitDisabled) {
              const submit = props.onSubmit as (value: string) => boolean | void;
              if (submit(textRef.current) !== false) {
                textRef.current = "";
                e.currentTarget.textContent = "";
                setTextState("");
              }
            }
          },
        },
        text,
      ),
      React.createElement(
        "button",
        {
          type: "button",
          "data-mock-modified-submit": "",
          onClick: () =>
            (props.onModifiedSubmit as ((v: string) => void) | undefined)?.(textRef.current),
        },
        "modified-submit",
      ),
    );
  }
  return { LexicalChatInput };
});

vi.mock("@/prompt-editor/ChatPromptActionMenu.js", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  function ChatPromptActionMenu(props: Record<string, unknown>) {
    return React.createElement("span", {
      "data-action-menu": "",
      "data-attachment-only": String(Boolean(props.attachmentOnly)),
      "data-disabled": String(Boolean(props.disabled)),
      "data-title": props.actionMenuTitle as string,
    });
  }
  return { ChatPromptActionMenu };
});

import { ChatPromptEditor } from "../../../packages/ui/src/prompt-editor/ChatPromptEditor.js";

function stubMatchMedia(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: coarse && query.includes("pointer: coarse"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
}

class ResizeStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

async function flushFrames() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

function editorEl(container: HTMLElement): HTMLDivElement {
  const el = container.querySelector<HTMLDivElement>('[role="textbox"]');
  if (!el) throw new Error(`editor not found: ${container.innerHTML.slice(0, 400)}`);
  return el;
}
function typeInto(el: HTMLDivElement, text: string) {
  act(() => {
    el.textContent = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function makeEditable(el: Element) {
  // jsdom does not implement isContentEditable for contentEditable elements.
  Object.defineProperty(el, "isContentEditable", { configurable: true, value: true });
}
function keydown(el: Element, key: string, init: KeyboardEventInit = {}) {
  makeEditable(el);
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

function mount(props: Partial<Parameters<typeof ChatPromptEditor>[0]> = {}) {
  const onSubmit = vi.fn(() => true);
  const view = render(
    <Providers>
      <ChatPromptEditor
        workspacePath="/ws"
        taskId="task-1"
        submitLabel="Send"
        onSubmit={onSubmit}
        {...props}
      />
    </Providers>,
  );
  return { ...view, onSubmit };
}

beforeEach(() => {
  stubMatchMedia(false);
  vi.stubGlobal("ResizeObserver", ResizeStub);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe("ChatPromptEditor input and submit", () => {
  it("renders placeholder, forwards typing to onChange and submits editor text via the send button", async () => {
    const onChange = vi.fn();
    const { container, onSubmit } = mount({ placeholder: "Ask anything", onChange });
    await flushFrames();
    const editor = editorEl(container);
    expect(editor.getAttribute("data-placeholder")).toBe("Ask anything");
    typeInto(editor, "hello world");
    expect(onChange).toHaveBeenCalledWith("hello world");
    const send = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(send?.getAttribute("aria-label")).toBe("Send");
    act(() => {
      send?.click();
    });
    expect(onSubmit).toHaveBeenCalledWith("hello world");
  });

  it("does not render the action menu without attachment or mention/slash buttons", async () => {
    const { container } = mount({});
    await flushFrames();
    expect(container.querySelector("[data-action-menu]")).toBeNull();
  });

  it("renders the action menu when mention button is shown and respects disabled state", async () => {
    const { container } = mount({
      showMentionButton: true,
      disabled: true,
      disabledReason: "locked",
    });
    await flushFrames();
    const menu = container.querySelector("[data-action-menu]");
    expect(menu).toBeTruthy();
    expect(menu?.getAttribute("data-disabled")).toBe("true");
    expect(editorEl(container).getAttribute("data-disabled")).toBe("true");
  });

  it("syncs initialValue into the editor once on mount but ignores later prop changes", async () => {
    const { container, rerender } = mount({ initialValue: "restored draft" });
    await flushFrames();
    await flushFrames();
    expect(editorEl(container).textContent).toBe("restored draft");
    act(() =>
      rerender(
        <Providers>
          <ChatPromptEditor
            workspacePath="/ws"
            taskId="t"
            submitLabel="Send"
            onSubmit={vi.fn()}
            initialValue="changed later"
          />
        </Providers>,
      ),
    );
    await flushFrames();
    expect(editorEl(container).textContent).toBe("restored draft");
  });

  it("does not sync initialValue when syncInitialValueOnMount is false", async () => {
    const { container } = mount({ initialValue: "no sync", syncInitialValueOnMount: false });
    await flushFrames();
    await flushFrames();
    expect(editorEl(container).textContent).not.toBe("no sync");
  });

  it("forwards modified-submit from the lexical layer to onModifiedSubmit", async () => {
    const onModifiedSubmit = vi.fn();
    const { container } = mount({ onModifiedSubmit });
    await flushFrames();
    typeInto(editorEl(container), "draft");
    act(() => {
      container.querySelector<HTMLButtonElement>("[data-mock-modified-submit]")?.click();
    });
    expect(onModifiedSubmit).toHaveBeenCalledWith("draft");
  });

  it("keeps a rejected Enter submission available to retry before clearing an accepted draft", () => {
    const onSubmit = vi
      .fn<(value: string) => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const { container } = mount({ onSubmit });
    const editor = editorEl(container);
    typeInto(editor, "retry this draft");
    keydown(editor, "Enter");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("retry this draft");
    expect(editor.textContent).toBe("retry this draft");
    keydown(editor, "Enter");
    expect(onSubmit).toHaveBeenLastCalledWith("retry this draft");
    expect(editor.textContent).toBe("");
  });

  it("manual-send mode leaves Enter alone but allows submission from a wrapping toolbar", () => {
    const onSelect = vi.fn();
    const { container, onSubmit } = mount({
      enterSubmits: false,
      wrapToolbar: true,
      attachmentOnlyMenu: true,
      attachmentAction: { label: "Upload", onSelect },
    });
    const editor = editorEl(container);
    expect(
      container.querySelector("[data-action-menu]")?.getAttribute("data-attachment-only"),
    ).toBe("true");
    typeInto(editor, "manual draft");
    keydown(editor, "Enter");
    expect(onSubmit).not.toHaveBeenCalled();
    const send = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!send) throw new Error("manual send button missing");
    act(() => {
      send.click();
    });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("manual draft");
  });
});

describe("ChatPromptEditor cancel, submit control and slots", () => {
  it("Escape cancels editing, but not while submitting", async () => {
    const onCancel = vi.fn();
    const a = mount({ onCancel, cancelLabel: "Cancel edit" });
    await flushFrames();
    keydown(editorEl(a.container), "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);

    const b = mount({ onCancel, cancelLabel: "Cancel edit", submitting: true });
    await flushFrames();
    keydown(editorEl(b.container), "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);
    const cancelBtn = b.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Cancel edit"]',
    );
    expect(cancelBtn?.disabled).toBe(true);
  });

  it("Escape inside a dialog does not cancel the inline edit", async () => {
    const onCancel = vi.fn();
    const { container } = mount({ onCancel, cancelLabel: "Cancel" });
    await flushFrames();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inner = document.createElement("span");
    dialog.appendChild(inner);
    editorEl(container).appendChild(dialog);
    keydown(inner, "Escape");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("non-Escape keys do not cancel", async () => {
    const onCancel = vi.fn();
    const { container } = mount({ onCancel, cancelLabel: "Cancel" });
    await flushFrames();
    keydown(editorEl(container), "a");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("renders cancel button only with both onCancel and cancelLabel, and between-action slot", async () => {
    const onCancel = vi.fn();
    const { container } = mount({
      onCancel,
      cancelLabel: "Discard",
      betweenCancelAndSubmitAction: <span data-between="">between</span>,
      topContent: <div data-top="">top</div>,
      leadingActions: <span data-leading="">leading</span>,
      inputLeadingContent: <span data-input-leading="">L</span>,
    });
    await flushFrames();
    expect(container.querySelector("[data-between]")?.textContent).toBe("between");
    expect(container.querySelector("[data-top]")?.textContent).toBe("top");
    expect(container.querySelector("[data-leading]")?.textContent).toBe("leading");
    expect(container.querySelector("[data-input-leading]")?.textContent).toBe("L");
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Discard"]')?.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("custom submitControl replaces the default submit button", async () => {
    const { container } = mount({
      submitControl: (
        <button type="button" data-custom-submit="">
          Go
        </button>
      ),
    });
    await flushFrames();
    expect(container.querySelector("[data-custom-submit]")?.textContent).toBe("Go");
    expect(container.querySelector('button[type="submit"]')).toBeNull();
  });

  it("submitDisabled disables the default send button; custom trigger container is used", async () => {
    const trigger = document.createElement("div");
    const { container } = mount({ submitDisabled: true, triggerPanelContainer: trigger });
    await flushFrames();
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      true,
    );
    // internal trigger container div is only rendered when no external container is given
    expect(container.querySelector(".bottom-full")).toBeNull();
  });

  it("notifies the mode-switch container ref with its span", async () => {
    const refCb = vi.fn();
    mount({ onModeSwitchContainerChange: refCb });
    await flushFrames();
    expect(refCb).toHaveBeenCalledWith(expect.any(HTMLSpanElement));
  });
});

describe("ChatPromptEditor predictions", () => {
  it("renders prediction buttons, hides placeholder, and clicking accepts the text and focuses", async () => {
    const { container } = mount({
      placeholder: "type here",
      composerPredictions: ["continue the essay", "summarize this"],
    });
    await flushFrames();
    const editor = editorEl(container);
    expect(editor.getAttribute("data-placeholder")).toBe("");
    const buttons = [...container.querySelectorAll<HTMLButtonElement>("button[title]")];
    expect(buttons.map((b) => b.title)).toEqual(["continue the essay", "summarize this"]);
    act(() => {
      buttons[1]!.click();
    });
    expect(editor.textContent).toBe("summarize this");
    expect(document.activeElement).toBe(editor);
  });

  it("ArrowRight accepts the first prediction only while the editor is empty", async () => {
    const { container } = mount({ composerPredictions: ["suggested text"] });
    await flushFrames();
    const editor = editorEl(container);
    keydown(editor, "ArrowRight");
    expect(editor.textContent).toBe("suggested text");

    const second = mount({ composerPredictions: ["should not overwrite"] });
    await flushFrames();
    const ed2 = editorEl(second.container);
    typeInto(ed2, "user typed");
    keydown(ed2, "ArrowRight");
    expect(ed2.textContent).toBe("user typed");
  });

  it("Tab accepts by default; with predictionAcceptOnTab=false Tab does not accept but ArrowRight does and shows the arrow hint", async () => {
    const a = mount({ composerPredictions: ["tab suggestion"] });
    await flushFrames();
    keydown(editorEl(a.container), "Tab");
    expect(editorEl(a.container).textContent).toBe("tab suggestion");

    const b = mount({ composerPredictions: ["arrow only"], predictionAcceptOnTab: false });
    await flushFrames();
    const edB = editorEl(b.container);
    expect(b.container.textContent).toContain("→");
    keydown(edB, "Tab");
    expect(edB.textContent).toBe("");
    keydown(edB, "ArrowRight");
    expect(edB.textContent).toBe("arrow only");
  });

  it("modified navigation keys do not accept predictions", async () => {
    const { container } = mount({ composerPredictions: ["guarded"] });
    await flushFrames();
    const editor = editorEl(container);
    keydown(editor, "ArrowRight", { ctrlKey: true });
    keydown(editor, "ArrowRight", { shiftKey: true });
    keydown(editor, "ArrowRight", { metaKey: true });
    keydown(editor, "ArrowRight", { isComposing: true });
    keydown(editor, "ArrowRight", { cancelable: false });
    expect(editor.textContent).toBe("");
  });

  it("predictions are hidden while disabled or submitting and the placeholder returns", async () => {
    const { container, rerender } = mount({ composerPredictions: ["hidden"], placeholder: "ph" });
    await flushFrames();
    expect(container.textContent).toContain("hidden");
    act(() =>
      rerender(
        <Providers>
          <ChatPromptEditor
            workspacePath="/ws"
            taskId="t"
            submitLabel="Send"
            onSubmit={vi.fn()}
            composerPredictions={["hidden"]}
            placeholder="ph"
            submitting
          />
        </Providers>,
      ),
    );
    await flushFrames();
    expect(editorEl(container).getAttribute("data-placeholder")).toBe("ph");
  });

  it("on touch devices a beforeinput space accepts the prediction and the suggestion is non-button text", async () => {
    stubMatchMedia(true);
    const { container } = mount({ composerPredictions: ["touch suggestion"] });
    await flushFrames();
    const editor = editorEl(container);
    expect(container.querySelectorAll("button[title]").length).toBe(0);
    expect(container.textContent).toContain("touch suggestion");
    makeEditable(editor);
    const ev = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: " ",
    });
    act(() => {
      editor.dispatchEvent(ev);
    });
    expect(editor.textContent).toBe("touch suggestion");
    expect(ev.defaultPrevented).toBe(true);
  });

  it("on a touch device a hardware space key accepts the suggestion but right arrow does not", () => {
    stubMatchMedia(true);
    const { container } = mount({ composerPredictions: ["hardware space"] });
    const editor = editorEl(container);
    expect(keydown(editor, "ArrowRight").defaultPrevented).toBe(false);
    expect(editor.textContent).toBe("");
    expect(keydown(editor, " ").defaultPrevented).toBe(true);
    expect(editor.textContent).toBe("hardware space");
  });

  it("beforeinput with non-space data does not accept on touch devices", async () => {
    stubMatchMedia(true);
    const { container } = mount({ composerPredictions: ["touch suggestion"] });
    await flushFrames();
    const editor = editorEl(container);
    makeEditable(editor);
    const ev = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    });
    act(() => {
      editor.dispatchEvent(ev);
    });
    expect(editor.textContent).toBe("");
  });
});
