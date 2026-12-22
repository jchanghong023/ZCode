// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act } from "react";
import { expect, it, vi } from "bun:test";
import {
  clipboardEvent,
  FILE_PREFILL,
  findTextNode,
  flushAsync,
  focusEditor,
  keyDown,
  mentionChips,
  mountEditor,
  panelOptions,
  selectDomRange,
  typeText,
} from "../ui-editor/harness.js";

async function paste(root: HTMLElement, plain: string, html = "") {
  const event = clipboardEvent("paste", {
    types: html ? ["text/html", "text/plain"] : ["text/plain"],
    getData: (type: string) => (type === "text/plain" ? plain : type === "text/html" ? html : ""),
  });
  await act(async () => {
    root.dispatchEvent(event);
  });
  return event;
}

const files = [{ path: FILE_PREFILL.data.path, relativePath: FILE_PREFILL.value }];

it("pastes plain text over a selected query and resolves the pasted reference before submitting", async () => {
  const onSubmit = vi.fn();
  const ui = mountEditor({ services: { fileEntries: files }, onSubmit });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "Review @old please");
  const draft = findTextNode(root, "Review @old please");
  await selectDomRange(draft, 8, draft, 11);

  expect(
    (await paste(root, "But", "<strong>unrelated HTML formatting</strong>")).defaultPrevented,
  ).toBe(true);
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("Review @But please");
  expect(panelOptions(ui.panel).map((row) => row.dataset.optionId)).toEqual([FILE_PREFILL.id]);

  keyDown(ui.container, { key: "Enter" });
  await flushAsync(3);
  expect(mentionChips(ui.container).map((chip) => chip.dataset.mentionId)).toEqual([
    FILE_PREFILL.id,
  ]);
  expect(onSubmit).not.toHaveBeenCalled();
  keyDown(ui.container, { key: "Enter" });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(`Review ${FILE_PREFILL.markdown}  please`);
});

it("copies a browser select-all spanning paragraphs and an inserted mention as readable Markdown", async () => {
  const ui = mountEditor({ services: { fileEntries: files }, enterSubmits: false });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "First line");
  // Paste includes a real paragraph break; the final text triggers normal file completion.
  await paste(root, "\n@But");
  await flushAsync(3);
  expect(panelOptions(ui.panel).map((row) => row.dataset.optionId)).toEqual([FILE_PREFILL.id]);
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(mentionChips(ui.container)[0]?.dataset.mentionId).toBe(FILE_PREFILL.id);

  await selectDomRange(root, 0, root, root.childNodes.length);
  const setData = vi.fn();
  const event = clipboardEvent("copy", { setData });
  await act(async () => {
    root.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(setData).toHaveBeenCalledExactlyOnceWith(
    "text/plain",
    `First line\n${FILE_PREFILL.markdown} `,
  );
});

it("does not reopen a dismissed mention on selection-only movement within the query", async () => {
  const ui = mountEditor({ services: { fileEntries: files } });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "@Bu");
  await flushAsync(3);
  expect(panelOptions(ui.panel)[0]?.dataset.optionId).toBe(FILE_PREFILL.id);
  keyDown(ui.container, { key: "Escape" });
  const query = findTextNode(root, "@Bu");
  await selectDomRange(query, 2, query, 2);
  expect(ui.panel.querySelector('[role="listbox"]')).toBeNull();
  expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(false);
  expect(ui.apiRef.current?.getMarkdown()).toBe("@Bu");

  await selectDomRange(query, 3, query, 3);
  await typeText(ui.container, "t");
  await flushAsync(3);
  expect(panelOptions(ui.panel)[0]?.dataset.optionId).toBe(FILE_PREFILL.id);
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} `);
});

it("keeps the highlighted file when the caret moves inside its query and replaces the whole token", async () => {
  const second = {
    path: `${FILE_PREFILL.data.path}.test.tsx`,
    relativePath: `${FILE_PREFILL.value}.test.tsx`,
  };
  const ui = mountEditor({ services: { fileEntries: [...files, second] } });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "Check @Button");
  await flushAsync(3);
  expect(panelOptions(ui.panel).map((row) => row.dataset.optionId)).toEqual([
    FILE_PREFILL.id,
    `file:${second.path}`,
  ]);
  keyDown(ui.container, { key: "ArrowDown" });
  const draft = findTextNode(root, "Check @Button");
  await selectDomRange(draft, 9, draft, 9);
  expect(ui.panel.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain(
    "Button.tsx.test.tsx",
  );

  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe(
    "Check [Button.tsx.test.tsx](./src/components/Button.tsx.test.tsx) ",
  );
  expect(mentionChips(ui.container).map((chip) => chip.dataset.mentionId)).toEqual([
    `file:${second.path}`,
  ]);
});

it("Option+Right does not turn a selected prefix into a chip jump, but jumps from its collapsed end", async () => {
  const ui = mountEditor({ services: { fileEntries: files } });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "Use @But");
  await flushAsync(3);
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  const prefix = findTextNode(root, "Use ");
  const optionRight = { key: "ArrowRight", code: "ArrowRight", altKey: true };

  await selectDomRange(prefix, prefix.length, prefix, 0);
  expect(keyDown(ui.container, optionRight).defaultPrevented).toBe(false);
  await selectDomRange(prefix, 2, prefix, 2);
  expect(keyDown(ui.container, optionRight).defaultPrevented).toBe(false);
  await selectDomRange(prefix, prefix.length, prefix, prefix.length);
  expect(keyDown(ui.container, optionRight).defaultPrevented).toBe(true);
  await flushAsync(3);
  await paste(root, "immediately");
  expect(ui.apiRef.current?.getMarkdown()).toBe(`Use ${FILE_PREFILL.markdown} immediately`);
});

it.each(["ctrlKey", "metaKey"] as const)(
  "lets %s+Enter use reverse delivery instead of accepting the highlighted reference",
  async (modifier) => {
    const onSubmit = vi.fn();
    const onModifiedSubmit = vi.fn(() => false);
    const ui = mountEditor({ services: { fileEntries: files }, onSubmit, onModifiedSubmit });
    focusEditor(ui.container);
    await typeText(ui.container, "@But");
    await flushAsync(3);
    expect(panelOptions(ui.panel)[0]?.dataset.optionId).toBe(FILE_PREFILL.id);
    keyDown(ui.container, { key: "Enter", [modifier]: true });
    await flushAsync(3);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onModifiedSubmit).toHaveBeenCalledExactlyOnceWith("@But");
    expect(mentionChips(ui.container)).toEqual([]);
    expect(ui.apiRef.current?.getMarkdown()).toBe("@But");
    keyDown(ui.container, { key: "Tab" });
    await flushAsync(3);
    expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} `);
  },
);

it("falls through to normal submit when an open mention search has no selectable results", async () => {
  const onSubmit = vi.fn();
  const ui = mountEditor({ onSubmit });
  focusEditor(ui.container);
  await typeText(ui.container, "@not-a-file");
  await flushAsync(3);
  expect(ui.panel.querySelector('[data-trigger="@"]')).not.toBeNull();
  expect(panelOptions(ui.panel)).toEqual([]);
  keyDown(ui.container, { key: "Enter" });
  await flushAsync(3);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("@not-a-file");
  expect(ui.apiRef.current?.getMarkdown()).toBe("");
});
