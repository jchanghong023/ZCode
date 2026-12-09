import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
import { startRedZoneImport } from "../../packages/server/src/aireq/workflow.js";

// 仅覆盖真实 SQLite 的启动钩子顺序与队列裁决；正常 HTTP/RPC 交接由 test/st/queued-handoff.test.ts 覆盖。
it("红区启动钩子先恢复接纳来源再投递：暂不可投递项保留原队列，成功投递项才清除", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-red-queue-"));
  const redRoot = join(root, "red");
  const exchange = join(root, "exchange");
  const storage = join(root, "storage");
  const noDir = { projectId: "project-no-dir", irId: "IR900001" };
  const noBody = { projectId: "project-no-body", irId: "IR900002" };
  const ready = { projectId: "project-ready", irId: "IR900003" };
  const body = "# 已接纳正文\n";
  await mkdir(join(storage, "docs", "areq"), { recursive: true });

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
            requirements: [{ source: source(ready.irId), markdown: body }],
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
      new Set(
        store.entries<typeof noDir>(sharedPublicationPrefix).map(([key]) => key),
      );
    expect(queued()).toEqual(
      new Set([
        JSON.stringify([noDir.projectId, noDir.irId]),
        JSON.stringify([noBody.projectId, noBody.irId]),
      ]),
    );
    expect(readFileSync(join(storage, "docs", "areq", ready.irId, "requirements.md"), "utf8")).toBe(
      body,
    );
  } finally {
    stop?.();
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
