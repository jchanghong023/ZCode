// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "bun:test";
import { TID_CHAT_CONTEXT_USAGE_TRIGGER } from "@zcode/shared/test-ids";
import {
  ZCodeIntlProvider,
  type IntlInstance,
} from "../../../packages/ui/src/i18n/IntlProvider.js";
import type { ConversationSnapshot } from "@zcode/shared/zcode-protocol-v4";
import {
  ChatContextUsage,
  OmpSessionStatus,
} from "../../../packages/ui/src/chat-input-toolbar/contextUsage.js";
import { render } from "../support/render.js";

const intl: IntlInstance = {
  formatMessage: ({ id }, values) =>
    values
      ? `${id}|${Object.entries(values)
          .map(([k, val]) => `${k}=${String(val)}`)
          .join(",")}`
      : id,
};

function stubMedia(hoverNone: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: hoverNone && query.includes("hover: none"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
}

function triggerEl(container: HTMLElement): HTMLElement {
  const el =
    container.querySelector<HTMLElement>(`[data-testid="${TID_CHAT_CONTEXT_USAGE_TRIGGER}"]`) ??
    document.querySelector<HTMLElement>(`[data-testid="${TID_CHAT_CONTEXT_USAGE_TRIGGER}"]`);
  if (!el) throw new Error(`context trigger not found: ${container.innerHTML.slice(0, 300)}`);
  return el;
}

function openOnTouch(el: HTMLElement) {
  stubMedia(true);
  act(() => {
    el.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch" }),
    );
  });
}

beforeEach(() => {
  stubMedia(false);
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

describe("ChatContextUsage visibility", () => {
  it("renders nothing for a null usage outside OMP mode", () => {
    const { container } = render(<ChatContextUsage taskUsage={null} intl={intl} locale="en-US" />);
    expect(container.textContent).toBe("");
  });

  it("renders nothing for zero used tokens or an empty window outside OMP mode", () => {
    const a = render(
      <ChatContextUsage taskUsage={{ used: 0, size: 2000 }} intl={intl} locale="en-US" />,
    );
    expect(a.container.textContent).toBe("");
    const b = render(
      <ChatContextUsage taskUsage={{ used: 10, size: 0 }} intl={intl} locale="en-US" />,
    );
    expect(b.container.textContent).toBe("");
  });

  it("renders nothing for negative or non-finite usage", () => {
    const a = render(
      <ChatContextUsage taskUsage={{ used: -5, size: 2000 }} intl={intl} locale="en-US" />,
    );
    expect(a.container.textContent).toBe("");
    const b = render(
      <ChatContextUsage taskUsage={{ used: Number.NaN, size: 2000 }} intl={intl} locale="en-US" />,
    );
    expect(b.container.textContent).toBe("");
  });

  it("in OMP mode renders an unknown-context trigger even without usage numbers", () => {
    const { container } = render(
      <ChatContextUsage taskUsage={null} intl={intl} locale="en-US" ompStatusRows={[]} />,
    );
    const trigger = triggerEl(container);
    expect(trigger.getAttribute("aria-label")).toContain("chat.contextUsage.omp.contextUnknown");
    expect(trigger.getAttribute("aria-label")).toContain("chat.contextUsage.omp.trigger");
  });

  it("trigger aria-label carries formatted used/total numbers", () => {
    const { container } = render(
      <ChatContextUsage taskUsage={{ used: 1024, size: 2048 }} intl={intl} locale="en-US" />,
    );
    expect(triggerEl(container).getAttribute("aria-label")).toContain("used=1,024");
    expect(triggerEl(container).getAttribute("aria-label")).toContain("total=2,048");
  });
});

describe("ChatContextUsage panel content", () => {
  it("touch pointerdown opens the panel with the compact summary and progress", async () => {
    const { container } = render(
      <ChatContextUsage taskUsage={{ used: 1024, size: 2048 }} intl={intl} locale="en-US" />,
    );
    openOnTouch(triggerEl(container));
    await act(async () => {
      await Promise.resolve();
    });
    const body = document.body.textContent ?? "";
    expect(body).toContain("chat.contextUsage.title");
    expect(body).toContain("50%");
  });

  it("breakdown aggregates duplicate sources, skips invalid chars and sorts by share", () => {
    const taskUsage = {
      used: 250,
      size: 1000,
      breakdown: [
        { source: "messages", chars: 100 },
        { source: "system_prompt", chars: 50 },
        { source: "messages", chars: 50 },
        { source: "skills", chars: 50 },
        { source: "tool_prompt", chars: -5 },
        { source: "mcp_tool_schemas", chars: Number.NaN },
      ],
    } satisfies Parameters<typeof ChatContextUsage>[0]["taskUsage"];
    const { container } = render(
      <ChatContextUsage taskUsage={taskUsage} intl={intl} locale="en-US" />,
    );
    openOnTouch(triggerEl(container));
    const body = document.body.textContent ?? "";
    expect(body).toContain("chat.contextUsage.breakdown.messages");
    expect(body).toContain("chat.contextUsage.breakdown.systemPrompt");
    expect(body).toContain("chat.contextUsage.breakdown.skills");
    expect(body).toContain("60%");
    expect(body).not.toContain("chat.contextUsage.breakdown.toolPrompt");
    expect(body).not.toContain("mcpTools");
    // messages (60%) is listed before system_prompt in the panel
    expect(body.indexOf("breakdown.messages")).toBeLessThan(body.indexOf("breakdown.systemPrompt"));
  });

  it("shows a high cache hit rate outside OMP mode", () => {
    const high = render(
      <ChatContextUsage
        taskUsage={{ used: 100, size: 1000, cache: { hitRate: 0.85 } }}
        intl={intl}
        locale="en-US"
      />,
    );
    openOnTouch(triggerEl(high.container));
    expect(document.body.textContent).toContain("chat.contextUsage.cacheHitRate");
    expect(document.body.textContent).toContain("85%");
  });

  it("shows a below-threshold cache hit rate in dev builds", () => {
    const previous = process.env.NODE_ENV;
    onTestFinished(() => {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    });
    process.env.NODE_ENV = "development";
    const dev = render(
      <ChatContextUsage
        taskUsage={{ used: 100, size: 1000, cache: { hitRate: 0.5 } }}
        intl={intl}
        locale="en-US"
      />,
    );
    openOnTouch(triggerEl(dev.container));
    expect(document.body.textContent).toContain("chat.contextUsage.cacheHitRate");
    expect(document.body.textContent).toContain("50%");
  });

  it("hides the cache row when no hit rate is reported", () => {
    const { container } = render(
      <ChatContextUsage
        taskUsage={{ used: 100, size: 1000, cache: { hitRate: null } }}
        intl={intl}
        locale="en-US"
      />,
    );
    openOnTouch(triggerEl(container));
    expect(document.body.textContent).not.toContain("cacheHitRate");
  });

  it("OMP partial label and status rows render, undefined row values are skipped", () => {
    const rows = [
      ["chat.contextUsage.omp.model", "gpt-x"],
      ["chat.contextUsage.omp.mode", undefined],
      ["chat.contextUsage.omp.speed", "12 tok/s"],
    ] as const;
    const { container } = render(
      <ChatContextUsage
        taskUsage={{ used: null, size: 2048 }}
        intl={intl}
        locale="en-US"
        ompStatusRows={rows}
      />,
    );
    openOnTouch(triggerEl(container));
    const body = document.body.textContent ?? "";
    expect(body).toContain("chat.contextUsage.omp.partial");
    expect(body).toContain("gpt-x");
    expect(body).toContain("12 tok/s");
    // only the two rows with values render (model, speed)
    expect(document.querySelectorAll("dl > div").length).toBe(2);
  });

  it("OMP reports an empty context window as zero, not unknown", () => {
    const { container } = render(
      <ChatContextUsage
        taskUsage={{ used: 0, size: 4096 }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    const gauge = triggerEl(container);
    expect(gauge.getAttribute("aria-label")).toContain("used=0,total=4,096");
    expect(gauge.getAttribute("data-context-percent")).toBe("0%");
    openOnTouch(gauge);
    expect(document.body.textContent).toContain("0/4K (0%)");
    expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("0");
  });

  it("OMP distinguishes a missing capacity from a known token count without claiming a percent", () => {
    const { container } = render(
      <ChatContextUsage
        taskUsage={{ used: 1500, size: null }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    const gauge = triggerEl(container);
    expect(gauge.getAttribute("aria-label")).toContain(
      "used=1,500,total=chat.contextUsage.omp.unknown",
    );
    expect(gauge.getAttribute("data-context-percent")).toBe("—");
    openOnTouch(gauge);
    expect(document.body.textContent).toContain(
      "chat.contextUsage.omp.partial|used=1,500,total=chat.contextUsage.omp.unknown",
    );
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("OMP trigger shows <1% and >99% compact percents at the extremes", () => {
    const tiny = render(
      <ChatContextUsage
        taskUsage={{ used: 5, size: 10000 }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    expect(triggerEl(tiny.container).getAttribute("data-context-percent")).toBe("<1%");
    const nearFull = render(
      <ChatContextUsage
        taskUsage={{ used: 999, size: 1000 }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    expect(triggerEl(nearFull.container).getAttribute("data-context-percent")).toBe(">99%");
    const full = render(
      <ChatContextUsage
        taskUsage={{ used: 1000, size: 1000 }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    expect(triggerEl(full.container).getAttribute("data-context-percent")).toBe("100%");
  });

  it("OMP cache hit rate needs positive cache-read tokens and shows two fraction digits", () => {
    const noReads = render(
      <ChatContextUsage
        taskUsage={{ used: 100, size: 1000, cache: { hitRate: 0.5, cacheReadTokens: 0 } }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    openOnTouch(triggerEl(noReads.container));
    expect(document.body.textContent).not.toContain("omp.cacheHitRate");

    const withReads = render(
      <ChatContextUsage
        taskUsage={{ used: 100, size: 1000, cache: { hitRate: 0.5, cacheReadTokens: 40 } }}
        intl={intl}
        locale="en-US"
        ompStatusRows={[]}
      />,
    );
    openOnTouch(triggerEl(withReads.container));
    const body = document.body.textContent ?? "";
    expect(body).toContain("chat.contextUsage.omp.cacheHitRate");
    expect(body).toContain("50.00%");
  });
});

describe("OmpSessionStatus", () => {
  const snapshot: Pick<ConversationSnapshot, "config" | "usage"> = {
    config: {
      provider: "acme",
      model: "gpt-omp",
      thought: "high",
      thoughtLevels: ["medium", "high"],
      mode: "plan",
      followupMode: "queue",
    },
    usage: {
      contextWindow: { usedTokens: 500, maxTokens: 2000, autoCompactThresholdTokens: null },
      cumulative: { inputTokens: 500, outputTokens: 23, cacheReadTokens: 0, cacheWriteTokens: 0 },
      effectiveThinkingLevel: "medium",
      activeModel: { providerId: "acme", modelId: "gpt-omp", name: "GPT OMP" },
      activeMode: "plan",
      tokensPerSecond: 42.5,
    },
  };

  it("renders the OMP trigger and, when opened, model/mode/speed/subagent rows", async () => {
    const { container } = render(
      <ZCodeIntlProvider>
        <OmpSessionStatus snapshot={snapshot} runningSubagents={3} />
      </ZCodeIntlProvider>,
    );
    openOnTouch(triggerEl(container));
    await act(async () => {
      await Promise.resolve();
    });
    const values = [...document.querySelectorAll("dd")].map((row) => row.textContent);
    expect(values).toEqual([
      "gpt-omp",
      expect.any(String),
      "plan",
      "3",
      expect.stringMatching(/42\.5/),
    ]);
  });

  it("shows that the cache hit rate is unavailable when reads are known but usage is incomplete", () => {
    const { container } = render(
      <ZCodeIntlProvider>
        <OmpSessionStatus
          snapshot={{
            ...snapshot,
            usage: {
              ...snapshot.usage,
              contextWindow: null,
              cumulative: { ...snapshot.usage.cumulative, cacheReadTokens: 7 },
            },
          }}
        />
      </ZCodeIntlProvider>,
    );
    openOnTouch(triggerEl(container));
    expect(document.body.textContent).toContain("缓存命中率不可用");
  });

  it("omits subagent and speed rows when they are absent", () => {
    const snap: typeof snapshot = {
      config: { ...snapshot.config, thought: "custom-reasoning" },
      usage: { cumulative: snapshot.usage.cumulative, contextWindow: null },
    };
    const { container } = render(
      <ZCodeIntlProvider>
        <OmpSessionStatus snapshot={snap} />
      </ZCodeIntlProvider>,
    );
    openOnTouch(triggerEl(container));
    expect([...document.querySelectorAll("dd")].map((row) => row.textContent)).toEqual([
      "custom-reasoning",
    ]);
  });
});
