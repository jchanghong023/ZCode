// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqSketchButton } from "../../../packages/ui/src/aireq/tools/AIReqSketchButton.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import {
  Providers,
  buttonByLabel,
  click,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
} from "./helpers.js";

polyfillDom();
initEmployee();

afterEach(() => {
  vi.restoreAllMocks();
});

const PNG_BYTES = [137, 80, 78, 71, 13, 10, 26, 10, 7, 8, 9];
const validPngBase64 = btoa(String.fromCharCode(...PNG_BYTES));

function setup(
  options: {
    disabled?: boolean;
    controlled?: boolean;
    addFiles?: (files: File[]) => string[];
  } = {},
) {
  const source = makeSource();
  const onAddFiles = vi.fn(options.addFiles ?? ((files: File[]) => files.map(() => "added")));
  const onReturnToComposer = vi.fn();
  const onOpenChange = vi.fn();
  let open = false;
  const tree = (disabled = options.disabled ?? false) => (
    <Providers source={source}>
      <AIReqSketchButton
        disabled={disabled}
        dialog={options.controlled ? { open, onOpenChange } : undefined}
        onAddFiles={onAddFiles}
        onReturnToComposer={onReturnToComposer}
      />
    </Providers>
  );
  const view = render(tree());
  return {
    ...view,
    source,
    onAddFiles,
    onReturnToComposer,
    onOpenChange,
    rerenderDisabled: (disabled: boolean) => view.rerender(tree(disabled)),
    setControlledOpen: (next: boolean) => {
      open = next;
      view.rerender(tree());
    },
  };
}

async function openStandalone() {
  await click(buttonByLabel(document.body, "画图"));
  await flush(3);
  const frame = document.querySelector<HTMLIFrameElement>("iframe[title='Sketch 画图']");
  if (!frame) throw new Error("sketch iframe not rendered");
  // Record iframe-bound postMessage calls instead of delivering them.
  const posted: unknown[] = [];
  const win = frame.contentWindow;
  if (!win) throw new Error("sketch iframe has no content window");
  vi.spyOn(win, "postMessage").mockImplementation((message: unknown) => {
    posted.push(message);
  });
  return { frame, posted };
}

function dispatchSketchMessage(
  frame: HTMLIFrameElement,
  data: unknown,
  init: { origin?: string; source?: Window | null } = {},
) {
  const event = new MessageEvent("message", {
    data,
    origin: init.origin ?? window.location.origin,
  });
  Object.defineProperty(event, "source", {
    value: init.source === undefined ? frame.contentWindow : init.source,
  });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe("AIReqSketchButton", () => {
  it("renders nothing without an AIReq data source", async () => {
    render(
      <ZCodeIntlProvider>
        <TooltipProvider>
          <AIReqSketchButton
            disabled={false}
            onAddFiles={vi.fn(() => [])}
            onReturnToComposer={vi.fn()}
          />
        </TooltipProvider>
      </ZCodeIntlProvider>,
    );
    await flush(1);
    expect(document.querySelector("[data-testid='aireq-sketch-open']")).toBeNull();
  });

  it("prevents opening the sketch canvas when the composer is disabled", async () => {
    setup({ disabled: true });
    const trigger = buttonByLabel(document.body, "画图");
    expect(trigger.disabled).toBe(true);
    await click(trigger);
    expect(document.querySelector("iframe[title='Sketch 画图']")).toBeNull();
  });

  it("accepts a valid PNG submit from the iframe as a sketch attachment and closes", async () => {
    const { onAddFiles, onReturnToComposer } = setup();
    const { frame } = await openStandalone();
    dispatchSketchMessage(frame, {
      type: "aireq-sketch",
      action: "submit",
      dataBase64: validPngBase64,
    });
    await flush(3);
    expect(onAddFiles).toHaveBeenCalledTimes(1);
    const file = vi.mocked(onAddFiles).mock.calls[0]?.[0]?.[0];
    expect(file?.name).toMatch(/^sketch-\d+\.png$/);
    expect(file?.type).toBe("image/png");
    expect(file?.size).toBe(PNG_BYTES.length);
    expect(document.querySelector("[role='dialog']")).toBeNull();
    // Radix 在弹层卸载后归还焦点，不以固定次数的微任务推断回调已发生。
    await vi.waitFor(() => expect(onReturnToComposer).toHaveBeenCalledTimes(1));
  });

  it("rejects non-PNG payloads back to the canvas and keeps the dialog open", async () => {
    const { onAddFiles } = setup();
    const { frame, posted } = await openStandalone();
    dispatchSketchMessage(frame, {
      type: "aireq-sketch",
      action: "submit",
      dataBase64: btoa("not a png"),
    });
    await flush(2);
    expect(onAddFiles).not.toHaveBeenCalled();
    expect(posted).toEqual([
      {
        type: "aireq-sketch-error",
        message: expect.stringContaining("画图结果无法添加为附件"),
      },
    ]);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
  });

  it("reports composer refusal and disabled submits to the canvas without closing", async () => {
    const refusing = setup({ addFiles: vi.fn(() => []) });
    const first = await openStandalone();
    dispatchSketchMessage(first.frame, {
      type: "aireq-sketch",
      action: "submit",
      dataBase64: validPngBase64,
    });
    await flush(2);
    expect(refusing.onAddFiles).toHaveBeenCalledTimes(1);
    expect(first.posted).toHaveLength(1);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    refusing.unmount();

    // A disabled standalone trigger cannot open the dialog; reach the disabled
    // submit path through the controlled dialog the composer owns.
    const second = setup({ controlled: true, disabled: true });
    second.setControlledOpen(true);
    await flush(3);
    const frame = document.querySelector<HTMLIFrameElement>("iframe[title='Sketch 画图']");
    if (!frame) throw new Error("controlled sketch iframe not rendered");
    const posted: unknown[] = [];
    const win = frame.contentWindow;
    if (!win) throw new Error("controlled sketch iframe has no content window");
    vi.spyOn(win, "postMessage").mockImplementation((message: unknown) => {
      posted.push(message);
    });
    dispatchSketchMessage(frame, {
      type: "aireq-sketch",
      action: "submit",
      dataBase64: validPngBase64,
    });
    await flush(2);
    expect(second.onAddFiles).not.toHaveBeenCalled();
    expect(posted).toEqual([
      {
        type: "aireq-sketch-error",
        message: expect.stringContaining("画图结果无法添加为附件"),
      },
    ]);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
  });

  it("ignores messages from foreign origins, other windows, and unrelated types", async () => {
    const { onAddFiles } = setup();
    const { frame, posted } = await openStandalone();
    const payload = { type: "aireq-sketch", action: "submit", dataBase64: validPngBase64 };
    dispatchSketchMessage(frame, payload, { origin: "https://evil.example" });
    dispatchSketchMessage(frame, payload, { source: window });
    dispatchSketchMessage(frame, { type: "other", action: "submit", dataBase64: validPngBase64 });
    dispatchSketchMessage(frame, { type: "aireq-sketch", action: "unknown" });
    dispatchSketchMessage(frame, "string-payload");
    await flush(2);
    expect(onAddFiles).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
  });

  it("cancel from the iframe closes without adding a file", async () => {
    const { onAddFiles } = setup();
    const { frame } = await openStandalone();
    dispatchSketchMessage(frame, { type: "aireq-sketch", action: "cancel" });
    await flush(3);
    expect(onAddFiles).not.toHaveBeenCalled();
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("controlled dialog mode renders no trigger and reports open changes to the owner", async () => {
    const { onOpenChange, setControlledOpen } = setup({ controlled: true });
    await flush(2);
    // Closed controlled state: neither trigger nor iframe.
    expect(document.querySelector("[data-testid='aireq-sketch-open']")).toBeNull();
    expect(document.querySelector("iframe[title='Sketch 画图']")).toBeNull();

    setControlledOpen(true);
    await flush(3);
    expect(document.querySelector("[data-testid='aireq-sketch-open']")).toBeNull();
    const frame = document.querySelector<HTMLIFrameElement>("iframe[title='Sketch 画图']");
    if (!frame) throw new Error("controlled sketch iframe not rendered");
    dispatchSketchMessage(frame, { type: "aireq-sketch", action: "cancel" });
    await flush(2);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Escape asks the iframe to run its own cancel dirty-check", async () => {
    setup();
    const { posted } = await openStandalone();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flush(2);
    expect(posted).toEqual([{ type: "aireq-sketch-request-cancel" }]);
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
  });
});
