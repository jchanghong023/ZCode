// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqReleaseOverview } from "../../../packages/ui/src/aireq/projects/AIReqReleaseOverview.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import type { AIReqSidePaneController } from "../../../packages/ui/src/aireq/side-pane/contract.js";
import type {
  AIReqRequirementGroup,
  AIReqReleaseSummary,
} from "../../../packages/ui/src/aireq/contract.js";
import {
  buttonByText,
  click,
  flush,
  initEmployee,
  makeRequirement,
  makeSource,
  makeView,
  mount,
} from "../ui-projects/helpers.js";
import { polyfillDom } from "../ui-workbench/helpers.js";

polyfillDom();

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

const now = Date.parse("2026-12-01T12:00:00Z");
const release = {
  id: "release-1",
  projectId: "project-a",
  title: "发布一",
  createdAt: "2026-08-01T00:00:00Z",
  updatedAt: Date.parse("2026-11-30T17:30:00Z"),
  requirementCount: 7,
  completedRequirementCount: 1,
  confirmedRequirementCount: 2,
} satisfies AIReqReleaseSummary & { updatedAt: number };

function item(
  id: string,
  title: string,
  age: number,
  overrides: Partial<AIReqRequirementGroup> = {},
) {
  return makeRequirement({
    id,
    title: `发布一 · ${title}`,
    process: "初始",
    createdAt: new Date(now - age * 86_400_000).toISOString(),
    ...overrides,
  });
}

function setup(requirements: AIReqRequirementGroup[], summary = release) {
  const source = makeSource(makeView({ requirements, releases: [summary] }));
  const pane: { current?: AIReqSidePaneController } = {};
  function Overview() {
    const [allStays, setAllStays] = useState(false);
    pane.current = useAIReqSidePane();
    return (
      <AIReqReleaseOverview
        release={summary}
        requirements={requirements}
        allStays={allStays}
        setAllStays={setAllStays}
        now={now}
        zh
      />
    );
  }
  return { ...mount(source, <Overview />, { withSidePane: true }), source, pane };
}

function section(root: HTMLElement, name: string): HTMLElement {
  const result = [...root.querySelectorAll("section")].find(
    (el) => el.querySelector("h3")?.textContent === name,
  );
  if (!result) throw new Error(`Missing section: ${name}`);
  return result;
}

const rowTitles = (root: HTMLElement) =>
  [...root.querySelectorAll("li button [data-aireq-control-label]")].map((el) => el.textContent);

const staySection = "未完成需求 · 当前阶段停留时间";
const updatesSection = "最近文档更新";

describe("AIReqReleaseOverview", () => {
  it("ranks only open IRs by time in status and exposes the full list as a keyboard-focusable region", async () => {
    const { container } = setup([
      item("F", "", -1),
      item("D", "两周", 14),
      item("C", "刚过门槛", 30, { delivererOwner: "交付负责人 s87654321" }),
      item("B", "九十天", 90),
      item("A", "最久", 91),
      item("E", "未达门槛", 29),
      item("G", "已完成不可列入", 120, { process: "完成" }),
    ]);
    await flush();
    const stays = section(container, staySection);
    const metric = [...container.querySelectorAll("dt")].find(
      (term) => term.textContent === "停留 ≥30 天",
    );
    expect(metric?.nextElementSibling?.textContent).toBe("3");
    expect(rowTitles(stays)).toEqual(["最久", "九十天", "刚过门槛", "未达门槛", "两周"]);
    expect(buttonByText(stays, "刚过门槛").textContent).toContain("30 天");
    expect(buttonByText(stays, "刚过门槛").textContent).toContain("交付负责人 87654321");
    expect(stays.textContent).not.toContain("已完成不可列入");
    click(buttonByText(stays, "查看全部 6 条"));
    const region = stays.querySelector<HTMLElement>("[role='region']");
    expect(region?.tabIndex).toBe(0);
    expect(rowTitles(stays).at(-1)).toBe("未命名需求");
    expect(buttonByText(stays, "未命名需求").textContent).toContain("停留时间 —");
    click(buttonByText(stays, "收起"));
    expect(stays.querySelector("[role='region']")).toBeNull();
    expect(rowTitles(stays)).not.toContain("未命名需求");
  });

  it("sorts recent updates, reports draft history, and opens the selected IR document only after navigation is allowed", async () => {
    const updated = (
      id: string,
      title: string,
      date: string,
      versions: AIReqRequirementGroup["irDocument"] = {},
    ) =>
      item(id, title, 0, {
        process: "完成",
        documentPath: `docs/${id}/requirements.md`,
        irDocument: { updatedAt: date, ...versions },
      });
    const { container, box, pane } = setup([
      updated("F", "最早", "2026-11-25T00:00:00Z"),
      updated("C", "并列后项", "2026-11-29T12:00:00Z"),
      updated("B", "并列前项", "2026-11-29T12:00:00Z", { version: 2, lastConfirmedVersion: 2 }),
      updated("D", "更新四", "2026-11-28T00:00:00Z"),
      updated("E", "更新五", "2026-11-27T00:00:00Z"),
      updated("A", "最新", "2026-11-30T17:30:00Z", {
        version: 3,
        lastConfirmedVersion: 2,
        path: "docs/A/current.md",
      }),
      item("G", "无文档更新", 0),
    ]);
    await flush();
    const updates = section(container, updatesSection);
    expect(rowTitles(updates)).toEqual(["最新", "并列前项", "并列后项", "更新四", "更新五"]);
    const latest = buttonByText(updates, "最新");
    expect(latest.textContent).toContain("2026/12/1 · V3 草稿 · 上次定版 V2");
    expect(buttonByText(updates, "并列前项").textContent).toContain("V2 已定版");
    click(buttonByText(updates, "查看全部 6 条"));
    expect(rowTitles(updates).at(-1)).toBe("最早");
    click(buttonByText(updates, "收起"));
    expect(rowTitles(updates)).not.toContain("最早");

    const guard = vi.fn<(proceed: () => void) => void>();
    act(() => box.current!.setNavigationGuard(guard));
    click(latest);
    expect(box.current?.mainView).toBe("projectProgress");
    expect(pane.current?.activeTab).toBeUndefined();
    const proceed = guard.mock.calls[0]?.[0];
    if (!proceed) throw new Error("Missing pending navigation from document row");
    act(proceed);
    await flush();
    expect(box.current?.mainView).toBe("proposals");
    expect(box.current?.selection).toMatchObject({
      projectId: "project-a",
      releaseId: "release-1",
    });
    expect(pane.current?.activeTab).toMatchObject({
      selection: { irId: "A" },
      initialPath: "docs/A/current.md",
    });

    act(() => box.current!.setNavigationGuard(null));
    click(buttonByText(updates, "并列前项"));
    await flush();
    expect(pane.current?.activeTab).toMatchObject({
      selection: { irId: "B" },
      initialPath: "docs/B/requirements.md",
    });
  });

  it("opens the clicked IR's details and shows a read failure for that IR", async () => {
    const { container, source } = setup([item("A", "第一条", 15), item("B", "第二条", 20)]);
    vi.mocked(source.readRequirementDetails).mockRejectedValueOnce(new Error("offline"));
    await flush();
    click(buttonByText(section(container, staySection), "第二条"));
    await flush();
    const dialog = document.querySelector<HTMLElement>("[role='dialog']");
    if (!dialog) throw new Error("Missing requirement details");
    expect(source.readRequirementDetails).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "B",
    });
    expect(dialog.textContent).toContain("需求详情加载失败。");
    expect(dialog.textContent).not.toContain("第一条");
  });

  it("handles an empty release without showing a misleading completion percentage and still opens its list", async () => {
    const { container, box } = setup([], {
      ...release,
      requirementCount: 0,
      completedRequirementCount: 0,
      confirmedRequirementCount: 0,
    });
    await flush();
    const metric = [...container.querySelectorAll("dt")].find(
      (term) => term.textContent === "已完成",
    );
    expect(metric?.nextElementSibling?.textContent).toMatch(/^—\s*0 条$/);
    expect(container.textContent).toContain("此版本的需求已全部完成。");
    expect(container.textContent).toContain("最近文档更新 · 暂无记录");
    click(buttonByText(container, "查看本版本的 0 条需求"));
    await flush();
    expect(box.current?.mainView).toBe("proposals");
    expect(box.current?.selection.releaseId).toBe(release.id);
  });
});
