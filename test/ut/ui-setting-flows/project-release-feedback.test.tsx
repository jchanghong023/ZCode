// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import type {
  AIReqReleaseSummary,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";
import { AIReqProjectDocumentsPage } from "../../../packages/ui/src/aireq/projects/AIReqProjectDocumentsPage.js";
import { useRecentReleaseOverview } from "../../../packages/ui/src/aireq/projects/useRecentReleaseOverview.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeRequirement,
  makeSource,
  makeView,
  mount,
} from "../ui-projects/helpers.js";
import { openSelect, polyfillDom, selectOption } from "../ui-workbench/helpers.js";

polyfillDom();
beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

function DocumentsPage() {
  const overview = useRecentReleaseOverview();
  return <AIReqProjectDocumentsPage overview={overview} />;
}

const releases = [
  {
    id: "release-1",
    projectId: "project-a",
    title: "平台刷新",
    createdAt: "2025-01-01T00:00:00Z",
    requirementCount: 2,
    completedRequirementCount: 1,
    confirmedRequirementCount: 1,
  },
  {
    id: "release-2",
    projectId: "project-b",
    title: "服务清理",
    createdAt: "2025-01-01T00:00:00Z",
    requirementCount: 3,
    completedRequirementCount: 1,
    confirmedRequirementCount: 1,
  },
  {
    id: "release-older",
    projectId: "project-a",
    title: "归档版本",
    createdAt: "2025-01-01T00:00:00Z",
    requirementCount: 4,
    completedRequirementCount: 4,
    confirmedRequirementCount: 4,
  },
] satisfies AIReqReleaseSummary[];

function fixture() {
  const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
  return makeView({
    projects: [
      { id: "project-a", name: "平台开发", revision: 0, defaultBranch: "main" },
      { id: "project-b", name: "服务开发", revision: 0, defaultBranch: "main" },
    ],
    releases,
    requirements: [
      makeRequirement({
        id: "IR001",
        projectId: "project-a",
        releaseId: "release-1",
        title: "平台刷新 · 迁移旧数据",
        createdAt: recent,
        process: undefined,
        irDocument: { updatedAt: recent, version: 3, lastConfirmedVersion: 2 },
      }),
      makeRequirement({
        id: "IR002",
        projectId: "project-a",
        releaseId: "release-older",
        title: "历史归档需求",
        createdAt: old,
        process: "完成",
      }),
      makeRequirement({
        id: "IR003",
        projectId: "project-b",
        releaseId: "release-2",
        title: "服务清理 · 服务审计",
        createdAt: recent,
        process: "开发",
      }),
    ],
    projectRequirementCounts: {
      "project-a": {
        requirementCount: 8,
        completedRequirementCount: 5,
        confirmedRequirementCount: 5,
      },
      "project-b": {
        requirementCount: 3,
        completedRequirementCount: 1,
        confirmedRequirementCount: 1,
      },
    },
  });
}

it("withdraws stale release data while switching projects, then recovers the newly selected scope after a read failure", async () => {
  const view = fixture();
  const source = makeSource(view);
  const nextProject = deferred<AIReqWorkflowView>();
  const { container, box } = mount(source, <DocumentsPage />, { withSidePane: true });
  await flush();
  expect(container.textContent).toContain("迁移旧数据");
  // 只让切换项目的首次读取失败，刷新后的版本导航仍需重新读回。
  vi.mocked(source.readWorkflow).mockReturnValueOnce(nextProject.promise);
  const picker = buttonByLabel(container, "项目");
  openSelect(picker);
  await flush();
  selectOption(document.body, "服务开发");
  await flush();
  expect(container.querySelector("h1")?.getAttribute("aria-label")).toBe("服务开发");
  expect(container.querySelector("[role='status']")?.textContent).toBe("正在读取需求…");
  expect(buttonByText(container, "刷新中…").disabled).toBe(true);
  expect(container.textContent).not.toContain("迁移旧数据");
  expect(container.textContent).not.toContain("暂无近期版本");
  expect(container.querySelector("[data-aireq-release-choice]")).toBeNull();

  await act(async () => nextProject.reject(new Error("project temporarily unavailable")));
  expect(container.querySelector("[role='status']")?.textContent).toBe("项目需求读取失败。");
  expect(container.textContent).not.toContain("服务审计");
  click(buttonByText(container, "刷新项目"));
  await flush();
  expect(source.refreshProjects).toHaveBeenCalledExactlyOnceWith({ projectId: "project-b" });
  expect(container.textContent).not.toContain("项目需求读取失败。");
  expect(container.textContent).toContain("服务审计");
  expect(container.textContent).not.toContain("迁移旧数据");
  click(buttonByText(container, "查看本版本的 3 条需求"));
  await flush();
  expect(box.current?.selection).toMatchObject({ projectId: "project-b", releaseId: "release-2" });
  expect(box.current?.selectionReady).toBe(true);
});

it("opens a solution-only discussion from the release detail without inventing a requirement discussion", async () => {
  const view = fixture();
  const requirement = view.requirements.find(({ id }) => id === "IR001");
  if (!requirement) throw new Error("Missing requirement in the selected release");
  requirement.sessions = [
    { projectId: "project-a", irId: "IR001", sessionId: "solution-1", phase: "solution" },
  ];
  requirement.basis = { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false };
  const source = makeSource(view);
  const { container, box } = mount(source, <DocumentsPage />, { withSidePane: true });
  await flush();
  click(buttonByText(container, "查看需求详情"));
  await flush();
  const detail = document.body.querySelector<HTMLElement>("[role='dialog']");
  if (!detail) throw new Error("Missing requirement detail");
  expect(detail.textContent).not.toContain("讨论此需求");
  click(buttonByText(detail, "讨论此方案"));
  await flush();
  expect(box.current?.selection).toMatchObject({
    projectId: "project-a",
    releaseId: "release-1",
    irId: "IR001",
    discussionPhase: "solution",
  });
  expect(document.body.querySelector("[role='dialog']")).toBeNull();
  expect(source.readWorkflow).toHaveBeenLastCalledWith(
    expect.objectContaining({ irId: "IR001", discussionPhase: "solution" }),
  );
});

it("keeps unassigned requirements accessible when the project only has archived releases", async () => {
  const view = fixture();
  const source = makeSource({
    ...view,
    releases: view.releases.filter(({ id }) => id !== "release-1"),
    requirements: view.requirements.filter(({ releaseId }) => releaseId !== "release-1"),
  });
  const { container, box } = mount(source, <DocumentsPage />, { withSidePane: true });
  await flush();
  const section = container.querySelector<HTMLElement>('section[aria-label="近期版本"]');
  expect(section?.hidden).toBe(false);
  expect(container.textContent).toContain("暂无近期版本");
  expect(container.textContent).not.toContain("归档版本");
  expect(container.querySelector("[data-aireq-release-choice]")).toBeNull();
  click(buttonByText(container, "未分配到版本 · 4 条需求"));
  await flush();
  expect(box.current?.mainView).toBe("proposals");
  expect(box.current?.proposalQuery.filters.release).toEqual([""]);
});

it("subtracts older releases but not other projects from unassigned totals, and renders an unknown stage without mislabeling it", async () => {
  const { container, box } = mount(makeSource(fixture()), <DocumentsPage />, {
    withSidePane: true,
  });
  await flush();
  expect(
    [...container.querySelectorAll("[data-aireq-release-choice]")].map(
      (entry) => entry.querySelector("[data-aireq-control-label]")?.textContent,
    ),
  ).toEqual(["平台刷新"]);
  const row = buttonByText(container, "迁移旧数据");
  expect(row.textContent).toContain("阶段 —");
  expect(row.textContent).toContain("查看需求详情");
  const update = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("上次定版 V2"),
  );
  expect(update?.textContent).toContain("迁移旧数据");
  expect(update?.textContent).toContain("V3 草稿 · 上次定版 V2");
  click(buttonByText(container, "未分配到版本 · 2 条需求"));
  await flush();
  expect(box.current?.mainView).toBe("proposals");
  expect(box.current?.selection).toMatchObject({ projectId: "project-a" });
  expect(box.current?.proposalQuery.filters.release).toEqual([""]);
});
