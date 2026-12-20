import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { aireqMaterialPath, type AIReqIdentity } from "@zcode/services/aireq";
import {
  openProduction,
  ProductionStore,
  type DeploymentZone,
} from "../../../packages/server/src/aireq/production-store.js";
import { syncProjectNames } from "../../../packages/server/src/aireq/project-settings.js";
import { createTransferPackage, transferPackageFilename } from "../../../packages/server/src/aireq/file-exchange.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import type {
  RequirementGroup,
  WorkflowState,
} from "../../../packages/server/src/aireq/workflow-state.js";
// 工作流模块须在打开生产库之前注册自身的状态恢复回调。
import { readCatalogue } from "../../../packages/server/src/aireq/workflow.js";

export const PROJECT = "project-workflow";
export const PROJECT_NAME = "工作流测试项目";
export const IR = "IR900100";
export const REQUIREMENTS_PATH = aireqMaterialPath(IR, "requirements.md");

export const ADMIN: AIReqIdentity = { employeeId: "g00000000", clientId: "server-workflow-admin" };
export const DEV: AIReqIdentity = { employeeId: "a00000001", clientId: "server-workflow-dev" };
export const TESTER: AIReqIdentity = {
  employeeId: "a00000002",
  clientId: "server-workflow-tester",
};
export const OUTSIDER: AIReqIdentity = {
  employeeId: "a00000003",
  clientId: "server-workflow-outsider",
};
export const DEV2: AIReqIdentity = { employeeId: "a00000004", clientId: "server-workflow-dev2" };

export const DEV_NUMBER = "10000001";
export const TESTER_NUMBER = "10000002";
export const OUTSIDER_NUMBER = "10000003";
export const DEV2_NUMBER = "10000004";

const members = [
  { account: "a00000001", employeeNumber: DEV_NUMBER, nameZh: "开发甲", nameEn: "Dev A" },
  { account: "a00000002", employeeNumber: TESTER_NUMBER, nameZh: "测试乙", nameEn: "Test B" },
  { account: "a00000003", employeeNumber: OUTSIDER_NUMBER, nameZh: "旁观丙", nameEn: "Out C" },
  { account: "a00000004", employeeNumber: DEV2_NUMBER, nameZh: "开发丁", nameEn: "Dev D" },
  { account: "a00000005", employeeNumber: "10000005", nameZh: "测试戊", nameEn: "Test E" },
];

export function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function requirementGroup(overrides: Partial<RequirementGroup> = {}): RequirementGroup {
  return {
    id: IR,
    projectId: PROJECT,
    releaseId: "release-1",
    title: "需求标题",
    originalText: "",
    sourceDescription: "",
    submittedBy: "",
    createdAt: "2099-01-01T00:00:00Z",
    revision: 1,
    srIds: [],
    documentPath: REQUIREMENTS_PATH,
    documentHistory: [],
    documentReviews: [],
    sessions: [sessionRef(PROJECT, IR, "requirements"), sessionRef(PROJECT, IR, "solution")],
    ...overrides,
  };
}

export interface HarnessOptions {
  zone: DeploymentZone;
  /** 相对项目工作目录的真实文件（相对路径 → 正文）。 */
  files?: Record<string, string>;
  redRequirement?: string;
  requirements?: RequirementGroup[];
  projectRoleMembers?: WorkflowState["projectRoleMembers"];
  workflowRevision?: number;
  extraSeed?: (store: ProductionStore) => void;
}

export interface Harness {
  root: string;
  workspace: string;
  store: ProductionStore;
  cleanup(): Promise<void>;
}

export async function createHarness(options: HarnessOptions): Promise<Harness> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-server-workflow-")));
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "docs/areq"), { recursive: true });
  for (const [relative, content] of Object.entries(options.files ?? {})) {
    const file = join(workspace, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }

  const dataDir = join(root, "data");
  const exchangeDir = join(root, "exchange");
  const workflow: WorkflowState = {
    revision: options.workflowRevision ?? 1,
    projects: [],
    projectRoleMembers: options.projectRoleMembers ?? [],
    requirements: options.requirements ?? [requirementGroup()],
  };
  const seed = new ProductionStore(options.zone, dataDir, exchangeDir);
  try {
    seed.db.transaction(() => {
      seed.set("systemAllowlist", {
        revision: 1,
        members: members.map((member) => ({ ...member, nickname: "", department: "虚构测试团队" })),
      });
      seed.set("repositories", [
        [
          PROJECT,
          {
            revision: 1,
            defaultBranch: "main",
            storageDirectory: workspace,
            workDirectory: workspace,
          },
        ],
      ]);
      seed.set("workflow", workflow);
      options.extraSeed?.(seed);
    })();
  } finally {
    seed.db.close();
  }

  const store = openProduction(options.zone, dataDir, exchangeDir);
  if (options.redRequirement) {
    const packet = createTransferPackage({
      projects: [{
        projectId: PROJECT,
        projectName: PROJECT_NAME,
        requirements: [{
          source: { businessNo: IR, name: "需求标题", description: "", domain: "1",
            creator: "", submitter: "", createDate: "", pi: "release-1" },
          requirementsMarkdown: options.redRequirement,
          irDocument: { version: 1, lastConfirmedVersion: 1, updatedAt: "2099-01-01T00:00:00Z" },
        }],
      }],
    }, 1, "manual");
    await writeFile(join(exchangeDir, transferPackageFilename(packet)), JSON.stringify(packet));
    await readCatalogue(true);
  } else syncProjectNames([{ id: PROJECT, name: PROJECT_NAME }]);
  return {
    root,
    workspace,
    store,
    cleanup: async () => {
      store.db.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export function storedWorkflow(store: ProductionStore): WorkflowState {
  const workflow = store.get<WorkflowState>("workflow");
  if (!workflow) throw new Error("workflow record missing");
  return workflow;
}

export function storedRequirement(store: ProductionStore, irId: string): RequirementGroup {
  const requirement = storedWorkflow(store).requirements.find((item) => item.id === irId);
  if (!requirement) throw new Error(`requirement ${irId} missing`);
  return requirement;
}
