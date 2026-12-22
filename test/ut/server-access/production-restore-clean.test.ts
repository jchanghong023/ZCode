import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "bun:test";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import {
  openProduction,
  ProductionStore,
  productionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import {
  readProjectSetting,
  syncProjectNames,
} from "../../../packages/server/src/aireq/project-settings.js";
import { isAIReqEmployeeAllowed } from "../../../packages/server/src/aireq/system-allowlist.js";
import {
  canAccessSolution,
  readWorkflowRevision,
  requireDevelopmentAccess,
} from "../../../packages/server/src/aireq/workflow.js";
import { expectBusinessThrow } from "./helpers.js";

let root: string;
let store: ProductionStore;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-restore-clean-"));
  const data = join(root, "red-data");
  const exchange = join(root, "exchange");

  const seed = new ProductionStore("red", data, exchange);
  try {
    seed.set("systemAllowlist", {
      revision: 1,
      members: [
        {
          account: "a00000001",
          employeeNumber: "00000001",
          nameZh: "甲",
          nameEn: "",
          nickname: "",
          department: "研发部",
        },
      ],
    });
    seed.set("repositories", [
      [
        "project-1",
        {
          revision: 2,
          repositoryUrl: "https://git.example.com/team/one.git",
          defaultBranch: "main",
          workDirectory: join(root, "work-1"),
          storageDirectory: join(root, "work-1"),
        },
      ],
    ]);
    // 全部为新格式角色且评审均已终结：打开恢复不应改写工作流。
    seed.set("workflow", {
      revision: 5,
      projects: [],
      projectRoleMembers: [{ projectId: "project-1", employeeNumber: "00000001", role: "testing" }],
      requirements: [
        {
          id: "IR-1",
          projectId: "project-1",
          documentReviews: [{ id: "r-done", status: "completed", report: "通过" }],
        },
      ],
    });
  } finally {
    seed.db.close();
  }

  store = openProduction("red", data, exchange);
});

afterAll(async () => {
  store.db.close();
  await rm(root, { recursive: true, force: true });
});

it("无迁移需要时工作流修订与内容保持不变，恢复的测试角色仍生效", () => {
  expect(readWorkflowRevision()).toBe(5);
  expect(productionStore().get("workflow")).toMatchObject({
    revision: 5,
    projectRoleMembers: [{ projectId: "project-1", employeeNumber: "00000001", role: "testing" }],
  });

  expect(isAIReqEmployeeAllowed("a00000001")).toBe(true);
  syncProjectNames([{ id: "project-1", name: "项目一" }]);
  expect(readProjectSetting("project-1")?.revision).toBe(2);

  withAIReqIdentity({ employeeId: "a00000001", clientId: "clean-restore" }, () => {
    expect(canAccessSolution("project-1")).toBe(true);
    expectBusinessThrow(
      () => requireDevelopmentAccess("project-1"),
      "只有开发成员可以执行此操作。",
    );
    expectBusinessThrow(() => requireDevelopmentAccess(), "只有开发成员可以执行此操作。");
  });
});
