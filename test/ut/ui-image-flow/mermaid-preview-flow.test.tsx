// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "bun:test";
import {
  CodeBlock,
  CodeBlockHeader,
} from "../../../packages/ui/src/components/ai-elements/code-block.js";
import { DiagramPreviewDialog } from "../../../packages/ui/src/components/ai-elements/diagram-preview-dialog.js";
import { UI_MESSAGES } from "../../../packages/ui/src/i18n/localeMessages.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { render } from "../support/render.js";
import { createPlatformMock } from "../ui-messages/helpers.js";
import {
  buttonByLabel,
  byText,
  click,
  flush,
  openWithKeyboard,
  pointer,
  polyfillDom,
  wrapIntl,
} from "../ui-preferences/harness.js";

const renderer = vi.hoisted(() => vi.fn<(id: string, code: string) => Promise<{ svg: string }>>());
vi.mock("@streamdown/mermaid", () => ({
  createMermaidPlugin: () => ({ getMermaid: () => ({ render: renderer }) }),
}));

beforeEach(() => {
  renderer.mockReset();
  polyfillDom();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 1;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function canvas() {
  const dialog = document.querySelector<HTMLElement>("[role='dialog']");
  const content = dialog?.querySelector<HTMLElement>("[role='img']");
  const viewport = content?.parentElement;
  if (!dialog || !content || !viewport) throw new Error("Missing enlarged Mermaid diagram");
  return { dialog, content, viewport };
}

function resize(viewport: HTMLElement, width: number, height: number) {
  Object.defineProperties(viewport, {
    clientWidth: { configurable: true, value: width },
    clientHeight: { configurable: true, value: height },
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

it("keeps the panned fullscreen diagram during streamed edits, skips stale queued work, and fits the recovered diagram in place", async () => {
  const first = "flowchart TD\n A[Original] --> B";
  const broken = "flowchart TD\n A[Draft] --> [";
  const superseded = "flowchart TD\n A[Superseded] --> B";
  const current = "flowchart TD\n A[Current] --> C";
  const oldXml = '<svg viewBox="0 0 100 50"><text>Original</text></svg>';
  const newXml = '<svg viewBox="0 0 200 100"><text>Current</text></svg>';
  const obsolete = Promise.withResolvers<{ svg: string }>();
  const replacement = Promise.withResolvers<{ svg: string }>();
  const platform = createPlatformMock().service;
  const block = (code: string) =>
    wrapIntl(
      <PlatformProvider platform={platform}>
        <CodeBlock code={code} language="mermaid" enableSyntaxHighlighting={false}>
          <CodeBlockHeader language="mermaid" />
        </CodeBlock>
      </PlatformProvider>,
    );
  renderer
    .mockResolvedValueOnce({ svg: oldXml })
    .mockReturnValueOnce(obsolete.promise)
    .mockReturnValueOnce(replacement.promise);
  const { container, rerender } = render(block(first));
  await flush();
  const inline = container.querySelector("[role='img']")!;
  expect(inline.querySelector("text")?.textContent).toBe("Original");
  act(() => {
    inline.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  const { dialog, content, viewport } = canvas();
  resize(viewport, 264, 164);
  expect(content.style.transform).toBe("translate(32px, 32px) scale(2)");
  pointer(viewport, "pointerdown", { pointerId: 5, x: 90, y: 70 });
  pointer(viewport, "pointermove", { pointerId: 5, x: 110, y: 80 });
  pointer(viewport, "pointerup", { pointerId: 5 });
  expect(content.style.transform).toBe("translate(52px, 42px) scale(2)");

  rerender(block(broken));
  await flush();
  expect(renderer.mock.calls.map(([, code]) => code)).toEqual([first, broken]);
  rerender(block(superseded));
  await flush();
  rerender(block(current));
  await flush();
  expect(canvas().dialog).toBe(dialog);
  expect(content.querySelector("text")?.textContent).toBe("Original");
  expect(content.style.transform).toBe("translate(52px, 42px) scale(2)");

  obsolete.reject(new Error("Incomplete link"));
  await flush();
  expect(renderer.mock.calls.map(([, code]) => code)).toEqual([first, broken, current]);
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(content.querySelector("text")?.textContent).toBe("Original");
  replacement.resolve({ svg: newXml });
  await flush();
  expect(canvas().dialog).toBe(dialog);
  expect(content.querySelector("text")?.textContent).toBe("Current");
  expect(content.style.transform).toBe("translate(32px, 32px) scale(1)");
  click(buttonByLabel(dialog, UI_MESSAGES["codeBlock.mermaid.close"]!)!);
  await flush();
  expect(document.querySelector("[role='dialog']")).toBeNull();
  expect(container.querySelector("[role='img'] text")?.textContent).toBe("Current");
});

it("uses the measured root bbox inside a CSS-sized SVG when fitting and resetting to actual size", async () => {
  // jsdom has no SVG layout; supply the browser's declarations, CSS size, and root ink bounds.
  const prototype = SVGSVGElement.prototype;
  for (const property of ["width", "height"] as const) {
    if (property in prototype) continue;
    Object.defineProperty(prototype, property, {
      configurable: true,
      value: { baseVal: { value: 0 } },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(prototype, property);
    });
  }
  // React may replace the inner SVG on viewport updates, so emulate geometry on newly created roots too.
  const restore: Array<() => void> = [];
  for (const [property, descriptor] of Object.entries({
    clientWidth: { get: () => 240 },
    clientHeight: { get: () => 180 },
    getBBox: { value: () => new DOMRect(30, 20, 80, 40) },
  })) {
    const original = Object.getOwnPropertyDescriptor(prototype, property);
    Object.defineProperty(prototype, property, { ...descriptor, configurable: true });
    restore.push(() => {
      if (original) Object.defineProperty(prototype, property, original);
      else Reflect.deleteProperty(prototype, property);
    });
  }
  onTestFinished(() => {
    for (const cleanup of restore) cleanup();
  });
  render(
    wrapIntl(
      <DiagramPreviewDialog
        open
        onOpenChange={vi.fn()}
        title="CSS-sized chart"
        svg='<svg style="width: 240px; height: 180px"><text>CSS layout</text></svg>'
      />,
    ),
  );
  const { dialog, content, viewport } = canvas();
  resize(viewport, 224, 144);
  expect(content.style.width).toBe("240px");
  expect(content.style.height).toBe("180px");
  expect(content.style.transform).toBe("translate(-28px, -8px) scale(2)");

  const zoom = buttonByLabel(dialog, UI_MESSAGES["codeBlock.mermaid.zoomLevel"]!)!;
  openWithKeyboard(zoom);
  click(byText(document.body, UI_MESSAGES["codeBlock.mermaid.resetZoom"]!, "[role='menuitem']"));
  await flush();
  expect(zoom.textContent).toBe("100%");
  expect(content.style.transform).toBe("translate(42px, 32px) scale(1)");
});
