// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { BackgroundWorkSummary } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT,
  type PptxElementReference,
} from "../../../packages/ui/src/lib/pptxElementReference.js";
import { ConversationBackgroundWorkTrigger } from "../../../packages/ui/src/v4/composer/ConversationBackgroundWorkTrigger.js";
import { PptxElementReferenceChip } from "../../../packages/ui/src/v4/composer/PptxElementReferenceChip.js";
import { usePptxElementReferences } from "../../../packages/ui/src/v4/composer/usePptxElementReferences.js";
import {
  buttonByLabel,
  click,
  renderWith,
  stubResizeObserver,
  until,
  wrap,
} from "../ui-rows/helpers.js";

function work(
  workId: string,
  kind: BackgroundWorkSummary["kind"],
  status: BackgroundWorkSummary["status"],
): BackgroundWorkSummary {
  return { workId, kind, status, title: workId, startedAt: 1, anchorRowId: null };
}

it("announces workflow-only activity, distinguishes the details destination, and hides once work finishes", async () => {
  stubResizeObserver();
  const recurring = work("weekly-import", "workflow", "running");
  const completed = work("previous-export", "bash", "resultPending");
  const openPanel = vi.fn();
  const openDetails = vi.fn();
  const label = "打开运行中的后台任务：Bash 0 个，工作流 1 个，子代理 0 个，共 1 个";
  const { container, rerender } = renderWith(
    <ConversationBackgroundWorkTrigger
      backgroundWorks={[recurring, completed]}
      onOpen={openPanel}
    />,
  );
  const button = buttonByLabel(container, label);
  await act(async () => button.focus());
  await until(() =>
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("打开运行中的工作流"),
  );
  await click(button);
  expect(openPanel).toHaveBeenCalledTimes(1);
  await act(async () => button.blur());
  rerender(
    wrap(
      <ConversationBackgroundWorkTrigger
        backgroundWorks={[recurring]}
        openTarget="workflow-run"
        onOpen={openDetails}
      />,
    ),
  );
  await act(async () => buttonByLabel(container, label).focus());
  await until(() =>
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("打开工作流详情"),
  );
  await click(buttonByLabel(container, label));
  expect(openDetails).toHaveBeenCalledTimes(1);
  expect(openPanel).toHaveBeenCalledTimes(1);
  rerender(
    wrap(
      <ConversationBackgroundWorkTrigger
        backgroundWorks={[{ ...recurring, status: "failed" }, completed]}
        onOpen={openPanel}
      />,
    ),
  );
  expect(container.querySelector("button")).toBeNull();
});

function reference(
  id: string,
  overrides: Partial<PptxElementReference> = {},
): PptxElementReference {
  return {
    id,
    nodeId: id,
    workspacePath: "/decks/quarterly",
    sourcePath: "/decks/quarterly/board.pptx",
    sourceTitle: "Board review",
    sourceFingerprint: `sha256:${"a".repeat(64)}`,
    slideIndex: 2,
    slidePart: "ppt/slides/slide3.xml",
    nodeName: "Default name",
    nodeType: "shape",
    bounds: { x: 0, y: 0, width: 100, height: 50 },
    zIndex: 1,
    capturedAt: 10,
    ...overrides,
  };
}

function add(reference: PptxElementReference) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, {
        detail: reference,
        cancelable: true,
      }),
    );
  });
}

function DraftReferences({
  scopeId,
  onOpen,
}: {
  scopeId?: string;
  onOpen?: (reference: PptxElementReference) => void;
}) {
  const { references, removeReference, clearReferences } = usePptxElementReferences({
    workspacePath: "/decks/quarterly",
    scopeId,
  });
  return (
    <PptxElementReferenceChip
      references={references}
      onOpen={onOpen}
      onRemove={removeReference}
      onRemoveAll={clearReferences}
    />
  );
}

function popover() {
  const content = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!content) throw new Error("Missing presentation reference details");
  return content;
}

it("opens the selected element, removes only its own pill entry, and isolates unscoped references from a saved conversation", async () => {
  stubResizeObserver();
  const open = vi.fn();
  const { container, rerender } = renderWith(<DraftReferences onOpen={open} />);
  const heading = reference("text-7", {
    selectedText: "Revenue in Q3",
    text: "Full heading text",
    comment: "Use the final numbers",
  });
  const picture = reference("picture-5", { nodeType: "picture", nodeName: "" });
  add(heading);
  add(picture);
  await click(buttonByLabel(container, "2 个幻灯片元素"));
  const headingEntry = [...popover().querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Revenue in Q3"),
  );
  if (!headingEntry) throw new Error("Missing selected text in reference details");
  expect(headingEntry.textContent).toContain("Board review · 3 · text-7");
  expect(headingEntry.textContent).toContain("Use the final numbers");
  expect(headingEntry.textContent).not.toContain("Full heading text");
  await click(headingEntry);
  expect(open).toHaveBeenCalledExactlyOnceWith(heading);
  const pictureEntry = [...popover().querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("picture"),
  );
  if (!pictureEntry?.parentElement) throw new Error("Missing picture reference details");
  expect(pictureEntry.textContent).toContain("Board review · 3 · picture-5");
  await click(buttonByLabel(pictureEntry.parentElement, "移除幻灯片元素"));
  expect(popover().textContent).not.toContain("picture-5");
  expect(popover().textContent).toContain("text-7");
  expect(open).toHaveBeenCalledTimes(1);

  rerender(wrap(<DraftReferences scopeId="presentation-session" onOpen={open} />));
  expect(container.querySelector("button")).toBeNull();
  add(
    reference("chart-2", {
      nodeName: "Growth chart",
      nodeType: "chart",
      comment: "Use percentages",
    }),
  );
  rerender(wrap(<DraftReferences scopeId="presentation-session" />));
  await click(buttonByLabel(container, "1 个幻灯片元素"));
  expect(popover().textContent).toContain("Growth chart");
  expect(popover().textContent).toContain("Use percentages");
  expect(popover().querySelectorAll("button")).toHaveLength(1);
  expect(buttonByLabel(popover(), "移除幻灯片元素")).not.toBeNull();
  await click(buttonByLabel(popover(), "移除幻灯片元素"));
  expect(container.querySelector("button")).toBeNull();

  rerender(wrap(<DraftReferences onOpen={open} />));
  await click(buttonByLabel(container, "1 个幻灯片元素"));
  expect(popover().textContent).toContain("text-7");
  expect(popover().textContent).not.toContain("chart-2");
  expect(popover().textContent).not.toContain("picture-5");
  await click(buttonByLabel(container, "移除幻灯片元素"));
  expect(container.querySelector("button")).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
