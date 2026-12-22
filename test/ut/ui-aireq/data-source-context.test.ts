// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  AIReqDataSourceProvider,
  useAIReqDataSource,
  useDocumentCommentDelivery,
  useIRFieldDrafts,
  useOptionalAIReqDataSource,
  useRequirementMutations,
} from "../../../packages/ui/src/aireq/data-source.js";
import { makeSource, renderCapture } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AIReqDataSource context requirements", () => {
  it("required hooks throw the provider message outside the provider", () => {
    const render = (probe: () => unknown) =>
      renderToStaticMarkup(
        createElement(function Probe() {
          return createElement("span", null, String(probe() ?? "ok"));
        }),
      );
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() => render(() => useAIReqDataSource())).toThrow(
        "AIReqDataSourceProvider is required",
      );
      expect(() => render(() => useIRFieldDrafts())).toThrow("AIReqDataSourceProvider is required");
      expect(() => render(() => useRequirementMutations())).toThrow(
        "AIReqDataSourceProvider is required",
      );
      expect(() => render(() => useDocumentCommentDelivery("p", "IR1"))).toThrow(
        "AIReqDataSourceProvider is required",
      );
      expect(render(() => useOptionalAIReqDataSource())).toBe("<span>ok</span>");
    } finally {
      spy.mockRestore();
    }
  });

  it("optional hook returns undefined outside and the source inside", () => {
    const outside = renderCapture(() => useOptionalAIReqDataSource());
    // the context default is null, which the optional hook passes through
    expect(outside.box.current).toBeNull();
    outside.unmount();
    const source = makeSource();
    const inside = renderCapture(
      () => useOptionalAIReqDataSource(),
      (children) => createElement(AIReqDataSourceProvider, { source, children }),
    );
    // renderCapture proxies hook results to wrap methods in act(); assert the
    // provider's source reaches consumers by its observable identity surface.
    expect(inside.box.current?.clientId).toBe(source.clientId);
    expect(typeof inside.box.current?.readWorkflow).toBe("function");
    inside.unmount();
  });
});

describe("provider-stable per-page registries", () => {
  it("keeps the same delivery instance per target across re-renders and source swaps", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const seen: unknown[] = [];
    function Probe() {
      seen.push(useDocumentCommentDelivery("project-a", "IR001"));
      seen.push(useDocumentCommentDelivery("project-a", "IR002"));
      seen.push(useDocumentCommentDelivery("project-b", "IR001"));
      seen.push(useRequirementMutations());
      seen.push(useIRFieldDrafts());
      return null;
    }
    const source1 = makeSource();
    const source2 = makeSource();
    try {
      act(() => {
        root.render(
          createElement(AIReqDataSourceProvider, {
            source: source1,
            children: createElement(Probe),
          }),
        );
      });
      const firstRound = [...seen];
      seen.length = 0;
      // swapping the data source (reconnect) must not reset unacknowledged work
      act(() => {
        root.render(
          createElement(AIReqDataSourceProvider, {
            source: source2,
            children: createElement(Probe),
          }),
        );
      });
      expect(seen[0]).toBe(firstRound[0]);
      expect(seen[1]).toBe(firstRound[1]);
      expect(seen[2]).toBe(firstRound[2]);
      expect(seen[0]).not.toBe(seen[1]);
      expect(seen[3]).toBe(firstRound[3]);
      expect(seen[4]).toBe(firstRound[4]);
      // drafts and mutations registries are usable maps owned by the provider
      const drafts = seen[4] as Map<string, { value: string }>;
      drafts.set("IR001:name", { value: "草稿" });
      expect(drafts.get("IR001:name")?.value).toBe("草稿");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
