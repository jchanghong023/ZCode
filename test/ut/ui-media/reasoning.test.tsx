// @vitest-environment jsdom
import { act, Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
  getReasoningSummaryMaskStyle,
  isReasoningSummaryOverflowing,
  resolveReasoningStreamingSummary,
  scrollReasoningSummaryToEnd,
  shouldAutoCollapseReasoning,
  useReasoning,
} from "../../../packages/ui/src/components/ai-elements/reasoning.js";
import { SummaryPreviewContext } from "../../../packages/ui/src/v4/conversationRowContext.js";

function wrap(node: ReactNode): ReactNode {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("shouldAutoCollapseReasoning", () => {
  it.each([
    [{ autoCollapseKey: "b", previousAutoCollapseKey: "a", userInteracted: false }, true],
    [{ autoCollapseKey: "b", previousAutoCollapseKey: "a", userInteracted: true }, false],
    [{ autoCollapseKey: "a", previousAutoCollapseKey: "a", userInteracted: false }, false],
    [{ autoCollapseKey: null, previousAutoCollapseKey: "a", userInteracted: false }, false],
    [{ autoCollapseKey: undefined, previousAutoCollapseKey: null, userInteracted: false }, false],
    [{ autoCollapseKey: 0, previousAutoCollapseKey: null, userInteracted: false }, true],
    [{ autoCollapseKey: 2, previousAutoCollapseKey: 1, userInteracted: false }, true],
    [{ autoCollapseKey: "", previousAutoCollapseKey: null, userInteracted: false }, true],
  ] as const)("evaluates %o as %s", (input, expected) => {
    expect(shouldAutoCollapseReasoning(input)).toBe(expected);
  });
});

describe("streaming summary helpers", () => {
  it("resolves the last non-empty line across CRLF/CR and trailing blank lines", () => {
    expect(resolveReasoningStreamingSummary("first line\nsecond line")).toEqual({
      key: "1",
      text: "second line",
    });
    expect(resolveReasoningStreamingSummary("a\r\nb\r\n")).toEqual({ key: "1", text: "b" });
    expect(resolveReasoningStreamingSummary("a\rb\r")).toEqual({ key: "1", text: "b" });
    expect(resolveReasoningStreamingSummary("  spaced  \n\n  ")).toEqual({
      key: "0",
      text: "spaced",
    });
    expect(resolveReasoningStreamingSummary("only")).toEqual({ key: "0", text: "only" });
  });

  it("returns null for empty or whitespace-only streams", () => {
    expect(resolveReasoningStreamingSummary("")).toBeNull();
    expect(resolveReasoningStreamingSummary("  \n \n\t")).toBeNull();
    expect(resolveReasoningStreamingSummary("\r\n\r")).toBeNull();
  });

  it("treats overflow with a one-pixel tolerance", () => {
    expect(isReasoningSummaryOverflowing({ clientWidth: 100, scrollWidth: 99 })).toBe(false);
    expect(isReasoningSummaryOverflowing({ clientWidth: 100, scrollWidth: 100 })).toBe(false);
    expect(isReasoningSummaryOverflowing({ clientWidth: 100, scrollWidth: 101 })).toBe(false);
    expect(isReasoningSummaryOverflowing({ clientWidth: 100, scrollWidth: 102 })).toBe(true);
    expect(isReasoningSummaryOverflowing({ clientWidth: 0, scrollWidth: 0 })).toBe(false);
  });

  it("scrolls the summary viewport to the end", () => {
    const viewport = { scrollLeft: 0, scrollWidth: 480 };
    scrollReasoningSummaryToEnd(viewport);
    expect(viewport.scrollLeft).toBe(480);
  });

  it("only supplies a fade mask when the summary actually overflows", () => {
    expect(getReasoningSummaryMaskStyle(false)).toBeUndefined();
    const style = getReasoningSummaryMaskStyle(true);
    expect(style?.maskImage).toContain("linear-gradient(to right");
    expect(style?.maskRepeat).toBe("no-repeat");
    expect(style?.WebkitMaskSize).toBe("100% 100%");
  });
});

describe("Reasoning rendering", () => {
  it("shows the plain thought label without inventing a duration when none is known", () => {
    const { container } = render(
      wrap(
        <Reasoning>
          <ReasoningTrigger />
          <ReasoningContent>hidden thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("思考");
    expect(container.textContent).not.toContain("秒");
    expect(container.textContent).not.toContain("hidden thoughts");
  });

  it("shows the measured duration when a duration prop is supplied", () => {
    const { container } = render(
      wrap(
        <Reasoning duration={7}>
          <ReasoningTrigger />
          <ReasoningContent>done thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("持续了 7 秒");
  });

  it("shows the streaming label and last-line summary while collapsed, and plain content when opened", () => {
    const { container } = render(
      wrap(
        <Reasoning isStreaming>
          <ReasoningTrigger streamingText={"earlier step\nlatest step"} />
          <ReasoningContent>full streaming thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("正在思考");
    expect(container.textContent).toContain("latest step");
    expect(container.textContent).not.toContain("earlier step");
    expect(container.textContent).not.toContain("full streaming thoughts");

    const trigger = container.querySelector("button");
    click(trigger as Element);
    expect(container.textContent).toContain("full streaming thoughts");
    // Once open, the collapsed-only streaming summary line disappears from the trigger.
    expect(container.querySelector("[data-reasoning-streaming-line='true']")).toBeNull();
  });

  it("hides content after collapsing and shows it again on reopen", () => {
    vi.useFakeTimers();
    const { container } = render(
      wrap(
        <Reasoning defaultOpen>
          <ReasoningTrigger />
          <ReasoningContent>slow thoughts body</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("slow thoughts body");
    const trigger = container.querySelector("button") as Element;
    click(trigger);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.textContent).not.toContain("slow thoughts body");
    click(trigger);
    expect(container.textContent).toContain("slow thoughts body");
  });

  it("renders content immediately when forceMount is set even while closed", () => {
    const { container } = render(
      wrap(
        <Reasoning>
          <ReasoningTrigger />
          <ReasoningContent forceMount>forced visible thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("forced visible thoughts");
    const content = container.querySelector("[data-reasoning-content='true']");
    expect(content?.getAttribute("data-reasoning-content-variant")).toBe("default");
  });

  it("marks nested variant content without the default guide border", () => {
    const { container } = render(
      wrap(
        <Reasoning defaultOpen>
          <ReasoningTrigger />
          <ReasoningContent variant="nested">nested thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    const content = container.querySelector("[data-reasoning-content='true']");
    expect(content?.getAttribute("data-reasoning-content-variant")).toBe("nested");
    expect(container.textContent).toContain("nested thoughts");
  });

  it("lets a custom thinking message and custom trigger children take over the label", () => {
    const seen: Array<[boolean, number | undefined]> = [];
    const custom = render(
      wrap(
        <Reasoning duration={3}>
          <ReasoningTrigger
            getThinkingMessage={(isStreaming, duration) => {
              seen.push([isStreaming, duration]);
              return <span>Custom label</span>;
            }}
          />
        </Reasoning>,
      ),
    );
    expect(custom.container.textContent).toContain("Custom label");
    expect(custom.container.textContent).not.toContain("持续了 3 秒");
    expect(seen).toContainEqual([false, 3]);

    const children = render(
      wrap(
        <Reasoning isStreaming>
          <ReasoningTrigger streamingText="live line">My own trigger</ReasoningTrigger>
        </Reasoning>,
      ),
    );
    expect(children.container.textContent).toContain("My own trigger");
    expect(children.container.textContent).not.toContain("live line");
  });

  it("honours controlled open state and reports requested changes", () => {
    const onOpenChange = vi.fn();
    const closed = render(
      wrap(
        <Reasoning open={false} onOpenChange={onOpenChange}>
          <ReasoningTrigger />
          <ReasoningContent>controlled thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(closed.container.textContent).not.toContain("controlled thoughts");
    click(closed.container.querySelector("button") as Element);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    // Controlled: the view does not change until the parent rerenders.
    expect(closed.container.textContent).not.toContain("controlled thoughts");

    closed.rerender(
      wrap(
        <Reasoning open onOpenChange={onOpenChange}>
          <ReasoningTrigger />
          <ReasoningContent>controlled thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(closed.container.textContent).toContain("controlled thoughts");
  });

  it("auto-collapses on a new key until the user interacts", () => {
    const tree = (key: string) =>
      wrap(
        <Reasoning defaultOpen autoCollapseKey={key}>
          <ReasoningTrigger />
          <ReasoningContent>{`auto thoughts ${key}`}</ReasoningContent>
        </Reasoning>,
      );
    const { container, rerender } = render(tree("turn-1"));
    rerender(tree("turn-2"));
    expect(container.textContent).not.toContain("auto thoughts");

    // Re-open manually: interaction now protects the panel from the next key change.
    click(container.querySelector("button") as Element);
    expect(container.textContent).toContain("auto thoughts turn-2");
    rerender(tree("turn-3"));
    expect(container.textContent).toContain("auto thoughts turn-3");
  });

  it("measures elapsed seconds while streaming open, without a timer while collapsed", () => {
    vi.useFakeTimers();
    const { container } = render(
      wrap(
        <Reasoning isStreaming defaultOpen>
          <ReasoningTrigger />
          <ReasoningContent>live thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("持续了 1 秒");
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(container.textContent).toMatch(/持续了 [23] 秒/);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    const beforeStop = container.textContent ?? "";
    click(container.querySelector("button") as Element);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    // Collapsed streaming shows the live label again instead of freezing a duration.
    expect(container.textContent).toContain("正在思考");
    expect(beforeStop).toContain("持续了");
  });

  it("renders a plain summary row inside a summary preview instead of a toggle button", () => {
    const { container } = render(
      wrap(
        <SummaryPreviewContext.Provider value={true}>
          <Reasoning defaultOpen>
            <ReasoningTrigger streamingText="preview line" />
            <ReasoningContent>preview thoughts</ReasoningContent>
          </Reasoning>
        </SummaryPreviewContext.Provider>,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
    // Preview forces the panel closed regardless of defaultOpen.
    expect(container.textContent).not.toContain("preview thoughts");
  });

  it("does not render the streaming summary for blank streaming text", () => {
    const { container } = render(
      wrap(
        <Reasoning isStreaming>
          <ReasoningTrigger streamingText={"  \n\n"} />
        </Reasoning>,
      ),
    );
    expect(container.textContent).toContain("正在思考");
    expect(container.querySelector("[data-reasoning-streaming-line='true']")).toBeNull();
  });

  it("keeps the measured duration after streaming stops", () => {
    vi.useFakeTimers();
    const tree = (isStreaming: boolean) =>
      wrap(
        <Reasoning isStreaming={isStreaming} defaultOpen>
          <ReasoningTrigger />
          <ReasoningContent>timed thoughts</ReasoningContent>
        </Reasoning>,
      );
    const { container, rerender } = render(tree(true));
    act(() => {
      vi.advanceTimersByTime(2400);
    });
    expect(container.textContent).toMatch(/持续了 [23] 秒/);
    rerender(tree(false));
    expect(container.textContent).not.toContain("正在思考");
    expect(container.textContent).toMatch(/持续了 [23] 秒/);
  });

  it("cancels the delayed unmount when reopened during the collapse window", () => {
    vi.useFakeTimers();
    const { container } = render(
      wrap(
        <Reasoning defaultOpen>
          <ReasoningTrigger />
          <ReasoningContent>reopen thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    const trigger = container.querySelector("button") as Element;
    click(trigger);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    click(trigger);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(container.textContent).toContain("reopen thoughts");
  });

  it("cleans up the delayed unmount timer on unmount without errors", () => {
    vi.useFakeTimers();
    const { container, unmount } = render(
      wrap(
        <Reasoning defaultOpen>
          <ReasoningTrigger />
          <ReasoningContent>doomed thoughts</ReasoningContent>
        </Reasoning>,
      ),
    );
    click(container.querySelector("button") as Element);
    unmount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(document.body.textContent).not.toContain("doomed thoughts");
  });

  it("applies the fade mask once the streaming summary actually overflows", () => {
    const instances: Array<{ callback: () => void }> = [];
    class ResizeObserverStub {
      constructor(callback: () => void) {
        instances.push({ callback });
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    const tree = (text: string) =>
      wrap(
        <Reasoning isStreaming>
          <ReasoningTrigger streamingText={text} />
        </Reasoning>,
      );
    const { container, rerender } = render(tree("short line"));
    const viewport = container.querySelector<HTMLElement>("[data-reasoning-streaming-line='true']");
    expect(viewport).not.toBeNull();
    Object.defineProperty(viewport, "clientWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(viewport, "scrollWidth", { configurable: true, get: () => 500 });
    rerender(tree("a much longer streaming line"));
    expect(
      container
        .querySelector("[data-reasoning-streaming-line='true']")
        ?.getAttribute("data-reasoning-streaming-mask"),
    ).toBe("both");

    Object.defineProperty(viewport, "scrollWidth", { configurable: true, get: () => 90 });
    act(() => {
      for (const instance of instances) instance.callback();
    });
    expect(
      container
        .querySelector("[data-reasoning-streaming-line='true']")
        ?.getAttribute("data-reasoning-streaming-mask"),
    ).toBe("none");
  });

  it("throws when useReasoning is called outside Reasoning", () => {
    class Boundary extends Component<{ children: ReactNode }, { message: string }> {
      state = { message: "" };
      static getDerivedStateFromError(error: unknown) {
        return { message: error instanceof Error ? error.message : String(error) };
      }
      render() {
        return this.state.message ? <span>{this.state.message}</span> : this.props.children;
      }
    }
    function Probe() {
      useReasoning();
      return null;
    }
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { container } = render(
        wrap(
          <Boundary>
            <Probe />
          </Boundary>,
        ),
      );
      expect(container.textContent).toContain("must be used within Reasoning");
    } finally {
      spy.mockRestore();
    }
  });
});
