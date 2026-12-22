import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { aireqMaterialPath } from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it } from "bun:test";
import { fileTransfer } from "../../../packages/server/src/aireq/handoff-sender.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { sharedPublicationPrefix } from "../../../packages/server/src/aireq/project-files.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { readCatalogue } from "../../../packages/server/src/aireq/workflow.js";
import {
  ADMIN,
  createHarness,
  DEV,
  IR,
  OUTSIDER,
  PROJECT,
  PROJECT_NAME,
  REQUIREMENTS_PATH,
  type Harness,
} from "../server-workflow/harness.js";

const target = { projectId: PROJECT, irId: IR };

function seedReceivedCatalogue(store: ProductionStore): void {
  store.set("received-catalogue", {
    sequence: 1,
    digest: "0".repeat(64),
    projects: [
      {
        id: PROJECT,
        name: PROJECT_NAME,
        requirements: [
          {
            source: {
              businessNo: IR,
              name: "交接需求",
              description: "",
              creator: "",
              submitter: "",
              createDate: "",
              domain: "1",
            },
          },
        ],
      },
    ],
  });
}

let harness: Harness;
let service: AIReqService;

beforeAll(async () => {
  harness = await createHarness({ zone: "red", extraSeed: seedReceivedCatalogue });
  service = new AIReqService({
    publish: async () => ({
      status: "confirmed" as const,
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
});

afterAll(async () => {
  await service.stopHandoff();
  await harness.cleanup();
});

it("bootstrap 红区能力只开放项目仓库配置", async () => {
  const boot = await service.bootstrap(ADMIN, {});
  expect(boot.capabilities).toEqual({
    workflowCommands: [
      "addProjectRoleMember",
      "removeProjectRoleMember",
      "reviewDocuments",
      "confirmDocumentVersion",
    ],
    canSendToRedZone: false,
    canAccessCloudComments: false,
    canEditCloudRequirements: false,
    canDeleteCloudRequirements: false,
    canConfigureProjectRepository: true,
  });
  expect(boot.projects.workspaces[PROJECT]).toMatchObject({
    path: `/aireq/projects/${PROJECT}`,
    kind: "proposal",
  });
});

it("红区 IR 字段编辑/图片/评论一切云龙路径在触达目录前被拒", async () => {
  const edit = { field: "name", value: "新标题", format: "text" as const, expected: "交接需求" };
  await expect(service.call(DEV, "requirements.editableFields", [target], {})).rejects.toThrow(
    "红区 IR 字段来自交接，只能查看。",
  );
  // 进行中的编辑标记在失败后释放，第二次得到同一业务拒绝而不是“正在保存”。
  await expect(service.call(DEV, "requirements.editField", [target, edit], {})).rejects.toThrow(
    "红区 IR 字段来自交接，只能查看。",
  );
  await expect(service.call(DEV, "requirements.editField", [target, edit], {})).rejects.toThrow(
    "红区 IR 字段来自交接，只能查看。",
  );
  await expect(
    service.call(DEV, "readRequirementImage", [target, "https://example.com/images/a.png"], {}),
  ).rejects.toThrow("红区不连接云龙。");
  await expect(service.call(DEV, "requirementComments.list", [target], {})).rejects.toThrow(
    "红区不连接云龙评论。",
  );
  await expect(service.call(DEV, "requirementComments.add", [target, "评论"], {})).rejects.toThrow(
    "红区不连接云龙评论。",
  );
  await expect(
    service.call(
      DEV,
      "requirementComments.addDocumentPart",
      [target, { version: 1, batchId: "red-batch", part: 1 }],
      {},
    ),
  ).rejects.toThrow("红区不连接云龙评论。");
  await expect(service.call(DEV, "requirementComments.delete", [target, "c1"], {})).rejects.toThrow(
    "红区不连接云龙评论。",
  );
});

it("红区需求创建/删除被拒，开发权限也不能在红区发送交接包", async () => {
  await expect(
    service.call(
      DEV,
      "requirements.create",
      [{ projectId: PROJECT, domainId: "1", title: "新建", operationId: "red-create" }],
      {},
    ),
  ).rejects.toThrow("红区只能查看交接的需求。");
  await expect(
    service.call(DEV, "requirements.delete", [{ ...target, operationId: "red-delete" }], {}),
  ).rejects.toThrow("红区只能查看交接的需求。");

  await expect(service.call(OUTSIDER, "proposals.syncToRedZone", [], {})).rejects.toThrow(
    "只有开发成员可以执行此操作。",
  );
  await expect(service.call(ADMIN, "proposals.syncToRedZone", [], {})).rejects.toThrow(
    "只允许黄区向红区发送交接包。",
  );
});

it("共享投递队列不可读时目录读取明确失败，清除坏记录后恢复", async () => {
  const corruptKey = `${sharedPublicationPrefix}corrupt-${IR}`;
  harness.store.db
    .query("INSERT INTO records VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value")
    .run(corruptKey, "{bad json");
  try {
    await expect(readCatalogue(true)).rejects.toThrow(SyntaxError);
  } finally {
    harness.store.db.query("DELETE FROM records WHERE name=?").run(corruptKey);
  }
  const catalogue = await readCatalogue(true);
  expect(catalogue.projects.map(({ id }) => id)).toContain(PROJECT);
  expect(catalogue.details.get(PROJECT)?.has(IR)).toBe(true);
});

it("红区切换工作目录后仅补投已导入的定版正文，重复回执不覆盖本地修订", async () => {
  const content = "# 交接需求\n\n定版正文。\n";
  const draftId = "IR900199";
  const source = {
    businessNo: IR,
    name: "已定版需求",
    description: "",
    creator: "",
    submitter: "",
    createDate: "2099-01-01",
    domain: "1",
  };
  const sender = new ProductionStore(
    "yellow",
    join(harness.root, "sender"),
    harness.store.exchange,
  );
  try {
    sender.set("outgoing-sequence", 1);
    await fileTransfer(sender).publish({
      projects: [
        {
          projectId: PROJECT,
          projectName: PROJECT_NAME,
          requirements: [
            {
              source,
              requirementsMarkdown: content,
              irDocument: {
                version: 1,
                lastConfirmedVersion: 1,
                updatedAt: "2099-01-01T00:00:00.000Z",
              },
            },
            { source: { ...source, businessNo: draftId, name: "无定版需求" } },
          ],
        },
      ],
    });
  } finally {
    sender.db.close();
  }

  const page = {};
  const received = await service.call(
    ADMIN,
    "projects.refreshSnapshot",
    [{ projectId: PROJECT }],
    page,
  );
  expect(received.view.requirements.map(({ id }) => id)).toEqual([IR, draftId]);
  await expect(readFile(join(harness.workspace, REQUIREMENTS_PATH), "utf8")).resolves.toBe(content);

  const workDirectory = join(harness.root, "relocated");
  const save = {
    projectId: PROJECT,
    workDirectory,
    repositoryUrl: "https://example.com/team/repo.git",
    defaultBranch: "main",
    expectedRevision: 1,
    operationId: "relocate-imported-project",
  };
  await expect(service.call(ADMIN, "projects.saveRepository", [save], page)).resolves.toBeNull();
  const movedPath = join(workDirectory, REQUIREMENTS_PATH);
  await expect(readFile(movedPath, "utf8")).resolves.toBe(content);
  await expect(
    readFile(join(workDirectory, aireqMaterialPath(draftId, "requirements.md")), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });

  await writeFile(movedPath, "# 本地修订\n");
  await expect(service.call(ADMIN, "projects.saveRepository", [save], {})).resolves.toBeNull();
  await expect(readFile(movedPath, "utf8")).resolves.toBe("# 本地修订\n");
});
