// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { useYoloModeConfirmation } from "../../../packages/ui/src/hooks/useConfirmDialog.js";
import { usePerformanceMode } from "../../../packages/ui/src/hooks/usePerformanceMode.js";
import { useIsOfficeMode } from "../../../packages/ui/src/hooks/useInterfaceMode.js";
import { ConfirmDialogHost } from "../../../packages/ui/src/ConfirmDialog.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { useConfirmDialogStore } from "../../../packages/ui/src/store/confirmDialogStore.js";
import { StoreContext } from "../../../packages/ui/src/store/StoreProvider.js";
import { createZCodeStore, type ZCodeStore } from "../../../packages/ui/src/store/index.js";
import type { WebBroadcastMessage, WebBroadcastService } from "@zcode/services";
import { click, flushMicrotasks } from "./harness.js";

function broadcastService(): WebBroadcastService {
  const listeners = new Set<(message: WebBroadcastMessage) => void>();
  return {
    onMessage(listener: (message: WebBroadcastMessage) => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    send: vi.fn(async (_message: WebBroadcastMessage) => {}),
  } satisfies WebBroadcastService;
}

beforeEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  localStorage.clear();
});

afterEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  vi.restoreAllMocks();
});

describe("useYoloModeConfirmation 边界", () => {
  interface ProbeHandle {
    trigger: (mode: string) => void;
  }

  function mountProbe(currentMode: string | undefined, applied: string[], scope = "s1") {
    let handle: ProbeHandle | null = null;
    function Probe() {
      const confirm = useYoloModeConfirmation(scope, currentMode);
      handle = {
        trigger: (mode: string) => confirm(mode, () => applied.push(mode)),
      };
      return null;
    }
    const view = render(
      <ZCodeIntlProvider>
        <Probe />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    return { view, handle: () => handle };
  }

  function dialogVisible(): boolean {
    return document.body.querySelector('[data-testid="yolo-confirmation-dialog"]') !== null;
  }

  function pressTestId(testId: string): void {
    const node = document.body.querySelector(`[data-testid="${testId}"]`);
    if (!node) throw new Error(`找不到 ${testId}`);
    click(node);
  }

  it("外部已有挂起确认时，hook 直接放弃本次切换（不排队、不覆盖）", async () => {
    const applied: string[] = [];
    const { handle } = mountProbe("guarded", applied);
    // 先由外部占用确认框。
    const external = useConfirmDialogStore
      .getState()
      .requestConfirmation(new AbortController().signal);
    await flushMicrotasks();
    expect(dialogVisible()).toBe(true);
    act(() => handle()?.trigger("yolo"));
    await flushMicrotasks();
    expect(applied).toEqual([]);
    // 外部请求仍是当前挂起请求。
    act(() => useConfirmDialogStore.getState().settleConfirmation(false));
    await expect(external).resolves.toBe(false);
    await flushMicrotasks();
    expect(applied).toEqual([]);
  });

  it("currentMode 变化（同一 scope 换代）会中止挂起确认", async () => {
    const applied: string[] = [];
    let current: string | undefined = "guarded";
    let trigger: ((mode: string) => void) | null = null;
    function Probe() {
      const confirm = useYoloModeConfirmation("same-scope", current);
      trigger = (mode: string) => confirm(mode, () => applied.push(mode));
      return null;
    }
    const view = render(
      <ZCodeIntlProvider>
        <Probe />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    act(() => trigger?.("yolo"));
    await flushMicrotasks();
    expect(dialogVisible()).toBe(true);
    current = "plan";
    view.rerender(
      <ZCodeIntlProvider>
        <Probe />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    await flushMicrotasks();
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
    expect(applied).toEqual([]);
  });

  it("已确认但微任务尚未提交时 scope 变化，apply 不应执行", async () => {
    const applied: string[] = [];
    let scope = "scope-a";
    let trigger: ((mode: string) => void) | null = null;
    function Probe() {
      const confirm = useYoloModeConfirmation(scope, "guarded");
      trigger = (mode: string) => confirm(mode, () => applied.push(mode));
      return null;
    }
    const view = render(
      <ZCodeIntlProvider>
        <Probe />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    act(() => trigger?.("yolo"));
    await flushMicrotasks();
    expect(dialogVisible()).toBe(true);
    // 点确认（风险勾选+确认）后，promise 的 then 排队；同步切换 scope 触发 cleanup abort。
    pressTestId("yolo-confirmation-risk");
    pressTestId("yolo-confirmation-confirm");
    scope = "scope-b";
    view.rerender(
      <ZCodeIntlProvider>
        <Probe />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    await flushMicrotasks();
    await flushMicrotasks();
    expect(applied).toEqual([]);
  });

  it("确认成功且 scope 未变时正常 apply 一次", async () => {
    const applied: string[] = [];
    const { handle } = mountProbe("auto", applied);
    act(() => handle()?.trigger("yolo"));
    await flushMicrotasks();
    pressTestId("yolo-confirmation-risk");
    pressTestId("yolo-confirmation-confirm");
    await flushMicrotasks();
    expect(applied).toEqual(["yolo"]);
  });

  it("卸载后重新挂载可再次发起确认（pending 已清）", async () => {
    const applied: string[] = [];
    const first = mountProbe("guarded", applied);
    act(() => first.handle()?.trigger("yolo"));
    await flushMicrotasks();
    first.view.unmount();
    await flushMicrotasks();
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
    const second = mountProbe("guarded", applied);
    act(() => second.handle()?.trigger("guarded"));
    expect(applied).toEqual(["guarded"]);
    second.view.unmount();
  });

  it("大小写敏感：'YOLO' 不走确认、直接 apply（模式值按精确字符串比较）", async () => {
    const applied: string[] = [];
    const { handle } = mountProbe(undefined, applied);
    act(() => handle()?.trigger("YOLO"));
    expect(applied).toEqual(["YOLO"]);
    expect(dialogVisible()).toBe(false);
  });
});

describe("usePerformanceMode", () => {
  function mountPerformance(store: ZCodeStore | null) {
    let value: boolean | null = null;
    function Probe() {
      value = usePerformanceMode();
      return null;
    }
    const node = store ? (
      <StoreContext.Provider value={store}>
        <Probe />
      </StoreContext.Provider>
    ) : (
      <Probe />
    );
    const view = render(node);
    return { view, value: () => value };
  }

  it("没有 StoreProvider 时读本地偏好：localStorage=true 时为 true", () => {
    localStorage.setItem("zcode-performance-mode", "true");
    const probe = mountPerformance(null);
    expect(probe.value()).toBe(true);
    probe.view.unmount();
  });

  it("没有 StoreProvider 且无本地偏好时默认 false，其他值不误判为 true", () => {
    localStorage.setItem("zcode-performance-mode", "1");
    const probe = mountPerformance(null);
    expect(probe.value()).toBe(false);
    probe.view.unmount();
  });

  it("有 StoreProvider 时以内存状态为准，可即时切换", () => {
    const store = createZCodeStore(broadcastService());
    const probe = mountPerformance(store);
    const initial = probe.value();
    if (initial === null) throw new Error("性能模式未读取");
    act(() => store.getState().setPerformanceMode(!initial));
    expect(probe.value()).toBe(!initial);
    act(() => store.getState().setPerformanceMode(initial));
    expect(probe.value()).toBe(initial);
    probe.view.unmount();
  });

  it("StoreProvider 的值覆盖本地偏好（本地 true、store false 时为 false）", () => {
    localStorage.setItem("zcode-performance-mode", "true");
    const store = createZCodeStore(broadcastService());
    act(() => store.getState().setPerformanceMode(false));
    const probe = mountPerformance(store);
    expect(probe.value()).toBe(false);
    probe.view.unmount();
  });
});

describe("useIsOfficeMode", () => {
  function mountOffice(store: ZCodeStore | null) {
    let value: boolean | null = null;
    function Probe() {
      value = useIsOfficeMode();
      return null;
    }
    const node = store ? (
      <StoreContext.Provider value={store}>
        <Probe />
      </StoreContext.Provider>
    ) : (
      <Probe />
    );
    const view = render(node);
    return { view, value: () => value };
  }

  it("没有 StoreProvider 时恒为 false", () => {
    const probe = mountOffice(null);
    expect(probe.value()).toBe(false);
    probe.view.unmount();
  });

  it("store 为 office 时为 true，切回其他模式即时变 false", () => {
    const store = createZCodeStore(broadcastService());
    const probe = mountOffice(store);
    expect(probe.value()).toBe(false);
    act(() => store.getState().setInterfaceMode("office"));
    expect(probe.value()).toBe(true);
    act(() => store.getState().setInterfaceMode("coding"));
    expect(probe.value()).toBe(false);
    probe.view.unmount();
  });
});
