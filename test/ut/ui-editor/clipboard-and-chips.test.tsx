// @vitest-environment jsdom
import "./env.js";
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { ComposerMentionPrefill } from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import {
  FILE_PREFILL,
  SESSION_PREFILL,
  SKILL_PREFILL,
  clipboardEvent,
  findTextNode,
  focusEditor,
  mentionChips,
  mountEditor,
  selectDomRange,
  textNodeOf,
  viaApi,
} from "./harness.js";

async function clipboardDraft() {
  const ui = mountEditor();
  const root = focusEditor(ui.container);
  await viaApi(() => ui.apiRef.current?.setMention(FILE_PREFILL, " tail"));
  const chip = mentionChips(ui.container)[0];
  if (!chip) throw new Error("file reference missing");
  return { ui, root, token: textNodeOf(chip), trailing: findTextNode(root, " tail") };
}

it("copies a backwards partial chip selection as full markdown plus only the selected suffix", async () => {
  const { ui, root, token, trailing } = await clipboardDraft();
  await selectDomRange(trailing, 3, token, 2);
  const setData = vi.fn();
  const event = clipboardEvent("copy", { setData });
  await act(async () => root.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", `${FILE_PREFILL.markdown} ta`);
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} tail`);
  expect(window.getSelection()?.toString()).toContain(" ta");
});

it("cuts an intersected chip atomically, copies canonical Markdown and keeps unselected text", async () => {
  const { ui, root, token, trailing } = await clipboardDraft();
  await selectDomRange(token, 2, trailing, 1);
  const setData = vi.fn();
  const event = clipboardEvent("cut", { setData });
  await act(async () => root.dispatchEvent(event));
  expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", `${FILE_PREFILL.markdown} `);
  expect(event.defaultPrevented).toBe(true);
  expect(ui.apiRef.current?.getMarkdown()).toBe("tail");
  expect(mentionChips(ui.container)).toEqual([]);
});

it("does not delete clipboard selection if writing the cut fails", async () => {
  const { ui, root, token, trailing } = await clipboardDraft();
  await selectDomRange(token, 2, trailing, 3);
  const setData = vi.fn(() => {
    throw new DOMException("Clipboard unavailable", "NotAllowedError");
  });
  const event = clipboardEvent("cut", { setData });
  await act(async () => root.dispatchEvent(event));
  expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", `${FILE_PREFILL.markdown} ta`);
  expect(event.defaultPrevented).toBe(true);
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} tail`);
  expect(mentionChips(ui.container)).toHaveLength(1);
});

it("does not write a collapsed selection to the clipboard", async () => {
  const { ui, root, trailing } = await clipboardDraft();
  await selectDomRange(trailing, 2, trailing, 2);
  const setData = vi.fn();
  await act(async () => root.dispatchEvent(clipboardEvent("copy", { setData })));
  expect(setData).not.toHaveBeenCalled();
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} tail`);
});

it("cutting text beside the chip neither exports nor removes a token that the selection only touches", async () => {
  const { ui, root, token, trailing } = await clipboardDraft();
  await selectDomRange(token, token.length, trailing, 3);
  const setData = vi.fn();
  await act(async () => root.dispatchEvent(clipboardEvent("cut", { setData })));
  expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", " ta");
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown}il`);
  expect(mentionChips(ui.container)).toHaveLength(1);
});

const masked: ComposerMentionPrefill[] = [
  SKILL_PREFILL,
  SESSION_PREFILL,
  {
    id: "agent:reviewer",
    category: "subagents",
    label: "Reviewer",
    value: "reviewer",
    markdown: "@Reviewer",
  },
  {
    id: "element:heading",
    category: "elements",
    label: "Page heading",
    value: "h1",
    markdown: "[Page heading](element:h1)",
  },
  ...["goal", "workflow", "compact", "model"].map(
    (command): ComposerMentionPrefill => ({
      id: `command:${command}`,
      category: "commands",
      label: command,
      value: `/${command}`,
      markdown: `/${command}`,
    }),
  ),
];

it("renders file icons and distinct semantic masks without adding characters to the caret text", async () => {
  const ui = mountEditor();
  focusEditor(ui.container);
  const masks = new Set<string>();
  for (const payload of masked) {
    await viaApi(() => ui.apiRef.current?.setMention(payload, " next"));
    const chip = mentionChips(ui.container)[0];
    if (!chip) throw new Error(`missing ${payload.category} reference`);
    expect(chip.dataset.mentionCategory).toBe(payload.category);
    expect(textNodeOf(chip).data).not.toBe("");
    expect(chip.childNodes).toHaveLength(1);
    expect(chip.style.getPropertyValue("--mention-image")).toBe("");
    const mask = chip.style.getPropertyValue("--mention-mask");
    expect(mask).toContain("data:image/svg+xml");
    expect(masks.has(mask)).toBe(false);
    masks.add(mask);
    expect(ui.apiRef.current?.getMarkdown()).toBe(`${payload.markdown} next`);
  }
  const fileIcons = new Set<string>();
  for (const [kind, data] of [
    ["file", undefined],
    ["directory", { kind: "directory", relativePath: FILE_PREFILL.value }],
  ] as const) {
    await viaApi(() => ui.apiRef.current?.setMention({ ...FILE_PREFILL, data }));
    const chip = mentionChips(ui.container)[0];
    if (!chip) throw new Error(`${kind} reference missing`);
    expect(textNodeOf(chip).data).toBe("Button.tsx");
    expect(chip.style.getPropertyValue("--mention-mask")).toBe("");
    const image = chip.style.getPropertyValue("--mention-image");
    expect(image).toMatch(/^url\(.+\)$/u);
    fileIcons.add(image);
  }
  expect(fileIcons.size).toBe(2);
});
