// @vitest-environment jsdom
import "./env.js";
import { act } from "react";
import { $getSelection, $isRangeSelection } from "lexical";
import { createDefaultWebAppSettings } from "@zcode/services";
import { describe, expect, it, vi } from "vitest";
import { LexicalChatInput } from "../../../packages/ui/src/LexicalChatInput.js";
import { render } from "../support/render.js";
import {
  COMMANDS,
  EditorProviders,
  FILE_PREFILL,
  SESSION_PREFILL,
  SKILL_PREFILL,
  clipboardEvent,
  findTextNode,
  flushAsync,
  flushFrame,
  focusEditor,
  keyDown,
  makeEditorServices,
  mentionChips,
  mountEditor,
  pressBackspace,
  rootElement,
  type MountedEditor,
  selectDomRange,
  typeText,
  viaApi,
} from "./harness.js";

/** jsdom 的 focus() 会把 DOM 光标重置到文首；按 Lexical 提交后的模型光标（chip 后文本节点首空格之后）place caret 再模拟键入。 */
async function placeCaretAfterChip(m: MountedEditor) {
  const chip = mentionChips(m.container)[0];
  if (!chip) throw new Error("mention chip missing");
  const trailingSpan = chip.nextElementSibling;
  const trailing = trailingSpan?.firstChild;
  if (!(trailing instanceof Text)) throw new Error("trailing text after chip missing");
  const offset = trailing.data.startsWith(" ") ? 1 : trailing.length;
  await selectDomRange(trailing, offset, trailing, offset);
}

async function setupTyped(text: string, options: Parameters<typeof mountEditor>[0] = {}) {
  const m = mountEditor(options);
  await flushAsync();
  focusEditor(m.container);
  await typeText(m.container, text);
  await flushAsync(3);
  return m;
}

describe("LexicalChatInput rendering and typing", () => {
  it("renders labelled editable with placeholder and test id, and reports focus", async () => {
    const onFocus = vi.fn();
    const m = mountEditor({ onFocus, placeholder: "Ask the workspace" });
    await flushAsync();
    const el = item(m);
    expect(el.getAttribute("aria-label")).toBe("Composer input");
    expect(el.getAttribute("aria-placeholder")).toBe("Ask the workspace");
    expect(el.dataset.testid).toBe("editor-input");
    // placeholder overlay is a sibling layer of the editable root
    expect(m.container.textContent).toContain("Ask the workspace");
    expect(el.textContent).toBe("");
    act(() => el.focus());
    expect(onFocus).toHaveBeenCalled();
    expect(document.activeElement).toBe(el);
  });

  it("publishes typed text with presence and user-input signals, including the first character", async () => {
    const onChange = vi.fn();
    const onUserInputStart = vi.fn();
    const onPresence = vi.fn();
    const m = mountEditor({ onChange, onUserInputStart, onUserInputPresenceChange: onPresence });
    await flushAsync();
    focusEditor(m.container);
    await typeText(m.container, "h");
    expect(onChange).toHaveBeenCalledWith("h");
    expect(onPresence).toHaveBeenLastCalledWith({ raw: true, trimmed: true });
    expect(onUserInputStart).toHaveBeenCalled();
    await typeText(m.container, "i");
    expect(m.apiRef.current?.getMarkdown()).toBe("hi");
    expect(onChange).toHaveBeenLastCalledWith("hi");
  });

  it("reports whitespace-only presence as raw but not trimmed, and does not publish duplicate text", async () => {
    const onChange = vi.fn();
    const onPresence = vi.fn();
    const m = await setupTyped(" ", { onChange, onUserInputPresenceChange: onPresence });
    expect(onPresence).toHaveBeenLastCalledWith({ raw: true, trimmed: false });
    const calls = onChange.mock.calls.length;
    await flushAsync();
    expect(onChange.mock.calls.length).toBe(calls);
    expect(m.apiRef.current?.getMarkdown()).toBe(" ");
  });

  it("programmatic setText publishes markdown but does not count as user input start or clear", async () => {
    const onChange = vi.fn();
    const onUserInputStart = vi.fn();
    const onUserInputClear = vi.fn();
    const m = mountEditor({ onChange, onUserInputStart, onUserInputClear });
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("draft body"));
    expect(onChange).toHaveBeenLastCalledWith("draft body");
    expect(onUserInputStart).not.toHaveBeenCalled();
    await viaApi(() => m.apiRef.current?.clear());
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    expect(onUserInputClear).not.toHaveBeenCalled();
  });

  it("deleting all typed text by user keyboard reports clear", async () => {
    const onUserInputClear = vi.fn();
    const onChange = vi.fn();
    const m = await setupTyped("ab", { onUserInputClear, onChange });
    const text = findTextNode(rootElement(m.container), "ab");
    await selectDomRange(text, 0, text, 2);
    await pressBackspace(m.container);
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    expect(onUserInputClear).toHaveBeenCalled();
  });

  it("setText round-trips paragraphs and line breaks as separate paragraphs in DOM", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("one\ntwo\n\nthree\n\n\nfour"));
    expect(m.apiRef.current?.getMarkdown()).toBe("one\ntwo\n\nthree\n\n\nfour");
    const el = rootElement(m.container);
    expect(el.querySelectorAll("p")).toHaveLength(3);
    expect(el.querySelectorAll("br")).toHaveLength(2);
  });

  it("appendText adds exactly one separating space only when needed", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.appendText("first"));
    expect(m.apiRef.current?.getMarkdown()).toBe("first");
    await viaApi(() => m.apiRef.current?.appendText("second"));
    expect(m.apiRef.current?.getMarkdown()).toBe("first second");
    await viaApi(() => m.apiRef.current?.appendText("third"));
    expect(m.apiRef.current?.getMarkdown()).toBe("first second third");
    // trailing whitespace in a fresh setText prevents a doubled separator
    await viaApi(() => m.apiRef.current?.setText("ends with space "));
    await viaApi(() => m.apiRef.current?.appendText("next"));
    expect(m.apiRef.current?.getMarkdown()).toBe("ends with space next");
  });

  it("prependDraftText keeps existing draft after the prepended text and is a no-op for empty text", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("existing"));
    expect(await viaApi(() => m.apiRef.current?.prependDraftText(""))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("existing");
    expect(await viaApi(() => m.apiRef.current?.prependDraftText("seed"))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("seed\n\nexisting");
    await viaApi(() => m.apiRef.current?.clear());
    expect(await viaApi(() => m.apiRef.current?.prependDraftText("only"))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("only");
  });

  it("clearHistory prevents undo from resurrecting cleared typed text", async () => {
    const m = await setupTyped("abc");
    await viaApi(() => m.apiRef.current?.clearHistory());
    keyDown(m.container, { key: "z", ctrlKey: true });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("abc");
  });
});

function item(m: MountedEditor): HTMLElement {
  return rootElement(m.container);
}

describe("LexicalChatInput submit keys", () => {
  it("Enter submits trimmed-check text and resets editor when handler does not veto", async () => {
    const onSubmit = vi.fn(() => undefined);
    const m = await setupTyped("ship it", { onSubmit });
    const ev = keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("ship it");
    expect(ev.defaultPrevented).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("Enter keeps draft when submit handler returns false", async () => {
    const onSubmit = vi.fn(() => false);
    const m = await setupTyped("keep me", { onSubmit });
    keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(onSubmit).toHaveBeenCalledWith("keep me");
    expect(m.apiRef.current?.getMarkdown()).toBe("keep me");
  });

  it("Enter on whitespace-only text does not submit and does not reset", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("   ", { onSubmit });
    const ev = keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("   ");
  });

  it("allowSubmitWhenEmpty submits empty editor on Enter", async () => {
    const onSubmit = vi.fn(() => false);
    const m = mountEditor({ onSubmit, allowSubmitWhenEmpty: true });
    await flushAsync();
    focusEditor(m.container);
    keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(onSubmit).toHaveBeenCalledWith("");
  });

  it("Shift+Enter inserts a line break without submitting", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("line", { onSubmit });
    keyDown(m.container, { key: "Enter", shiftKey: true });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("line\n");
  });

  it("Ctrl+Enter routes to modified submit when provided and resets on non-veto", async () => {
    const onSubmit = vi.fn();
    const onModifiedSubmit = vi.fn(() => undefined);
    const m = await setupTyped("priority", { onSubmit, onModifiedSubmit });
    const ev = keyDown(m.container, { key: "Enter", ctrlKey: true });
    await flushAsync(3);
    expect(onModifiedSubmit).toHaveBeenCalledWith("priority");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("Ctrl+Enter without modified handler does not submit", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("draft", { onSubmit });
    keyDown(m.container, { key: "Enter", ctrlKey: true });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("draft\n");
  });

  it("Meta+Enter also routes to modified submit", async () => {
    const onModifiedSubmit = vi.fn(() => false);
    const m = await setupTyped("meta draft", { onModifiedSubmit });
    keyDown(m.container, { key: "Enter", metaKey: true });
    await flushAsync(3);
    expect(onModifiedSubmit).toHaveBeenCalledWith("meta draft");
    expect(m.apiRef.current?.getMarkdown()).toBe("meta draft");
  });

  it("modified submit veto (false) keeps draft on Ctrl+Enter", async () => {
    const onModifiedSubmit = vi.fn(() => false);
    const m = await setupTyped("vetoed", { onModifiedSubmit });
    keyDown(m.container, { key: "Enter", ctrlKey: true });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("vetoed");
  });

  it("IME composing Enter confirms composition candidate instead of submitting", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("candidate", { onSubmit });
    act(() => {
      rootElement(m.container).dispatchEvent(
        new Event("compositionstart", { bubbles: true, cancelable: true }),
      );
    });
    keyDown(m.container, { key: "Enter", isComposing: true });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown().replaceAll(String.fromCharCode(0x200b), "")).toBe(
      "candidate",
    );
  });

  it("enterSubmits=false lets Enter fall through without submitting", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("note", { onSubmit, enterSubmits: false });
    keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("note\n");
  });

  it("submitDisabled blocks Enter submit but typing still edits the draft", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("queued", { onSubmit, submitDisabled: true });
    keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    await typeText(m.container, " more");
    expect(m.apiRef.current?.getMarkdown()).toBe("queued\n more");
  });

  it("uses the configured physical send and newline keys without gating them on bare Enter preference", async () => {
    const onSubmit = vi.fn(() => false);
    const m = await setupTyped("review", {
      services: {
        settings: {
          ...createDefaultWebAppSettings(),
          shortcutBindings: { composerSend: ["F9"], composerInsertNewline: ["F8"] },
        },
      },
      onSubmit,
      enterSubmits: false,
    });
    keyDown(m.container, { key: "Enter" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("review\n");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(keyDown(m.container, { key: "F8" }).defaultPrevented).toBe(true);
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("review\n\n");
    keyDown(m.container, { key: "F9", repeat: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(keyDown(m.container, { key: "F9" }).defaultPrevented).toBe(true);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("review\n\n");
  });

  it("respects the submit gate for remapped keys, then resets the draft after a successful physical-key submission", async () => {
    const onSubmit = vi.fn();
    const m = await setupTyped("next", {
      services: {
        settings: {
          ...createDefaultWebAppSettings(),
          shortcutBindings: { composerSend: ["F9"] },
        },
      },
      submitDisabled: true,
      onSubmit,
    });
    expect(keyDown(m.container, { key: "F9" }).defaultPrevented).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("next");
    m.rerender({ submitDisabled: false });
    expect(keyDown(m.container, { key: "F9" }).defaultPrevented).toBe(true);
    await flushAsync(3);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("next");
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    keyDown(m.container, { key: "F9" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("an empty editor can use reverse delivery only if the caller permits empty submissions", async () => {
    const onModifiedSubmit = vi.fn(() => false);
    const m = mountEditor({ onModifiedSubmit });
    focusEditor(m.container);
    keyDown(m.container, { key: "Enter", metaKey: true });
    await flushAsync(3);
    expect(onModifiedSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("\n");
    m.rerender({ allowSubmitWhenEmpty: true });
    keyDown(m.container, { key: "Enter", metaKey: true });
    expect(onModifiedSubmit).toHaveBeenCalledExactlyOnceWith("\n");
  });

  it("uses a configured modified Enter to send except when reverse delivery owns that chord", async () => {
    const onSubmit = vi.fn(() => false);
    const onModifiedSubmit = vi.fn(() => false);
    const m = await setupTyped("send this", {
      services: {
        settings: {
          ...createDefaultWebAppSettings(),
          shortcutBindings: { composerSend: ["Ctrl+Enter"] },
        },
      },
      onSubmit,
      enterSubmits: false,
    });
    keyDown(m.container, { key: "Enter", ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("send this");
    m.rerender({ onModifiedSubmit });
    keyDown(m.container, { key: "Enter", ctrlKey: true });
    expect(onModifiedSubmit).toHaveBeenCalledExactlyOnceWith("send this");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("submitDisabled also blocks the modified-submit path", async () => {
    const onSubmit = vi.fn();
    const onModifiedSubmit = vi.fn(() => false);
    const m = await setupTyped("fc", { onSubmit, onModifiedSubmit, submitDisabled: true });
    keyDown(m.container, { key: "Enter", ctrlKey: true });
    await flushAsync(3);
    expect(onModifiedSubmit).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("fc\n");
  });
});

describe("LexicalChatInput disabled and IME publication", () => {
  it("disabled editor does not submit or modify the draft on keyboard input", async () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const m = mountEditor({ disabled: true, onSubmit, onChange });
    await flushAsync();
    const el = rootElement(m.container);
    expect(el.getAttribute("contenteditable")).toBe("false");
    keyDown(m.container, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    await typeText(m.container, "nope");
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    expect(onChange).not.toHaveBeenCalledWith("nope");
  });

  it("rerendering from disabled to enabled restores editability and panel triggers", async () => {
    const m = mountEditor({ disabled: true });
    await flushAsync();
    m.rerender({ disabled: false });
    await flushAsync(3);
    expect(rootElement(m.container).getAttribute("contenteditable")).toBe("true");
    focusEditor(m.container);
    await typeText(m.container, "/mo");
    await flushAsync(3);
    expect(m.panel.textContent).toContain("/model");
  });

  it("composition freezes change publishing until compositionend frame", async () => {
    const onChange = vi.fn();
    const m = mountEditor({ onChange });
    await flushAsync();
    focusEditor(m.container);
    const el = rootElement(m.container);
    act(() => {
      el.dispatchEvent(new Event("compositionstart", { bubbles: true, cancelable: true }));
    });
    await typeText(m.container, "ni");
    await flushAsync(3);
    // composition candidates (incl. Lexical's zero-width composition marker) must not publish
    expect(m.apiRef.current?.getMarkdown().replaceAll("​", "")).toBe("ni");
    expect(onChange).not.toHaveBeenCalled();
    act(() => {
      el.dispatchEvent(new Event("compositionend", { bubbles: true, cancelable: true }));
    });
    await flushFrame();
    expect(m.apiRef.current?.getMarkdown()).toBe("ni");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("ni");
  });

  it("quick successive compositions each publish only their committed text", async () => {
    const onChange = vi.fn();
    const onPresence = vi.fn();
    const m = mountEditor({ onChange, onUserInputPresenceChange: onPresence });
    const root = focusEditor(m.container);
    const compose = (type: "compositionstart" | "compositionend") => {
      root.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
    };
    act(() => compose("compositionstart"));
    await typeText(m.container, "ni");
    act(() => {
      compose("compositionend");
      compose("compositionstart");
    });
    await flushFrame();
    expect(onChange.mock.calls).toEqual([["ni"]]);
    expect(onPresence).toHaveBeenLastCalledWith({ raw: true, trimmed: true });
    await typeText(m.container, "好");
    expect(onChange.mock.calls).toEqual([["ni"]]);
    act(() => compose("compositionend"));
    await flushFrame();
    expect(onChange.mock.calls).toEqual([["ni"], ["ni好"]]);
  });

  it("does not let a new draft prefill interrupt active IME composition", async () => {
    const onChange = vi.fn();
    const m = await setupTyped("draft", { onChange });
    const root = rootElement(m.container);
    act(() => {
      root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    expect(await viaApi(() => m.apiRef.current?.prependDraftText("prefill"))).toBe(false);
    act(() => {
      root.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    });
    await flushFrame();
    expect(m.apiRef.current?.getMarkdown()).toBe("draft");
    expect(onChange.mock.calls.filter(([text]) => text === "draft")).toEqual([["draft"]]);
    expect(await viaApi(() => m.apiRef.current?.prependDraftText("prefill"))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("prefill\n\ndraft");
  });
});

describe("LexicalChatInput prompt history navigation", () => {
  const history = ["first prompt", "second prompt"];

  it("ArrowUp/Down on empty editor walks history and back to empty", async () => {
    const m = mountEditor({ promptHistory: history });
    await flushAsync();
    focusEditor(m.container);
    keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt");
    keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("first prompt");
    keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("first prompt");
    keyDown(m.container, { key: "ArrowDown" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt");
    keyDown(m.container, { key: "ArrowDown" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("ArrowUp with non-empty fresh draft is not hijacked by history", async () => {
    const m = await setupTyped("draft", { promptHistory: history });
    const ev = keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("draft");
    expect(ev.defaultPrevented).toBe(false);
  });

  it("empty history leaves the editor and navigation keys untouched", async () => {
    const m = mountEditor();
    focusEditor(m.container);
    expect(keyDown(m.container, { key: "ArrowUp" }).defaultPrevented).toBe(false);
    expect(keyDown(m.container, { key: "ArrowDown" }).defaultPrevented).toBe(false);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("modified ArrowUp does not navigate history", async () => {
    const m = mountEditor({ promptHistory: history });
    await flushAsync();
    focusEditor(m.container);
    keyDown(m.container, { key: "ArrowUp", shiftKey: true });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("editing a recalled entry exits history browsing so ArrowUp stays put", async () => {
    const m = mountEditor({ promptHistory: history });
    await flushAsync();
    focusEditor(m.container);
    keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt");
    await typeText(m.container, "!");
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt!");
    keyDown(m.container, { key: "ArrowDown" });
    await flushAsync(3);
    // no longer in browsing state and text non-empty: down must not clear the edited draft
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt!");
  });

  it("history entries given after mount reset browsing index", async () => {
    const m = mountEditor({ promptHistory: history });
    await flushAsync();
    focusEditor(m.container);
    keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt");
    m.rerender({ promptHistory: ["alpha", "beta", "gamma"] });
    await flushAsync(3);
    keyDown(m.container, { key: "ArrowUp" });
    await flushAsync(3);
    // browsing reset: from null with non-empty text history must not hijack
    expect(m.apiRef.current?.getMarkdown()).toBe("second prompt");
  });
});

describe("LexicalChatInput paste capture", () => {
  function pasteData(text: string) {
    return {
      getData: (type: string) => (type === "text/plain" ? text : ""),
      setData: vi.fn(),
      types: ["text/plain"],
      files: [],
    };
  }

  it("invokes onPaste with clipboard event and lets default paste insert when not prevented", async () => {
    const seen: string[] = [];
    const m = mountEditor({
      onPaste: (e) => {
        seen.push(e.clipboardData?.getData("text/plain") ?? "none");
      },
    });
    await flushAsync();
    focusEditor(m.container);
    await viaApi(() => m.apiRef.current?.setText(""));
    focusEditor(m.container);
    const ev = clipboardEvent("paste", pasteData("pasted body"));
    act(() => {
      rootElement(m.container).dispatchEvent(ev);
    });
    await flushAsync(4);
    expect(seen).toEqual(["pasted body"]);
    expect(m.apiRef.current?.getMarkdown()).toBe("pasted body");
  });

  it("preventDefault in onPaste blocks Lexical default insertion (no duplicated body)", async () => {
    const m = mountEditor({
      onPaste: (e) => {
        e.preventDefault();
      },
    });
    await flushAsync();
    focusEditor(m.container);
    const ev = clipboardEvent("paste", pasteData("should not appear"));
    act(() => {
      rootElement(m.container).dispatchEvent(ev);
    });
    await flushAsync(4);
    expect(ev.defaultPrevented).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("paste already handled by an ancestor can still reach the host's other event listeners", async () => {
    const onPaste = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    const m = mountEditor({ onPaste });
    const root = focusEditor(m.container);
    const visited = vi.fn();
    m.container.addEventListener("paste", (event) => event.preventDefault(), {
      capture: true,
      once: true,
    });
    root.addEventListener("paste", visited, { capture: true, once: true });
    await act(async () => {
      root.dispatchEvent(clipboardEvent("paste", null));
    });
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(visited).toHaveBeenCalledTimes(1);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("disabled editor does not forward paste to handler", async () => {
    const onPaste = vi.fn();
    const m = mountEditor({ disabled: true, onPaste });
    await flushAsync();
    const ev = clipboardEvent("paste", pasteData("x"));
    act(() => {
      rootElement(m.container).dispatchEvent(ev);
    });
    await flushAsync(3);
    expect(onPaste).not.toHaveBeenCalled();
    expect(m.apiRef.current?.getMarkdown()).toBe("");
  });

  it("paste of whitespace-only text inserts it through the default path", async () => {
    const m = mountEditor({});
    await flushAsync();
    focusEditor(m.container);
    const ev = clipboardEvent("paste", pasteData("  "));
    act(() => {
      rootElement(m.container).dispatchEvent(ev);
    });
    await flushAsync(4);
    expect(m.apiRef.current?.getMarkdown()).toBe("  ");
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe("LexicalChatInput mention handle operations", () => {
  it("setMention replaces whole draft with chip plus trailing space and canonical markdown", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("old draft"));
    await viaApi(() => m.apiRef.current?.setMention(FILE_PREFILL));
    expect(m.apiRef.current?.getMarkdown()).toBe("[Button.tsx](./src/components/Button.tsx) ");
    const chips = mentionChips(m.container);
    expect(chips).toHaveLength(1);
    expect(chips[0]?.getAttribute("data-mention-id")).toBe(FILE_PREFILL.id);
    expect(chips[0]?.textContent).toContain("Button.tsx");
  });

  it("setMention honours custom trailing text and falls back to a space for empty trailing", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setMention(SKILL_PREFILL, " — "));
    expect(m.apiRef.current?.getMarkdown()).toBe("$review — ");
    await viaApi(() => m.apiRef.current?.setMention(SESSION_PREFILL, ""));
    expect(m.apiRef.current?.getMarkdown()).toBe("[#Alpha work](#sess_1) ");
  });

  it("typing after setMention continues after the chip without destroying it", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setMention(FILE_PREFILL));
    await placeCaretAfterChip(m);
    await typeText(m.container, "修");
    expect(m.apiRef.current?.getMarkdown()).toBe("[Button.tsx](./src/components/Button.tsx) 修");
    expect(mentionChips(m.container)).toHaveLength(1);
  });

  it("Backspace right after the auto trailing space removes space and chip in one press", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setMention(FILE_PREFILL));
    await flushAsync(3);
    const ev = keyDown(m.container, { key: "Backspace" });
    await flushAsync(3);
    expect(ev.defaultPrevented).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    expect(mentionChips(m.container)).toHaveLength(0);
  });

  it("prependMentionIfMissing inserts at draft start once and dedupes by category+value", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("existing body"));
    expect(await viaApi(() => m.apiRef.current?.prependMentionIfMissing(FILE_PREFILL))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe(
      "[Button.tsx](./src/components/Button.tsx) existing body",
    );
    expect(await viaApi(() => m.apiRef.current?.prependMentionIfMissing(FILE_PREFILL))).toBe(false);
    expect(m.apiRef.current?.getMarkdown()).toBe(
      "[Button.tsx](./src/components/Button.tsx) existing body",
    );
    // different value in same category is a different mention
    const other = {
      ...FILE_PREFILL,
      id: "file:other",
      label: "Other.ts",
      value: "src/Other.ts",
      markdown: "[Other.ts](./src/Other.ts)",
    };
    expect(await viaApi(() => m.apiRef.current?.prependMentionIfMissing(other))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe(
      "[Other.ts](./src/Other.ts) [Button.tsx](./src/components/Button.tsx) existing body",
    );
  });

  it("clearing a single normal space with Backspace deletes it without requiring a preceding chip", async () => {
    const onChange = vi.fn();
    const m = await setupTyped(" ", { onChange });
    const text = findTextNode(rootElement(m.container), " ");
    await selectDomRange(text, 1, text, 1);
    expect(window.getSelection()?.anchorNode).toBe(text);
    expect(window.getSelection()?.anchorOffset).toBe(1);
    await pressBackspace(m.container);
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(""));
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    expect(mentionChips(m.container)).toEqual([]);
  });

  it("prependMentionIfMissing on empty editor creates chip paragraph", async () => {
    const m = mountEditor({});
    await flushAsync();
    expect(await viaApi(() => m.apiRef.current?.prependMentionIfMissing(SKILL_PREFILL))).toBe(true);
    expect(m.apiRef.current?.getMarkdown()).toBe("$review ");
    expect(mentionChips(m.container)).toHaveLength(1);
  });

  it("insertMention restores the captured selection and inserts chip there", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("hello world"));
    const saved = m.apiRef.current?.getEditorState();
    // captured state selection is at end (after setText selectEnd)
    await viaApi(() => m.apiRef.current?.insertMention(FILE_PREFILL, saved));
    expect(m.apiRef.current?.getMarkdown()).toBe(
      "hello world[Button.tsx](./src/components/Button.tsx) ",
    );
  });

  it("insertMention without saved state inserts at current/end selection", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("base"));
    await viaApi(() => m.apiRef.current?.insertMention(SKILL_PREFILL));
    expect(m.apiRef.current?.getMarkdown()).toBe("base$review ");
  });

  it("inserting into a restored draft with no saved selection appends instead of replacing the draft", async () => {
    const m = mountEditor();
    await viaApi(() => m.apiRef.current?.setText("restored"));
    const serialized = JSON.stringify(m.apiRef.current?.getEditorState().toJSON());
    await viaApi(() => m.apiRef.current?.setEditorStateJson(serialized));
    await viaApi(() => m.apiRef.current?.insertMention(SKILL_PREFILL));
    expect(m.apiRef.current?.getMarkdown()).toBe("restored$review ");
    expect(mentionChips(m.container)[0]?.dataset.mentionCategory).toBe("skills");
  });

  it("insertMention with stale selection state whose nodes vanished falls back to end without throwing", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("stale"));
    const saved = m.apiRef.current?.getEditorState();
    await viaApi(() => m.apiRef.current?.clear());
    await viaApi(() => m.apiRef.current?.setText("fresh"));
    await viaApi(() => m.apiRef.current?.insertMention(SESSION_PREFILL, saved));
    expect(m.apiRef.current?.getMarkdown()).toBe("fresh[#Alpha work](#sess_1) ");
  });

  it.each([" tail", "; tail"])(
    "Alt+ArrowRight moves before %j so pasted text does not replace the chip",
    async (trailing) => {
      const m = mountEditor({});
      const root = focusEditor(m.container);
      await viaApi(() => m.apiRef.current?.setMention(FILE_PREFILL, trailing));
      const paragraph = mentionChips(m.container)[0]?.parentElement;
      if (!paragraph) throw new Error("mention chip paragraph missing");
      await selectDomRange(paragraph, 0, paragraph, 0);
      const ev = keyDown(m.container, { key: "ArrowRight", altKey: true, code: "ArrowRight" });
      await flushAsync(3);
      expect(ev.defaultPrevented).toBe(true);
      if (trailing.startsWith(" ")) {
        expect(
          m.apiRef.current?.getEditorState().read(() => {
            const selection = $getSelection();
            return $isRangeSelection(selection)
              ? {
                  text: selection.anchor.getNode().getTextContent(),
                  offset: selection.anchor.offset,
                  collapsed: selection.isCollapsed(),
                }
              : null;
          }),
        ).toEqual({ text: trailing, offset: 1, collapsed: true });
      }
      const paste = clipboardEvent("paste", {
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "◆" : ""),
      });
      await act(async () => {
        root.dispatchEvent(paste);
      });
      expect(m.apiRef.current?.getMarkdown()).toBe(
        trailing.startsWith(" ")
          ? `${FILE_PREFILL.markdown} ◆tail`
          : `${FILE_PREFILL.markdown}◆; tail`,
      );
    },
  );

  it.each(["shiftKey", "ctrlKey", "metaKey", "isComposing"] as const)(
    "a modified word-navigation chord (%s) does not get captured at a chip boundary",
    async (modifier) => {
      const m = mountEditor();
      const root = focusEditor(m.container);
      await viaApi(() => m.apiRef.current?.setMention(FILE_PREFILL, " tail"));
      const chip = mentionChips(m.container)[0];
      if (!chip?.parentElement) throw new Error("chip missing");
      await selectDomRange(chip.parentElement, 0, chip.parentElement, 0);
      const reachedEditor = vi.fn();
      root.addEventListener("keydown", reachedEditor, { once: true });
      keyDown(m.container, { key: "ArrowRight", altKey: true, [modifier]: true });
      expect(reachedEditor).toHaveBeenCalledTimes(1);
      expect(m.apiRef.current?.getMarkdown()).toBe(
        "[Button.tsx](./src/components/Button.tsx) tail",
      );
    },
  );

  it("Alt+ArrowRight away from a mention boundary is not intercepted", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setText("plain words here"));
    focusEditor(m.container);
    const ev = keyDown(m.container, { key: "ArrowRight", altKey: true });
    await flushAsync(3);
    expect(ev.defaultPrevented).toBe(false);
  });

  it("setEditorStateJson round-trips chips and text through serialized state", async () => {
    const m = mountEditor({});
    await flushAsync();
    await viaApi(() => m.apiRef.current?.setMention(FILE_PREFILL, " after"));
    const json = JSON.stringify(m.apiRef.current?.getEditorState().toJSON());
    await viaApi(() => m.apiRef.current?.clear());
    expect(m.apiRef.current?.getMarkdown()).toBe("");
    await viaApi(() => m.apiRef.current?.setEditorStateJson(json));
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("[Button.tsx](./src/components/Button.tsx) after");
    expect(mentionChips(m.container)[0]?.getAttribute("data-mention-category")).toBe("files");
  });
});

describe("LexicalChatInput Chinese slash alias", () => {
  it("leading 、 becomes / and opens slash panel when catalog exists", async () => {
    const m = mountEditor({});
    await flushAsync();
    focusEditor(m.container);
    await typeText(m.container, "、");
    await flushAsync(4);
    expect(m.apiRef.current?.getMarkdown()).toBe("/");
    expect(m.panel.textContent).toContain("/compact");
  });

  it.each([
    { inputType: "insertReplacementText", data: "、" },
    { inputType: "insertText", data: "、", isComposing: true },
  ])(
    "does not convert leading punctuation delivered as $inputType outside ordinary typing",
    async (input) => {
      const m = mountEditor();
      const root = focusEditor(m.container);
      await act(async () => {
        root.dispatchEvent(
          new InputEvent("beforeinput", { ...input, bubbles: true, cancelable: true }),
        );
      });
      expect(m.apiRef.current?.getMarkdown()).toBe("、");
      expect(m.panel.textContent).toBe("");
    },
  );

  it("replacing a selected word with a Chinese separator does not turn it into a command", async () => {
    const m = await setupTyped("旧文");
    const root = rootElement(m.container);
    const text = findTextNode(root, "旧文");
    await selectDomRange(text, 0, text, 2);
    await typeText(m.container, "、");
    expect(m.apiRef.current?.getMarkdown()).toBe("、");
    expect(m.panel.textContent).toBe("");
  });

  it("typing 、 before existing text uses the alias, but pasting 、 keeps the actual punctuation", async () => {
    const m = await setupTyped("model");
    const root = rootElement(m.container);
    const text = findTextNode(root, "model");
    await selectDomRange(text, 0, text, 0);
    await typeText(m.container, "、");
    expect(m.apiRef.current?.getMarkdown()).toBe("/model");

    await viaApi(() => m.apiRef.current?.clear());
    const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "、" : ""),
      },
    });
    await act(async () => {
      root.dispatchEvent(paste);
    });
    expect(m.apiRef.current?.getMarkdown()).toBe("、");
  });

  it("、 away from editor start stays literal", async () => {
    const m = mountEditor({});
    await flushAsync();
    focusEditor(m.container);
    await typeText(m.container, "a、");
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("a、");
    expect(m.panel.textContent).not.toContain("/compact");
  });

  it("without a portal host leading punctuation stays literal and is submitted without an imperative ref", async () => {
    const submit = vi.fn();
    const ui = render(
      <EditorProviders services={makeEditorServices()}>
        <LexicalChatInput
          workspacePath="/workspace/project"
          taskId={null}
          conversationCommands={COMMANDS}
          enableMentionPanel={false}
          onSubmit={submit}
        />
      </EditorProviders>,
    );
    const root = focusEditor(ui.container);
    await typeText(ui.container, "、");
    expect(root.textContent).toBe("、");
    keyDown(ui.container, { key: "Enter" });
    await flushFrame();
    expect(submit).toHaveBeenCalledExactlyOnceWith("、");
    expect(root.textContent).toBe("");
  });

  it("、 at start stays literal when slash catalog is empty", async () => {
    const m = mountEditor({ commands: [] });
    await flushAsync();
    focusEditor(m.container);
    await typeText(m.container, "、");
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("、");
  });

  it("、 at start stays literal when slash panel is disabled", async () => {
    const m = mountEditor({ enableSlashCommandPanel: false });
    await flushAsync();
    focusEditor(m.container);
    await typeText(m.container, "、");
    await flushAsync(3);
    expect(m.apiRef.current?.getMarkdown()).toBe("、");
  });
});
