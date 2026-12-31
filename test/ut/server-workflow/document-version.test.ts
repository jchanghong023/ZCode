import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  aireqMaterialPath,
  fileVersions,
  type AIReqDocumentSnapshot,
  type AIReqMaterialView,
} from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  readConfirmedRequirementSnapshot,
  readDocumentSnapshot,
  recordConfirmedVersion,
} from "../../../packages/server/src/aireq/document-versions.js";
import { refreshReviewStaleness } from "../../../packages/server/src/aireq/document-review.js";
import { validateDocumentVersion } from "../../../packages/server/src/aireq/document-validation.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import {
  requireWorkflowRequirement,
  validateCurrentDocumentVersion,
} from "../../../packages/server/src/aireq/workflow.js";
import {
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  type Harness,
} from "./harness.js";

let harness: Harness;
let documentsPath: string;

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
  });
  documentsPath = join(harness.workspace, "docs/areq");
});

afterAll(async () => {
  await harness.cleanup();
});

function material(overrides: Partial<AIReqMaterialView>): AIReqMaterialView {
  const content = overrides.content ?? "";
  return {
    projectId: PROJECT,
    irId: IR,
    path: REQUIREMENTS_PATH,
    kind: "ir",
    valid: true,
    content,
    sha256: sha256(content),
    size: Buffer.byteLength(content),
    ...overrides,
  };
}

function snapshot(number: number, materials: AIReqMaterialView[]): AIReqDocumentSnapshot {
  return {
    number,
    confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
    materials,
    srs: [],
  };
}

it("文档版本只由已确认历史与当前真实文件决定，同版内容沿用旧号", async () => {
  const group = requirementGroup({ revision: 5, documentVersion: { number: 99 } });

  const empty = readDocumentSnapshot(group, { path: documentsPath });
  expect(empty.materials).toEqual([]);
  expect(empty.version).toBeUndefined();
  const emptyValidation = validateDocumentVersion(group, empty);
  expect(emptyValidation.version).toBeUndefined();
  expect(emptyValidation.snapshot).toMatch(/^[a-f0-9]{64}$/);
  expect(emptyValidation.issues).toEqual([
    { kind: "missing", path: REQUIREMENTS_PATH, reason: "当前版本缺少此文件。" },
  ]);

  const file = join(harness.workspace, REQUIREMENTS_PATH);
  await mkdir(join(harness.workspace, "docs/areq", IR), { recursive: true });
  await writeFile(file, "# 需求\n\n第一版正文。\n");

  const first = readDocumentSnapshot(group, { path: documentsPath });
  expect(first.version).toEqual({ number: 1 });
  expect(first.materials).toHaveLength(1);
  expect(first.materials[0]?.content).toContain("第一版正文。");
  expect(validateDocumentVersion(group, first).issues).toEqual([]);
  expect(() => validateDocumentVersion(group, first, "0".repeat(64))).toThrow(
    "文档已变化，请重新检查当前版本。",
  );
  // 正确摘要仍可复用，摘要只随文件清单或版本变化。
  const digest = validateDocumentVersion(group, first).snapshot;
  expect(validateDocumentVersion(group, first, digest).snapshot).toBe(digest);

  expect(recordConfirmedVersion(group, first, DEV.employeeId, "2099-01-01T00:00:00Z")).toBe(true);
  expect(group.documentVersion).toBeUndefined();
  expect(group.revision).toBe(6);
  expect(group.documentHistory).toHaveLength(1);
  expect(group.documentHistory[0]?.confirmation).toMatchObject({
    employeeId: DEV.employeeId,
    employeeNumber: DEV_NUMBER,
    employeeName: { zh: "开发甲" },
    confirmedAt: "2099-01-01T00:00:00Z",
  });

  const confirmed = readDocumentSnapshot(group, { path: documentsPath });
  expect(confirmed.version?.number).toBe(1);
  expect(confirmed.version?.confirmation?.employeeId).toBe(DEV.employeeId);
  expect(recordConfirmedVersion(group, confirmed, DEV.employeeId, "2099-01-02T00:00:00Z")).toBe(
    false,
  );
  expect(group.documentHistory).toHaveLength(1);

  // 同版定版后改稿只产生未确认的新版本，评审旧清单随之过期。
  group.documentReviews = [
    {
      id: "document-review-1",
      agent: "requirements",
      version: 1,
      requestedBy: DEV.employeeId,
      requestedAt: "2099-01-01T01:00:00Z",
      status: "running",
      stale: false,
      materialDigest: fileVersions(confirmed.materials),
    },
  ];
  await writeFile(file, "# 需求\n\n第二版草稿。\n");
  const edited = readDocumentSnapshot(group, { path: documentsPath });
  expect(edited.version).toEqual({ number: 2 });
  expect(validateDocumentVersion(group, edited).snapshot).not.toBe(digest);
  group.documentReviews[0]!.materialDigest = fileVersions(edited.materials);
  group.documentReviews[0]!.version = 2;
  refreshReviewStaleness(group, edited);
  expect(group.documentReviews[0]?.stale).toBe(false);
  group.documentReviews[0]!.materialDigest = fileVersions(confirmed.materials);
  refreshReviewStaleness(group, edited);
  expect(group.documentReviews[0]?.stale).toBe(true);

  expect(recordConfirmedVersion(group, edited, DEV.employeeId, "2099-01-03T00:00:00Z")).toBe(true);
  expect(group.documentHistory.map(({ number }) => number)).toEqual([1, 2]);
  expect(group.revision).toBe(7);
});

it("目录不可读时不产生版本，也不把下级文件误报为缺失", async () => {
  const group = requirementGroup({
    documentHistory: [snapshot(1, [material({ content: "# 需求\n" })])],
  });
  const hidden = join(harness.workspace, "docs/areq-hidden");
  await rename(documentsPath, hidden);
  try {
    const snapshotResult = readDocumentSnapshot(group);
    expect(snapshotResult.version).toBeUndefined();
    expect(snapshotResult.directoryIssues).toHaveLength(1);
    expect(snapshotResult.directoryIssues[0]?.path).toBe("docs/areq");
    const validation = validateDocumentVersion(group, snapshotResult);
    expect(validation.issues).toEqual<unknown>([
      {
        kind: "invalid",
        path: "docs/areq",
        reason: snapshotResult.directoryIssues[0]?.reason,
      },
    ]);
  } finally {
    await rename(hidden, documentsPath);
  }
});

it("无可定版文档时记录确认版本明确失败", () => {
  const group = requirementGroup();
  const empty = readDocumentSnapshot(group, { path: documentsPath });
  // 目录恢复后当前文件与上一用例的第二版相同；用空快照直接验证无版本分支。
  expect(() =>
    recordConfirmedVersion(
      group,
      { materials: [], srs: [], directoryIssues: [] },
      DEV.employeeId,
      "2099-01-01T00:00:00Z",
    ),
  ).toThrow("当前需求还没有可定版的文档。");
  expect(empty.materials).toHaveLength(1);
});

it("黄区含 NUL 的非空正文预检和定版复核均按路径拒绝，历史取件同样拒绝", () => {
  const group = requirementGroup();
  const files = [material({ content: "# 需求\n正文\0尾部" })];
  const draft = { version: { number: 1 }, materials: files, srs: [], directoryIssues: [] };
  const check = validateDocumentVersion(group, draft);
  expect(check.issues).toEqual([
    { kind: "invalid", path: REQUIREMENTS_PATH, reason: expect.stringContaining("NUL") },
  ]);
  expect(validateDocumentVersion(group, draft, check.snapshot).issues).toEqual(check.issues);
  group.documentHistory.push(snapshot(1, files));
  expect(() => readConfirmedRequirementSnapshot(group)).toThrow("需求正文不可读");
});

it("取最新定版快照，缺失或不可读的最新正文不回退到旧版", () => {
  const group = requirementGroup({
    documentHistory: [
      snapshot(1, [material({ content: "第一版正文\n" })]),
      snapshot(2, [
        material({
          path: aireqMaterialPath(IR, "spec.md", "SR1"),
          kind: "sr",
          srId: "SR1",
          content: "# SR1\n",
        }),
      ]),
      snapshot(3, [material({ content: "第三版正文\n" })]),
    ],
  });
  expect(readConfirmedRequirementSnapshot(group)).toEqual({
    markdown: "第三版正文\n",
    irDocument: {
      version: 3,
      lastConfirmedVersion: 3,
      updatedAt: "2099-01-01T00:00:00Z",
    },
  });

  const unreadable = requirementGroup({
    documentHistory: [
      snapshot(1, [material({ content: "第一版正文\n" })]),
      snapshot(2, [
        material({
          valid: false,
          content: undefined,
          error: "无法读取材料时故障。",
          sha256: "",
          size: 0,
        }),
      ]),
    ],
  });
  expect(() => readConfirmedRequirementSnapshot(unreadable)).toThrow("无法读取材料时故障。");
  const missing = requirementGroup({ documentHistory: group.documentHistory.slice(0, 2) });
  expect(() => readConfirmedRequirementSnapshot(missing)).toThrow(REQUIREMENTS_PATH);
  expect(readConfirmedRequirementSnapshot(requirementGroup())).toBeUndefined();
});

it("当前版本校验要求开发或测试角色且只读取工作流中的需求", async () => {
  expect(requireWorkflowRequirement({ projectId: PROJECT, irId: IR }).id).toBe(IR);
  expect(() => requireWorkflowRequirement({ projectId: PROJECT, irId: "IR900999" })).toThrow(
    "当前项目不存在该需求。",
  );
  expect(() =>
    withAIReqIdentity(OUTSIDER, () =>
      validateCurrentDocumentVersion({ projectId: PROJECT, irId: IR }),
    ),
  ).toThrow("此操作需要当前项目的开发或测试角色。");
  const validation = withAIReqIdentity(DEV, () =>
    validateCurrentDocumentVersion({ projectId: PROJECT, irId: IR }),
  );
  expect(validation.issues).toEqual([]);
  expect(validation.version).toBe(1);
  await rm(join(harness.workspace, REQUIREMENTS_PATH));
});
