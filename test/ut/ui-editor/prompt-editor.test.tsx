// @vitest-environment jsdom
import "./env.js";
import { act, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { expect, it, onTestFinished, vi } from "bun:test";
import { ChatPromptEditor } from "../../../packages/ui/src/prompt-editor/ChatPromptEditor.js";
import type { LexicalChatInputHandle } from "../../../packages/ui/src/LexicalChatInput.js";
import { render } from "../support/render.js";
import {
  COMMANDS,
  EditorProviders,
  FILE_PREFILL,
  WORKSPACE,
  findTextNode,
  flushAsync,
  flushFrame,
  focusEditor,
  keyDown,
  makeEditorServices,
  mentionChips,
  panelOptions,
  rootElement,
  selectDomRange,
  typeText,
  viaApi,
} from "./harness.js";

function mountPrompt(initial: Partial<ComponentProps<typeof ChatPromptEditor>> = {}) {
  const apiRef: { current: LexicalChatInputHandle | null } = { current: null };
  const services = makeEditorServices({
    fileEntries: [{ path: FILE_PREFILL.data.path, relativePath: FILE_PREFILL.value }],
  });
  const build = (overrides: Partial<ComponentProps<typeof ChatPromptEditor>>) => (
    <EditorProviders services={services}>
      <ChatPromptEditor
        workspacePath={WORKSPACE}
        taskId={null}
        inputLabel="Ask the project"
        inputApiRef={apiRef}
        onSubmit={() => false}
        submitLabel="Send note"
        {...initial}
        {...overrides}
      />
    </EditorProviders>
  );
  const ui = render(build({}));
  return {
    ...ui,
    apiRef,
    update: (overrides: Partial<ComponentProps<typeof ChatPromptEditor>>) =>
      ui.rerender(build(overrides)),
  };
}

function click(scope: ParentNode, label: string) {
  const button = [...scope.querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === label || el.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Missing button ${label}`);
  act(() => button.click());
}

it("restores the initial prompt once, preserves subsequent user edits, and submits the edited value", async () => {
  const submit = vi.fn(() => false);
  const ui = mountPrompt({ initialValue: "Draft", onSubmit: submit });
  await flushFrame();
  expect(ui.apiRef.current?.getMarkdown()).toBe("Draft");
  const root = focusEditor(ui.container);
  const text = findTextNode(root, "Draft");
  await selectDomRange(text, text.length, text, text.length);
  await typeText(ui.container, "!");
  ui.update({ initialValue: "Older draft" });
  await flushFrame();
  click(ui.container, "Send note");
  expect(submit).toHaveBeenCalledExactlyOnceWith("Draft!");
  expect(ui.apiRef.current?.getMarkdown()).toBe("Draft!");
});

it("a compact multiline placeholder stays outside the editable draft and disappears on typing", async () => {
  const placeholder = "Describe a change to the project\nMention a file or previous session";
  const ui = mountPrompt({ placeholder, compactPlaceholder: true });
  const root = focusEditor(ui.container);
  expect(root.getAttribute("aria-placeholder")).toBe(placeholder);
  expect(ui.container.querySelector(".line-clamp-2")?.textContent).toBe(placeholder);
  expect(ui.apiRef.current?.getMarkdown()).toBe("");
  await typeText(ui.container, "a");
  expect(ui.container.querySelector(".line-clamp-2")).toBeNull();
  expect(ui.apiRef.current?.getMarkdown()).toBe("a");
});

it("initial-value sync preserves a structured chip already restored with the same markdown", async () => {
  const ui = mountPrompt({ initialValue: `${FILE_PREFILL.markdown} attached` });
  act(() => ui.apiRef.current?.setMention(FILE_PREFILL, " attached"));
  await flushFrame();
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} attached`);
  expect(mentionChips(ui.container).map((chip) => chip.dataset.mentionId)).toEqual([
    FILE_PREFILL.id,
  ]);
});

it("skips syncing an initial draft until the caller enables restoration", async () => {
  const ui = mountPrompt({ initialValue: "Saved draft", syncInitialValueOnMount: false });
  await flushFrame();
  expect(ui.apiRef.current?.getMarkdown()).toBe("");
  ui.update({ syncInitialValueOnMount: true });
  await flushFrame();
  expect(ui.apiRef.current?.getMarkdown()).toBe("Saved draft");
});

it("keyboard accepts a prediction into an empty draft, but never overwrites user text", async () => {
  const submit = vi.fn();
  const ui = mountPrompt({
    composerPredictions: ["Summarize changes", "Review the diff"],
    onSubmit: submit,
  });
  const root = focusEditor(ui.container);
  // jsdom lacks isContentEditable; constrain the browser feature to this editable element.
  Object.defineProperty(root, "isContentEditable", {
    configurable: true,
    get: () => root.getAttribute("contenteditable") === "true",
  });
  for (const modifiers of [
    { shiftKey: true },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { keyCode: 229 },
  ]) {
    expect(keyDown(ui.container, { key: "Tab", ...modifiers }).defaultPrevented).toBe(false);
    expect(ui.apiRef.current?.getMarkdown()).toBe("");
  }
  expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(true);
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("Summarize changes");
  click(ui.container, "Review the diff");
  expect(ui.apiRef.current?.getMarkdown()).toBe("Summarize changes");
  expect(submit).not.toHaveBeenCalled();
});

it("a key pressed on the prediction button does not impersonate typing in the editor", async () => {
  const ui = mountPrompt({ composerPredictions: ["Open project summary"] });
  const prediction = ui.container.querySelector<HTMLButtonElement>(
    'button[title="Open project summary"]',
  );
  if (!prediction) throw new Error("prediction button missing");
  const arrow = new KeyboardEvent("keydown", {
    key: "ArrowRight",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    prediction.dispatchEvent(arrow);
  });
  expect(arrow.defaultPrevented).toBe(false);
  expect(ui.apiRef.current?.getMarkdown()).toBe("");
  act(() => prediction.click());
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("Open project summary");
});

it("when Tab acceptance is off, ArrowRight accepts and Tab can leave the editor", async () => {
  const ui = mountPrompt({
    composerPredictions: ["Write release notes"],
    predictionAcceptOnTab: false,
  });
  const root = focusEditor(ui.container);
  Object.defineProperty(root, "isContentEditable", { value: true });
  expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(false);
  expect(ui.apiRef.current?.getMarkdown()).toBe("");
  expect(keyDown(ui.container, { key: "ArrowRight" }).defaultPrevented).toBe(true);
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("Write release notes");
});

it.each(["beforeinput", "keydown"])(
  "on a coarse-touch device, %s space accepts the prediction",
  async (inputEvent) => {
    const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) =>
        Object.assign(new EventTarget(), {
          matches: query.includes("pointer: coarse"),
          media: query,
        }),
    });
    onTestFinished(() => {
      if (original) Object.defineProperty(window, "matchMedia", original);
      else Reflect.deleteProperty(window, "matchMedia");
    });
    const ui = mountPrompt({ composerPredictions: ["Plan the work"] });
    const root = focusEditor(ui.container);
    Object.defineProperty(root, "isContentEditable", { value: true });
    expect(root.textContent).not.toContain("Plan the work");
    expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(false);
    await typeText(ui.container, "x");
    expect(ui.apiRef.current?.getMarkdown()).toBe("x");
    await viaApi(() => ui.apiRef.current?.clear());
    const event =
      inputEvent === "beforeinput"
        ? new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            inputType: "insertText",
            data: " ",
          })
        : new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: " " });
    act(() => {
      root.dispatchEvent(event);
    });
    await flushAsync(3);
    expect(event.defaultPrevented).toBe(true);
    expect(ui.apiRef.current?.getMarkdown()).toBe("Plan the work");

    ui.update({ composerPredictions: [], conversationCommands: COMMANDS });
    await viaApi(() => ui.apiRef.current?.clear());
    await typeText(ui.container, "/");
    const option = panelOptions(ui.container)[0];
    expect(option?.textContent).toContain("/skill:review");
    expect(option?.parentElement?.parentElement?.style.height).toBe("50px");
  },
);

it("Escape cancels the inline editor unless a suggestion or nested dialog consumed it", async () => {
  const cancel = vi.fn();
  const ui = mountPrompt({
    onCancel: cancel,
    cancelLabel: "Discard edit",
    conversationCommands: COMMANDS,
    topContent: (
      <div role="dialog">
        <button type="button">Nested dialog</button>
      </div>
    ),
  });
  const nested = ui.container.querySelector('[role="dialog"] button');
  if (!nested) throw new Error("nested dialog button missing");
  act(() =>
    nested.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(cancel).not.toHaveBeenCalled();
  focusEditor(ui.container);
  await typeText(ui.container, "/rev");
  expect(ui.container.textContent).toContain("/skill:review");
  keyDown(ui.container, { key: "Escape" });
  expect(cancel).not.toHaveBeenCalled();
  expect(ui.container.textContent).not.toContain("/skill:review");
  expect(keyDown(ui.container, { key: "Escape" }).defaultPrevented).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
  ui.update({ submitting: true, submitDisabled: true });
  keyDown(ui.container, { key: "Escape" });
  click(ui.container, "Discard edit");
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("placing the mode picker in the supplied toolbar and using a custom send control preserves form semantics", async () => {
  const submit = vi.fn();
  const modeChange = vi.fn();
  const panelHost = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => panelHost.remove());
  const destination = vi.fn<(node: HTMLSpanElement | null) => void>();
  const ui = mountPrompt({
    conversationCommands: COMMANDS,
    onSubmit: submit,
    onModeSwitchContainerChange: destination,
    triggerPanelContainer: panelHost,
    inputLeadingContent: <label htmlFor="review-mode">Mode</label>,
    wrapToolbar: true,
    submitControl: <button type="submit">Queue note</button>,
  });
  const slot = destination.mock.calls[0]?.[0];
  if (!slot) throw new Error("mode picker toolbar slot missing");
  render(
    createPortal(
      <button type="button" id="review-mode" onClick={modeChange}>
        Review
      </button>,
      slot,
    ),
  );
  click(ui.container, "Review");
  expect(modeChange).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  focusEditor(ui.container);
  await typeText(ui.container, "/rev");
  expect(panelHost.textContent).toContain("/skill:review");
  expect(ui.container.textContent).not.toContain("/skill:review");
  click(ui.container, "Queue note");
  expect(submit).toHaveBeenCalledExactlyOnceWith("/rev");
  expect(ui.container.querySelector('button[aria-label="Send note"]')).toBeNull();
});

it("choosing attachment-only upload actions invokes the correct picker instead of sending", async () => {
  const onSelect = vi.fn();
  const onSubmit = vi.fn();
  const ui = mountPrompt({
    attachmentOnlyMenu: true,
    attachmentAction: { label: "Attach", onSelect, testId: "add-attachment" },
    onSubmit,
  });
  const trigger = ui.container.querySelector<HTMLButtonElement>('[data-testid="add-attachment"]');
  if (!trigger) throw new Error("attachment menu trigger missing");
  act(() => trigger.click());
  await flushAsync(3);
  click(document.body, "上传照片");
  expect(onSelect).toHaveBeenLastCalledWith("photo");
  act(() => trigger.click());
  await flushAsync(3);
  click(document.body, "上传文件");
  expect(onSelect.mock.calls).toEqual([["photo"], ["file"]]);
  expect(onSubmit).not.toHaveBeenCalled();
});

it("the add-context menu inserts a file at the caret it captured before taking focus", async () => {
  const ui = mountPrompt({ showMentionButton: true, initialValue: "Add here: then continue" });
  await flushFrame();
  const root = focusEditor(ui.container);
  const text = findTextNode(rootElement(ui.container), "Add here: then continue");
  await selectDomRange(text, 9, text, 9);
  const trigger = root
    .closest("form")
    ?.querySelector<HTMLButtonElement>("[data-composer-action-menu] button");
  if (!trigger) throw new Error("add context trigger missing");
  act(() => trigger.click());
  await flushAsync(3);
  const entry = document.body.querySelector<HTMLButtonElement>(
    `[data-option-id="${FILE_PREFILL.id}"]`,
  );
  if (!entry) throw new Error("file entry missing from context menu");
  act(() => entry.click());
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe(`Add here:${FILE_PREFILL.markdown}  then continue`);
});
