import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { digestValue } from "../../packages/server/src/aireq/content-digest.js";
import {
  catalogueFromTransfer,
  writeAcceptedTransfer,
  type TransferPackage,
} from "../../packages/server/src/aireq/file-exchange.js";
import {
  queueSharedDocument,
  sharedPublicationPrefix,
} from "../../packages/server/src/aireq/project-files.js";
import {
  openProduction,
  ProductionStore,
} from "../../packages/server/src/aireq/production-store.js";
import { readCatalogue, startRedZoneImport } from "../../packages/server/src/aireq/workflow.js";

// 用真实 SQLite 和文件验证恢复及重试；两区交接由 test/st/project-workspace.test.ts 验证。
it("红区启动先恢复接纳来源，投递失败可在刷新时重试，且只有成功项出队", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-red-queue-"));
  const redRoot = join(root, "red");
  const exchange = join(root, "exchange");
  const storage = join(root, "storage");
  const noDir = { projectId: "project-no-dir", irId: "IR900001" };
  const noBody = { projectId: "project-no-body", irId: "IR900002" };
  const ready = { projectId: "project-ready", irId: "IR900003" };
  const blocked = { projectId: ready.projectId, irId: "IR900004" };
  const body = "# 已接纳正文\n";
  // 用目录占住输出文件路径，稳定触发写入失败，不依赖平台权限。
  const blockedPath = join(storage, "docs", "areq", blocked.irId, "requirements.md");
  await mkdir(blockedPath, { recursive: true });

  const bootstrap = new ProductionStore("red", redRoot, exchange);
  try {
    // 完整持久化已接纳事务：缺 workflow 时旧钩子会提前返回，打不到过早投递路径。
    bootstrap.set("workflow", {
      revision: 1,
      projects: [],
      projectRoleMembers: [],
      requirements: [],
    });
    queueSharedDocument(bootstrap, noDir.projectId, noDir.irId);
    queueSharedDocument(bootstrap, noBody.projectId, noBody.irId);
    queueSharedDocument(bootstrap, ready.projectId, ready.irId);
    queueSharedDocument(bootstrap, blocked.projectId, blocked.irId);
    const repository = {
      revision: 0,
      repositoryUrl: "",
      defaultBranch: "",
      workDirectory: storage,
      storageDirectory: storage,
    };
    bootstrap.set("repositories", [
      [noBody.projectId, repository],
      [ready.projectId, repository],
    ]);
    // noDir 有正文但无目录；noBody 有目录但无正文；ready 两项齐全。
    const source = (irId: string) => ({
      businessNo: irId,
      name: "需求",
      description: "交接描述",
      creator: "e12345678",
      submitter: "e12345678",
      createDate: "2026-01-01",
      domain: "1",
    });
    const packet: TransferPackage = {
      data: {
        format: 2,
        sequence: 1,
        projects: [
          {
            id: noDir.projectId,
            name: "无目录项目",
            requirements: [{ source: source(noDir.irId), markdown: body }],
          },
          {
            id: ready.projectId,
            name: "项目",
            requirements: [
              { source: source(ready.irId), markdown: body },
              { source: source(blocked.irId), markdown: body },
            ],
          },
        ],
      },
      digest: "",
    };
    packet.digest = digestValue(packet.data);
    writeAcceptedTransfer(bootstrap, packet);
    bootstrap.set("received-catalogue", catalogueFromTransfer(packet));
  } finally {
    bootstrap.db.close();
  }

  const store = openProduction("red", redRoot, exchange);
  let stop: (() => void) | undefined;
  try {
    stop = startRedZoneImport(store);
    const queued = () =>
      new Set(store.entries<typeof noDir>(sharedPublicationPrefix).map(([key]) => key));
    const retained = [
      JSON.stringify([noDir.projectId, noDir.irId]),
      JSON.stringify([noBody.projectId, noBody.irId]),
    ];
    expect(queued()).toEqual(
      new Set([...retained, JSON.stringify([blocked.projectId, blocked.irId])]),
    );
    expect(readFileSync(join(storage, "docs", "areq", ready.irId, "requirements.md"), "utf8")).toBe(
      body,
    );
    await rmdir(blockedPath);
    await readCatalogue(true);
    expect(readFileSync(blockedPath, "utf8")).toBe(body);
    expect(queued()).toEqual(new Set(retained));
  } finally {
    stop?.();
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
