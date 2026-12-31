import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "bun:test";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { createTransferPackage, transferPackageFilename } from "../../../packages/server/src/aireq/file-exchange.js";

const projectId = "project";
const irId = "IR900005";

async function boot(root: string, zone: "yellow" | "red", development = false) {
  // 各次开库模拟独立服务进程，不能静态复用生产数据库单例。
  vi.resetModules();
  const workflow = await import("../../../packages/server/src/aireq/workflow.js");
  const settings = await import("../../../packages/server/src/aireq/project-settings.js");
  const { openProduction } = await import("../../../packages/server/src/aireq/production-store.js");
  const store = openProduction(zone, join(root, zone, development ? "data" : ""), join(root, "exchange"), root);
  settings.syncProjectNames([{ id: projectId, name: "项目" }, { id: "other", name: "其他项目" }]);
  const save = (workDirectory: string, receipt?: () => void, id = projectId) => settings.saveProjectRepository({
    projectId: id, operationId: "save", workDirectory,
    repositoryUrl: zone === "red" ? "https://example.invalid/test.git" : "",
    defaultBranch: zone === "red" ? "main" : "",
    expectedRevision: settings.readProjectSetting(id)!.revision,
  }, workflow.readImportedProjectRequirementIds, receipt, () => {});
  return { store, save, workflow };
}

it("家庭两区并发保存按真实目录互斥，回执失败回滚，停机后仍保护祖孙和链接路径", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-claims-")));
  const work = join(root, "group", "repo");
  const alias = join(root, "alias");
  const yellow = await boot(root, "yellow", true);
  let redStore: ProductionStore | undefined;
  try {
    await mkdir(work, { recursive: true });
    await symlink(work, alias, "junction");
    await yellow.save(work);
    const red = await boot(root, "red", true);
    redStore = red.store;
    for (const path of [work, alias, dirname(work), join(alias, "child")])
      await expect(red.save(path)).rejects.toThrow("另一区");
    const next = join(root, "next");
    await expect(yellow.save(next, () => { throw new Error("回执失败"); })).rejects.toThrow("回执失败");
    await red.save(next);
    const contested = join(root, "contested");
    const results = await Promise.allSettled([yellow.save(contested), red.save(contested)]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const winner = results[0]!.status === "fulfilled" ? yellow : red;
    const loser = winner === yellow ? red : yellow;
    winner.store.db.close();
    await expect(loser.save(contested)).rejects.toThrow("另一区");
  } finally {
    yellow.store.db.close();
    redStore?.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("迁移旧重叠配置时首次接纳和重启补投不覆盖黄稿，改配独立目录后才投递", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-migrate-")));
  const work = join(root, "old");
  const file = join("docs", "areq", irId, "requirements.md");
  const exchange = join(root, "exchange");
  const draft = "# 黄区 V2 草稿";
  const confirmed = "# 正式 V1";
  let redStore: ProductionStore | undefined;
  try {
    await mkdir(dirname(join(work, file)), { recursive: true });
    await writeFile(join(work, file), draft);
    for (const zone of ["yellow", "red"] as const) {
      const seed = new ProductionStore(zone, join(root, zone), exchange);
      seed.set("repositories", [[projectId, { revision: 1, storageDirectory: work, workDirectory: work }]]);
      seed.db.close();
    }
    const packet = createTransferPackage({ projects: [{ projectId, projectName: "项目", requirements: [{
      source: { businessNo: irId, name: "需求", description: "", domain: "1", creator: "", submitter: "", createDate: "" },
      requirementsMarkdown: confirmed,
      irDocument: { version: 1, lastConfirmedVersion: 1, updatedAt: "2099-01-01T00:00:00Z" },
    }] }] }, 1, "manual");
    await writeFile(join(exchange, transferPackageFilename(packet)), JSON.stringify(packet));
    const first = await boot(root, "red");
    redStore = first.store;
    await first.workflow.readCatalogue(true);
    expect(await readFile(join(work, file), "utf8")).toBe(draft);
    expect(first.workflow.readRedHandoffStatus().pendingProjectReasons?.[projectId]).toContain("重叠");
    redStore.db.close();
    // 黄区重开时 A 也被隔离。保存 B 不得释放 A 的占用，否则红区重开后会覆盖原黄稿。
    const yellow = await boot(root, "yellow");
    try {
      await yellow.save(join(root, "other-project"), undefined, "other");
    } finally {
      yellow.store.db.close();
    }
    const red = await boot(root, "red");
    redStore = red.store;
    await red.workflow.readCatalogue(true);
    expect(await readFile(join(work, file), "utf8")).toBe(draft);
    expect(red.workflow.readRedHandoffStatus().pendingProjectReasons?.[projectId]).toContain("重叠");
    const independent = join(root, "red-work");
    await red.save(independent);
    await mkdir(join(independent, file), { recursive: true });
    await red.workflow.readCatalogue(true);
    expect(red.workflow.readRedHandoffStatus().pendingProjectReasons?.[projectId]).toContain("写入失败");
    let notifications = 0;
    const listener = red.workflow.workflowChanges.event(() => { notifications++; });
    try {
      await red.workflow.readCatalogue(true);
      expect(notifications).toBe(0);
      await rm(join(independent, file), { recursive: true });
      await red.workflow.readCatalogue(true);
      expect(notifications).toBe(1);
    } finally {
      listener.dispose();
    }
    expect(await readFile(join(independent, file), "utf8")).toBe(confirmed);
    expect(red.workflow.readRedHandoffStatus().pendingProjects).toEqual([]);
    expect(await readFile(join(work, file), "utf8")).toBe(draft);
  } finally {
    redStore?.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
