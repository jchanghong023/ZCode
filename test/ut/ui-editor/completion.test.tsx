// @vitest-environment jsdom
import "./env.js";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  coerceEnabledMentionIndex,
  getNextEnabledMentionIndex,
  getWrappedMentionIndex,
} from "../../../packages/ui/src/mentions/MentionPlugin.js";
import {
  COMMANDS,
  FILE_PREFILL,
  WORKSPACE,
  findTextNode,
  flushAsync,
  focusEditor,
  keyDown,
  makeMentionSources,
  mentionChips,
  mountEditor,
  panelOptions,
  rootElement,
  selectDomRange,
  selectedOptionId,
  typeText,
  viaApi,
} from "./harness.js";

const tree = {
  projects: [
    { id: "alpha", name: "Alpha project" },
    { id: "beta", name: "Beta project" },
  ],
  tasks: [
    {
      taskId: "sess_1",
      title: "Alpha work",
      projectId: "alpha",
      workspacePath: WORKSPACE,
      createdAt: 10,
      updatedAt: 50,
    },
    {
      taskId: "sess_2",
      title: "Beta review",
      projectId: "beta",
      workspacePath: "/workspace/other",
      workspaceIdentity: "other-workspace",
      createdAt: 11,
      updatedAt: 100,
    },
  ],
};
const sources = makeMentionSources({
  tree,
  files: [
    { path: FILE_PREFILL.data.path, relativePath: FILE_PREFILL.value },
    { path: `${WORKSPACE}/README.md`, relativePath: "README.md" },
  ],
});

function dispatchMouse(target: Element, type: "mousedown" | "click") {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  act(() => target.dispatchEvent(event));
  return event;
}

it("navigates both slash groups, clamps the first row, and accepts a skill without sending", async () => {
  const submit = vi.fn();
  const ui = mountEditor({ onSubmit: submit });
  focusEditor(ui.container);
  await typeText(ui.container, "/");
  expect(panelOptions(ui.panel).map((option) => option.dataset.sectionId)).toEqual([
    "commands",
    "commands",
    "commands",
    "skills",
    "skills",
  ]);
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:compact");
  keyDown(ui.container, { key: "ArrowUp" });
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:compact");
  for (let i = 0; i < 6; i++) keyDown(ui.container, { key: "ArrowDown" });
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:skill:triage");
  keyDown(ui.container, { key: "Tab", shiftKey: true });
  expect(ui.apiRef.current?.getMarkdown()).toBe("/");
  expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(true);
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("/skill:triage ");
  expect(panelOptions(ui.panel)).toEqual([]);
  expect(submit).not.toHaveBeenCalled();
});

it("dismisses slash on Escape, reopens on a changed query, and updates as the catalog changes", async () => {
  const ui = mountEditor();
  focusEditor(ui.container);
  await typeText(ui.container, "/m");
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:model");
  keyDown(ui.container, { key: "Escape" });
  expect(panelOptions(ui.panel)).toEqual([]);
  await typeText(ui.container, "o");
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:model");
  ui.rerender({ commands: COMMANDS.filter(({ name }) => name === "goal") });
  expect(panelOptions(ui.panel)).toEqual([]);
  expect(
    ui.panel.querySelector('[data-section-id="commands"][data-status="empty"]'),
  ).not.toBeNull();
  expect(keyDown(ui.container, { key: "ArrowDown" }).defaultPrevented).toBe(false);
  expect(keyDown(ui.container, { key: "ArrowUp" }).defaultPrevented).toBe(false);
  expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(false);
  expect(ui.apiRef.current?.getMarkdown()).toBe("/mo");
  ui.rerender({ commands: COMMANDS });
  const option = panelOptions(ui.panel).find((el) => el.textContent?.includes("/model"));
  if (!option) throw new Error("model suggestion missing");
  expect(dispatchMouse(option, "mousedown").defaultPrevented).toBe(true);
  dispatchMouse(option, "click");
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("/model ");
});

it("moving into an existing slash token keeps its tail available for replacement", async () => {
  const ui = mountEditor();
  const root = focusEditor(ui.container);
  await typeText(ui.container, "/model");
  const text = findTextNode(root, "/model");
  await selectDomRange(text, 3, text, 3);
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:model");
  keyDown(ui.container, { key: "Enter" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("/model ");
});

it("does not reopen suggestions while browsing historical slash and mention prompts", async () => {
  const ui = mountEditor({ promptHistory: ["@Button", "/model"], mentionSources: sources });
  focusEditor(ui.container);
  keyDown(ui.container, { key: "ArrowUp" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("/model");
  expect(ui.panel.textContent).toBe("");
  keyDown(ui.container, { key: "ArrowUp" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("@Button");
  expect(ui.panel.textContent).toBe("");
});

it("blurring an open slash panel releases its keyboard interception", async () => {
  const submit = vi.fn(() => false);
  const ui = mountEditor({ onSubmit: submit });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "/mo");
  expect(selectedOptionId(ui.panel)).toBe("conversation-command:model");
  act(() => root.blur());
  expect(ui.panel.textContent).toBe("");
  keyDown(ui.container, { key: "Enter" });
  expect(submit).toHaveBeenCalledWith("/mo");
});

it("queries files as the user types, presents workspace context, and replaces only the active reference", async () => {
  const ui = mountEditor({ mentionSources: sources });
  focusEditor(ui.container);
  await viaApi(() => ui.apiRef.current?.setText("Compare @But with design"));
  const text = findTextNode(rootElement(ui.container), "Compare @But with design");
  await selectDomRange(text, "Compare @But".length, text, "Compare @But".length);
  await typeText(ui.container, "t");
  await flushAsync(3);
  const item = panelOptions(ui.panel).find((el) => el.dataset.optionId === FILE_PREFILL.id);
  if (!item) throw new Error("file search result missing");
  expect(item.textContent).toContain("Button.tsx");
  expect(item.querySelector('[title="project"]')?.textContent).toBe("project");
  expect(ui.panel.textContent).not.toContain("README.md");
  keyDown(ui.container, { key: "Enter" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe(`Compare ${FILE_PREFILL.markdown}  with design`);
  expect(mentionChips(ui.container).map((chip) => chip.dataset.mentionId)).toEqual([
    FILE_PREFILL.id,
  ]);
});

it("switches from a dismissed @ query to skills, wraps selection and inserts a structured skill", async () => {
  const ui = mountEditor({ mentionSources: sources });
  focusEditor(ui.container);
  await typeText(ui.container, "@r");
  await flushAsync(3);
  expect(panelOptions(ui.panel).some((el) => el.textContent?.includes("README.md"))).toBe(true);
  keyDown(ui.container, { key: "Escape" });
  expect(ui.panel.textContent).toBe("");
  await viaApi(() => ui.apiRef.current?.setText("$"));
  await flushAsync(3);
  const items = panelOptions(ui.panel);
  expect(items.map((el) => el.textContent)).toEqual([
    expect.stringContaining("review"),
    expect.stringContaining("triage"),
  ]);
  keyDown(ui.container, { key: "ArrowUp" });
  expect(selectedOptionId(ui.panel)).toBe(items[1]?.dataset.optionId);
  keyDown(ui.container, { key: "ArrowDown" });
  expect(selectedOptionId(ui.panel)).toBe(items[0]?.dataset.optionId);
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("$review ");
  expect(mentionChips(ui.container)[0]?.dataset.mentionCategory).toBe("skills");
});

it.each(["Alt+Enter", "row action"])(
  "opens a # session via %s without inserting or submitting it",
  async (action) => {
    const open = vi.fn();
    const submit = vi.fn();
    const ui = mountEditor({ mentionSources: sources, onOpenSession: open, onSubmit: submit });
    focusEditor(ui.container);
    await typeText(ui.container, "#Beta");
    await flushAsync(3);
    expect(ui.panel.textContent).toContain("Beta project");
    expect(ui.panel.textContent).toContain("Beta review");
    expect(ui.panel.textContent).not.toContain("Alpha work");
    if (action === "Alt+Enter") {
      expect(keyDown(ui.container, { key: "Enter", altKey: true }).defaultPrevented).toBe(true);
    } else {
      const button = ui.panel.querySelector('button[aria-keyshortcuts="Alt+Enter"]');
      if (!button) throw new Error("open session action missing");
      expect(dispatchMouse(button, "mousedown").defaultPrevented).toBe(true);
      dispatchMouse(button, "click");
    }
    expect(open).toHaveBeenCalledExactlyOnceWith({
      sessionId: "sess_2",
      workspacePath: "/workspace/other",
      workspaceIdentity: "other-workspace",
    });
    expect(submit).not.toHaveBeenCalled();
    expect(ui.apiRef.current?.getMarkdown()).toBe("#Beta");
    expect(ui.panel.textContent).toBe("");
  },
);

it("Shift+Enter in session search edits the draft rather than choosing the highlighted session", async () => {
  const open = vi.fn();
  const submit = vi.fn();
  const ui = mountEditor({ mentionSources: sources, onOpenSession: open, onSubmit: submit });
  focusEditor(ui.container);
  await typeText(ui.container, "#Beta");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Beta review");
  keyDown(ui.container, { key: "Enter", shiftKey: true });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("#Beta\n");
  expect(mentionChips(ui.container)).toEqual([]);
  expect(open).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("ordinary # row selection inserts a reference instead of opening the session", async () => {
  const open = vi.fn();
  const ui = mountEditor({ mentionSources: sources, onOpenSession: open });
  focusEditor(ui.container);
  await typeText(ui.container, "#Alpha");
  await flushAsync(3);
  const option = panelOptions(ui.panel)[0];
  if (!option) throw new Error("session result missing");
  expect(dispatchMouse(option, "mousedown").defaultPrevented).toBe(true);
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("[#Alpha work](#sess_1) ");
  expect(open).not.toHaveBeenCalled();
});

it("shows pending and failed file lookup without letting an empty option accept Tab", async () => {
  const pending = Promise.withResolvers<{ path: string; relativePath: string }[]>();
  const ui = mountEditor({ mentionSources: makeMentionSources({ search: () => pending.promise }) });
  focusEditor(ui.container);
  await typeText(ui.container, "@missing");
  expect(ui.panel.querySelector('[data-section-id="files"][aria-busy="true"]')).not.toBeNull();
  await act(async () => pending.reject(new Error("Search index not available")));
  const error = ui.panel.querySelector('[data-section-id="files"][data-status="error"]');
  expect(error?.textContent).toBe("Search index not available");
  expect(keyDown(ui.container, { key: "Tab" }).defaultPrevented).toBe(false);
  expect(keyDown(ui.container, { key: "ArrowUp" }).defaultPrevented).toBe(false);
  expect(keyDown(ui.container, { key: "ArrowDown" }).defaultPrevented).toBe(false);
  expect(ui.apiRef.current?.getMarkdown()).toBe("@missing");
});

it("leaving the editor clears mention navigation without changing the draft", async () => {
  const ui = mountEditor({ mentionSources: sources });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "#Beta");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Beta review");
  act(() => root.blur());
  expect(ui.panel.textContent).toBe("");
  expect(ui.apiRef.current?.getMarkdown()).toBe("#Beta");
});

it("closing and re-enabling the input clears an open panel without losing the query", async () => {
  const ui = mountEditor({ mentionSources: sources });
  focusEditor(ui.container);
  await typeText(ui.container, "@Button");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Button.tsx");
  ui.rerender({ disabled: true });
  expect(ui.panel.textContent).toBe("");
  expect(ui.apiRef.current?.getMarkdown()).toBe("@Button");
  ui.rerender({ disabled: false });
  focusEditor(ui.container);
  await viaApi(() => ui.apiRef.current?.setText("@But"));
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Button.tsx");
});

it("does not repeatedly replace desktop IME candidates while their reference query is still composing", async () => {
  const ui = mountEditor({ mentionSources: sources });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "@");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("README.md");
  act(() => {
    root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  await typeText(ui.container, "But");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("README.md");
  act(() => {
    root.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  });
  await typeText(ui.container, "t");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Button.tsx");
  expect(ui.panel.textContent).not.toContain("README.md");
});

it("Android keyboard composition still previews filtered file references before committing", async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Android Chrome" });
  onTestFinished(() => {
    if (original) Object.defineProperty(navigator, "userAgent", original);
    else Reflect.deleteProperty(navigator, "userAgent");
  });
  const ui = mountEditor({ mentionSources: sources });
  const root = focusEditor(ui.container);
  await typeText(ui.container, "@");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("README.md");
  act(() => {
    root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  await typeText(ui.container, "ut");
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Button.tsx");
  expect(ui.panel.textContent).not.toContain("README.md");
});

it("keyboard selection skips unavailable rows in both directions and survives empty results", () => {
  const options = [
    { disabled: false },
    { disabled: true },
    { disabled: true },
    { disabled: false },
  ];
  expect(getNextEnabledMentionIndex(0, 1, options)).toBe(3);
  expect(getNextEnabledMentionIndex(3, -1, options)).toBe(0);
  expect(getNextEnabledMentionIndex(3, 1, options)).toBe(0);
  expect(coerceEnabledMentionIndex(2, options)).toBe(0);
  expect(coerceEnabledMentionIndex(9, options)).toBe(3);
  const unavailable = options.map(() => ({ disabled: true }));
  expect(coerceEnabledMentionIndex(2, unavailable)).toBe(2);
  expect(getNextEnabledMentionIndex(2, -1, unavailable)).toBe(2);
  expect(coerceEnabledMentionIndex(2, [])).toBe(0);
  expect(getNextEnabledMentionIndex(2, 1, [])).toBe(0);
  expect(getWrappedMentionIndex(2, -1, 0)).toBe(0);
});

it("disabling only @ leaves # session references available", async () => {
  const ui = mountEditor({ enableAtMentionPanel: false, mentionSources: sources });
  focusEditor(ui.container);
  await typeText(ui.container, "@Button");
  expect(ui.panel.textContent).toBe("");
  await viaApi(() => ui.apiRef.current?.setText("#Alpha"));
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Alpha work");
});
