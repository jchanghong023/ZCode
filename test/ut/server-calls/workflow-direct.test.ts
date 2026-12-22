import { stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AIReqDocumentSnapshot } from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it, vi } from "bun:test";
import type * as CloudDragonModule from "../../../packages/server/src/aireq/clouddragon.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { syncProjectNames } from "../../../packages/server/src/aireq/project-settings.js";
import { recordRequirementEdit } from "../../../packages/server/src/aireq/requirement-operations.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import type { RequirementGroup } from "../../../packages/server/src/aireq/workflow-state.js";
import {
  captureRequirementList,
  invalidateCloudCatalogueAfterEdit,
  notifyProjectSettingsChanged,
  prepareDocumentWorkspace,
  projectIRRequirementDetails,
  readCatalogue,
  readWorkflowRevision,
  workflowChanges,
  type AIReqCatalogue,
} from "../../../packages/server/src/aireq/workflow.js";
import {
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  PROJECT,
  PROJECT_NAME,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  storedWorkflow,
  type Harness,
} from "../server-workflow/harness.js";

const cloud = vi.hoisted(() => ({
  readCloudDragonProjects: vi.fn(),
  readCloudDragonRequirements: vi.fn(),
}));

// 只替换云龙目录端口；工作流合并与目录缓存均为真实实现。
vi.mock("../../../packages/server/src/aireq/clouddragon.js", async (importOriginal) => {
  const actual = await importOriginal<typeof CloudDragonModule>();
  return {
    ...actual,
    readCloudDragonProjects: cloud.readCloudDragonProjects,
    readCloudDragonRequirements: cloud.readCloudDragonRequirements,
  };
});

const CONTENT = "# 需求\n\n已定版正文。\n";
const BLOCKED_PROJECT = "project-blocked";
const cloudIr: CloudDragonModule.CloudDragonRequirement = {
  businessNo: IR,
  domain: "900001",
  name: "云龙需求",
  description: "",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};
let requirementsFail = false;

const unconfirmedSnapshot: AIReqDocumentSnapshot = {
  number: 1,
  materials: [],
  srs: [],
} as unknown as AIReqDocumentSnapshot;

function confirmedGroup(): RequirementGroup {
  return requirementGroup({
    sessions: [sessionRef(PROJECT, IR, "requirements"), sessionRef(PROJECT, IR, "solution")],
    documentHistory: [
      unconfirmedSnapshot,
      {
        number: 2,
        confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
        materials: [
          {
            projectId: PROJECT,
            irId: IR,
            path: REQUIREMENTS_PATH,
            kind: "ir",
            valid: true,
            content: CONTENT,
            sha256: sha256(CONTENT),
            size: Buffer.byteLength(CONTENT),
          },
        ],
        srs: [],
      },
    ],
  });
}

let harness: Harness;

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    files: { [REQUIREMENTS_PATH]: CONTENT },
    requirements: [confirmedGroup()],
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
    extraSeed: (store) => {
      const workspace = join(dirname(store.root), "workspace");
      store.set("repositories", [
        [PROJECT, { revision: 1, storageDirectory: workspace, workDirectory: workspace }],
        [
          BLOCKED_PROJECT,
          {
            revision: 1,
            // 存储目录误配为普通文件：准备文档工作区应明确失败而不是静默成功。
            storageDirectory: join(workspace, "blocker.txt"),
            workDirectory: workspace,
          },
        ],
      ]);
    },
  });
  cloud.readCloudDragonProjects.mockImplementation(async () => [
    { id: PROJECT, name: PROJECT_NAME },
  ]);
  cloud.readCloudDragonRequirements.mockImplementation(async () => {
    if (requirementsFail) throw new Error("需求目录读取失败");
    return { items: [cloudIr], domainNames: new Map([["900001", "需求域一"]]) };
  });
});

afterAll(async () => {
  await harness.cleanup();
});

const target = { projectId: PROJECT, irId: IR };

it("readCatalogue 缓存复用、显式刷新与编辑失效逐次重读云龙目录", async () => {
  cloud.readCloudDragonProjects.mockClear();
  cloud.readCloudDragonRequirements.mockClear();
  const first = await readCatalogue();
  const second = await readCatalogue();
  expect(second).toBe(first);
  expect(cloud.readCloudDragonProjects).toHaveBeenCalledTimes(1);
  expect(cloud.readCloudDragonRequirements).toHaveBeenCalledTimes(1);
  expect(first.details.get(PROJECT)?.get(IR)?.businessNo).toBe(IR);

  const refreshed = await readCatalogue(true);
  expect(refreshed).not.toBe(first);
  expect(cloud.readCloudDragonProjects).toHaveBeenCalledTimes(2);

  await invalidateCloudCatalogueAfterEdit();
  const afterEdit = await readCatalogue();
  expect(afterEdit).not.toBe(refreshed);
  expect(cloud.readCloudDragonProjects).toHaveBeenCalledTimes(3);
});

it("readCatalogue 项目列表读取失败明确抛出，显式重试恢复", async () => {
  cloud.readCloudDragonProjects.mockRejectedValueOnce(new Error("项目列表不可用"));
  await expect(readCatalogue(true)).rejects.toThrow("项目列表不可用");
  const recovered = await readCatalogue(true);
  expect(recovered.projects.map(({ id }) => id)).toEqual([PROJECT]);
  expect(recovered.failures).toEqual([]);
});

it("readCatalogue 需求读取部分失败时保留上次完整目录并报告失败项目", async () => {
  const complete = await readCatalogue(true);
  requirementsFail = true;
  try {
    const partial = await readCatalogue(true);
    expect(partial.failures).toEqual([PROJECT]);
    expect(partial.details.get(PROJECT)).toBe(complete.details.get(PROJECT));
    expect(partial.domains?.get(PROJECT)).toBe(complete.domains?.get(PROJECT));
    expect(partial.projects.map(({ id }) => id)).toEqual([PROJECT]);
  } finally {
    requirementsFail = false;
  }
  const recovered = await readCatalogue(true);
  expect(recovered.failures).toEqual([]);
});

it("projectIRRequirementDetails 跳过未确认历史并合并编辑记录按时间倒序", () => {
  withAIReqIdentity(DEV, () =>
    recordRequirementEdit(target, [{ field: "name", label: "标题", before: null, after: "改名" }]),
  );
  const detail = projectIRRequirementDetails(target, cloudIr);
  const confirmations = detail.operationHistory.filter(
    (operation) => operation.type === "confirmRequirements",
  );
  expect(confirmations).toEqual([
    expect.objectContaining({
      id: "confirm-requirements:2",
      version: 2,
      employeeId: DEV.employeeId,
      employeeNumber: DEV_NUMBER,
    }),
  ]);
  expect(detail.operationHistory).toHaveLength(2);
  expect(detail.operationHistory[0]?.type).toBe("confirmRequirements");
  expect(detail.operationHistory[1]).toMatchObject({
    type: "editFields",
    changes: [{ field: "name", label: "标题", before: null, after: "改名" }],
  });
});

it("captureRequirementList 只发布已确认正文，部分失败目录明确拒绝", () => {
  const catalogue: AIReqCatalogue = {
    projects: [
      {
        id: PROJECT,
        name: PROJECT_NAME,
        revision: 1,
        defaultBranch: "main",
        root: `/aireq/projects/${PROJECT}`,
      },
    ],
    requirements: [confirmedGroup()],
    details: new Map([[PROJECT, new Map([[IR, cloudIr]])]]),
    domains: new Map([[PROJECT, [{ id: "900001", name: "需求域一" }]]]),
    failures: [],
  };
  const snapshot = captureRequirementList(catalogue);
  expect(snapshot.projects).toHaveLength(1);
  expect(snapshot.projects[0]?.requirements[0]?.source.businessNo).toBe(IR);
  expect(snapshot.projects[0]?.requirements[0]?.requirementsMarkdown).toBe(CONTENT);

  expect(() => captureRequirementList({ ...catalogue, failures: [PROJECT] })).toThrow(
    "部分云龙项目读取失败，请刷新项目后重试全量同步。",
  );
});

it("notifyProjectSettingsChanged 从仓库设置同步项目并推进版本、广播变更", () => {
  syncProjectNames([{ id: PROJECT, name: PROJECT_NAME }]);
  let broadcasts = 0;
  const sub = workflowChanges.event(() => {
    broadcasts += 1;
  });
  try {
    const before = readWorkflowRevision();
    notifyProjectSettingsChanged();
    notifyProjectSettingsChanged();
    expect(readWorkflowRevision()).toBe(before + 2);
    expect(broadcasts).toBe(2);
    const stored = storedWorkflow(harness.store);
    expect(stored.revision).toBe(before + 2);
    expect(stored.projects).toContainEqual(
      expect.objectContaining({ id: PROJECT, storageDirectory: harness.workspace }),
    );
  } finally {
    sub.dispose();
  }
});

it("prepareDocumentWorkspace 准备真实目录，缺配置与误配为文件时明确失败", async () => {
  syncProjectNames([
    { id: PROJECT, name: PROJECT_NAME },
    { id: BLOCKED_PROJECT, name: "误配项目" },
  ]);
  await writeFile(join(harness.workspace, "blocker.txt"), "not a directory");
  expect(prepareDocumentWorkspace(PROJECT, IR)).toBe(harness.workspace);
  const irDirectory = await stat(join(harness.workspace, "docs/areq", IR));
  expect(irDirectory.isDirectory()).toBe(true);
  expect(() => prepareDocumentWorkspace("project-missing", IR)).toThrow(
    "请先在项目设置中配置工作目录。",
  );
  expect(() => prepareDocumentWorkspace(BLOCKED_PROJECT, IR)).toThrow(
    /无法读取目录 docs\/areq：项目工作目录 .* 已变化，请重新配置。/,
  );
});
