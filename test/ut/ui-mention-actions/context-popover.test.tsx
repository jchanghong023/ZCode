// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "bun:test";
import { ChatPromptEditor } from "../../../packages/ui/src/prompt-editor/ChatPromptEditor.js";
import { render } from "../support/render.js";
import {
  EditorProviders,
  FILE_PREFILL,
  WORKSPACE,
  findTextNode,
  flushAsync,
  flushFrame,
  focusEditor,
  makeEditorServices,
  mentionChips,
  panelOptions,
  selectDomRange,
  selectedOptionId,
  typeText,
} from "../ui-editor/harness.js";

it("anchors the context popover to the external composer lane and keyboard-inserts into the saved range", async () => {
  const lane = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => lane.remove());
  vi.spyOn(lane, "getBoundingClientRect").mockReturnValue(new DOMRect(168, 400, 500, 0));
  const width = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
  const height = vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(768);
  onTestFinished(() => {
    width.mockRestore();
    height.mockRestore();
  });
  const services = makeEditorServices({
    fileEntries: [{ path: FILE_PREFILL.data.path, relativePath: FILE_PREFILL.value }],
    tree: {
      projects: [{ id: "work", name: "Work" }],
      tasks: [
        {
          taskId: "sess_prior",
          title: "Prior work",
          createdAt: 1,
          updatedAt: 2,
          projectId: "work",
          workspacePath: WORKSPACE,
        },
      ],
    },
  });
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  const ui = render(
    <EditorProviders services={services}>
      <ChatPromptEditor
        workspacePath={WORKSPACE}
        taskId={null}
        inputLabel="Draft"
        showMentionButton
        submitLabel="Send"
        triggerPanelContainer={lane}
        onChange={onChange}
        onSubmit={onSubmit}
      />
    </EditorProviders>,
  );
  const root = focusEditor(ui.container);
  await typeText(ui.container, "Compare placeholder today");
  const text = findTextNode(root, "Compare placeholder today");
  await selectDomRange(text, 8, text, 19);
  const trigger = ui.container.querySelector<HTMLButtonElement>(
    "[data-composer-action-menu] button",
  );
  if (!trigger) throw new Error("Context menu button missing");
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(220, 484, 28, 28));
  act(() => trigger.click());
  await flushAsync(3);
  await flushFrame();

  const popover = document.body.querySelector<HTMLElement>(
    '[role="dialog"][data-slot="popover-content"]',
  );
  if (!popover) throw new Error("Context popover missing");
  expect(document.activeElement).toBe(popover);
  expect(ui.container.contains(popover)).toBe(false);
  expect(popover.dataset.side).toBe("top");
  expect(popover.dataset.align).toBe("start");
  expect(popover.parentElement?.style.getPropertyValue("--radix-popper-anchor-width")).toBe(
    "500px",
  );
  const options = panelOptions(popover);
  expect(options.map((row) => row.dataset.optionId)).toEqual([
    FILE_PREFILL.id,
    "session:sess_prior",
  ]);

  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => popover.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
  };
  press("ArrowUp");
  expect(selectedOptionId(popover)).toBe("session:sess_prior");
  const file = options[0];
  if (!file) throw new Error("File option missing");
  act(() => file.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(file.classList.contains("bg-hover")).toBe(true);
  expect(selectedOptionId(popover)).toBe("session:sess_prior");
  act(() =>
    file.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: popover })),
  );
  expect(file.classList.contains("bg-hover")).toBe(false);
  press("Tab");
  await flushAsync(3);
  expect(popover.isConnected).toBe(false);
  expect(document.activeElement).toBe(root);
  expect(mentionChips(ui.container)[0]?.dataset.mentionCategory).toBe("sessions");
  expect(onChange).toHaveBeenLastCalledWith("Compare [#Prior work](#sess_prior)  today");
  expect(onSubmit).not.toHaveBeenCalled();
});
