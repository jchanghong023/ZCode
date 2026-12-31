import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AIReqCommand, AIReqWorkflowResult } from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it } from "bun:test";
import type { AIReqNativeReviewWork } from "../../../packages/server/src/aireq/document-review.js";
import { readProjectSettings } from "../../../packages/server/src/aireq/project-settings.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import {
  canAccessSolution,
  readWorkflowRevision,
  readWorkflowState,
} from "../../../packages/server/src/aireq/workflow.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import {
  ADMIN,
  createHarness,
  DEV,
  DEV2,
  DEV2_NUMBER,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  REQUIREMENTS_PATH,
  storedRequirement,
  TESTER,
  TESTER_NUMBER,
  type Harness,
} from "./harness.js";

const CONTENT_V1 = "# 需求\n\n第一版正文。\n";

let harness: Harness;
let service: AIReqService;
const reviewWorks: AIReqNativeReviewWork[] = [];

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    files: { [REQUIREMENTS_PATH]: CONTENT_V1 },
    projectRoleMembers: [{ projectId: PROJECT, role: "testing", employeeNumber: TESTER_NUMBER }],
  });
  service = new AIReqService({
    publish: async () => ({
      status: "confirmed",
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
  service.bindReviewRuntime((work) => {
    reviewWorks.push(work);
  });
});

afterAll(async () => {
  await harness.cleanup();
});

function command(
  identity: typeof ADMIN,
  action: AIReqCommand,
  revision = readWorkflowRevision(),
): Promise<AIReqWorkflowResult> {
  return service.call(identity, "command", [action, { projectId: PROJECT, irId: IR }, revision]);
}

function roleMembers() {
  return harness.store.get<{
    projectRoleMembers: { employeeNumber: string; role: string; projectId: string }[];
  }>("workflow")!.projectRoleMembers;
}

it("项目角色命令只允许管理员并按工号落库", async () => {
  const outsiderAttempt = command(OUTSIDER, {
    type: "addProjectRoleMember",
    operationId: "role-outsider",
    projectId: PROJECT,
    employeeId: DEV.employeeId,
    role: "development",
  });
  await expect(outsiderAttempt).rejects.toThrow("只有管理员可以修改项目角色名单。");

  await expect(
    command(
      ADMIN,
      {
        type: "addProjectRoleMember",
        operationId: "role-stale-revision",
        projectId: PROJECT,
        employeeId: DEV.employeeId,
        role: "development",
      },
      readWorkflowRevision() + 5,
    ),
  ).rejects.toThrow("需求版本已变化，请重新读取当前版本。");
  expect(roleMembers().some(({ employeeNumber }) => employeeNumber === DEV_NUMBER)).toBe(false);

  const added = await command(ADMIN, {
    type: "addProjectRoleMember",
    operationId: "role-add-dev",
    projectId: PROJECT,
    employeeId: DEV.employeeId,
    role: "development",
  });
  expect(added.receipt).toMatchObject({
    operationId: "role-add-dev",
    type: "addProjectRoleMember",
    status: "completed",
    actorEmployeeId: ADMIN.employeeId,
  });
  expect(roleMembers()).toContainEqual({
    projectId: PROJECT,
    role: "development",
    employeeNumber: DEV_NUMBER,
  });
  expect(withAIReqIdentity(DEV, () => canAccessSolution(PROJECT))).toBe(true);

  // 同编号同参数重放直接返回原回执，不因版本推进或成员已存在再次执行。
  const replayed = await command(
    ADMIN,
    {
      type: "addProjectRoleMember",
      operationId: "role-add-dev",
      projectId: PROJECT,
      employeeId: DEV.employeeId,
      role: "development",
    },
    0,
  );
  expect(replayed).toEqual(added);
  expect(roleMembers().filter(({ employeeNumber }) => employeeNumber === DEV_NUMBER)).toHaveLength(
    1,
  );

  await expect(
    command(ADMIN, {
      type: "addProjectRoleMember",
      operationId: "role-add-dev",
      projectId: PROJECT,
      employeeId: DEV.employeeId,
      role: "testing",
    }),
  ).rejects.toThrow("操作编号已被其他请求使用，请重新操作。");

  await expect(
    command(ADMIN, {
      type: "addProjectRoleMember",
      operationId: "role-add-dev-again",
      projectId: PROJECT,
      employeeId: DEV.employeeId,
      role: "development",
    }),
  ).rejects.toThrow("该工号已在当前角色名单中。");

  await expect(
    command(ADMIN, {
      type: "addProjectRoleMember",
      operationId: "role-add-stranger",
      projectId: PROJECT,
      employeeId: "a00000099",
      role: "development",
    }),
  ).rejects.toThrow("该人员已不在系统白名单内，请重新选择。");

  await expect(
    command(ADMIN, {
      type: "addProjectRoleMember",
      operationId: "role-add-admin",
      projectId: PROJECT,
      employeeId: ADMIN.employeeId,
      role: "development",
    }),
  ).rejects.toThrow("管理员已拥有所有项目的开发和测试权限。");

  await expect(
    command(ADMIN, {
      type: "addProjectRoleMember",
      operationId: "role-add-unknown-project",
      projectId: "project-missing",
      employeeId: DEV2.employeeId,
      role: "development",
    }),
  ).rejects.toThrow("请选择已有项目并输入有效工号。");

  await expect(
    command(ADMIN, {
      type: "addProjectRoleMember",
      operationId: " ",
      projectId: PROJECT,
      employeeId: DEV2.employeeId,
      role: "development",
    }),
  ).rejects.toThrow("操作参数无效，请刷新页面后重试。");

  await expect(
    service.call(ADMIN, "command", [
      {
        type: "addProjectRoleMember",
        operationId: "role-add-bad-account",
        projectId: PROJECT,
        employeeId: "BAD",
        role: "development",
      },
      { projectId: PROJECT },
      readWorkflowRevision(),
    ]),
  ).rejects.toThrow("操作参数无效，请检查输入并重试。");

  const removed = await command(ADMIN, {
    type: "removeProjectRoleMember",
    operationId: "role-remove-tester",
    projectId: PROJECT,
    employeeId: TESTER.employeeId,
    role: "testing",
  });
  expect(removed.receipt.status).toBe("completed");
  expect(roleMembers().some(({ employeeNumber }) => employeeNumber === TESTER_NUMBER)).toBe(false);
  expect(withAIReqIdentity(TESTER, () => canAccessSolution(PROJECT))).toBe(false);

  await expect(
    command(ADMIN, {
      type: "removeProjectRoleMember",
      operationId: "role-remove-tester-again",
      projectId: PROJECT,
      employeeId: TESTER.employeeId,
      role: "testing",
    }),
  ).rejects.toThrow("该工号已不在当前角色名单中，请重新读取。");
  expect(roleMembers().some(({ employeeNumber }) => employeeNumber === DEV2_NUMBER)).toBe(false);
});

it("定版命令校验快照并保存幂等回执，失败回执不随文件修复而翻转", async () => {
  await expect(
    service.call(OUTSIDER, "validateDocumentVersion", [{ projectId: PROJECT, irId: IR }]),
  ).rejects.toThrow("此操作需要当前项目的开发或测试角色。");

  const validation = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(validation.issues).toEqual([]);
  expect(validation.version).toBe(1);

  await expect(
    command(DEV, {
      type: "confirmDocumentVersion",
      operationId: "confirm-wrong-snapshot",
      projectId: PROJECT,
      irId: IR,
      snapshot: "0".repeat(64),
    }),
  ).rejects.toThrow("文档已变化，请重新检查当前版本。");
  expect(storedRequirement(harness.store, IR).documentHistory).toEqual([]);

  const confirmed = await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "confirm-1",
    projectId: PROJECT,
    irId: IR,
    snapshot: validation.snapshot,
  });
  expect(confirmed.receipt).toMatchObject({
    operationId: "confirm-1",
    type: "confirmDocumentVersion",
    status: "completed",
    actorEmployeeId: DEV.employeeId,
    irId: IR,
  });
  expect(confirmed.documentValidation).toBeUndefined();
  const history = storedRequirement(harness.store, IR).documentHistory;
  expect(history).toHaveLength(1);
  expect(history[0]?.number).toBe(1);
  expect(history[0]?.confirmation).toMatchObject({
    employeeId: DEV.employeeId,
    employeeNumber: DEV_NUMBER,
  });
  expect(history[0]?.materials[0]?.content).toBe(CONTENT_V1);

  const replayed = await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "confirm-1",
    projectId: PROJECT,
    irId: IR,
    snapshot: validation.snapshot,
  });
  expect(replayed).toEqual(confirmed);
  expect(storedRequirement(harness.store, IR).documentHistory).toHaveLength(1);

  await expect(
    command(DEV, {
      type: "confirmDocumentVersion",
      operationId: "confirm-again",
      projectId: PROJECT,
      irId: IR,
      snapshot: validation.snapshot,
    }),
  ).rejects.toThrow("当前版本已定版，不能再次确认。");

  const file = join(harness.workspace, REQUIREMENTS_PATH);
  await writeFile(file, "  \n");
  const emptyValidation = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(emptyValidation.version).toBe(2);
  expect(emptyValidation.issues).toEqual([
    { kind: "invalid", path: REQUIREMENTS_PATH, reason: "文件无效或正文为空。" },
  ]);
  const failed = await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "confirm-empty",
    projectId: PROJECT,
    irId: IR,
    snapshot: emptyValidation.snapshot,
  });
  expect(failed.receipt).toMatchObject({
    operationId: "confirm-empty",
    status: "failed",
    error: "文档检查未通过，请修正后重新检查。",
  });
  expect(failed.receipt.revision).toBe(readWorkflowRevision());
  expect(failed.documentValidation?.issues).toHaveLength(1);
  expect(storedRequirement(harness.store, IR).documentHistory).toHaveLength(1);

  await writeFile(file, CONTENT_V1);
  const replayedFailure = await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "confirm-empty",
    projectId: PROJECT,
    irId: IR,
    snapshot: emptyValidation.snapshot,
  });
  expect(replayedFailure).toEqual(failed);
  expect(storedRequirement(harness.store, IR).documentHistory).toHaveLength(1);
});

it("需求评审按部署区接纳并在文件变化时标记过期，重复结算不改写报告", async () => {
  await expect(
    command(DEV, {
      type: "reviewDocuments",
      operationId: "review-wrong-zone",
      projectId: PROJECT,
      irId: IR,
      agent: "solution",
    }),
  ).rejects.toThrow("该评审不属于当前部署区。");
  expect(reviewWorks).toHaveLength(0);

  // 黄区需求评审不要求方案角色；接纳后工作项包含真实文件清单。
  const started = await command(OUTSIDER, {
    type: "reviewDocuments",
    operationId: "review-1",
    projectId: PROJECT,
    irId: IR,
    agent: "requirements",
  });
  expect(started.receipt.status).toBe("completed");
  expect(reviewWorks).toHaveLength(1);
  const work = reviewWorks[0]!;
  expect(work).toMatchObject({ version: 1, title: "需求评审" });
  expect(work.id).toBe<unknown>(storedRequirement(harness.store, IR).documentReviews[0]?.id);
  expect(work.workspace.workspaceIdentity).toBe(`aireq-workspace:${PROJECT}`);
  expect(work.sessionId).toBe(`${PROJECT}-${IR}-ir-requirements`);
  let stored = storedRequirement(harness.store, IR).documentReviews;
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    id: work.id,
    agent: "requirements",
    version: 1,
    requestedBy: OUTSIDER.employeeId,
    status: "running",
    stale: false,
  });

  expect(work.settle("completed", "评审通过。")).toBe("评审通过。");
  stored = storedRequirement(harness.store, IR).documentReviews;
  expect(stored[0]).toMatchObject({ status: "completed", report: "评审通过。", stale: false });

  // 已结算评审再次结算只返回传入文本，不覆盖已落库报告。
  expect(work.settle("failed", "不应落库。")).toBe("不应落库。");
  stored = storedRequirement(harness.store, IR).documentReviews;
  expect(stored[0]).toMatchObject({ status: "completed", report: "评审通过。" });

  await command(DEV, {
    type: "reviewDocuments",
    operationId: "review-2",
    projectId: PROJECT,
    irId: IR,
    agent: "requirements",
  });
  const staleWork = reviewWorks[1]!;
  await writeFile(join(harness.workspace, REQUIREMENTS_PATH), "# 需求\n\n评审后改稿。\n");
  // 黄区的目录由云龙提供。此处固定测试项目的可见范围，工作台仍从实际文件重读评审状态。
  const catalogue = {
    ...readProjectSettings(),
    requirements: [storedRequirement(harness.store, IR)],
    details: new Map(),
    failures: [],
  };
  const reviews = () => withAIReqIdentity(DEV, () =>
    readWorkflowState({ projectId: PROJECT, irId: IR }, catalogue, false).view.requirements[0]!.documentReviews,
  );
  expect(reviews()).toContainEqual(expect.objectContaining({
    id: work.id, version: 1, report: "评审通过。", stale: true,
  }));
  expect(storedRequirement(harness.store, IR).documentReviews[0]?.stale).toBe(false);
  expect(staleWork.settle("completed", "需要修改。")).toBe("需要修改。\n\n对应修改前的文件内容。");
  stored = storedRequirement(harness.store, IR).documentReviews;
  expect(stored[1]).toMatchObject({ status: "completed", stale: true });
  await writeFile(join(harness.workspace, REQUIREMENTS_PATH), CONTENT_V1);
  expect(reviews()).toContainEqual(expect.objectContaining({
    id: staleWork.id, version: 1, report: "需要修改。", stale: false,
  }));
  expect(storedRequirement(harness.store, IR).documentReviews[1]?.stale).toBe(true);
});
