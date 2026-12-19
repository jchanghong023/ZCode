// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAssistantPreviewCardsForAssistantTextRow } from "../../../packages/ui/src/v4/useAssistantPreviewCardsForRow.js";
import { text } from "./fixtures.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

type Row = ReturnType<typeof text>;

function Harness(props: {
  row?: Row;
  assistantTextRows: readonly Row[];
  latestAssistantTextRow?: Row;
  workspacePath: string;
  compactForRemoteControl?: boolean;
}) {
  const cards = useAssistantPreviewCardsForAssistantTextRow(props);
  return createElement(
    "span",
    {
      "data-types": cards.map((c) => c.type).join(","),
      "data-titles": cards.map((c) => c.title).join("|"),
    },
    String(cards.length),
  );
}

const containers: HTMLElement[] = [];
const roots: Array<ReturnType<typeof createRoot>> = [];

function mount(props: Parameters<typeof Harness>[0]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(createElement(Harness, props)));
  const el = container.querySelector("[data-types]")!;
  return {
    count: () => container.textContent,
    types: () => el.getAttribute("data-types") ?? "",
    titles: () => el.getAttribute("data-titles") ?? "",
  };
}

afterEach(async () => {
  while (roots.length) await act(async () => roots.pop()!.unmount());
  while (containers.length) containers.pop()!.remove();
});

const WS = "F:/work";

describe("useAssistantPreviewCardsForAssistantTextRow", () => {
  it("最新完成正文挂文件预览卡（含同轮更早正文里的引用）", () => {
    const early = text({ rowId: 2, text: "Saved to docs/report.pdf for you" });
    const latest = text({ rowId: 3, text: "Done." });
    const view = mount({
      row: latest,
      assistantTextRows: [early, latest],
      latestAssistantTextRow: latest,
      workspacePath: WS,
    });
    expect(Number(view.count())).toBeGreaterThanOrEqual(1);
    expect(view.titles()).toContain("report.pdf");
  });

  it("非最终正文、流式正文、无 row 时不出卡；interrupted 状态允许", () => {
    const early = text({ rowId: 2, text: "Saved to docs/report.pdf" });
    const latest = text({ rowId: 3, text: "Done." });
    expect(
      mount({
        row: early,
        assistantTextRows: [early, latest],
        latestAssistantTextRow: latest,
        workspacePath: WS,
      }).count(),
    ).toBe("0");
    expect(
      mount({
        row: text({ rowId: 3, state: "streaming" }),
        assistantTextRows: [early],
        latestAssistantTextRow: text({ rowId: 3, state: "streaming" }),
        workspacePath: WS,
      }).count(),
    ).toBe("0");
    expect(mount({ assistantTextRows: [early], workspacePath: WS }).count()).toBe("0");
    const interrupted = text({ rowId: 4, state: "interrupted", text: "Saved to docs/report.pdf" });
    expect(
      Number(
        mount({
          row: interrupted,
          assistantTextRows: [interrupted],
          latestAssistantTextRow: interrupted,
          workspacePath: WS,
        }).count(),
      ),
    ).toBeGreaterThanOrEqual(1);
  });

  it("compactForRemoteControl 抑制网站卡但保留文件卡", () => {
    const latest = text({
      rowId: 3,
      text: "Open http://localhost:3000/ and docs/report.pdf",
    });
    const normal = mount({
      row: latest,
      assistantTextRows: [latest],
      latestAssistantTextRow: latest,
      workspacePath: WS,
    });
    const compact = mount({
      row: latest,
      assistantTextRows: [latest],
      latestAssistantTextRow: latest,
      workspacePath: WS,
      compactForRemoteControl: true,
    });
    expect(normal.types()).toContain("website");
    expect(compact.types()).not.toContain("website");
    expect(compact.titles()).toContain("report.pdf");
  });
});
