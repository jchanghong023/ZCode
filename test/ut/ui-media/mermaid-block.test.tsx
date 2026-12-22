// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";

const mermaidState = vi.hoisted(() => ({
  render: vi.fn<(id: string, code: string) => Promise<{ svg: string }>>(),
  configs: [] as Array<Record<string, unknown>>,
}));

vi.mock("@streamdown/mermaid", () => ({
  createMermaidPlugin: () => ({
    getMermaid: (config: Record<string, unknown>) => {
      mermaidState.configs.push(config);
      return { render: mermaidState.render };
    },
  }),
}));

import { MermaidBlock } from "../../../packages/ui/src/components/ai-elements/mermaid-block.js";

function deferred<T>() {
  return Promise.withResolvers<T>();
}

async function flush(times = 5): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  mermaidState.render.mockReset();
  mermaidState.configs.length = 0;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  });
});

function tree(node: React.ReactNode): React.ReactNode {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

describe("MermaidBlock empty and loading states", () => {
  it("shows the empty notice without invoking the renderer for blank code", async () => {
    const onPreviewSvgChange = vi.fn();
    const { container } = render(
      tree(<MermaidBlock code={"  \n  "} theme="light" onPreviewSvgChange={onPreviewSvgChange} />),
    );
    await flush();
    expect(container.textContent).toContain("Mermaid 源码为空。");
    expect(container.querySelector("pre")).toBeNull();
    expect(container.querySelector("[role='alert']")).toBeNull();
    expect(mermaidState.render).not.toHaveBeenCalled();
    expect(onPreviewSvgChange).toHaveBeenCalledWith(null);
  });

  it("keeps the loading notice while the render is pending", async () => {
    const pending = deferred<{ svg: string }>();
    mermaidState.render.mockReturnValue(pending.promise);
    const { container } = render(tree(<MermaidBlock code="graph TD; A-->B" theme="light" />));
    expect(container.textContent).toContain("正在渲染图表...");
    pending.resolve({ svg: "<svg data-testid='done'></svg>" });
    await flush();
    expect(container.textContent).not.toContain("正在渲染图表...");
    expect(container.querySelector("[data-testid='done']")).not.toBeNull();
  });
});

describe("MermaidBlock successful rendering", () => {
  it("injects the rendered svg with an accessible label and reports it to the preview owner", async () => {
    mermaidState.render.mockResolvedValue({ svg: "<svg><rect width='10' height='10'/></svg>" });
    const onPreviewSvgChange = vi.fn();
    const { container } = render(
      tree(
        <MermaidBlock
          code="graph TD; A-->B"
          theme="light"
          onPreviewSvgChange={onPreviewSvgChange}
        />,
      ),
    );
    await flush();
    const diagram = container.querySelector("[role='img']");
    expect(diagram?.getAttribute("aria-label")).toBe("Mermaid 图表");
    expect(diagram?.querySelector("svg rect")).not.toBeNull();
    expect(onPreviewSvgChange).toHaveBeenCalledWith(expect.stringContaining("<svg>"));
    expect(mermaidState.render).toHaveBeenCalledWith(
      expect.stringMatching(/^zcode-mermaid-/),
      "graph TD; A-->B",
    );
  });

  it("renders the trimmed source and calls the preview opener on double click", async () => {
    mermaidState.render.mockResolvedValue({ svg: "<svg></svg>" });
    const onOpenPreview = vi.fn();
    const { container } = render(
      tree(
        <MermaidBlock code={"  graph TD; A-->B  "} theme="dark" onOpenPreview={onOpenPreview} />,
      ),
    );
    await flush();
    expect(mermaidState.render).toHaveBeenCalledWith(expect.any(String), "graph TD; A-->B");
    const diagram = container.querySelector("[role='img']") as Element;
    act(() => {
      diagram.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    expect(onOpenPreview).toHaveBeenCalledTimes(1);
  });

  it("re-renders when the code changes", async () => {
    mermaidState.render
      .mockResolvedValueOnce({ svg: "<svg data-v='1'></svg>" })
      .mockResolvedValueOnce({ svg: "<svg data-v='2'></svg>" });
    const { container, rerender } = render(
      tree(<MermaidBlock code="graph TD; A-->B" theme="light" />),
    );
    await flush();
    expect(container.querySelector("[data-v='1']")).not.toBeNull();
    rerender(tree(<MermaidBlock code="graph TD; C-->D" theme="light" />));
    await flush();
    expect(container.querySelector("[data-v='2']")).not.toBeNull();
    expect(container.querySelector("[data-v='1']")).toBeNull();
  });

  it("ignores a late render result after unmount", async () => {
    const pending = deferred<{ svg: string }>();
    mermaidState.render.mockReturnValue(pending.promise);
    const onPreviewSvgChange = vi.fn();
    const { unmount } = render(
      tree(
        <MermaidBlock
          code="graph TD; A-->B"
          theme="light"
          onPreviewSvgChange={onPreviewSvgChange}
        />,
      ),
    );
    unmount();
    onPreviewSvgChange.mockClear();
    pending.resolve({ svg: "<svg data-late='1'></svg>" });
    await flush();
    expect(onPreviewSvgChange).not.toHaveBeenCalledWith(expect.stringContaining("data-late"));
  });
});

describe("MermaidBlock failure fallback", () => {
  it("falls back to the original source with an alert when rendering rejects", async () => {
    mermaidState.render.mockRejectedValue(new Error("parse exploded"));
    const onPreviewSvgChange = vi.fn();
    const { container } = render(
      tree(
        <MermaidBlock
          code={"graph TD\n  A-->["}
          theme="light"
          onPreviewSvgChange={onPreviewSvgChange}
        />,
      ),
    );
    await flush();
    const alert = container.querySelector("[role='alert']");
    expect(alert?.textContent).toContain("Mermaid 图表渲染失败");
    expect(container.querySelector("pre")?.textContent).toContain("A-->[");
    expect(onPreviewSvgChange).toHaveBeenLastCalledWith(null);
  });

  it("also falls back when the renderer throws a non-Error value", async () => {
    mermaidState.render.mockRejectedValue("string failure");
    const { container } = render(tree(<MermaidBlock code="not a diagram" theme="light" />));
    await flush();
    expect(container.querySelector("[role='alert']")?.textContent).toContain(
      "Mermaid 图表渲染失败",
    );
    expect(container.querySelector("pre")?.textContent).toContain("not a diagram");
  });
});

describe("MermaidBlock system theme following", () => {
  it("re-renders with a new render id when the OS colour scheme changes", async () => {
    mermaidState.render.mockResolvedValue({ svg: "<svg></svg>" });
    let dark = false;
    const listeners: Array<() => void> = [];
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        matches: dark,
        media: "(prefers-color-scheme: dark)",
        addEventListener: (_event: string, listener: () => void) => {
          listeners.push(listener);
        },
        removeEventListener: vi.fn(),
        addListener: undefined,
        removeListener: undefined,
      })),
    });
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="system" />));
    await flush();
    const firstId = mermaidState.render.mock.calls[0]?.[0];
    expect(firstId).toBeTruthy();
    dark = true;
    act(() => {
      for (const listener of listeners) listener();
    });
    await flush();
    const ids = mermaidState.render.mock.calls.map((call) => call[0]);
    expect(ids.length).toBeGreaterThan(1);
    expect(ids.at(-1)).not.toBe(firstId);
  });

  it("falls back to the legacy listener API when addEventListener is unavailable", async () => {
    mermaidState.render.mockResolvedValue({ svg: "<svg></svg>" });
    const listeners: Array<() => void> = [];
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        matches: false,
        media: "(prefers-color-scheme: dark)",
        addEventListener: undefined,
        removeEventListener: undefined,
        addListener: (listener: () => void) => {
          listeners.push(listener);
        },
        removeListener: vi.fn(),
      })),
    });
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="system" />));
    await flush();
    expect(listeners.length).toBe(1);
    act(() => {
      for (const listener of listeners) listener();
    });
    await flush();
    expect(mermaidState.render.mock.calls.length).toBeGreaterThan(1);
  });
});

describe("MermaidBlock theme configuration", () => {
  it("passes a strict, error-suppressed config whose colours follow the resolved theme", async () => {
    mermaidState.render.mockResolvedValue({ svg: "<svg></svg>" });
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="light" />));
    await flush();
    const lightConfig = mermaidState.configs[0] as {
      securityLevel?: string;
      startOnLoad?: boolean;
      suppressErrorRendering?: boolean;
      themeVariables?: Record<string, string>;
    };
    expect(lightConfig?.securityLevel).toBe("strict");
    expect(lightConfig?.startOnLoad).toBe(false);
    expect(lightConfig?.suppressErrorRendering).toBe(true);
    expect(lightConfig?.themeVariables?.background).toBe("transparent");

    mermaidState.configs.length = 0;
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="dark" />));
    await flush();
    const darkConfig = mermaidState.configs[0] as typeof lightConfig;
    expect(darkConfig?.securityLevel).toBe("strict");
    expect(darkConfig?.themeVariables?.background).toBe("transparent");
    expect(darkConfig?.themeVariables?.textColor).toBeTruthy();
    expect(darkConfig?.themeVariables?.nodeTextColor).toBeTruthy();
  });
});
