import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "bun:test";
import {
  AIREQ_ROLE_ADMINISTRATOR,
  type AIReqRequirementListSyncReceipt,
} from "@zcode/services/aireq";
import { fileTransfer } from "../../packages/server/src/aireq/handoff-sender.js";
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
  const secondConfirmationTransfer = Promise.withResolvers<void>();
  const releaseSecondConfirmation = Promise.withResolvers<void>();
  const fourthVersionTransfer = Promise.withResolvers<AIReqRequirementListSyncReceipt>();
  const failedTimerTransfer = Promise.withResolvers<AIReqRequirementListSyncReceipt>();
  const retriedTimerTransfer = Promise.withResolvers<AIReqRequirementListSyncReceipt>();
  const transfer = fileTransfer(store);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const service = new AIReqService({
    async publish(snapshot, options) {
      const attempt = published.push(snapshot);
      if (attempt === 1) {
        firstTransfer.resolve();
        await release.promise;
      } else if (attempt === 3) {
        secondConfirmationTransfer.resolve();
        await releaseSecondConfirmation.promise;
      }
      if (attempt === 3 || attempt === 5) {
        const offline = join(root, "offline-exchange");
        await rename(store.exchange, offline);
        let receipt: AIReqRequirementListSyncReceipt;
        try {
          receipt = await transfer.publish(snapshot, options);
        } finally {
          await rename(offline, store.exchange);
        }
        if (attempt === 5) failedTimerTransfer.resolve(receipt);
        return receipt;
      }
      const receipt = await transfer.publish(snapshot, options);
      if (attempt === 4) fourthVersionTransfer.resolve(receipt);
      if (attempt === 6) retriedTimerTransfer.resolve(receipt);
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
  const updateDescription = (description: string) => promisify(execFile)(
    process.execPath,
    ["scripts/mock-clouddragon/cli.mjs", "--project", target.projectId,
      "ir", "update", target.irId, "--domain", "900007", "--description", description],
    { env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: cloudDragonDb } },
  );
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
    // 两页先对齐已编辑的标题；后续只刷新页面而未交接时，排队请求仍使用受理时的描述。
    await service.call(identity, "projects.refreshSnapshot", [{ projectId: target.projectId }], earlierPage);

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
    const confirmation = {
      type: "confirmDocumentVersion",
      ...target,
      snapshot: validation.snapshot,
      operationId: "confirm-handoff-v1",
    } as const;
    const confirmed = await service.call(identity, "command", [confirmation, {}, 0], queuedPage);
    // 在第一笔手动请求之前，成功事务已经唤醒真实队列。
    await firstTransfer.promise;
    expect(readEntry(published[0]!)?.requirementsMarkdown).toBe(earlierBody);
    await expect(service.call(identity, "command", [confirmation, {}, 0], queuedPage))
      .resolves.toEqual(confirmed);
    pending.push(service.call(identity, "proposals.syncToRedZone", [], earlierPage));
    await updateDescription(refreshedDescription);
    await writeFile(documentPath, currentBody);
    await service.call(identity, "projects.refreshSnapshot", [{ projectId: target.projectId }], earlierPage);
    const refreshed = await service.call(identity, "readRequirementDetails", [target], earlierPage);
    expect(refreshed.description).toBe(refreshedDescription);
    expect(published).toHaveLength(1);

    release.resolve();
    expect(await Promise.all(pending)).toEqual([
      expect.objectContaining({ status: "confirmed", sequence: 2 }),
    ]);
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
      // 在原回执已写入之后让交接意图写入失败：定版、回执和发送必须一起回滚。
      store.db.exec(`CREATE TRIGGER reject_handoff_intent BEFORE INSERT ON records
        WHEN NEW.name = 'outgoing-intent'
        BEGIN SELECT RAISE(ABORT, '${secret}'); END`);
      try {
        await expect(service.call(identity, "command", [faultConfirm, {}, 0], queuedPage))
          .rejects.toThrow(secret);
        expect(store.get("workflow")).toEqual(oldWorkflow);
        expect(published).toHaveLength(2);
      } finally {
        store.db.exec("DROP TRIGGER reject_handoff_intent");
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
    await secondConfirmationTransfer.promise;
    expect(readEntry(published[2]!)?.requirementsMarkdown).toBe(currentBody);
    expect(readEntry(published[2]!)?.irDocument).toMatchObject({
      version: 2,
      lastConfirmedVersion: 2,
    });
    const thirdBody = "# 上一轮传输期间的定版正文\n";
    await writeFile(documentPath, thirdBody);
    const thirdValidation = await service.call(identity, "validateDocumentVersion", [target], queuedPage);
    const third = await service.call(identity, "command", [{
      ...confirmation,
      snapshot: thirdValidation.snapshot,
      operationId: "confirm-handoff-v3",
    }, {}, 0], queuedPage);
    expect(third.receipt.status).toBe("completed");
    const fourthBody = "# 合并期间最后确认的正文\n";
    await writeFile(documentPath, fourthBody);
    const fourthValidation = await service.call(identity, "validateDocumentVersion", [target], queuedPage);
    const fourth = await service.call(identity, "command", [{
      ...confirmation,
      snapshot: fourthValidation.snapshot,
      operationId: "confirm-handoff-v4",
    }, {}, 0], queuedPage);
    expect(fourth.receipt.status).toBe("completed");
    expect(published).toHaveLength(3);
    releaseSecondConfirmation.resolve();
    expect(await fourthVersionTransfer.promise).toMatchObject({ status: "confirmed", sequence: 4 });
    expect(store.get("outgoing-receipt:3")).toMatchObject({ status: "failed", sequence: 3 });
    expect(readEntry(published[3]!)).toMatchObject({
      requirementsMarkdown: fourthBody,
      irDocument: { version: 4, lastConfirmedVersion: 4 },
    });
    expect(published.map((snapshot) => readEntry(snapshot)?.irDocument?.version)).toEqual([1, 1, 2, 4]);

    // 已确认且未变化时不会发送；先改变云龙目录，再验证发送失败后下一周期自行补发。
    await updateDescription("定时检查前更新的云龙描述");
    const period = 5 * 60_000;
    await vi.advanceTimersByTimeAsync(period - 1);
    expect(published).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(await failedTimerTransfer.promise).toMatchObject({ status: "failed", sequence: 5 });

    let disconnect!: () => void;
    const firstConnection = service.bindCataloguePage(identity, "handoff-status", (close) => { disconnect = close; });
    const failed = await service.call(identity, "handoff.readStatus", [], firstConnection);
    expect(failed).toMatchObject({
      zone: "yellow", status: "failed", sequence: 5, updatedAt: expect.any(Number),
      reason: "无法写入交接包。",
    });
    disconnect();
    let disconnectAgain!: () => void;
    const reconnected = service.bindCataloguePage(identity, "handoff-status", (close) => { disconnectAgain = close; });
    try {
      await expect(service.call(identity, "handoff.readStatus", [], reconnected)).resolves.toEqual(failed);
      expect(published).toHaveLength(5);
      await vi.advanceTimersByTimeAsync(period);
      expect(await retriedTimerTransfer.promise).toMatchObject({ status: "confirmed", sequence: 6 });
      await expect(service.call(identity, "handoff.readStatus", [], reconnected)).resolves.toMatchObject({
        zone: "yellow", status: "confirmed", sequence: 6, documentCount: 1,
      });
      expect(readEntry(published[5]!)).toMatchObject({
        requirementsMarkdown: fourthBody,
        irDocument: { version: 4, lastConfirmedVersion: 4 },
      });
    } finally {
      disconnectAgain();
    }

    // IR 集合未变，旧页也不能回退已经交接的描述。
    await expect(service.call(identity, "proposals.syncToRedZone", [], earlierPage))
      .rejects.toThrow("较新的完整目录已交接，请刷新项目后重试全量同步。");
    expect(published).toHaveLength(6);

    // 在旧页面仍有 IR 时，从更新的完整目录交接删除，再禁止旧页面把 IR 送回。
    await promisify(execFile)(
      process.execPath,
      ["scripts/mock-clouddragon/cli.mjs", "--project", target.projectId,
        "ir", "delete", draftOnly.irId, "--domain", "900007"],
      { env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: cloudDragonDb } },
    );
    await service.call(identity, "projects.refreshSnapshot", [{ projectId: target.projectId }], earlierPage);
    await service.call(identity, "proposals.syncToRedZone", [], earlierPage);
    expect(readEntry(published[6]!, draftOnly)).toBeUndefined();
    await expect(service.call(identity, "proposals.syncToRedZone", [], queuedPage))
      .rejects.toThrow("较新的完整目录已交接，请刷新项目后重试全量同步。");
    expect(published).toHaveLength(7);

    // 停止接受新传输后留下定版意图，新服务启动无需浏览器操作就恢复。
    service.pauseHandoff();
    const fifthBody = "# 恢复后应发送的定版正文\n";
    await writeFile(documentPath, fifthBody);
    const fifthValidation = await service.call(identity, "validateDocumentVersion", [target], earlierPage);
    await service.call(identity, "command", [{
      ...confirmation,
      snapshot: fifthValidation.snapshot,
      operationId: "confirm-handoff-v5",
    }, {}, 0], earlierPage);
    await service.stopHandoff();
    expect(published).toHaveLength(7);
    const restarted = new AIReqService({
      publish(snapshot, options) {
        published.push(snapshot);
        return transfer.publish(snapshot, options);
      },
    });
    await restarted.stopHandoff();
    expect(published).toHaveLength(8);
    expect(readEntry(published[7]!)?.requirementsMarkdown).toBe(fifthBody);
  } finally {
    release.resolve();
    releaseSecondConfirmation.resolve();
    await Promise.allSettled(pending);
    await service.stopHandoff(true);
    store.db.close();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
