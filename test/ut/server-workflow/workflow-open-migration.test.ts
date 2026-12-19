import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { ProductionStore as SeedStore } from "../../../packages/server/src/aireq/production-store.js";
import type { WorkflowState } from "../../../packages/server/src/aireq/workflow-state.js";
import { DEV, DEV_NUMBER, IR, PROJECT, requirementGroup } from "./harness.js";

// 本用例专门验证模块加载边界：旧库在开库时迁移，须在重置模块后重新导入。
async function boot(zone: "yellow", dataDir: string, exchangeDir: string) {
  vi.resetModules();
  const storeModule = await import("../../../packages/server/src/aireq/production-store.js");
  const workflow = await import("../../../packages/server/src/aireq/workflow.js");
  const identity = await import("../../../packages/server/src/aireq/identity.js");
  const store = storeModule.openProduction(zone, dataDir, exchangeDir);
  return { store, workflow, identity };
}

function seedDatabase(
  zone: "yellow",
  dataDir: string,
  exchangeDir: string,
  workflow: Record<string, unknown>,
): void {
  const seed: ProductionStore = new SeedStore(zone, dataDir, exchangeDir);
  try {
    seed.set("systemAllowlist", {
      revision: 1,
      members: [
        {
          account: DEV.employeeId,
          employeeNumber: DEV_NUMBER,
          nameZh: "开发甲",
          nameEn: "Dev A",
          nickname: "",
          department: "虚构测试团队",
        },
        {
          account: "a00000003",
          employeeNumber: "10000003",
          nameZh: "旁观丙",
          nameEn: "Out C",
          nickname: "",
          department: "虚构测试团队",
        },
      ],
    });
    seed.set("workflow", workflow);
  } finally {
    seed.db.close();
  }
}

it("旧角色成员仅按白名单已知账号迁移，运行中评审改为失败并落库", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-server-workflow-migration-")));
  const dataDir = join(root, "data");
  const exchangeDir = join(root, "exchange");
  try {
    const legacy = {
      revision: 3,
      projects: [],
      projectRoleMembers: [
        { projectId: PROJECT, role: "development", employeeId: DEV.employeeId },
        { projectId: PROJECT, role: "testing", employeeId: "b00000001" },
        { projectId: PROJECT, role: "testing", employeeNumber: "10000003" },
      ],
      requirements: [
        requirementGroup({
          documentReviews: [
            {
              id: "review-running",
              agent: "requirements",
              version: 1,
              requestedBy: DEV.employeeId,
              requestedAt: "2099-01-01T00:00:00Z",
              status: "running",
              stale: false,
              materialDigest: "digest",
            },
            {
              id: "review-done",
              agent: "requirements",
              version: 1,
              requestedBy: DEV.employeeId,
              requestedAt: "2099-01-01T00:00:00Z",
              status: "completed",
              report: "已完成",
              stale: false,
              materialDigest: "digest",
            },
          ],
        }),
      ],
    };
    seedDatabase("yellow", dataDir, exchangeDir, legacy);

    const { store, workflow, identity } = await boot("yellow", dataDir, exchangeDir);
    try {
      const expectedMembers = [
        { projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER },
        { projectId: PROJECT, role: "testing", employeeNumber: "10000003" },
      ];
      expect(workflow.readWorkflowRevision()).toBe(4);
      expect(store.get<WorkflowState>("workflow")?.revision).toBe(4);
      expect(store.get<WorkflowState>("workflow")?.projectRoleMembers).toEqual(expectedMembers);
      expect(identity.withAIReqIdentity(DEV, () => workflow.canAccessSolution(PROJECT))).toBe(true);
      expect(
        identity.withAIReqIdentity(
          { employeeId: "b00000001", clientId: "migration-stranger" },
          () => workflow.canAccessSolution(PROJECT),
        ),
      ).toBe(false);

      const reviews = store.get<WorkflowState>("workflow")!.requirements[0]!.documentReviews;
      expect(reviews[0]).toMatchObject({
        id: "review-running",
        status: "failed",
        report: "服务重启中断了本次评审，请重新发起。",
      });
      expect(reviews[1]).toMatchObject({
        id: "review-done",
        status: "completed",
        report: "已完成",
      });
      expect(store.get<WorkflowState>("workflow")?.requirements[0]?.id).toBe(IR);
    } finally {
      store.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("已是新格式且无运行评审时开库不推进版本，空库从零开始", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-server-workflow-clean-")));
  try {
    const cleanDir = join(root, "clean-data");
    seedDatabase("yellow", cleanDir, join(root, "clean-exchange"), {
      revision: 7,
      projects: [],
      projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
      requirements: [
        requirementGroup({
          documentReviews: [
            {
              id: "review-done",
              agent: "requirements",
              version: 1,
              requestedBy: DEV.employeeId,
              requestedAt: "2099-01-01T00:00:00Z",
              status: "completed",
              stale: false,
              materialDigest: "digest",
            },
          ],
        }),
      ],
    });
    const clean = await boot("yellow", cleanDir, join(root, "clean-exchange"));
    try {
      expect(clean.workflow.readWorkflowRevision()).toBe(7);
      expect(clean.store.get<WorkflowState>("workflow")?.projectRoleMembers).toEqual([
        { projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER },
      ]);
      expect(
        clean.store.get<WorkflowState>("workflow")?.requirements[0]?.documentReviews[0]?.status,
      ).toBe("completed");
    } finally {
      clean.store.db.close();
    }

    const emptyDir = join(root, "empty-data");
    const emptySeed = new SeedStore("yellow", emptyDir, join(root, "empty-exchange"));
    emptySeed.db.close();
    const empty = await boot("yellow", emptyDir, join(root, "empty-exchange"));
    try {
      expect(empty.workflow.readWorkflowRevision()).toBe(0);
      expect(empty.store.get("workflow")).toBeUndefined();
    } finally {
      empty.store.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
