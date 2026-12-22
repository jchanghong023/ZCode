// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { ConfirmDialogHost } from "../../../packages/ui/src/ConfirmDialog.js";
import { useYoloModeConfirmation } from "../../../packages/ui/src/hooks/useConfirmDialog.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { useConfirmDialogStore } from "../../../packages/ui/src/store/confirmDialogStore.js";
import { render } from "../support/render.js";

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("点击目标不存在");
  act(() => {
    (el as HTMLElement).click();
  });
}

async function flush(): Promise<void> {
  // 不能用 act(async)：Radix Presence 的退场定时器会让 act 队列永不排空。纯微任务足够等到 promise 结算后的回调。
  await Promise.resolve();
  await Promise.resolve();
}

function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[data-testid="yolo-confirmation-dialog"]');
}

function confirmButton(): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(
    '[data-testid="yolo-confirmation-confirm"]',
  );
  if (!el) throw new Error("确认按钮不存在");
  return el;
}

function cancelButton(): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(
    '[data-testid="yolo-confirmation-cancel"]',
  );
  if (!el) throw new Error("取消按钮不存在");
  return el;
}

function riskCheckbox(): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(
    '[data-testid="yolo-confirmation-risk"]',
  );
  if (!el) throw new Error("风险确认框不存在");
  return el;
}

function mountHost() {
  return render(
    <ZCodeIntlProvider>
      <ConfirmDialogHost />
    </ZCodeIntlProvider>,
  );
}

function openConfirmation(signal?: AbortSignal): Promise<boolean> {
  // 同步返回确认 promise：写成 async 函数再 await 它会等到结算那一刻，而结算要靠后面的点击，必然死锁。
  let promise!: Promise<boolean>;
  act(() => {
    promise = useConfirmDialogStore
      .getState()
      .requestConfirmation(signal ?? new AbortController().signal);
  });
  return promise;
}

beforeEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
});

afterEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  vi.restoreAllMocks();
});

describe("ConfirmDialogHost", () => {
  it("没有挂起请求时不显示对话框", () => {
    mountHost();
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain("YOLO");
  });

  it("勾选风险确认前不能确认，勾选后确认按钮才可用并以 true 结算", async () => {
    mountHost();
    const promise = openConfirmation();
    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toContain("要启用完全访问吗？");
    expect(confirmButton().disabled).toBe(true);

    click(riskCheckbox());
    expect(riskCheckbox().getAttribute("aria-checked")).toBe("true");
    expect(confirmButton().disabled).toBe(false);

    click(confirmButton());
    await expect(promise).resolves.toBe(true);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });

  it("取消即以 false 结算，即使已经勾选过风险", async () => {
    mountHost();
    const promise = openConfirmation();
    click(riskCheckbox());
    expect(confirmButton().disabled).toBe(false);
    click(cancelButton());
    await expect(promise).resolves.toBe(false);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });

  it("取消勾选后确认再次被禁用", async () => {
    mountHost();
    const promise = openConfirmation();
    click(riskCheckbox());
    expect(confirmButton().disabled).toBe(false);
    click(riskCheckbox());
    expect(riskCheckbox().getAttribute("aria-checked")).toBe("false");
    expect(confirmButton().disabled).toBe(true);
    click(cancelButton());
    await expect(promise).resolves.toBe(false);
  });

  it("上一次勾选不会沿用到下一次请求", async () => {
    mountHost();
    const first = openConfirmation();
    click(riskCheckbox());
    click(cancelButton());
    await expect(first).resolves.toBe(false);

    const second = openConfirmation();
    expect(dialog()).not.toBeNull();
    expect(riskCheckbox().getAttribute("aria-checked")).toBe("false");
    expect(confirmButton().disabled).toBe(true);
    click(cancelButton());
    await expect(second).resolves.toBe(false);
  });

  it("请求方中止信号会关闭对话框并以 false 结算", async () => {
    mountHost();
    const controller = new AbortController();
    const promise = openConfirmation(controller.signal);
    expect(dialog()).not.toBeNull();
    act(() => controller.abort());
    await expect(promise).resolves.toBe(false);
    await flush();
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });

  it("已有挂起确认时第二个请求直接返回 false 且不影响第一个", async () => {
    mountHost();
    const first = openConfirmation();
    const second = openConfirmation();
    await expect(second).resolves.toBe(false);
    click(cancelButton());
    await expect(first).resolves.toBe(false);
  });
});

function ModeProbe({
  scope,
  currentMode,
  applied,
}: {
  scope: string;
  currentMode: string | undefined;
  applied: string[];
}) {
  const confirmMode = useYoloModeConfirmation(scope, currentMode);
  return (
    <div>
      <button
        type="button"
        data-testid="to-yolo"
        onClick={() => confirmMode("yolo", () => applied.push("yolo"))}
      >
        切 YOLO
      </button>
      <button
        type="button"
        data-testid="to-guarded"
        onClick={() => confirmMode("guarded", () => applied.push("guarded"))}
      >
        切 guarded
      </button>
      <button
        type="button"
        data-testid="to-unchanged"
        onClick={() => confirmMode("unchanged", () => applied.push("unchanged"))}
      >
        不切换
      </button>
    </div>
  );
}

function mountProbe(currentMode: string | undefined, applied: string[], scope = "session-1") {
  return render(
    <ZCodeIntlProvider>
      <ModeProbe scope={scope} currentMode={currentMode} applied={applied} />
      <ConfirmDialogHost />
    </ZCodeIntlProvider>,
  );
}

describe("useYoloModeConfirmation 探针", () => {
  it("切到非 yolo 模式直接应用，不弹确认框", async () => {
    const applied: string[] = [];
    mountProbe(undefined, applied);
    click(document.body.querySelector('[data-testid="to-guarded"]'));
    expect(applied).toEqual(["guarded"]);
    expect(dialog()).toBeNull();
    click(document.body.querySelector('[data-testid="to-unchanged"]'));
    expect(applied).toEqual(["guarded", "unchanged"]);
    expect(dialog()).toBeNull();
  });

  it("当前已是 yolo 时再次切 yolo 直接应用", () => {
    const applied: string[] = [];
    mountProbe("yolo", applied);
    click(document.body.querySelector('[data-testid="to-yolo"]'));
    expect(applied).toEqual(["yolo"]);
    expect(dialog()).toBeNull();
  });

  it("从非 yolo 切 yolo 必须先在对话框确认，取消则不应用", async () => {
    const applied: string[] = [];
    mountProbe("guarded", applied);
    click(document.body.querySelector('[data-testid="to-yolo"]'));
    await flush();
    expect(applied).toEqual([]);
    expect(dialog()).not.toBeNull();

    // 确认框 pending 期间再次触发被忽略
    click(document.body.querySelector('[data-testid="to-yolo"]'));
    await flush();
    expect(useConfirmDialogStore.getState().pendingRequest).not.toBeUndefined();

    click(cancelButton());
    await flush();
    expect(applied).toEqual([]);

    // 取消后可以再次发起并确认成功
    click(document.body.querySelector('[data-testid="to-yolo"]'));
    await flush();
    click(riskCheckbox());
    click(confirmButton());
    await flush();
    expect(applied).toEqual(["yolo"]);
  });

  it("作用域消失（目标失效）会中止挂起确认且不应用", async () => {
    const applied: string[] = [];
    const view = mountProbe("guarded", applied, "session-1");
    click(document.body.querySelector('[data-testid="to-yolo"]'));
    await flush();
    expect(dialog()).not.toBeNull();

    view.rerender(
      <ZCodeIntlProvider>
        <ModeProbe scope="session-2" currentMode="guarded" applied={applied} />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    await flush();
    expect(applied).toEqual([]);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });

  it("卸载时中止挂起确认", async () => {
    const applied: string[] = [];
    const view = mountProbe("guarded", applied);
    click(document.body.querySelector('[data-testid="to-yolo"]'));
    await flush();
    expect(dialog()).not.toBeNull();
    view.unmount();
    await flush();
    expect(applied).toEqual([]);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });
});
