// @vitest-environment jsdom
import { act, Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  Context,
  ContextContent,
  ContextContentBody,
  ContextContentHeader,
  ContextTrigger,
} from "../../../packages/ui/src/components/ai-elements/context.js";

function findButton(container: HTMLElement, label?: string): HTMLButtonElement | null {
  const buttons = Array.from(container.querySelectorAll("button"));
  if (!label) return buttons[0] ?? null;
  return buttons.find((button) => button.getAttribute("aria-label") === label) ?? null;
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ContextContentHeader usage figures", () => {
  it("shows the percentage and full token counts, clamping usage to the window", async () => {
    const cases: Array<[number, number, string]> = [
      [50, 200, "25%"],
      [1, 3, "33.3%"],
      [250, 200, "100%"],
      [-10, 200, "0%"],
      [10, 0, "0%"],
      [10, -5, "0%"],
      [0, 200, "0%"],
      [200, 200, "100%"],
    ];
    for (const [usedTokens, maxTokens, expected] of cases) {
      const { container, unmount } = render(
        <Context usedTokens={usedTokens} maxTokens={maxTokens} open>
          <ContextTrigger />
          <ContextContent>
            <ContextContentHeader />
          </ContextContent>
        </Context>,
      );
      await flush();
      expect(document.body.textContent).toContain(expected);
      expect(container.querySelector("svg")).not.toBeNull();
      unmount();
    }
  });

  it("formats large token counts in full with locale separators instead of abbreviations", async () => {
    const { container } = render(
      <Context usedTokens={125000} maxTokens={200000} open>
        <ContextTrigger />
        <ContextContent>
          <ContextContentHeader />
        </ContextContent>
      </Context>,
    );
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("62.5%");
    // 125,000 / 200,000 in en-US grouping; tolerate the runtime default locale grouping.
    expect(text).toMatch(/125[,\s]000\s*\/\s*200[,\s]000/);
    expect(container).toBeTruthy();
  });

  it("renders custom header children and the action slot instead of the default figures", async () => {
    const { container } = render(
      <Context usedTokens={90} maxTokens={100} open>
        <ContextTrigger />
        <ContextContent>
          <ContextContentHeader action={<button type="button">Compact now</button>}>
            <p>Custom heading</p>
          </ContextContentHeader>
        </ContextContent>
      </Context>,
    );
    await flush();
    expect(document.body.textContent).toContain("Custom heading");
    expect(document.body.textContent).not.toContain("90%");
    expect(container.textContent).not.toContain("Compact now");
  });

  it("renders the action node alongside the default figures", async () => {
    render(
      <Context usedTokens={25} maxTokens={100} open>
        <ContextTrigger />
        <ContextContent>
          <ContextContentHeader action={<span>Reset quota</span>} />
        </ContextContent>
      </Context>,
    );
    await flush();
    expect(document.body.textContent).toContain("Reset quota");
    expect(document.body.textContent).toContain("25%");
  });

  it("updates the figures when token counts change on rerender", async () => {
    const tree = (usedTokens: number, maxTokens: number) => (
      <Context usedTokens={usedTokens} maxTokens={maxTokens} open>
        <ContextTrigger />
        <ContextContent>
          <ContextContentHeader />
        </ContextContent>
      </Context>
    );
    const { rerender } = render(tree(10, 100));
    await flush();
    expect(document.body.textContent).toContain("10%");
    rerender(tree(80, 100));
    await flush();
    expect(document.body.textContent).toContain("80%");
    expect(document.body.textContent).not.toContain("10%");
  });

  it("renders segmented progress when segments are supplied", async () => {
    const { container } = render(
      <Context usedTokens={60} maxTokens={100} open>
        <ContextTrigger />
        <ContextContent>
          <ContextContentHeader
            progressSegments={[
              { id: "system", percent: 0.2, className: "bg-red-500" },
              { id: "history", percent: 0.4 },
            ]}
          />
        </ContextContent>
      </Context>,
    );
    await flush();
    const body = document.body;
    expect(body.textContent).toContain("60%");
    const indicator = body.querySelector("[data-slot='progress-indicator']");
    expect(indicator?.getAttribute("style")).toContain("width: 60%");
    const segments = Array.from(indicator?.querySelectorAll<HTMLElement>("span") ?? []);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.getAttribute("style")).toContain("20%");
    expect(segments[0]?.className).toContain("bg-red-500");
    expect(segments[1]?.getAttribute("style")).toContain("40%");
    expect(container).toBeTruthy();
  });
});

describe("ContextTrigger icon", () => {
  it("draws a determinate progress ring whose dash offset reflects usage", () => {
    const { container } = render(
      <Context usedTokens={50} maxTokens={200}>
        <ContextTrigger aria-label="Usage" />
      </Context>,
    );
    const circles = Array.from(container.querySelectorAll("circle"));
    expect(circles.length).toBe(2);
    const track = circles[0];
    const progress = circles[1];
    expect(track?.getAttribute("stroke-dasharray")).toBeNull();
    expect(track?.getAttribute("opacity")).toBe("0.25");
    // Circumference for r=10 is about 62.83; at 25% used the offset is 75% of it.
    const offset = Number(progress?.getAttribute("stroke-dashoffset"));
    expect(offset).toBeGreaterThan(46);
    expect(offset).toBeLessThan(48);
    expect(progress?.getAttribute("stroke-dasharray")).not.toBeNull();
  });

  it("clamps the ring at full when usage exceeds the window", () => {
    const { container } = render(
      <Context usedTokens={999} maxTokens={100}>
        <ContextTrigger aria-label="Usage" />
      </Context>,
    );
    const progress = container.querySelectorAll("circle")[1];
    expect(Number(progress?.getAttribute("stroke-dashoffset"))).toBeCloseTo(0, 5);
  });

  it("renders only a dashed track ring in indeterminate mode", () => {
    const { container } = render(
      <Context usedTokens={50} maxTokens={200}>
        <ContextTrigger indeterminate aria-label="Usage" />
      </Context>,
    );
    const circles = Array.from(container.querySelectorAll("circle"));
    expect(circles.length).toBe(1);
    expect(circles[0]?.getAttribute("stroke-dasharray")).toBe("3 3");
    expect(circles[0]?.getAttribute("opacity")).toBe("0.7");
  });

  it("shows a spinning loader instead of the ring while loading", () => {
    const { container } = render(
      <Context usedTokens={50} maxTokens={200}>
        <ContextTrigger loading aria-label="Resetting" />
      </Context>,
    );
    expect(container.querySelectorAll("circle").length).toBe(0);
    const loader = container.querySelector("svg.animate-spin");
    expect(loader).not.toBeNull();
    expect(loader?.getAttribute("aria-hidden")).toBe("true");
  });

  it("renders custom trigger children as the hover trigger", () => {
    const onClick = vi.fn();
    const { container } = render(
      <Context usedTokens={10} maxTokens={100}>
        <ContextTrigger>
          <button type="button" onClick={onClick}>
            42k tokens
          </button>
        </ContextTrigger>
      </Context>,
    );
    const button = findButton(container);
    expect(button?.textContent).toContain("42k tokens");
    click(button as Element);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Context content pieces and guards", () => {
  it("renders the content body with children and merged class", async () => {
    render(
      <Context usedTokens={10} maxTokens={100} open>
        <ContextTrigger />
        <ContextContent className="custom-pop">
          <ContextContentHeader />
          <ContextContentBody className="custom-body">
            <p>Breakdown row</p>
          </ContextContentBody>
        </ContextContent>
      </Context>,
    );
    await flush();
    expect(document.body.textContent).toContain("Breakdown row");
    const body = Array.from(document.body.querySelectorAll("div")).find((el) =>
      (el.className as string).includes?.("custom-body"),
    );
    expect(body).not.toBeUndefined();
  });

  it("throws when the header is used outside Context", () => {
    class Boundary extends Component<{ children: ReactNode }, { message: string }> {
      state = { message: "" };
      static getDerivedStateFromError(error: unknown) {
        return { message: error instanceof Error ? error.message : String(error) };
      }
      render() {
        return this.state.message ? <span>{this.state.message}</span> : this.props.children;
      }
    }
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { container } = render(
        <Boundary>
          <ContextContentHeader />
        </Boundary>,
      );
      expect(container.textContent).toContain("must be used within Context");
    } finally {
      spy.mockRestore();
    }
  });

  it("throws when the trigger icon is used outside Context", () => {
    class Boundary extends Component<{ children: ReactNode }, { message: string }> {
      state = { message: "" };
      static getDerivedStateFromError(error: unknown) {
        return { message: error instanceof Error ? error.message : String(error) };
      }
      render() {
        return this.state.message ? <span>{this.state.message}</span> : this.props.children;
      }
    }
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { container } = render(
        <Boundary>
          <ContextTrigger aria-label="orphan" />
        </Boundary>,
      );
      // The hover trigger itself refuses to render without its HoverCard root.
      expect(container.textContent).toContain("must be used within `HoverCard`");
    } finally {
      spy.mockRestore();
    }
  });
});
