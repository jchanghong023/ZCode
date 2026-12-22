// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";

const canvasState = vi.hoisted(() => ({
  rgba: [10, 20, 30, 255] as number[],
  acceptModernColors: true,
}));

// The product reads theme colours through a 1x1 canvas probe at module load.
// Install a deterministic probe before the module under test is imported so the
// colour normalisation path runs exactly as it would against a real canvas.
vi.hoisted(() => {
  // Stubbing a DOM factory the jsdom build leaves unimplemented.
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (kind: string) => unknown;
  };
  proto.getContext = (kind: string) => {
    if (kind !== "2d") return null;
    let fillStyle = "";
    const context = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      getImageData: () => ({ data: canvasState.rgba }),
    };
    Object.defineProperty(context, "fillStyle", {
      get: () => fillStyle,
      set: (value: string) => {
        // Like a real canvas, reject colour syntaxes the probe cannot parse.
        if (!canvasState.acceptModernColors && !/^(#|rgb|rgba)/.test(value)) return;
        fillStyle = value;
      },
    });
    Object.defineProperty(context, "globalCompositeOperation", {
      get: () => "copy",
      set: () => undefined,
    });
    return context;
  };
});

import { MermaidBlock } from "../../../packages/ui/src/components/ai-elements/mermaid-block.js";

interface CapturedConfig {
  themeVariables?: Record<string, string>;
}

const configs: CapturedConfig[] = [];

vi.mock("@streamdown/mermaid", () => ({
  createMermaidPlugin: () => ({
    getMermaid: (config: CapturedConfig) => {
      configs.push(config);
      return { render: vi.fn(async () => ({ svg: "<svg></svg>" })) };
    },
  }),
}));

async function flush(times = 5): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  configs.length = 0;
  canvasState.rgba = [10, 20, 30, 255];
  canvasState.acceptModernColors = true;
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

describe("MermaidBlock colour normalisation through the canvas probe", () => {
  it("converts resolved theme colours to plain rgb() for the diagram parser", async () => {
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="light" />));
    await flush();
    expect(configs[0]?.themeVariables?.textColor).toBe("rgb(10, 20, 30)");
    expect(configs[0]?.themeVariables?.background).toBe("transparent");
  });

  it("keeps a fractional alpha channel when the sampled colour is translucent", async () => {
    canvasState.rgba = [10, 20, 30, 128];
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="light" />));
    await flush();
    expect(configs[0]?.themeVariables?.textColor).toBe("rgba(10, 20, 30, 0.502)");
  });

  it("falls back to the theme's safe colour when the canvas rejects a colour syntax", async () => {
    canvasState.acceptModernColors = false;
    render(tree(<MermaidBlock code="graph TD; A-->B" theme="dark" />));
    await flush();
    // jsdom leaves CSS variables unresolved, the probe rejects them, and the
    // dark-theme fallback colour is used instead.
    expect(configs[0]?.themeVariables?.textColor).toBe("#f4f4f5");
  });
});
