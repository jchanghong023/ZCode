import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  const identity = { employeeId: "e12345678", clientId: "queued-handoff-test" };
  const earlierPage = {};
  const queuedPage = {};
  const workDirectory = join(root, "project");
  const documentPath = join(workDirectory, "docs", "areq", target.irId, "requirements.md");
  const earlierBody = "# 排队前正文\n";
  const currentBody = "# 排队期间保存的正文\n";
  const refreshedDescription = "排队期间刷新的云龙描述";
  const readEntry = (snapshot: RequirementListSnapshot) =>
    snapshot.projects
      .find(({ projectId }) => projectId === target.projectId)
      ?.requirements.find(({ source }) => source.businessNo === target.irId);
  const pending: Promise<AIReqRequirementListSyncReceipt>[] = [];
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
      identity,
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
    const administrator = { ...identity, employeeId: AIREQ_ROLE_ADMINISTRATOR };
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
        [target, "不应发送"],
        queuedPage,
      ),
    ).rejects.toThrow(permissionError);
    expect(published).toHaveLength(0);
    await addRole("development");

    await mkdir(dirname(documentPath), { recursive: true });
    await writeFile(documentPath, earlierBody);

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
    // 刷新必须跨过真实目录缓存窗口；发布闸门仍关着，与机器快慢无关。
    await setTimeout(3_000);
    await service.call(
      identity,
      "projects.refreshSnapshot",
      [{ projectId: target.projectId }],
      queuedPage,
    );
    const refreshed = await service.call(identity, "readRequirementDetails", [target], queuedPage);
    expect(refreshed.description).toBe(refreshedDescription);
    expect(published).toHaveLength(1);

    release.resolve();
    expect(await Promise.all(pending)).toEqual([receipt, receipt]);
    expect(published.map((snapshot) => readEntry(snapshot)?.source.description)).toEqual([
      original.description,
      original.description,
    ]);
    expect(published.map((snapshot) => readEntry(snapshot)?.requirementsMarkdown)).toEqual([
      earlierBody,
      currentBody,
    ]);
  } finally {
    release.resolve();
    await Promise.allSettled(pending);
    store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
