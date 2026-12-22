import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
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
import {
  isAIReqEmployeeAllowed,
  readDirectoryAccount,
} from "../../../packages/server/src/aireq/system-allowlist.js";
import {
  canAccessSolution,
  requireDevelopmentAccess,
} from "../../../packages/server/src/aireq/workflow.js";
import { expectBusinessThrow } from "./helpers.js";

let root: string;
let store: ProductionStore;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-restore-"));
  const data = join(root, "yellow-data");
  const exchange = join(root, "exchange");

  const seed = new ProductionStore("yellow", data, exchange);
  try {
    seed.set("systemAllowlist", {
      revision: 4,
      members: [
        {
          account: "a00000001",
          employeeNumber: "00000001",
          nameZh: "甲",
          nameEn: "",
          nickname: "",
          department: "研发部",
        },
        {
          account: "b00000002",
          employeeNumber: "00000002",
          nameZh: "乙",
          nameEn: "",
          nickname: "",
          department: "测试部",
        },
      ],
    });
    seed.set("repositories", [
      [
        "project-1",
        {
          revision: 3,
          repositoryUrl: "git@git.example.com:team/one.git",
          defaultBranch: "release-1",
          workDirectory: join(root, "work-1"),
          storageDirectory: join(root, "work-1"),
        },
      ],
    ]);
    seed.set("workflow", {
      revision: 7,
      projects: [],
      projectRoleMembers: [
        // 旧格式只有账号，迁移时按白名单绑定到工号。
        { projectId: "project-1", employeeId: "a00000001", role: "development" },
        // 名单中不存在的账号在迁移时被丢弃，避免日后账号复用误授权。
        { projectId: "project-1", employeeId: "a00000999", role: "testing" },
        { projectId: "project-2", employeeId: "b00000002", role: "testing" },
      ],
      requirements: [
        {
          id: "IR-1",
          projectId: "project-1",
          documentReviews: [
            { id: "r-running", status: "running" },
            { id: "r-done", status: "completed", report: "通过" },
          ],
        },
      ],
    });
  } finally {
    seed.db.close();
  }

  store = openProduction("yellow", data, exchange);
});

afterAll(async () => {
  store.db.close();
  await rm(root, { recursive: true, force: true });
});

describe("业务库重启恢复与旧角色迁移", () => {
  it("白名单与项目仓库配置在打开时恢复到内存投影", () => {
    expect(isAIReqEmployeeAllowed("a00000001")).toBe(true);
    expect(readDirectoryAccount("00000002")).toBe("b00000002");

    syncProjectNames([{ id: "project-1", name: "项目一" }]);
    const setting = readProjectSetting("project-1")!;
    expect(setting.revision).toBe(3);
    expect(setting.repositoryUrl).toBe("git@git.example.com:team/one.git");
    expect(setting.defaultBranch).toBe("release-1");
  });

  it("旧格式角色按工号迁移，未知账号丢弃，运行中评审标记失败且修订递增一次", () => {
    const saved = productionStore().get<{
      revision: number;
      projectRoleMembers: unknown[];
      requirements: { documentReviews: { status: string; report?: string }[] }[];
    }>("workflow")!;
    expect(saved.revision).toBe(8);
    expect(saved.projectRoleMembers).toEqual([
      { projectId: "project-1", role: "development", employeeNumber: "00000001" },
      { projectId: "project-2", role: "testing", employeeNumber: "00000002" },
    ]);
    const reviews = saved.requirements[0]!.documentReviews;
    expect(reviews[0]).toMatchObject({
      status: "failed",
      report: "服务重启中断了本次评审，请重新发起。",
    });
    expect(reviews[1]).toEqual<unknown>({ id: "r-done", status: "completed", report: "通过" });
  });

  it("迁移后的开发角色立即生效，测试角色不授予开发权限", () => {
    withAIReqIdentity({ employeeId: "a00000001", clientId: "restore-dev" }, () => {
      expect(() => requireDevelopmentAccess("project-1")).not.toThrow();
      expect(canAccessSolution("project-1")).toBe(true);
      expectBusinessThrow(
        () => requireDevelopmentAccess("project-2"),
        "只有开发成员可以执行此操作。",
      );
    });
    withAIReqIdentity({ employeeId: "b00000002", clientId: "restore-test" }, () => {
      expect(canAccessSolution("project-2")).toBe(true);
      expectBusinessThrow(
        () => requireDevelopmentAccess("project-2"),
        "只有开发成员可以执行此操作。",
      );
    });
  });
});
