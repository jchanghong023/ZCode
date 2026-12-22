// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqProvider, useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { setEmployeeId } from "../../../packages/ui/src/aireq/identity.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  AIReqSidePaneProvider,
  useAIReqSidePane,
} from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import { useAIReqSplitToolbar } from "../../../packages/ui/src/aireq/side-pane/useAIReqSplitToolbar.js";
import { flush, makeSource } from "./helpers.js";
import type { AIReqSidePaneController } from "../../../packages/ui/src/aireq/side-pane/contract.js";
import type { AIReqContextValue } from "../../../packages/ui/src/aireq/context-types.js";

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: (entries: Array<{ borderBoxSize?: Array<{ blockSize: number }> }>) => void;
  observed: unknown[] = [];
  options: unknown;
  disconnected = false;
  constructor(cb: (entries: Array<{ borderBoxSize?: Array<{ blockSize: number }> }>) => void) {
    this.callback = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe(el: unknown, options?: unknown) {
    this.observed.push(el);
    this.options = options;
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  emit(blockSize: number) {
    this.callback([{ borderBoxSize: [{ blockSize }] }]);
  }
  emitEmpty() {
    this.callback([]);
  }
}

const exposed: {
  ai?: AIReqContextValue;
  pane?: AIReqSidePaneController;
  ref?: (el: HTMLElement | null) => void;
} = {};

function Probe() {
  exposed.ai = useAIReq()!;
  exposed.pane = useAIReqSidePane();
  exposed.ref = useAIReqSplitToolbar("proposals");
  return createElement(
    Fragment,
    null,
    createElement(
      "div",
      { "data-aireq-split": "" },
      createElement("div", { ref: exposed.ref, "data-testid": "toolbar" }, "工具栏"),
    ),
    createElement("div", { "data-testid": "outside" }, "栏外"),
  );
}

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  FakeResizeObserver.instances = [];
  const source = makeSource();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      createElement(
        ZCodeIntlProvider,
        null,
        createElement(AIReqDataSourceProvider, {
          source,
          children: createElement(
            AIReqProvider,
            null,
            createElement(AIReqSidePaneProvider, null, createElement(Probe)),
          ),
        }),
      ),
    );
  });
  await flush();
}

async function openPaneInProposals() {
  await mount();
  act(() => exposed.ai!.setMainView("proposals"));
  await flush();
  act(() => {
    exposed.pane!.open({
      selection: { projectId: "project-a", irId: "IR001" },
      releaseId: "release-1",
      title: "文档",
    });
  });
  await flush();
}

beforeEach(() => {
  try {
    setEmployeeId("s12345678");
  } catch {
    // already initialized in this file's module registry
  }
  window.history.replaceState(null, "", "/");
  exposed.ai = undefined;
  exposed.pane = undefined;
  exposed.ref = undefined;
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = undefined;
  }
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useAIReqSplitToolbar", () => {
  it("does not observe while the pane is closed or the view is not proposals", async () => {
    await mount();
    expect(FakeResizeObserver.instances).toHaveLength(0);
    act(() => exposed.ai!.setMainView("proposals"));
    await flush();
    // pane still closed -> toolbar hook inactive
    expect(FakeResizeObserver.instances).toHaveLength(0);
    const group = container!.querySelector<HTMLElement>("[data-aireq-split]")!;
    expect(group.style.getPropertyValue("--aireq-pane-toolbar-height")).toBe("");
  });

  it("mirrors toolbar height into the split group and cleans up on ref detach", async () => {
    await openPaneInProposals();
    expect(FakeResizeObserver.instances.length).toBeGreaterThanOrEqual(1);
    const observer = FakeResizeObserver.instances.at(-1)!;
    const group = container!.querySelector<HTMLElement>("[data-aireq-split]")!;
    const toolbar = container!.querySelector<HTMLElement>('[data-testid="toolbar"]')!;
    expect(observer.observed).toContain(toolbar);
    expect(observer.options).toEqual({ box: "border-box" });

    act(() => observer.emit(42));
    expect(group.style.getPropertyValue("--aireq-pane-toolbar-height")).toBe("42px");
    act(() => observer.emit(57.5));
    expect(group.style.getPropertyValue("--aireq-pane-toolbar-height")).toBe("57.5px");
    // entries without borderBoxSize fall back to offsetHeight (0 in jsdom)
    act(() => observer.emitEmpty());
    expect(group.style.getPropertyValue("--aireq-pane-toolbar-height")).toBe("0px");

    // collapsing the pane deactivates the hook: observer disconnects, var removed
    act(() => exposed.pane!.collapse());
    await flush();
    expect(observer.disconnected).toBe(true);
    expect(group.style.getPropertyValue("--aireq-pane-toolbar-height")).toBe("");
  });

  it("ignores toolbar elements outside a split group", async () => {
    await openPaneInProposals();
    FakeResizeObserver.instances = [];
    const outside = container!.querySelector<HTMLElement>('[data-testid="outside"]')!;
    let cleanup: unknown;
    act(() => {
      cleanup = exposed.ref!(outside);
    });
    expect(cleanup).toBeUndefined();
    expect(FakeResizeObserver.instances).toHaveLength(0);
    // null detach is also a no-op for the real toolbar-less element
    act(() => {
      exposed.ref!(null);
    });
  });
});
