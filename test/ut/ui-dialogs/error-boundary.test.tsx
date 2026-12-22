// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AppErrorBoundary, ScopedErrorBoundary } from "../../../packages/ui/src/ErrorBoundary.js";
import { logger } from "../../../packages/ui/src/logger.js";
import { render } from "../support/render.js";

let shouldThrow = false;
let throwValue: unknown = new Error("boom-secret-message");

function Bomb(): ReactNode {
  if (shouldThrow) {
    throw throwValue;
  }
  return <div>正常内容</div>;
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("点击目标不存在");
  act(() => {
    (el as HTMLElement).click();
  });
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`按钮不存在: ${text}`);
  return found;
}

beforeEach(() => {
  shouldThrow = false;
  throwValue = new Error("boom-secret-message");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(logger, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AppErrorBoundary", () => {
  it("子组件正常时直接渲染子内容", () => {
    const view = render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(view.container.textContent).toContain("正常内容");
  });

  it("子组件抛错时显示全屏恢复页，且不回显原始异常信息", () => {
    shouldThrow = true;
    const view = render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(view.container.textContent).toContain("应用界面出了点问题");
    expect(view.container.textContent).toContain("暂时无法显示此页面");
    expect(view.container.textContent).not.toContain("boom-secret-message");
    expect(view.container.textContent).not.toContain("正常内容");
    expect(buttonByText(view.container, "重试")).toBeTruthy();
    expect(buttonByText(view.container, "刷新应用")).toBeTruthy();
  });

  it("把规范化后的错误与组件堆栈记入日志", () => {
    shouldThrow = true;
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    const spy = vi.mocked(logger.error);
    expect(spy).toHaveBeenCalledTimes(1);
    const [prefix, serialized, componentStack] = spy.mock.calls[0] ?? [];
    expect(String(prefix)).toContain("[AppErrorBoundary]");
    expect(serialized).toMatchObject({ name: "Error", message: "boom-secret-message" });
    expect(serialized).toHaveProperty("stack");
    expect(typeof componentStack).toBe("string");
    expect(String(componentStack).length).toBeGreaterThan(0);
  });

  it("点击重试且故障解除后恢复子内容", () => {
    shouldThrow = true;
    const view = render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(view.container.textContent).toContain("应用界面出了点问题");
    shouldThrow = false;
    click(buttonByText(view.container, "重试"));
    expect(view.container.textContent).toContain("正常内容");
  });

  it("抛字符串错误时按字符串记录，抛非错误对象时记录 Unknown error", () => {
    shouldThrow = true;
    throwValue = "字符串故障";
    const view = render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(view.container.textContent).toContain("应用界面出了点问题");
    expect(view.container.textContent).not.toContain("字符串故障");
    expect(vi.mocked(logger.error).mock.calls[0]?.[1]).toMatchObject({
      message: "字符串故障",
    });

    view.unmount();
    vi.mocked(logger.error).mockClear();
    throwValue = { weird: 42 };
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(vi.mocked(logger.error).mock.calls[0]?.[1]).toMatchObject({
      message: "Unknown error",
    });
  });

  it("错误没有堆栈时日志序列化不带 stack 字段", () => {
    const bare = new Error("无堆栈故障");
    (bare as { stack?: string }).stack = undefined;
    throwValue = bare;
    shouldThrow = true;
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    const serialized = vi.mocked(logger.error).mock.calls[0]?.[1];
    expect(serialized).toMatchObject({ message: "无堆栈故障" });
    expect(serialized).not.toHaveProperty("stack");
  });

  it("点击刷新调用页面重新加载", () => {
    const reload = vi.fn();
    const locationProto: object = Object.getPrototypeOf(window.location) as object;
    const originalReload = window.location.reload;
    let installed = false;
    try {
      Object.defineProperty(locationProto, "reload", { value: reload, configurable: true });
      installed = window.location.reload === (reload as never);
    } catch {
      installed = false;
    }
    try {
      shouldThrow = true;
      const view = render(
        <AppErrorBoundary>
          <Bomb />
        </AppErrorBoundary>,
      );
      click(buttonByText(view.container, "刷新应用"));
      if (installed) {
        expect(reload).toHaveBeenCalledTimes(1);
      }
      // 注入失败的 jsdom 里真实 reload 只会 no-op，但点击不应让恢复页崩掉或冒泡。
      expect(view.container.textContent).toContain("应用界面出了点问题");
    } finally {
      if (installed) {
        Object.defineProperty(locationProto, "reload", {
          value: originalReload,
          configurable: true,
        });
      }
    }
  });
});

describe("ScopedErrorBoundary 各变体", () => {
  it("panel 变体显示说明、重试与刷新，且把 className 传给外层", () => {
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="chat" className="my-scope-panel">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    expect(view.container.textContent).toContain("这块界面出了点问题");
    expect(view.container.textContent).toContain("可重试此区域");
    expect(view.container.querySelector(".my-scope-panel")).not.toBeNull();
    expect(view.container.textContent).not.toContain("boom-secret-message");
    expect(buttonByText(view.container, "重试此区域")).toBeTruthy();
    expect(buttonByText(view.container, "刷新应用")).toBeTruthy();
  });

  it("inline 变体显示同样的恢复操作", () => {
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="chat" variant="inline" className="my-inline">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(view.container.querySelector(".my-inline")).not.toBeNull();
    expect(view.container.textContent).toContain("这块界面出了点问题");
    expect(buttonByText(view.container, "重试此区域")).toBeTruthy();
  });

  it("compact 变体只有标题与重试，没有说明、提示与刷新", () => {
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="sidebar" variant="compact">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    expect(view.container.textContent).toContain("这块界面出了点问题");
    expect(view.container.textContent).not.toContain("可重试此区域");
    expect(view.container.textContent).not.toContain("刷新应用");
    expect(buttonByText(view.container, "重试此区域")).toBeTruthy();
  });

  it("silent 变体静默吞掉故障区域，不渲染任何兜底", () => {
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="sidebar" variant="silent">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    expect(view.container.textContent).toBe("");
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("子组件正常时各变体都不显示兜底", () => {
    const view = render(
      <ScopedErrorBoundary scope="chat" variant="panel">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    expect(view.container.textContent).toContain("正常内容");
  });

  it("日志带上 scope 前缀方便定位出错区域", () => {
    shouldThrow = true;
    render(
      <ScopedErrorBoundary scope="terminal">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    const [prefix, serialized] = vi.mocked(logger.error).mock.calls[0] ?? [];
    expect(String(prefix)).toContain("[ScopedErrorBoundary:terminal]");
    expect(serialized).toMatchObject({ message: "boom-secret-message" });
  });

  it("点击重试恢复子内容并回调 onReset", () => {
    const onReset = vi.fn();
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="chat" onReset={onReset}>
        <Bomb />
      </ScopedErrorBoundary>,
    );
    shouldThrow = false;
    click(buttonByText(view.container, "重试此区域"));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain("正常内容");
  });

  it("故障未解除时重试会再次进入兜底而不是白屏", () => {
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="chat">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    click(buttonByText(view.container, "重试此区域"));
    expect(view.container.textContent).toContain("这块界面出了点问题");
    expect(view.container.textContent).not.toContain("正常内容");
  });
});

describe("ScopedErrorBoundary resetKeys 自动恢复", () => {
  function scoped(keys: readonly unknown[]) {
    return (
      <ScopedErrorBoundary scope="chat" resetKeys={keys}>
        <Bomb />
      </ScopedErrorBoundary>
    );
  }

  it("resetKeys 变化时自动清掉错误，新上下文重新渲染", () => {
    shouldThrow = true;
    const view = render(scoped(["task-1"]));
    expect(view.container.textContent).toContain("这块界面出了点问题");
    shouldThrow = false;
    view.rerender(scoped(["task-2"]));
    expect(view.container.textContent).toContain("正常内容");
  });

  it("resetKeys 不变时即使故障解除也保持兜底，等用户重试", () => {
    shouldThrow = true;
    const view = render(scoped(["task-1"]));
    shouldThrow = false;
    view.rerender(scoped(["task-1"]));
    expect(view.container.textContent).toContain("这块界面出了点问题");
    click(buttonByText(view.container, "重试此区域"));
    expect(view.container.textContent).toContain("正常内容");
  });

  it("resetKeys 长度变化与元素变化都算变化，NaN 按 Object.is 视为未变", () => {
    shouldThrow = true;
    const view = render(scoped([Number.NaN]));
    expect(view.container.textContent).toContain("这块界面出了点问题");
    shouldThrow = false;
    view.rerender(scoped([Number.NaN]));
    expect(view.container.textContent).toContain("这块界面出了点问题");
    view.rerender(scoped([Number.NaN, "extra"]));
    expect(view.container.textContent).toContain("正常内容");
  });

  it("没有传 resetKeys 时后续渲染不会自动恢复", () => {
    shouldThrow = true;
    const view = render(
      <ScopedErrorBoundary scope="chat">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    shouldThrow = false;
    view.rerender(
      <ScopedErrorBoundary scope="chat">
        <Bomb />
      </ScopedErrorBoundary>,
    );
    expect(view.container.textContent).toContain("这块界面出了点问题");
  });
});
