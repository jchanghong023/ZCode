import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  aireqMaterialPath,
  type AIReqCommand,
  type AIReqMaterialView,
  type AIReqWorkflowResult,
} from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it } from "bun:test";
import { validateDocumentVersion } from "../../../packages/server/src/aireq/document-validation.js";
import type { AIReqNativeReviewWork } from "../../../packages/server/src/aireq/document-review.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { readProjectSetting, saveProjectRepository } from "../../../packages/server/src/aireq/project-settings.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { irDocumentActivity } from "../../../packages/server/src/aireq/workflow-queries.js";
import {
  beginManagedMaterialTurn,
  readWorkflowRevision,
  recordDocumentRestoreBaseline,
  restoreDocumentVersion,
  retryWorkflowMaterial,
} from "../../../packages/server/src/aireq/workflow.js";

import {
  ADMIN,
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  storedRequirement,
  TESTER_NUMBER,
  type Harness,
} from "./harness.js";

const SR = "SR1";
const DESIGN_PATH = aireqMaterialPath(IR, "design.md", SR);
const SPEC_PATH = aireqMaterialPath(IR, "spec.md", SR);
const DEPS_PATH = aireqMaterialPath(IR, "sr-dependencies.json");
const DESIGN_V1 = "# 设计\n\n第一版设计。\n";
const DESIGN_V2 = "# 设计\n\n第二版设计。\n";

let harness: Harness;
let service: AIReqService;
const reviewWorks: AIReqNativeReviewWork[] = [];

beforeAll(async () => {
  harness = await createHarness({
    zone: "red",
    redRequirement: "# 需求\n\n已交接正文。\n",
    files: {
      [DEPS_PATH]: JSON.stringify({ [SR]: [] }),
      [`docs/areq/${IR}/${SR}/spec.md`]: "# SR1 规格\n",
      [`docs/areq/${IR}/${SR}/proposal.md`]: "# SR1 提案\n",
      [`docs/areq/${IR}/${SR}/design.md`]: DESIGN_V1,
      [`docs/areq/${IR}/${SR}/tasks.md`]: "# SR1 任务\n",
      [`docs/areq/${IR}/${SR}/test-plan.md`]: "# SR1 测试方案\n",
    },
    projectRoleMembers: [
      { projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER },
      { projectId: PROJECT, role: "testing", employeeNumber: TESTER_NUMBER },
    ],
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

function command(identity: typeof ADMIN, action: AIReqCommand): Promise<AIReqWorkflowResult> {
  return service.call(identity, "command", [
    action,
    { projectId: PROJECT, irId: IR },
    readWorkflowRevision(),
  ]);
}

function workspaceFile(relative: string): string {
  return join(harness.workspace, relative);
}

it("红区沿用来源活动信息并始终补上需求正文路径", () => {
  const group = requirementGroup({
    irDocument: { version: 1, lastConfirmedVersion: 1, updatedAt: "2099-01-01T00:00:00Z" },
  });
  expect(irDocumentActivity(group)).toEqual({
    version: 1,
    lastConfirmedVersion: 1,
    updatedAt: "2099-01-01T00:00:00Z",
    path: REQUIREMENTS_PATH,
  });
  expect(irDocumentActivity(group, { irDocument: { version: 2 } })).toEqual({
    version: 2,
    path: REQUIREMENTS_PATH,
  });
  expect(irDocumentActivity(requirementGroup())).toBeUndefined();
});

it("红区定版要求每个 SR 的方案材料齐全且依赖清单恰好覆盖", async () => {
  const specFile = workspaceFile(SPEC_PATH);
  await rm(specFile);
  const missing = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(missing.issues).toContainEqual({
    kind: "missing",
    path: SPEC_PATH,
    reason: "当前版本缺少此文件。",
  });
  const failed = await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "red-confirm-missing-spec",
    projectId: PROJECT,
    irId: IR,
    snapshot: missing.snapshot,
  });
  expect(failed.receipt).toMatchObject({
    status: "failed",
    operationId: "red-confirm-missing-spec",
  });
  expect(storedRequirement(harness.store, IR).documentHistory).toEqual([]);

  await writeFile(specFile, "  \n");
  const empty = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(empty.issues).toContainEqual({
    kind: "invalid",
    path: SPEC_PATH,
    reason: "文件无效或正文为空。",
  });

  await writeFile(specFile, "# SR1 规格\n");
  await writeFile(workspaceFile(DEPS_PATH), "{bad json");
  const badJson = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(badJson.issues).toContainEqual({
    kind: "invalid",
    path: DEPS_PATH,
    reason: "sr-dependencies.json 不是有效 JSON。",
  });

  await writeFile(workspaceFile(DEPS_PATH), JSON.stringify({ SR2: [] }));
  const uncovered = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(uncovered.issues).toContainEqual({
    kind: "invalid",
    path: DEPS_PATH,
    reason: "sr-dependencies.json 必须恰好覆盖本 IR 的全部 SR。",
  });

  await writeFile(workspaceFile(DEPS_PATH), JSON.stringify({ [SR]: [] }));
  const valid = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  expect(valid.issues).toEqual([]);
  expect(valid.scope).toBe("solution");
  expect(valid.files.map(({ path }) => path)).toContain(SPEC_PATH);
});

it("目录故障快照不把下级材料误报为缺失且摘要随故障变化", () => {
  const group = requirementGroup({ srIds: [SR] });
  const issue = { path: `docs/areq/${IR}`, reason: "无法读取目录时故障。" };
  const snapshot = {
    materials: [] as AIReqMaterialView[],
    srs: [{ id: SR, projectId: PROJECT, irId: IR, title: SR, documentPath: SPEC_PATH }],
    directoryIssues: [issue],
    basis: { id: "fixture-basis", version: 1, landed: true, requiresAcknowledgement: false },
  };
  const validation = validateDocumentVersion(group, snapshot);
  expect(validation.issues).toEqual([{ kind: "invalid", ...issue }]);
  expect(validateDocumentVersion(group, snapshot, validation.snapshot).snapshot).toBe(
    validation.snapshot,
  );
  expect(() => validateDocumentVersion(group, snapshot, "0".repeat(64))).toThrow(
    "文档已变化，请重新检查当前版本。",
  );
  const changed = validateDocumentVersion(group, {
    ...snapshot,
    directoryIssues: [{ ...issue, reason: "另一种目录故障。" }],
  });
  expect(changed.snapshot).not.toBe(validation.snapshot);
});

it("方案定版成功落史，评审在新版本定版后过期且结算不可重复改写", async () => {
  const validation = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  const confirmed = await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "red-confirm-1",
    projectId: PROJECT,
    irId: IR,
    snapshot: validation.snapshot,
  });
  expect(confirmed.receipt.status).toBe("completed");
  let history = storedRequirement(harness.store, IR).documentHistory;
  expect(history.map(({ number }) => number)).toEqual([1]);
  expect(history[0]?.srs.map(({ id }) => id)).toEqual([SR]);
  expect(history[0]?.materials.map(({ path }) => path)).toContain(DESIGN_PATH);

  await command(DEV, {
    type: "reviewDocuments",
    operationId: "red-review-1",
    projectId: PROJECT,
    irId: IR,
    agent: "solution",
  });
  const firstWork = reviewWorks.at(-1)!;
  expect(firstWork).toMatchObject({
    version: 1,
    title: "方案审查",
    sessionId: `${PROJECT}-${IR}-ir-solution`,
  });
  expect(firstWork.workspace.workspaceIdentity).toBe(`aireq-workspace:${PROJECT}`);
  expect(
    storedRequirement(harness.store, IR).documentReviews.find(({ id }) => id === firstWork.id),
  ).toMatchObject({ status: "running", stale: false });

  await writeFile(workspaceFile(DESIGN_PATH), DESIGN_V2);
  const v2 = await service.call(DEV, "validateDocumentVersion", [{ projectId: PROJECT, irId: IR }]);
  expect(v2.version).toBe(2);
  await command(DEV, {
    type: "confirmDocumentVersion",
    operationId: "red-confirm-2",
    projectId: PROJECT,
    irId: IR,
    snapshot: v2.snapshot,
  });
  history = storedRequirement(harness.store, IR).documentHistory;
  expect(history.map(({ number }) => number)).toEqual([1, 2]);
  // 定版新版本时同步刷新旧评审的过期状态。
  expect(
    storedRequirement(harness.store, IR).documentReviews.find(({ id }) => id === firstWork.id),
  ).toMatchObject({ status: "running", stale: true });
  expect(firstWork.settle("completed", "方案可实施。")).toBe(
    "方案可实施。\n\n对应修改前的文件内容。",
  );
  expect(
    storedRequirement(harness.store, IR).documentReviews.find(({ id }) => id === firstWork.id),
  ).toMatchObject({ status: "completed", report: "方案可实施。", stale: true });

  await command(DEV, {
    type: "reviewDocuments",
    operationId: "red-review-2",
    projectId: PROJECT,
    irId: IR,
    agent: "solution",
  });
  const secondWork = reviewWorks.at(-1)!;
  expect(secondWork.settle("failed", "评审运行失败。")).toBe("评审运行失败。");
  expect(secondWork.settle("completed", "不应落库。")).toBe("不应落库。");
  expect(
    storedRequirement(harness.store, IR).documentReviews.find(({ id }) => id === secondWork.id),
  ).toMatchObject({ status: "failed", report: "评审运行失败。", stale: false });
});

it("评审结算时失去方案角色则报告作废，failed 结算不要求角色", async () => {
  await command(DEV, {
    type: "reviewDocuments",
    operationId: "red-review-3",
    projectId: PROJECT,
    irId: IR,
    agent: "solution",
  });
  const work = reviewWorks.at(-1)!;
  await command(ADMIN, {
    type: "removeProjectRoleMember",
    operationId: "red-remove-dev",
    projectId: PROJECT,
    employeeId: DEV.employeeId,
    role: "development",
  });
  expect(() => work.settle("completed", "失去权限的报告。")).toThrow(
    "此操作需要当前项目的开发或测试角色。",
  );
  expect(
    storedRequirement(harness.store, IR).documentReviews.find(({ id }) => id === work.id),
  ).toMatchObject({
    status: "failed",
    report: "当前工号已无权提交这份评审报告。",
  });

  await command(ADMIN, {
    type: "addProjectRoleMember",
    operationId: "red-restore-dev",
    projectId: PROJECT,
    employeeId: DEV.employeeId,
    role: "development",
  });

  await command(DEV, {
    type: "reviewDocuments",
    operationId: "red-review-4",
    projectId: PROJECT,
    irId: IR,
    agent: "solution",
  });
  const failedWork = reviewWorks.at(-1)!;
  await command(ADMIN, {
    type: "removeProjectRoleMember",
    operationId: "red-remove-dev-again",
    projectId: PROJECT,
    employeeId: DEV.employeeId,
    role: "development",
  });
  expect(failedWork.settle("failed", "运行中断。")).toBe("运行中断。");
  expect(
    storedRequirement(harness.store, IR).documentReviews.find(({ id }) => id === failedWork.id),
  ).toMatchObject({ status: "failed", report: "运行中断。" });

  await command(ADMIN, {
    type: "addProjectRoleMember",
    operationId: "red-restore-dev-again",
    projectId: PROJECT,
    employeeId: DEV.employeeId,
    role: "development",
  });
});

it("材料重试只接受当前需求同路径同摘要，目录故障返回未就绪", async () => {
  const validation = await service.call(DEV, "validateDocumentVersion", [
    { projectId: PROJECT, irId: IR },
  ]);
  const requirementsFile = validation.files.find(({ path }) => path === REQUIREMENTS_PATH)!;
  const base = { projectId: PROJECT, releaseId: "release-1", irId: IR, path: REQUIREMENTS_PATH };
  expect(retryWorkflowMaterial({ ...base, sha256: requirementsFile.sha256 })).toBe(true);
  expect(() => retryWorkflowMaterial({ ...base, sha256: "0".repeat(64) })).toThrow(
    "材料版本已变化，请重新读取当前版本。",
  );
  expect(() =>
    retryWorkflowMaterial({ ...base, path: DESIGN_PATH, sha256: "f".repeat(64) }),
  ).toThrow("材料版本已变化，请重新读取当前版本。");
  expect(() =>
    retryWorkflowMaterial({ ...base, path: "docs/areq/IR900100/unknown.md", sha256: "" }),
  ).toThrow("材料不属于当前需求版本。");
  expect(() =>
    retryWorkflowMaterial({ ...base, releaseId: "release-other", sha256: requirementsFile.sha256 }),
  ).toThrow("材料不属于当前需求版本。");

  const documents = join(harness.workspace, "docs/areq");
  const hidden = join(harness.workspace, "docs/areq-hidden");
  await rename(documents, hidden);
  try {
    expect(retryWorkflowMaterial({ ...base, path: "docs/areq", sha256: "" })).toBe(false);
    expect(() => retryWorkflowMaterial({ ...base, path: "docs/areq/other", sha256: "" })).toThrow(
      "材料不属于当前需求版本。",
    );
  } finally {
    await rename(hidden, documents);
  }
});

it("恢复基线只记录本轮方案材料变化并在新回合开始时作废", async () => {
  const target = { projectId: PROJECT, irId: IR };
  const sessionId = sessionRef(PROJECT, IR, "solution").sessionId;
  const before = beginManagedMaterialTurn(target, "solution");
  expect(before?.files.some(({ path }) => path === DESIGN_PATH)).toBe(true);
  expect(before?.files.some(({ path }) => path === REQUIREMENTS_PATH)).toBe(false);

  const draft = "# 设计\n\n本轮草稿。\n";
  await writeFile(workspaceFile(DESIGN_PATH), draft);
  expect(recordDocumentRestoreBaseline(target, "solution", "other-session", before!)).toBe(false);
  expect(recordDocumentRestoreBaseline(target, "solution", sessionId, before!)).toBe(true);

  let stored = storedRequirement(harness.store, IR);
  expect(stored.documentRestore?.sessionId).toBe(sessionId);
  expect(stored.documentRestore?.files).toContainEqual({
    path: DESIGN_PATH,
    sha256: sha256(draft),
    size: Buffer.byteLength(draft),
  });
  const capturedAt = stored.documentRestore?.capturedAt;
  expect(recordDocumentRestoreBaseline(target, "solution", "other-session", before!)).toBe(false);
  expect(storedRequirement(harness.store, IR).documentRestore?.capturedAt).toBe(capturedAt);

  // 只修改仓库地址或分支并未切换工作目录，仍可以凭原基线恢复。
  await saveProjectRepository({
    projectId: PROJECT, operationId: "update-remote", workDirectory: harness.workspace,
    repositoryUrl: "https://example.invalid/updated.git", defaultBranch: "release",
    expectedRevision: readProjectSetting(PROJECT)!.revision,
  }, () => [], undefined, () => {});
  const restoreInput = {
    ...target,
    baselineId: stored.documentRestore!.baselineId,
    version: 99,
    path: DESIGN_PATH,
    expected: sha256(draft),
    operationId: "red-restore-direct",
  };
  expect(() =>
    withAIReqIdentity(DEV, () => restoreDocumentVersion(restoreInput, () => undefined)),
  ).toThrow("所选历史版本不存在，请重新选择。");
  expect(() =>
    withAIReqIdentity(DEV, () =>
      restoreDocumentVersion(
        { ...restoreInput, version: 2, expected: "0".repeat(64) },
        () => undefined,
      ),
    ),
  ).toThrow("恢复基线已变化，请重新核对。");
  expect(() =>
    withAIReqIdentity(OUTSIDER, () =>
      restoreDocumentVersion({ ...restoreInput, version: 2 }, () => undefined),
    ),
  ).toThrow("此操作需要当前项目的开发或测试角色。");

  withAIReqIdentity(DEV, () =>
    restoreDocumentVersion({ ...restoreInput, version: 2 }, () => undefined),
  );
  expect(await readFile(workspaceFile(DESIGN_PATH), "utf8")).toBe(DESIGN_V2);
  stored = storedRequirement(harness.store, IR);
  expect(stored.documentRestore).toBeUndefined();

  expect(() =>
    withAIReqIdentity(DEV, () =>
      restoreDocumentVersion({ ...restoreInput, version: 2 }, () => undefined),
    ),
  ).toThrow("没有本轮写入基线，请先重新查看材料。");

  // 新回合开始即作废上一轮基线，助手改稿期间不能再凭旧基线恢复。
  const before2 = beginManagedMaterialTurn(target, "solution");
  // 同一会话、目录、文件、历史版本及摘要完全相同，上一轮核对凭据也不得消费新一轮基线。
  await writeFile(workspaceFile(DESIGN_PATH), draft);
  expect(recordDocumentRestoreBaseline(target, "solution", sessionId, before2!)).toBe(true);
  const replacement = storedRequirement(harness.store, IR).documentRestore!;
  expect(replacement.baselineId).not.toBe(restoreInput.baselineId);
  expect(() =>
    withAIReqIdentity(DEV, () =>
      restoreDocumentVersion({ ...restoreInput, version: 2, operationId: "stale-confirm" }, () => undefined),
    ),
  ).toThrow("恢复基线已变化，请重新核对。");
  expect(await readFile(workspaceFile(DESIGN_PATH), "utf8")).toBe(draft);
  expect(storedRequirement(harness.store, IR).documentRestore).toEqual(replacement);
  beginManagedMaterialTurn(target, "solution");
  expect(storedRequirement(harness.store, IR).documentRestore).toBeUndefined();
});

it("无角色时方案校验与评审接纳均被拒绝且不产生运行记录", async () => {
  const before = storedRequirement(harness.store, IR).documentReviews.length;
  await expect(
    service.call(OUTSIDER, "validateDocumentVersion", [{ projectId: PROJECT, irId: IR }]),
  ).rejects.toThrow("此操作需要当前项目的开发或测试角色。");
  await expect(
    command(OUTSIDER, {
      type: "reviewDocuments",
      operationId: "red-review-outsider",
      projectId: PROJECT,
      irId: IR,
      agent: "solution",
    }),
  ).rejects.toThrow("此操作需要当前项目的开发或测试角色。");
  await expect(
    command(DEV, {
      type: "reviewDocuments",
      operationId: "red-review-wrong-zone",
      projectId: PROJECT,
      irId: IR,
      agent: "requirements",
    }),
  ).rejects.toThrow("该评审不属于当前部署区。");
  expect(storedRequirement(harness.store, IR).documentReviews).toHaveLength(before);
});
