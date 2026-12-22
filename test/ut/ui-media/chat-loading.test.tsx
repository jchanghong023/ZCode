// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { ChatLoading } from "../../../packages/ui/src/components/ai-elements/chat-loading.js";

interface MediaQueryStub {
  matches: boolean;
  media: string;
  addEventListener: () => void;
  removeEventListener: () => void;
  addListener: () => void;
  removeListener: () => void;
}

function stubMatchMedia(matches: boolean): void {
  const query: MediaQueryStub = {
    matches,
    media: "",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  };
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn(() => query),
  });
}

function stubAnimationFrame(): { request: ReturnType<typeof vi.fn> } {
  const request = vi.fn(() => 1);
  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: request,
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
  return { request };
}

beforeEach(() => {
  stubMatchMedia(false);
  stubAnimationFrame();
  window.localStorage.removeItem("zcode-performance-mode");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.removeItem("zcode-performance-mode");
});

function tree(node: React.ReactNode): React.ReactNode {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

describe("ChatLoading visibility and labels", () => {
  it("renders nothing while not loading", () => {
    const { container } = render(tree(<ChatLoading loading={false} />));
    expect(container.textContent).toBe("");
    expect(container.querySelector("[role='status']")).toBeNull();
  });

  it("announces the working label with an elapsed timer when loading", () => {
    const { container } = render(tree(<ChatLoading loading initialElapsedMs={0} />));
    const status = container.querySelector("[role='status']");
    expect(status?.getAttribute("aria-label")).toBe("加载中...");
    expect(container.textContent).toContain("工作中");
    expect(container.textContent).toContain("0 秒");
  });

  it("formats an initial elapsed offset as minutes and seconds", () => {
    const { container } = render(tree(<ChatLoading loading initialElapsedMs={65_000} />));
    expect(container.textContent).toContain("1 分 5 秒");
  });

  it("keeps extra props and classes on the status element", () => {
    const { container } = render(
      tree(<ChatLoading loading className="mine" data-testid="spinner" />),
    );
    const status = container.querySelector("[data-testid='spinner']");
    expect(status?.className).toContain("mine");
    expect(status?.className).toContain("inline-flex");
  });
});

describe("ChatLoading timer behaviour", () => {
  it("advances the elapsed display once per second while loading", () => {
    vi.useFakeTimers();
    const { container } = render(tree(<ChatLoading loading initialElapsedMs={0} />));
    expect(container.textContent).toContain("0 秒");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.textContent).toContain("1 秒");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.textContent).toContain("3 秒");
  });

  it("jumps to a larger initial offset supplied on rerender", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(tree(<ChatLoading loading initialElapsedMs={0} />));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.textContent).toContain("3 秒");
    rerender(tree(<ChatLoading loading initialElapsedMs={10_000} />));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.textContent).toContain("11 秒");
  });

  it("restarts from the initial offset after a stop/start cycle", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(tree(<ChatLoading loading initialElapsedMs={5_000} />));
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.textContent).toContain("7 秒");
    rerender(tree(<ChatLoading loading={false} initialElapsedMs={5_000} />));
    expect(container.textContent).toBe("");
    rerender(tree(<ChatLoading loading initialElapsedMs={5_000} />));
    expect(container.textContent).toContain("5 秒");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.textContent).toContain("6 秒");
  });
});

describe("ChatLoading orb animation modes", () => {
  it("renders the full static orb point set", () => {
    const { container } = render(tree(<ChatLoading loading />));
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 20 20");
    expect(svg?.querySelectorAll("circle").length).toBe(105);
    const visible = Array.from(svg?.querySelectorAll("circle") ?? []).filter(
      (circle) => circle.getAttribute("opacity") === "1",
    );
    // Static letterform targets are a subset of the sphere points.
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(105);
  });

  it("disables the animated mode entirely in performance mode", () => {
    window.localStorage.setItem("zcode-performance-mode", "true");
    const { request } = stubAnimationFrame();
    const { container } = render(tree(<ChatLoading loading />));
    const status = container.querySelector("[role='status']");
    expect(status?.getAttribute("data-zcode-chat-loading-animate")).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(container.querySelectorAll("circle").length).toBe(105);

    const animated = render(tree(<ChatLoading loading />));
    expect(
      animated.container
        .querySelector("[role='status']")
        ?.getAttribute("data-zcode-chat-loading-animate"),
    ).toBeNull();
  });

  it("runs animation frames that rewrite the orb positions", () => {
    let frameCallback: FrameRequestCallback | null = null;
    const request = vi.fn((callback: FrameRequestCallback) => {
      frameCallback = callback;
      return 7;
    });
    Object.defineProperty(window, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: request,
    });
    const { container } = render(tree(<ChatLoading loading />));
    const runFrame = (at: number) => {
      const callback = frameCallback;
      frameCallback = null;
      act(() => {
        callback?.(at);
      });
    };
    const base = performance.now();
    runFrame(base + 1000);
    runFrame(base + 5600);
    runFrame(base + 6900);
    runFrame(base + 7600);
    runFrame(base + 8150);
    const circles = Array.from(container.querySelectorAll("circle"));
    expect(circles.length).toBe(105);
    // The frame loop writes two-decimal coordinates instead of the static integers.
    expect(circles.some((circle) => /^\d+\.\d\d$/.test(circle.getAttribute("cx") ?? ""))).toBe(
      true,
    );
  });

  it("restarts or freezes the orb loop when the reduced-motion preference changes", () => {
    const query = {
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      listeners: [] as Array<() => void>,
      addEventListener: vi.fn((_event: string, listener: () => void) => {
        query.listeners.push(listener);
      }),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => query),
    });
    const { request } = stubAnimationFrame();
    const { container } = render(tree(<ChatLoading loading />));
    const framesAfterMount = request.mock.calls.length;
    expect(framesAfterMount).toBeGreaterThan(0);

    query.matches = true;
    act(() => {
      for (const listener of query.listeners) listener();
    });
    expect(request.mock.calls.length).toBe(framesAfterMount);
    const opacities = Array.from(container.querySelectorAll("circle")).map((circle) =>
      circle.getAttribute("opacity"),
    );
    expect(opacities).toContain("0.00");

    query.matches = false;
    act(() => {
      for (const listener of query.listeners) listener();
    });
    expect(request.mock.calls.length).toBeGreaterThan(framesAfterMount);
  });

  it("marks the animated mode when performance mode is off", () => {
    const { container } = render(tree(<ChatLoading loading />));
    expect(
      container.querySelector("[role='status']")?.getAttribute("data-zcode-chat-loading-animate"),
    ).toBe("true");
  });
});
