import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { WebBroadcastMessage, WebBroadcastService } from "@zcode/services";
import {
  StoreProvider,
  useZCodeStore,
  useZCodeStoreWithDefault,
} from "../../../packages/ui/src/store/StoreProvider.js";

function broadcastService(): WebBroadcastService {
  return {
    onMessage: () => ({ dispose: () => {} }),
    send: vi.fn(async (_message: WebBroadcastMessage) => {}),
  } satisfies WebBroadcastService;
}

function FontSizeProbe() {
  const fontSize = useZCodeStore((state) => state.uiFontSizePx);
  return createElement("span", null, String(fontSize));
}

function FontSizeWithDefaultProbe() {
  const fontSize = useZCodeStoreWithDefault((state) => state.uiFontSizePx, 99);
  return createElement("span", null, String(fontSize));
}

beforeEach(() => {
  // createZCodeStore applies theme/font-size to the document on creation.
  const classes = new Set<string>();
  const root = {
    classList: {
      toggle: (name: string, enabled: boolean) => {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
    style: { colorScheme: "", setProperty: () => {} },
    hasAttribute: () => false,
    setAttribute: () => {},
  };
  vi.stubGlobal("document", {
    documentElement: root,
    querySelector: () => ({ content: "" }),
    createElement: () => ({ content: "" }),
    head: { append: () => {} },
  });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("StoreProvider hooks", () => {
  it("useZCodeStore throws the contract error when rendered without a provider", () => {
    expect(() => renderToStaticMarkup(createElement(FontSizeProbe))).toThrow(
      "useZCodeStore 必须在 StoreProvider 内使用",
    );
  });

  it("useZCodeStoreWithDefault falls back to the supplied default without a provider", () => {
    expect(renderToStaticMarkup(createElement(FontSizeWithDefaultProbe))).toBe("<span>99</span>");
  });

  it("inside a provider both hooks read the live store (default font size with no saved value)", () => {
    const service = broadcastService();
    const render = (probe: typeof FontSizeProbe) =>
      renderToStaticMarkup(
        createElement(StoreProvider, {
          broadcastService: service,
          children: createElement(probe),
        }),
      );

    expect(render(FontSizeProbe)).toBe("<span>14</span>");
    expect(render(FontSizeWithDefaultProbe)).toBe("<span>14</span>");
  });
});
