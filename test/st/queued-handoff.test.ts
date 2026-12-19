import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import {
  AIREQ_ROLE_ADMINISTRATOR,
  type AIReqRequirementListSyncReceipt,
} from "@zcode/services/aireq";
import { sharedPublicationPrefix } from "../../packages/server/src/aireq/project-files.js";
import { openProduction } from "../../packages/server/src/aireq/production-store.js";
import type { RequirementListSnapshot } from "../../packages/server/src/aireq/requirement-list-transfer.js";
import { AIReqService } from "../../packages/server/src/aireq/service.js";
import { withAIReqIdentity } from "../../packages/server/src/aireq/identity.js";
import { applyWorkflowAction, settleDocumentReview } from "../../packages/server/src/aireq/workflow.js";
import { startServiceLogs } from "../../packages/server/src/production/service-logs.js";
import { seedAnonymousAllowlist } from "../anonymous-allowlist.js";

it("项目交接真实排队：固定受理目录，在前一轮传输完成后读取最新正文", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-handoff-"));
  const cloudDragonDb = join(root, "clouddragon.sqlite");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DB", cloudDragonDb);
  vi.stubEnv("ZCODE_EMBEDDED_CLOUDDRAGON", "0");
  seedAnonymousAllowlist(join(root, "yellow"));
  const store = openProduction("yellow", join(root, "yellow"), join(root, "exchange"));
  const firstTransfer = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const published: RequirementListSnapshot[] = [];
  const receipt: AIReqRequirementListSyncReceipt = {
    status: "completed",
    projectCount: 1,
    count: 1,
    documentCount: 1,
  };
  const service = new AIReqService({
    async publish(snapshot) {
      published.push(snapshot);
      if (published.length === 1) {
        firstTransfer.resolve();
        await release.promise;
      }
      return receipt;
    },
  });
  const target = { projectId: "gmocklander", irId: "IR20990101000011" };
  const draftOnly = { projectId: "gmocklander", irId: "IR20990101000012" };
  const identity = { employeeId: "e12345678", clientId: "queued-handoff-test" };
  const earlierPage = {};
  const queuedPage = {};
  const workDirectory = join(root, "project");
  const documentPath = join(workDirectory, "docs", "areq", target.irId, "requirements.md");
  const earlierBody = "# 排队前正文\n";
  const currentBody = "# 排队期间保存的正文\n";
  const refreshedDescription = "排队期间刷新的云龙描述";
  const readEntry = (snapshot: RequirementListSnapshot, ref = target) =>
    snapshot.projects
      .find(({ projectId }) => projectId === ref.projectId)
      ?.requirements.find(({ source }) => source.businessNo === ref.irId);
  const pending: Promise<AIReqRequirementListSyncReceipt>[] = [];
  const administrator = { ...identity, employeeId: AIREQ_ROLE_ADMINISTRATOR };
  try {
    await service.bootstrap(identity, earlierPage);
    await service.bootstrap(identity, queuedPage);
    const original = await service.call(identity, "readRequirementDetails", [target], queuedPage);
    expect(original.description).not.toBe(refreshedDescription);
    // 保留升级前的历史记录，但为当前项目配置目录不应再给红区队列新增记录。
    const legacy = { projectId: "retired-project", irId: "IR20990101000001" };
    const legacyKey = JSON.stringify([legacy.projectId, legacy.irId]);
    store.set(sharedPublicationPrefix + legacyKey, legacy);
    await service.call(
      administrator,
      "projects.saveRepository",
      [
        {
          projectId: target.projectId,
          workDirectory,
          repositoryUrl: "",
          defaultBranch: "",
          expectedRevision: 0,
          operationId: "configure-handoff-project",
        },
      ],
      queuedPage,
    );
    expect(store.entries(sharedPublicationPrefix)).toEqual([[legacyKey, legacy]]);
    async function addRole(role: "testing" | "development") {
      const { view } = await service.call(administrator, "readWorkflow", [target], queuedPage);
      await service.call(
        administrator,
        "command",
        [
          {
            type: "addProjectRoleMember",
            projectId: target.projectId,
            employeeId: identity.employeeId,
            role,
            operationId: `grant-handoff-${role}`,
          },
          {},
          view.revision,
        ],
        queuedPage,
      );
    }
    const edit = { field: "name", value: "测试成员更新需求标题", format: "text" } as const;
    const denied = "此操作需要当前项目的开发或测试角色。";
    await expect(
      service.call(identity, "requirements.editableFields", [target], queuedPage),
    ).rejects.toThrow(denied);
    await expect(
      service.call(
        identity,
        "requirements.editField",
        [target, { ...edit, expected: null }],
        queuedPage,
      ),
    ).rejects.toThrow(denied);
    await addRole("testing");
    const fields = await service.call(
      identity,
      "requirements.editableFields",
      [target],
      queuedPage,
    );
    const name = fields.find(({ field }) => field === "name");
    expect(name).toBeDefined();
    const edited = await service.call(
      identity,
      "requirements.editField",
      [target, { ...edit, expected: name?.value }],
      queuedPage,
    );
    expect(edited.status).toBe("confirmed");
    await expect(
      service.call(
        identity,
        "requirements.editField",
        [
          { projectId: "gmockdev01", irId: "IR20990101000001" },
          { ...edit, expected: null },
        ],
        queuedPage,
      ),
    ).rejects.toThrow(denied);
    const permissionError = "只有开发成员可以执行此操作。";
    await expect(service.call(identity, "proposals.syncToRedZone", [], queuedPage)).rejects.toThrow(
      permissionError,
    );
    await expect(
      service.call(
        identity,
        "requirementComments.addDocumentPart",
        [target, { version: 1, batchId: "no-permission", part: 1 }],
        queuedPage,
      ),
    ).rejects.toThrow(permissionError);
    expect(published).toHaveLength(0);
    await addRole("development");

    await mkdir(dirname(documentPath), { recursive: true });
    await writeFile(documentPath, earlierBody);
    // 交接只使用定版快照：先确认 V1，排队期间保存的 V2 草稿不得进入交接包。
    const validation = await service.call(
      identity,
      "validateDocumentVersion",
      [target],
      queuedPage,
    );
    expect(validation.issues).toEqual([]);
    await service.call(
      identity,
      "command",
      [
        {
          type: "confirmDocumentVersion",
          ...target,
          snapshot: validation.snapshot,
          operationId: "confirm-handoff-v1",
        },
        {},
        0,
      ],
      queuedPage,
    );

    pending.push(service.call(identity, "proposals.syncToRedZone", [], earlierPage));
    await Promise.race([
      firstTransfer.promise,
      pending[0]!.then(() => {
        throw new Error("第一轮没有进入传输端口。");
      }),
    ]);
    pending.push(service.call(identity, "proposals.syncToRedZone", [], queuedPage));
    await promisify(execFile)(
      process.execPath,
      [
        "scripts/mock-clouddragon/cli.mjs",
        "--project",
        target.projectId,
        "ir",
        "update",
        target.irId,
        "--domain",
        "900007",
        "--description",
        refreshedDescription,
      ],
      { env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: cloudDragonDb } },
    );
    await writeFile(documentPath, currentBody);
    // 目录缓存窗口未在源码中导出，固定等待会在慢机器上假失败；轮询到服务端事实为止。
    const refreshed = await (async () => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        await service.call(
          identity,
          "projects.refreshSnapshot",
          [{ projectId: target.projectId }],
          queuedPage,
        );
        const details = await service.call(
          identity,
          "readRequirementDetails",
          [target],
          queuedPage,
        );
        if (details.description === refreshedDescription) return details;
        if (Date.now() >= deadline) throw new Error("ST 超时：目录刷新未越过缓存窗口");
        await setTimeout(100);
      }
    })();
    expect(refreshed.description).toBe(refreshedDescription);
    expect(published).toHaveLength(1);

    release.resolve();
    expect(await Promise.all(pending)).toEqual([receipt, receipt]);
    expect(published.map((snapshot) => readEntry(snapshot)?.source.description)).toEqual([
      original.description,
      original.description,
    ]);
    // 排队期间写入的草稿不得取代同一快照的 V1 正文和来源信息。
    expect(published.map((snapshot) => readEntry(snapshot)?.requirementsMarkdown)).toEqual([
      earlierBody,
      earlierBody,
    ]);
    expect(published.map((snapshot) => readEntry(snapshot)?.irDocument)).toEqual([
      expect.objectContaining({
        version: 1,
        lastConfirmedVersion: 1,
        updatedAt: expect.any(String),
      }),
      expect.objectContaining({
        version: 1,
        lastConfirmedVersion: 1,
        updatedAt: expect.any(String),
      }),
    ]);
    // 只有草稿、没有定版记录的 IR 只交接云龙字段。
    expect(
      published.every((snapshot) => readEntry(snapshot, draftOnly)?.requirementsMarkdown === undefined),
    ).toBe(true);

    // 真实 SQLite 写入和目录故障不能改动回执或工作流；诊断不能依赖 debug。
    const failedDirectory = join(root, "private-directory-diagnostic");
    await mkdir(failedDirectory);
    await writeFile(join(failedDirectory, "docs"), "private-directory-contents");
    const saveOperationId = randomUUID();
    const saveCommitOperationId = randomUUID();
    const confirmOperationId = randomUUID();
    const reviewOperationId = randomUUID();
    const settlementOperationId = randomUUID();
    const secret = "private-trigger-diagnostic";
    const faultValidation = await service.call(identity, "validateDocumentVersion", [target], queuedPage);
    const faultConfirm = {
      type: "confirmDocumentVersion" as const,
      ...target,
      snapshot: faultValidation.snapshot,
      operationId: confirmOperationId,
    };
    const faultReview = {
      type: "reviewDocuments" as const,
      ...target,
      agent: "requirements" as const,
      operationId: reviewOperationId,
    };
    const stopLogs = startServiceLogs(root);
    try {
      await expect(service.call(administrator, "projects.saveRepository", [{
        projectId: target.projectId, workDirectory: failedDirectory, repositoryUrl: "",
        defaultBranch: "", expectedRevision: 1, operationId: saveOperationId,
      }], queuedPage)).rejects.toThrow("项目目录已被文件或软链接占用");
      const oldWorkflow = store.get("workflow");
      const oldSettings = store.get("repositories");
      store.db.exec(`CREATE TRIGGER reject_business_receipt BEFORE INSERT ON records
        WHEN NEW.name LIKE 'command-receipt:%' OR NEW.name LIKE 'repository-receipt:%'
        BEGIN SELECT RAISE(ABORT, '${secret}'); END`);
      try {
        await expect(service.call(administrator, "projects.saveRepository", [{
          projectId: target.projectId, workDirectory: join(root, "private-uncommitted-directory"),
          repositoryUrl: "", defaultBranch: "", expectedRevision: 1, operationId: saveCommitOperationId,
        }], queuedPage)).rejects.toThrow(secret);
        expect(store.get("repositories")).toEqual(oldSettings);
        await expect(service.call(identity, "command", [faultConfirm, {}, 0], queuedPage))
          .rejects.toThrow(secret);
        await expect(service.call(identity, "command", [faultReview, {}, 0], queuedPage))
          .rejects.toThrow(secret);
        expect(store.get("workflow")).toEqual(oldWorkflow);
      } finally {
        store.db.exec("DROP TRIGGER reject_business_receipt");
      }

      // 直接结算真实登记记录，验证事务失败，不启动模型或替换原生执行器。
      const { review } = withAIReqIdentity(identity, () =>
        applyWorkflowAction({ ...faultReview, operationId: settlementOperationId }, {}),
      );
      expect(review).toBeDefined();
      const registered = store.get("workflow");
      store.db.exec(`CREATE TRIGGER reject_settlement BEFORE INSERT ON records
        WHEN NEW.name = 'workflow'
        BEGIN SELECT RAISE(ABORT, '${secret}'); END`);
      try {
        expect(() => settleDocumentReview(review!, "completed", "private-review-report", settlementOperationId))
          .toThrow(secret);
        expect(store.get("workflow")).toEqual(registered);
      } finally {
        store.db.exec("DROP TRIGGER reject_settlement");
      }
      settleDocumentReview(review!, "failed", "", settlementOperationId);
    } finally {
      stopLogs?.();
    }
    const warnings = await readFile(join(root, "logs", "warn_aireq.log"), "utf8");
    const errors = await readFile(join(root, "logs", "error_aireq.log"), "utf8");
    const warningLines = warnings.split("\n");
    expect(warningLines.find((line) => line.includes(saveOperationId)))
      .toMatch(/projects\.saveRepository.*prepare-directory.*directory-occupied/);
    expect(warningLines.find((line) => line.includes(saveCommitOperationId)))
      .toMatch(/projects\.saveRepository.*commit.*SQLITE_CONSTRAINT/);
    expect(warningLines.find((line) => line.includes(confirmOperationId)))
      .toMatch(/confirmDocumentVersion.*commit.*SQLITE_CONSTRAINT/);
    expect(warningLines.find((line) => line.includes(reviewOperationId)))
      .toMatch(/reviewDocuments.*commit.*SQLITE_CONSTRAINT/);
    expect(errors.split("\n").find((line) => line.includes(settlementOperationId)))
      .toMatch(/settleDocumentReview.*commit.*SQLITE_CONSTRAINT/);
    for (const value of [
      secret, identity.employeeId, administrator.employeeId, "private-directory-diagnostic",
      "private-uncommitted-directory", "private-directory-contents", "private-review-report", currentBody.trim(),
    ]) {
      expect(warnings + errors).not.toContain(value);
    }

    // 等待结束后 V2 定版，下一次交接才取到新定版正文。
    const nextValidation = await service.call(
      identity,
      "validateDocumentVersion",
      [target],
      queuedPage,
    );
    expect(nextValidation.issues).toEqual([]);
    await service.call(
      identity,
      "command",
      [
        {
          type: "confirmDocumentVersion",
          ...target,
          snapshot: nextValidation.snapshot,
          operationId: confirmOperationId,
        },
        {},
        0,
      ],
      queuedPage,
    );
    await service.call(identity, "proposals.syncToRedZone", [], queuedPage);
    expect(readEntry(published.at(-1)!)?.requirementsMarkdown).toBe(currentBody);
    expect(readEntry(published.at(-1)!)?.irDocument).toMatchObject({
      version: 2,
      lastConfirmedVersion: 2,
    });
  } finally {
    release.resolve();
    await Promise.allSettled(pending);
    store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
