import type { AIReqDocumentSnapshot } from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it } from "bun:test";
import type { CloudDragonRequirement } from "../../../packages/server/src/aireq/clouddragon.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import {
  irDocumentActivity,
  projectDirectory,
  projectNativeContext,
  projectRequirement,
  projectRequirementSummaries,
  readProjectWorkspace,
  readProjectWorkspaces,
} from "../../../packages/server/src/aireq/workflow-queries.js";
import type { WorkflowState } from "../../../packages/server/src/aireq/workflow-state.js";
import {
  requireCatalogueRequirement,
  requireCloudDragonDomain,
  readWorkflowState,
  type AIReqCatalogue,
} from "../../../packages/server/src/aireq/workflow.js";
import {
  ADMIN,
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  PROJECT_NAME,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  type Harness,
} from "./harness.js";

const OTHER_PROJECT = "project-other";

function confirmedSnapshot(number: number, content: string): AIReqDocumentSnapshot {
  return {
    number,
    confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
    materials: [
      {
        projectId: PROJECT,
        irId: IR,
        path: REQUIREMENTS_PATH,
        kind: "ir",
        valid: true,
        content,
        sha256: sha256(content),
        size: Buffer.byteLength(content),
      },
    ],
    srs: [],
  };
}

const seeded = requirementGroup({
  process: "完成",
  releaseId: "release-2",
  releaseName: "PI-2",
  documentHistory: [confirmedSnapshot(1, "# 需求\n")],
  documentReviews: [
    {
      id: "review-req",
      agent: "requirements",
      version: 1,
      requestedBy: DEV.employeeId,
      requestedAt: "2099-01-01T01:00:00Z",
      status: "completed",
      report: "通过",
      stale: true,
      materialDigest: sha256("# 需求\n"),
    },
    {
      id: "review-sol",
      agent: "solution",
      version: 1,
      requestedBy: DEV.employeeId,
      requestedAt: "2099-01-01T02:00:00Z",
      status: "running",
      stale: false,
      materialDigest: sha256("# 需求\n"),
    },
  ],
});

let harness: Harness;

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    files: { [REQUIREMENTS_PATH]: "# 需求\n" },
    requirements: [seeded],
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
  });
});

afterAll(async () => {
  await harness.cleanup();
});

function catalogue(overrides: Partial<AIReqCatalogue> = {}): AIReqCatalogue {
  const cloudIr: CloudDragonRequirement = {
    businessNo: IR,
    domain: "900001",
    name: "云龙需求",
    description: "",
    creator: "a00000001",
    submitter: "a00000001",
    createDate: "2099-01-01",
  };
  return {
    projects: [
      {
        id: PROJECT,
        name: PROJECT_NAME,
        revision: 0,
        defaultBranch: "main",
        root: `/aireq/projects/${PROJECT}`,
      },
    ],
    requirements: [seeded],
    details: new Map([[PROJECT, new Map([[IR, cloudIr]])]]),
    domains: new Map([[PROJECT, [{ id: "900001", name: "需求域一" }]]]),
    failures: [],
    ...overrides,
  };
}

it("需求投影剥离内部字段并按实时文件重算评审过期与历史窗口", () => {
  const group = requirementGroup({
    releaseName: "PI-1",
    documentVersion: { number: 7 },
    documentHistory: [
      confirmedSnapshot(1, "一\n"),
      confirmedSnapshot(2, "二\n"),
      confirmedSnapshot(3, "三\n"),
    ],
    documentReviews: [
      {
        id: "r-sol",
        agent: "solution",
        version: 1,
        requestedBy: DEV.employeeId,
        requestedAt: "2099-01-01T00:00:00Z",
        status: "completed",
        stale: false,
        materialDigest: "digest-old",
      },
      {
        id: "r-req",
        agent: "requirements",
        version: 2,
        requestedBy: DEV.employeeId,
        requestedAt: "2099-01-01T00:00:00Z",
        status: "completed",
        stale: true,
        materialDigest: "digest-old",
      },
    ],
    sessions: [
      {
        ...sessionRef(PROJECT, IR, "requirements"),
        runtimeModel: { providerId: "p", modelId: "m", reasoning: "high" },
        promptSnapshot: "内部提示词快照",
      },
    ],
  });

  const projected = projectRequirement(group, false, {
    documentVersion: { number: 2 },
    materialDigest: "digest-current",
    srIds: ["SR9"],
  });
  expect(projected).not.toHaveProperty("sourceDescription");
  expect(projected).not.toHaveProperty("releaseName");
  expect(projected.documentHistory.map(({ number }) => number)).toEqual([1]);
  expect(projected.srIds).toEqual(["SR9"]);
  expect(projected.documentVersion).toEqual({ number: 2, confirmation: undefined });
  expect(projected.documentReviews.map(({ id }) => id)).toEqual(["r-req"]);
  expect(projected.documentReviews[0]?.stale).toBe(true);
  expect(projected.sessions[0]).toEqual(sessionRef(PROJECT, IR, "requirements"));
  expect(projected.sessions[0]).not.toHaveProperty("runtimeModel");

  const withSolution = projectRequirement(group, true, {
    documentVersion: { number: 1 },
    materialDigest: "digest-current",
  });
  expect(withSolution.documentReviews.map(({ id, stale }) => ({ id, stale }))).toEqual([
    { id: "r-sol", stale: true },
    { id: "r-req", stale: true },
  ]);
  const matching = projectRequirement(group, true);
  expect(matching.documentReviews.find(({ id }) => id === "r-sol")?.stale).toBe(false);
  expect(matching.documentReviews.find(({ id }) => id === "r-req")?.stale).toBe(true);
  expect(matching.documentHistory.map(({ number }) => number)).toEqual([1, 2, 3]);
});

it("需求与 PI 汇总按确认历史计数并对无名 PI 使用占位标题", () => {
  const unnamed = requirementGroup({
    id: "IR900101",
    releaseId: "release-1",
    releaseName: undefined,
    process: "进行中",
    documentHistory: [],
  });
  const named = requirementGroup({
    id: "IR900102",
    releaseId: "release-1",
    releaseName: "PI-10",
    process: "完成",
    documentHistory: [confirmedSnapshot(1, "x\n")],
  });
  const ghost = requirementGroup({
    id: "IR900103",
    projectId: OTHER_PROJECT,
    releaseId: "release-9",
  });
  const state: WorkflowState = {
    revision: 1,
    projects: [
      {
        id: PROJECT,
        name: PROJECT_NAME,
        revision: 0,
        defaultBranch: "main",
        root: "/aireq/projects/project-workflow",
      },
      {
        id: OTHER_PROJECT,
        name: "其他项目",
        revision: 0,
        defaultBranch: "main",
        root: "/aireq/projects/project-other",
      },
    ],
    projectRoleMembers: [],
    requirements: [seeded, unnamed, named, ghost],
  };
  const { projectRequirementCounts, releases } = projectRequirementSummaries(state);
  expect(projectRequirementCounts[PROJECT]).toEqual({
    requirementCount: 3,
    completedRequirementCount: 2,
    confirmedRequirementCount: 2,
  });
  expect(projectRequirementCounts[OTHER_PROJECT]).toEqual({
    requirementCount: 1,
    completedRequirementCount: 0,
    confirmedRequirementCount: 0,
  });
  // 中英文的相对位置取决于宿主语言，具名 PI 在所有平台都应按编号降序。
  const namedReleases = [
    { id: "release-1", title: "PI-10" },
    { id: "release-2", title: "PI-2" },
  ];
  const placeholder = { id: "release-9", title: "未提供名称" };
  expect(releases.map(({ id, title }) => ({ id, title }))).toEqual(
    placeholder.title.localeCompare("PI-10") > 0
      ? [placeholder, ...namedReleases]
      : [...namedReleases, placeholder],
  );
  expect(releases.find(({ id }) => id === "release-1")).toMatchObject({
    requirementCount: 2,
    completedRequirementCount: 1,
    confirmedRequirementCount: 1,
  });

  const empty = projectRequirementSummaries({
    ...state,
    requirements: [requirementGroup({ releaseId: "release-x", documentHistory: [] })],
  });
  expect(empty.releases).toEqual([
    {
      id: "release-x",
      projectId: PROJECT,
      title: "未提供名称",
      createdAt: "",
      requirementCount: 1,
      completedRequirementCount: 0,
      confirmedRequirementCount: 0,
    },
  ]);
});

it("黄区活动信息只来自实时版本与文件时间，缺失两者时为空", () => {
  const group = requirementGroup({
    documentHistory: [confirmedSnapshot(2, "x\n")],
  });
  expect(irDocumentActivity(group)).toBeUndefined();
  expect(
    irDocumentActivity(group, {
      documentVersion: { number: 3 },
      irDocument: { updatedAt: "2099-02-01T00:00:00Z", version: 3 },
    }),
  ).toEqual({ updatedAt: "2099-02-01T00:00:00Z", version: 3, lastConfirmedVersion: 2 });
  expect(irDocumentActivity(group, { irDocument: { updatedAt: "2099-02-01T00:00:00Z" } })).toEqual({
    updatedAt: "2099-02-01T00:00:00Z",
    lastConfirmedVersion: 2,
  });
});

it("原生会话上下文只认已同步项目中的 canonical 引用", () => {
  const state: WorkflowState = {
    revision: 1,
    projects: [],
    projectRoleMembers: [],
    requirements: [
      seeded,
      requirementGroup({
        id: "IR900104",
        projectId: OTHER_PROJECT,
        sessions: [sessionRef(OTHER_PROJECT, "IR900104", "requirements")],
      }),
    ],
  };
  const found = projectNativeContext(state, sessionRef(PROJECT, IR, "requirements").sessionId);
  expect(found?.requirement.id).toBe(IR);
  expect(found?.ref.phase).toBe("requirements");
  expect(projectNativeContext(state, "missing-session")).toBeUndefined();
  expect(
    projectNativeContext(state, sessionRef(OTHER_PROJECT, "IR900104", "requirements").sessionId),
  ).toBeUndefined();
});

it("项目目录与工作区投影只来自已同步设置", () => {
  const state: WorkflowState = {
    revision: 1,
    projects: [],
    projectRoleMembers: [],
    requirements: [seeded],
  };
  const directory = projectDirectory(state);
  expect(directory.projects).toEqual([{ id: PROJECT, name: PROJECT_NAME }]);
  expect(directory.sessions).toContainEqual({
    projectId: PROJECT,
    sessionId: sessionRef(PROJECT, IR, "requirements").sessionId,
  });
  expect(directory.workspaces[PROJECT]).toEqual({
    path: `/aireq/projects/${PROJECT}`,
    identity: `aireq-workspace:${PROJECT}`,
    kind: "proposal",
  });

  expect(readProjectWorkspace(PROJECT)).toMatchObject({
    identity: `aireq-workspace:${PROJECT}`,
    kind: "proposal",
  });
  expect(readProjectWorkspace(OTHER_PROJECT)).toEqual({
    identity: "aireq-workspace:personal",
    kind: "unavailable",
  });
  expect(readProjectWorkspace()).toEqual({
    identity: "aireq-workspace:personal",
    kind: "unavailable",
  });
  expect(
    readProjectWorkspaces([
      { id: PROJECT, name: PROJECT_NAME, revision: 0, defaultBranch: "main", root: "/custom/root" },
    ]),
  ).toEqual({
    [PROJECT]: { path: "/custom/root", identity: `aireq-workspace:${PROJECT}`, kind: "proposal" },
  });
  expect(readProjectWorkspaces()).toHaveProperty(PROJECT);
});

it("目录域与需求定位只接受当前页目录中的对象", () => {
  const cat = catalogue();
  expect(() => requireCloudDragonDomain(PROJECT, "900001", cat)).not.toThrow();
  expect(() => requireCloudDragonDomain(OTHER_PROJECT, "900001", cat)).toThrow(
    "当前项目不在云龙目录中，请刷新项目后重试。",
  );
  expect(() => requireCloudDragonDomain(PROJECT, "900002", cat)).toThrow(
    "该需求域不属于当前项目，请刷新项目后重试。",
  );
  expect(requireCatalogueRequirement({ projectId: PROJECT, irId: IR }, cat).businessNo).toBe(IR);
  expect(() => requireCatalogueRequirement({ projectId: PROJECT, irId: "IR900999" }, cat)).toThrow(
    "当前项目不存在该需求。",
  );
  expect(() => requireCatalogueRequirement({ projectId: OTHER_PROJECT, irId: IR }, cat)).toThrow(
    "当前项目不存在该需求。",
  );
});

it("工作流视图按可见性与方案权限投影需求、评审与会话", () => {
  const cat = catalogue();
  const adminView = withAIReqIdentity(ADMIN, () =>
    readWorkflowState({ projectId: PROJECT, irId: IR }, cat, false),
  );
  expect(adminView.view.roleAdministrator).toBe(true);
  expect(adminView.view.employeeName).toEqual({ zh: "管理员", en: "Administrator" });
  expect(adminView.view.employeeNumber).toBe("00000000");
  expect(adminView.view.projects[0]?.domains).toEqual([{ id: "900001", name: "需求域一" }]);
  expect(adminView.view.requirements.map(({ id }) => id)).toEqual([IR]);
  expect(adminView.view.requirements[0]?.documentReviews.map(({ id }) => id)).toEqual([
    "review-req",
    "review-sol",
  ]);
  expect(adminView.view.materials.map(({ path }) => path)).toContain(REQUIREMENTS_PATH);
  expect(adminView.session?.phase).toBe("requirements");
  expect(adminView.view.projectRoleMembers).toContainEqual(
    expect.objectContaining({ employeeId: DEV.employeeId, role: "development" }),
  );

  const outsiderView = withAIReqIdentity(OUTSIDER, () =>
    readWorkflowState({ projectId: PROJECT, irId: IR }, cat, false),
  );
  expect(outsiderView.view.roleAdministrator).toBe(false);
  expect(outsiderView.view.employeeName?.zh).toBe("旁观丙");
  expect(outsiderView.view.requirements[0]?.documentReviews.map(({ id }) => id)).toEqual([
    "review-req",
  ]);

  const invisible = withAIReqIdentity(ADMIN, () =>
    readWorkflowState({ projectId: OTHER_PROJECT }, cat, false),
  );
  expect(invisible.view.requirements).toEqual([]);
  expect(invisible.session).toBeUndefined();

  const failed = withAIReqIdentity(ADMIN, () =>
    readWorkflowState({ projectId: PROJECT }, catalogue({ failures: [PROJECT] }), false),
  );
  expect(failed.view.releaseReadFailures).toEqual([PROJECT]);

  // 绑定会话必须属于当前部署区；黄区只接受需求阶段。
  expect(() =>
    withAIReqIdentity(ADMIN, () =>
      readWorkflowState({ projectId: PROJECT, irId: IR, discussionPhase: "solution" }, cat, true),
    ),
  ).toThrow("该会话不属于当前部署区。");
  const bound = withAIReqIdentity(ADMIN, () =>
    readWorkflowState({ projectId: PROJECT, irId: IR, discussionPhase: "requirements" }, cat, true),
  );
  expect(bound.session?.sessionId).toBe(sessionRef(PROJECT, IR, "requirements").sessionId);
});
