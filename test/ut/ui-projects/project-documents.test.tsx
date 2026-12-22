// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqProjectDocumentsPage } from "@/aireq/projects/AIReqProjectDocumentsPage.js";
import { useRecentReleaseOverview } from "@/aireq/projects/useRecentReleaseOverview.js";
import { useAIReqSidePane } from "@/aireq/side-pane/AIReqSidePaneContext.js";
import type { AIReqRequirementGroup, AIReqWorkflowView } from "@/aireq/contract.js";
import {
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeRequirement,
  makeSource,
  makeView,
  mount,
  type FakeSource,
} from "./helpers.js";

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

function DocumentsPage() {
  const overview = useRecentReleaseOverview();
  return <AIReqProjectDocumentsPage overview={overview} />;
}

const paneBox: { current: ReturnType<typeof useAIReqSidePane> | undefined } = {
  current: undefined,
};
function PaneProbe() {
  paneBox.current = useAIReqSidePane();
  return null;
}

function mountPage(source: FakeSource) {
  return mount(
    source,
    <>
      <PaneProbe />
      <DocumentsPage />
    </>,
    { withSidePane: true },
  );
}

function releaseChoices(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("[data-aireq-release-choice]")];
}

function overviewView(overrides: Partial<AIReqWorkflowView> = {}) {
  const ir = (
    id: string,
    releaseId: string,
    extra: Partial<AIReqRequirementGroup> = {},
  ): AIReqRequirementGroup =>
    makeRequirement({
      id,
      projectId: "project-a",
      releaseId,
      title: id,
      owner: "s12345678",
      ...extra,
    });
  return makeView({
    projects: [{ id: "project-a", name: "项目A开发", revision: 0, defaultBranch: "main" }],
    releases: [
      {
        id: "release-1",
        projectId: "project-a",
        title: "发布一",
        createdAt: daysAgo(50),
        requirementCount: 3,
        completedRequirementCount: 1,
        confirmedRequirementCount: 1,
      },
      {
        id: "release-2",
        projectId: "project-a",
        title: "发布二",
        createdAt: daysAgo(2),
        requirementCount: 1,
        completedRequirementCount: 1,
        confirmedRequirementCount: 1,
      },
    ],
    requirements: [
      ir("IR001", "release-1", {
        title: "发布一 · 导出记录",
        process: "初始",
        createdAt: daysAgo(40),
        irDocument: {
          updatedAt: daysAgo(1),
          version: 2,
          lastConfirmedVersion: 1,
          path: "docs/IR001.md",
        },
      }),
      ir("IR002", "release-1", {
        process: "初始",
        createdAt: daysAgo(100),
        irDocument: { updatedAt: daysAgo(3), version: 1, lastConfirmedVersion: 1 },
      }),
      ir("IR003", "release-1", { process: "完成", createdAt: daysAgo(2) }),
      ir("IR004", "release-2", { process: "完成", createdAt: daysAgo(1) }),
      ir("IR005", "", { process: "初始", createdAt: daysAgo(1) }),
    ],
    projectRequirementCounts: {
      "project-a": {
        requirementCount: 10,
        completedRequirementCount: 2,
        confirmedRequirementCount: 2,
      },
    },
    ...overrides,
  });
}

describe("AIReqProjectDocumentsPage 项目总览", () => {
  it("按最新需求排序展示近期版本、完成进度并默认预览最新版本", async () => {
    const source = makeSource(overviewView());
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("近期版本");
    expect(container.textContent).toContain("近 12 个月 · 按最新需求排序");
    const choices = releaseChoices(container);
    expect(choices).toHaveLength(2);
    expect(choices[0]!.textContent).toContain("发布二");
    expect(choices[1]!.textContent).toContain("发布一");
    expect(choices[0]!.textContent).toContain("全部完成 1 / 1");
    expect(choices[1]!.textContent).toContain("已完成 1 / 3");
    expect(choices[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(choices[1]!.getAttribute("aria-pressed")).toBe("false");
    const progress = choices[1]!.querySelector("[role='progressbar']");
    expect(Number(progress?.getAttribute("aria-valuenow"))).toBeCloseTo(100 / 3);
    // default preview is the latest release (release-2)
    expect(container.textContent).toContain("查看本版本的 1 条需求");
    expect(container.querySelector("[data-aireq-release-summary]")).not.toBeNull();
    expect(box.current!.mainView).toBe("projectProgress");
  });

  it("点击版本只切换预览不导航，指标与停留/更新清单随版本变化", async () => {
    const source = makeSource(overviewView());
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    click(releaseChoices(container)[1]!);
    await flush();
    expect(box.current!.mainView).toBe("projectProgress");
    expect(releaseChoices(container)[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("查看本版本的 3 条需求");
    for (const label of ["需求总数", "已完成", "曾定版", "停留 ≥30 天"]) {
      expect(container.textContent).toContain(label);
    }
    expect(container.textContent).toContain("33.3%");
    expect(container.textContent).toContain("未完成需求 · 当前阶段停留时间");
    const entries = [...container.querySelectorAll("[data-aireq-overview-entry]")];
    // IR002 (100d) before IR001 (40d); completed IR003 excluded
    expect(entries.map((e) => e.getAttribute("data-aireq-overview-entry"))).toEqual([
      "IR002",
      "IR001",
    ]);
    expect(entries[0]!.textContent).toContain("100");
    expect(entries[1]!.textContent).toContain("导出记录");
    expect(entries[1]!.textContent).not.toContain("发布一 · 导出记录");
    const bands = [...container.querySelectorAll("[data-stay-band]")].map((e) =>
      e.getAttribute("data-stay-band"),
    );
    expect(bands).toEqual(["over-90", "30-90"]);
    // recent document updates with version status
    expect(container.textContent).toContain("最近文档更新");
    expect(container.textContent).toContain("V2 草稿");
    expect(container.textContent).toContain("上次定版 V1");
  });

  it("查看本版本需求进入共创并锁定该版本", async () => {
    const source = makeSource(overviewView());
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    click(releaseChoices(container)[1]!);
    await flush();
    click(buttonByText(container, "查看本版本的 3 条需求"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(box.current!.selection.projectId).toBe("project-a");
    expect(box.current!.selection.releaseId).toBe("release-1");
  });

  it("点击最近文档更新在侧边栏打开对应需求文档", async () => {
    const source = makeSource(overviewView());
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    click(releaseChoices(container)[1]!);
    await flush();
    const updateButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.includes("导出记录") && b.textContent?.includes("V2 草稿"),
    )!;
    click(updateButton);
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(paneBox.current?.tabs).toHaveLength(1);
    expect(paneBox.current?.activeTab?.selection.irId).toBe("IR001");
  });

  it("停留清单默认展示 5 条，查看全部展开、收起回落", async () => {
    const many = Array.from({ length: 7 }, (_, i) =>
      makeRequirement({
        id: `IR10${i}`,
        projectId: "project-a",
        releaseId: "release-1",
        title: `需求${i}`,
        process: "初始",
        createdAt: daysAgo(10 + i),
      }),
    );
    const source = makeSource(
      overviewView({
        requirements: many,
        releases: [
          {
            id: "release-1",
            projectId: "project-a",
            title: "发布一",
            createdAt: daysAgo(20),
            requirementCount: 7,
            completedRequirementCount: 0,
            confirmedRequirementCount: 0,
          },
        ],
        projectRequirementCounts: {
          "project-a": {
            requirementCount: 7,
            completedRequirementCount: 0,
            confirmedRequirementCount: 0,
          },
        },
      }),
    );
    const { container } = mountPage(source);
    await flush();
    await flush();
    const entryCount = () => container.querySelectorAll("[data-aireq-overview-entry]").length;
    expect(entryCount()).toBe(5);
    click(buttonByText(container, "查看全部 7 条"));
    await flush();
    expect(entryCount()).toBe(7);
    click(buttonByText(container, "收起"));
    await flush();
    expect(entryCount()).toBe(5);
  });

  it("最近文档更新按时间倒序，超过 3 条可展开与收起", async () => {
    const updates = [1, 2, 3, 4].map((n) =>
      makeRequirement({
        id: `IR20${n}`,
        projectId: "project-a",
        releaseId: "release-1",
        title: `更新需求${n}`,
        process: "完成",
        createdAt: daysAgo(10),
        irDocument: { updatedAt: daysAgo(n), version: 1, lastConfirmedVersion: 1 },
      }),
    );
    const source = makeSource(
      overviewView({
        requirements: updates,
        releases: [
          {
            id: "release-1",
            projectId: "project-a",
            title: "发布一",
            createdAt: daysAgo(20),
            requirementCount: 4,
            completedRequirementCount: 4,
            confirmedRequirementCount: 4,
          },
        ],
        projectRequirementCounts: {
          "project-a": {
            requirementCount: 4,
            completedRequirementCount: 4,
            confirmedRequirementCount: 4,
          },
        },
      }),
    );
    const { container } = mountPage(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("此版本的需求已全部完成。");
    const expand = buttonByText(container, "查看全部 4 条");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    // most recently updated (1 day ago) listed first
    const section = [...container.querySelectorAll("section")].find((s) =>
      s.textContent?.includes("最近文档更新"),
    )!;
    const items = [...section.querySelectorAll("li")];
    expect(items[0]!.textContent).toContain("更新需求1");
    expect(items[3]!.textContent).toContain("更新需求4");
    click(expand);
    await flush();
    expect(buttonByText(container, "收起").getAttribute("aria-expanded")).toBe("true");
    click(buttonByText(container, "收起"));
    await flush();
    expect(buttonByText(container, "查看全部 4 条")).toBeTruthy();
  });

  it("未分配到版本的统计可点击进入仅看未分配的列表", async () => {
    const source = makeSource(overviewView());
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    const unassigned = buttonByText(container, "未分配到版本 · 6 条需求");
    click(unassigned);
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(box.current!.selection.projectId).toBe("project-a");
    expect(box.current!.proposalQuery.query).toBe("");
    expect(box.current!.proposalQuery.filters.release).toEqual([""]);
  });

  it("项目全部需求入口进入该项目共创列表", async () => {
    const source = makeSource(overviewView());
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    click(buttonByText(container, "项目全部需求"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(box.current!.selection.projectId).toBe("project-a");
  });

  it("刷新项目期间按钮禁用并显示刷新中，完成后恢复", async () => {
    const source = makeSource(overviewView());
    const { container } = mountPage(source);
    await flush();
    await flush();
    const gate = deferred<AIReqWorkflowView>();
    vi.mocked(source.refreshProjects).mockImplementation(() => gate.promise);
    click(buttonByText(container, "刷新项目"));
    await flush();
    expect(buttonByText(container, "刷新中…")).toBeDisabled();
    gate.resolve(overviewView());
    await flush();
    await flush();
    expect(buttonByText(container, "刷新项目")).not.toBeDisabled();
  });

  it("版本统计读取失败时显示失败提示且无概览与未分配入口，仍可看全部需求", async () => {
    const source = makeSource(overviewView({ releaseReadFailures: ["project-a"] }));
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("需求统计读取失败，请刷新项目。");
    expect(container.querySelector("[data-aireq-release-summary]")).toBeNull();
    expect(container.textContent).not.toContain("未分配到版本");
    click(buttonByText(container, "项目全部需求"));
    await flush();
    expect(box.current!.mainView).toBe("proposals");
  });

  it("近 12 个月无版本需求时展示空状态并提供查看全部入口", async () => {
    const source = makeSource(
      overviewView({
        releases: [],
        requirements: [],
        projectRequirementCounts: {
          "project-a": {
            requirementCount: 0,
            completedRequirementCount: 0,
            confirmedRequirementCount: 0,
          },
        },
      }),
    );
    const { container, box } = mountPage(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("暂无近期版本");
    expect(container.textContent).toContain("近 12 个月没有版本新增需求。");
    const section = container.querySelector<HTMLElement>("section[aria-label='近期版本']")!;
    expect(section.hidden).toBe(true);
    click(buttonByText(container, "查看项目全部需求"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(box.current!.selection.projectId).toBe("project-a");
  });

  it("无云龙项目时给出暂无项目提示", async () => {
    const source = makeSource(
      overviewView({ projects: [], releases: [], requirements: [], projectRequirementCounts: {} }),
    );
    const { container } = mountPage(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("暂无名称包含「开发」的云龙项目。");
    expect(container.querySelector("[data-aireq-release-choice]")).toBeNull();
  });

  it("已加载后刷新失败时保留已显示的近期版本与概览不闪空白", async () => {
    const source = makeSource(overviewView());
    const { container } = mountPage(source);
    await flush();
    await flush();
    expect(releaseChoices(container)).toHaveLength(2);
    vi.mocked(source.refreshProjects).mockRejectedValue(new Error("down"));
    click(buttonByText(container, "刷新项目"));
    await flush();
    await flush();
    await flush();
    expect(releaseChoices(container)).toHaveLength(2);
    expect(container.textContent).toContain("查看本版本的 1 条需求");
    expect(buttonByText(container, "刷新项目")).not.toBeDisabled();
  });
});
