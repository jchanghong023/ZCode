// @vitest-environment jsdom
import "./env.js";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "bun:test";
import {
  MentionPanel,
  type MentionPanelSection,
} from "../../../packages/ui/src/mentions/components/MentionPanel.js";
import { ContextMentionOptionContent } from "../../../packages/ui/src/mentions/components/ContextMentionOptionContent.js";
import type { MentionItem } from "../../../packages/ui/src/mentions/mentionTypes.js";
import { render } from "../support/render.js";
import { FILE_PREFILL, WORKSPACE, panelOptions } from "./harness.js";

it("preserves flat option indices as a loading group turns into a failure and another group remains selectable", () => {
  const onSelect = vi.fn();
  const loading: MentionPanelSection = {
    id: "files",
    title: "Files",
    options: [],
    loading: true,
    emptyText: "No files",
  };
  const notice: MentionPanelSection = {
    id: "plugins",
    title: "Plugins",
    options: [],
    noticeText: "Plugin indexing paused",
    emptyText: "No plugins",
  };
  const skills: MentionPanelSection = {
    id: "skills",
    title: "Skills",
    emptyText: "No skills",
    options: [
      {
        id: "duplicate",
        label: "Review",
        description: "Review source changes",
        disabled: true,
        disabledReason: "Conflicting skill names",
      },
      {
        id: "triage",
        label: "Triage",
        description: "Triage new issues",
        meta: <small>Workspace</small>,
      },
      { id: "format", label: "Format", description: "Format the current document" },
    ],
  };
  const view = (sections: MentionPanelSection[]) => (
    <MentionPanel
      trigger="@"
      title="References"
      description="Type to filter"
      hasActiveQuery={false}
      footer={<kbd>Tab to insert</kbd>}
      emptyText="No entries"
      onSelect={onSelect}
      selectedIndex={1}
      sections={sections}
    />
  );
  const ui = render(view([loading, notice, skills]));
  expect(ui.container.querySelector('[aria-busy="true"]')?.getAttribute("aria-label")).toBe(
    "No files",
  );
  expect(ui.container.querySelector('[data-status="notice"]')?.textContent).toBe(
    "Plugin indexing paused",
  );
  expect(ui.container.textContent).toContain("Tab to insert");
  expect(ui.container.textContent).toContain("Type to filter");
  const [duplicate, triage, format] = panelOptions(ui.container);
  if (!duplicate || !triage || !format) throw new Error("missing skill options");
  expect(duplicate.getAttribute("aria-disabled")).toBe("true");
  expect(duplicate.textContent).toContain("Conflicting skill names");
  expect(triage.getAttribute("aria-selected")).toBe("true");
  expect(triage.textContent).toContain("Workspace");
  act(() => {
    format.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  expect(format.classList.contains("bg-hover")).toBe(true);
  expect(triage.getAttribute("aria-selected")).toBe("true");
  act(() => {
    format.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
    );
  });
  expect(format.classList.contains("bg-hover")).toBe(false);
  act(() => duplicate.click());
  expect(onSelect).not.toHaveBeenCalled();

  ui.rerender(view([{ ...loading, errorText: "Workspace search failed" }, notice, skills]));
  expect(ui.container.querySelector('[data-status="error"]')?.getAttribute("title")).toBe(
    "Workspace search failed",
  );
  expect(ui.container.querySelector('[aria-busy="true"]')).toBeNull();
  const ready = panelOptions(ui.container).find((option) => option.dataset.optionId === "triage");
  if (!ready) throw new Error("triage was hidden by a failure in another group");
  act(() => ready.click());
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(1);
});

it("an explicit row action is independent of primary selection and respects disabled state", () => {
  const select = vi.fn();
  const open = vi.fn();
  const view = (disabled: boolean) => (
    <MentionPanel
      title="Sessions"
      trigger="#"
      description=""
      hasActiveQuery
      sections={[
        {
          id: "history",
          title: "History",
          emptyText: "No sessions",
          showHeader: true,
          options: [
            {
              id: "sess_review",
              label: "Review",
              description: "Archived task",
              action: { label: "Open session", onAction: open },
              disabled,
            },
          ],
        },
      ]}
      onSelect={select}
      selectedIndex={0}
      emptyText="No matching sessions"
    />
  );
  const ui = render(view(true));
  const row = panelOptions(ui.container)[0];
  if (!row) throw new Error("missing archived session");
  const action = row.querySelector<HTMLButtonElement>('button[aria-label="Open session：Review"]');
  if (!action) throw new Error("missing explicit session action");
  expect(action.title).toBe("Open session");
  expect(action.disabled).toBe(true);
  act(() => {
    action.click();
    row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
  expect(select).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  ui.rerender(view(false));
  act(() => action.click());
  expect(open).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();

  const primary = row.querySelector<HTMLButtonElement>("button:first-child");
  if (!primary) throw new Error("missing primary option button");
  act(() => primary.click());
  expect(select).toHaveBeenCalledExactlyOnceWith(0);
  expect(open).toHaveBeenCalledTimes(1);
});

it("reference rows show file paths, folder names and unscoped values without inventing a root badge", () => {
  const file = { ...FILE_PREFILL, description: FILE_PREFILL.value } satisfies MentionItem;
  const ui = render(<ContextMentionOptionContent item={file} workspacePath={WORKSPACE} />);
  expect(ui.container.textContent).toContain("Button.tsx");
  expect(ui.container.querySelector('[title="project"]')?.textContent).toBe("project");
  const directory = {
    ...file,
    label: "forms",
    value: "fallback",
    data: { kind: "directory", relativePath: "src/forms" },
  } satisfies MentionItem;
  ui.rerender(<ContextMentionOptionContent item={directory} workspacePath={WORKSPACE} />);
  expect(ui.container.textContent).toContain("forms");
  expect(ui.container.textContent).not.toContain("fallback");
  expect(ui.container.querySelector('[title="project"]')).toBeNull();
  ui.rerender(
    <ContextMentionOptionContent
      item={{ ...file, value: "docs/guide.txt", data: undefined }}
      workspacePath={WORKSPACE}
    />,
  );
  expect(ui.container.textContent).toContain("guide.txt");
  expect(ui.container.textContent).not.toContain("Button.tsx");
});

it("scroll fades track the top and bottom of the results when the browser lacks ResizeObserver", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const observer = globalThis.ResizeObserver;
  const size = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  if (!size) throw new Error("offsetHeight unavailable");
  Reflect.deleteProperty(globalThis, "ResizeObserver");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("role") === "listbox" ? 100 : size.get?.call(this);
    },
  });
  onTestFinished(() => {
    globalThis.ResizeObserver = observer;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", size);
  });
  const options = Array.from({ length: 7 }, (_, index) => ({
    id: `file:${index}`,
    label: `Module ${index}`,
    description: `src/module-${index}.ts`,
  }));
  const ui = render(
    <MentionPanel
      title="Files"
      trigger="@"
      description=""
      sections={[
        {
          id: "files",
          title: "Files",
          options,
          emptyText: "No files",
        },
      ]}
      selectedIndex={0}
      hasActiveQuery
      emptyText="No files"
      onSelect={vi.fn()}
    />,
  );
  const list = ui.container.querySelector<HTMLDivElement>('[role="listbox"]');
  if (!list) throw new Error("scroll viewport missing");
  Object.defineProperties(list, { clientHeight: { value: 100 }, scrollHeight: { value: 238 } });
  // This declaration is writeable but the jsdom CSS parser discards mask-image gradients.
  Object.defineProperty(list.style, "maskImage", { configurable: true, writable: true, value: "" });
  act(() => {
    window.dispatchEvent(new Event("resize"));
    list.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(list.style.maskImage).toMatch(/black 0px.+transparent 100%/u);
  act(() => {
    list.scrollTop = 60;
    list.dispatchEvent(new Event("scroll"));
    list.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(list.style.maskImage).toMatch(/transparent 0px.+transparent 100%/u);
  act(() => {
    list.scrollTop = 138;
    list.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(list.style.maskImage).toMatch(/transparent 0px.+black 100%/u);
  ui.unmount();
});

it("without groups a query shows overall empty text instead of idle hints and actions", () => {
  const onSelect = vi.fn();
  const ui = render(
    <MentionPanel
      title="References"
      trigger="#"
      description="Type to filter"
      footer={<kbd>Tab to insert</kbd>}
      sections={[]}
      selectedIndex={0}
      hasActiveQuery
      onSelect={onSelect}
      emptyText="Nothing matches this query"
    />,
  );
  expect(ui.container.textContent).toBe("Nothing matches this query");
  expect(ui.container.querySelector('[role="listbox"]')).toBeNull();
});
