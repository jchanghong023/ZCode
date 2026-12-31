import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "bun:test";
import { digestValue } from "../../../packages/server/src/aireq/content-digest.js";
import { transferPackageFilename, type TransferPackage } from "../../../packages/server/src/aireq/file-exchange.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { WorkflowState } from "../../../packages/server/src/aireq/workflow-state.js";

async function bootRed(redRoot: string, exchange: string) {
  // 动态导入隔离每次重启的接收水位和业务 owner；静态导入会复用进程内实例。
  vi.resetModules();
  const { readCatalogue, readRedHandoffStatus, startRedZoneImport } =
    await import("../../../packages/server/src/aireq/workflow.js");
  const { openProduction } = await import("../../../packages/server/src/aireq/production-store.js");
  const { startServiceLogs } = await import("../../../packages/server/src/production/service-logs.js");
  return {
    readCatalogue,
    readRedHandoffStatus,
    startRedZoneImport,
    startServiceLogs,
    store: openProduction("red", redRoot, exchange),
  };
}

const source = (businessNo: string) => ({
  businessNo,
  name: "需求",
  description: "交接描述",
  creator: "e12345678",
  submitter: "e12345678",
  createDate: "2026-01-01",
  domain: "1",
});

function requirement(irId: string, markdown: string, version: number) {
  return {
    source: source(irId), markdown,
    irDocument: { version, lastConfirmedVersion: version, updatedAt: "2026-01-01T00:00:00Z" },
  };
}

function transfer(sequence: number, projects: TransferPackage["data"]["projects"]): TransferPackage {
  const data = { format: 2 as const, sequence, projects };
  return { data, digest: digestValue(data) };
}

function inboxFile(exchange: string, packet: TransferPackage): string {
  return join(exchange, transferPackageFilename(packet));
}

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-red-queue-")));
  const redRoot = join(root, "red");
  const exchange = join(root, "exchange");
  const storage = join(root, "storage");
  await mkdir(join(storage, "docs", "areq"), { recursive: true });
  const seed = new ProductionStore("red", redRoot, exchange);
  try {
    seed.set("repositories", [["project-ready", {
      revision: 0,
      workDirectory: storage,
      storageDirectory: storage,
    }]]);
  } finally {
    seed.db.close();
  }
  return { root, redRoot, exchange, storage };
}

it.each(["before commit", "after commit"])(
  "recovers the complete staged transfer %s even after its inbox file disappears",
  async (failure) => {
    const { root, redRoot, exchange, storage } = await setup();
    const body = "# 已接纳的私有正文\n";
    const blocked = join(storage, "docs", "areq", "IR900004", "requirements.md");
    const missingProject = { id: "project-no-dir", name: "无目录", requirements: [requirement("IR900001", body, 1)] };
    const readyProject = { id: "project-ready", name: "可用", requirements: [requirement("IR900004", body, 1)] };
    const initial = transfer(1, [readyProject, missingProject]);
    const input = inboxFile(exchange, initial);
    const accepted = join(redRoot, "aireq-transfer-accepted.json");
    let boot = await bootRed(redRoot, exchange);
    try {
      await boot.readCatalogue(true);
      await mkdir(blocked, { recursive: true });
      if (failure === "before commit") {
        boot.store.db.exec(`CREATE TRIGGER reject_workflow BEFORE INSERT ON records
          WHEN NEW.name = 'workflow' BEGIN SELECT RAISE(ABORT, '交接事务失败'); END`);
      } else {
        // SQLite 可提交，同目录更名暂时失败；此时暂存包仍是恢复来源。
        await mkdir(accepted);
      }
      await writeFile(input, JSON.stringify(initial));
      await expect(boot.readCatalogue(true)).rejects.toThrow();
      expect(boot.readRedHandoffStatus()).toMatchObject({ status: "failed", sequence: 1 });
      if (failure === "before commit") boot.store.db.exec("DROP TRIGGER reject_workflow");
      else await rmdir(accepted);
      await rm(input);
      boot.store.db.close();
      boot = await bootRed(redRoot, exchange);
      const stopLogs = boot.startServiceLogs(root);
      try {
        const stop = boot.startRedZoneImport(boot.store);
        stop();
        const snapshot = await boot.readCatalogue(true);
        expect(snapshot.projects.map(({ id }) => id).sort()).toEqual(["project-no-dir", "project-ready"]);
        expect(boot.readRedHandoffStatus()).toMatchObject({
          sequence: 1, status: "accepted", projectCount: 2, count: 2, documentCount: 2,
          updatedAt: expect.any(Number), pendingProjects: ["project-no-dir", "project-ready"],
        });
        await rmdir(blocked);
        await boot.readCatalogue(true);
        expect(readFileSync(blocked, "utf8")).toBe(body);
        expect(boot.readRedHandoffStatus().pendingProjects).toEqual(["project-no-dir"]);
        expect(JSON.stringify(boot.store.db.query("SELECT value FROM records").all())).not.toContain(body.trim());
      } finally {
        stopLogs?.();
      }
      const warnings = readFileSync(join(root, "logs", "warn_aireq.log"), "utf8");
      const info = readFileSync(join(root, "logs", "info_aireq.log"), "utf8");
      expect(warnings.trimEnd().split("\n")).toHaveLength(1);
      expect(warnings).toMatch(/automatic.*sequence: 1.*write-document.*document-path-occupied/);
      expect(info).toMatch(/Transfer documents landed.*manual.*sequence: 1/);
      expect(warnings + info).not.toContain(body.trim());
      expect(warnings + info).not.toContain(storage);
    } finally {
      boot.store.db.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("同版异文与正常更新一起接纳，提交前中断后仍以原摘要判重，重启补投只取保留正文", async () => {
  const { root, redRoot, exchange, storage } = await setup();
  let boot = await bootRed(redRoot, exchange);
  const body = "# 已核对的本地依据";
  const path = join(storage, "docs", "areq", "IR900001", "requirements.md");
  const other = join(storage, "docs", "areq", "IR900002", "requirements.md");
  const packet = (sequence: number, markdown: string) => transfer(sequence, [{
    id: "project-ready", name: "项目",
    requirements: [requirement("IR900001", markdown, 2), requirement("IR900002", `# V${sequence}`, sequence)],
  }]);
  const send = (value: TransferPackage) => writeFile(inboxFile(exchange, value), JSON.stringify(value));
  const conflict = packet(2, "# 同号异文");
  try {
    await send(packet(1, body));
    await boot.readCatalogue(true);
    await rm(path);
    await mkdir(path);
    boot.store.db.exec(`CREATE TRIGGER reject_workflow BEFORE INSERT ON records
      WHEN NEW.name = 'workflow' BEGIN SELECT RAISE(ABORT, '交接事务失败'); END`);
    await send(conflict);
    await expect(boot.readCatalogue(true)).rejects.toThrow();
    boot.store.db.exec("DROP TRIGGER reject_workflow");
    await rm(inboxFile(exchange, conflict));
    boot.store.db.close();
    boot = await bootRed(redRoot, exchange);
    await boot.readCatalogue(true);
    expect(readFileSync(other, "utf8")).toBe("# V2");
    expect(boot.readRedHandoffStatus()).toMatchObject({
      acceptedSequence: 2, pendingProjects: ["project-ready"],
      basisConflicts: [{ projectId: "project-ready", irId: "IR900001", acceptedVersion: 2, incomingVersion: 2 }],
    });
    expect(JSON.stringify(boot.store.db.query("SELECT value FROM records").all())).not.toContain(body);
    boot.store.db.close();
    await rmdir(path);
    await send(conflict);
    boot = await bootRed(redRoot, exchange);
    await boot.readCatalogue(true);
    expect(readFileSync(path, "utf8")).toBe(body);
    expect(boot.readRedHandoffStatus()).toMatchObject({ status: "landed", acceptedSequence: 2 });
    await send(packet(2, body));
    await expect(boot.readCatalogue(true)).rejects.toThrow("同一交接序号的内容冲突");
    await writeFile(path, "# 意外改写");
    await send(packet(3, body));
    await boot.readCatalogue(true);
    expect(readFileSync(path, "utf8")).toBe(body);
    expect(boot.readRedHandoffStatus()).toMatchObject({ status: "landed", acceptedSequence: 3, basisConflicts: [] });
  } finally {
    boot.store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects bad and divergent packages, skips older arrivals, and keeps local work when the whole directory removes an IR", async () => {
  const { root, redRoot, exchange, storage } = await setup();
  const boot = await bootRed(redRoot, exchange);
  const irId = "IR900004";
  const otherId = "IR900005";
  const deliverable = join(storage, "docs", "areq", irId, "requirements.md");
  const otherDeliverable = join(storage, "docs", "areq", otherId, "requirements.md");
  const design = join(storage, "docs", "areq", irId, "design.md");
  const project = (requirements: TransferPackage["data"]["projects"][number]["requirements"]) =>
    ({ id: "project-ready", name: "项目", requirements });
  const send = (packet: TransferPackage) => writeFile(inboxFile(exchange, packet), JSON.stringify(packet));
  try {
    const first = transfer(1, [project([requirement(irId, "# 第一版", 1), { source: source(otherId) }])]);
    await send(first);
    const snapshot = await boot.readCatalogue(true);
    expect(snapshot.requirements.find(({ id }) => id === otherId)?.redBasis).toBeUndefined();
    expect(existsSync(otherDeliverable)).toBe(false);
    expect(boot.readRedHandoffStatus()).toMatchObject({ sequence: 1, status: "landed", documentCount: 1 });
    await writeFile(design, "red design");

    const invalid = transfer(2, [project([{
      ...requirement(irId, "# 未定版内容", 2),
      irDocument: { version: 2, lastConfirmedVersion: 1 },
    }])]);
    await send(invalid);
    await expect(boot.readCatalogue(true)).rejects.toThrow("缺失或未定版");
    expect(boot.readRedHandoffStatus()).toMatchObject({ status: "failed", sequence: 2 });
    expect(boot.readRedHandoffStatus().count).toBeUndefined();
    expect(readFileSync(deliverable, "utf8")).toBe("# 第一版");
    await rm(inboxFile(exchange, invalid));

    await mkdir(otherDeliverable, { recursive: true });
    const pending = transfer(2, [project([requirement(irId, "# 第一版", 1), requirement(otherId, "# 待补投旧正文", 1)])]);
    await send(pending);
    await boot.readCatalogue(true);
    expect(boot.readRedHandoffStatus()).toMatchObject({ sequence: 2, status: "accepted", pendingProjects: ["project-ready"] });

    // 受阻的旧队列必须由更新依据取代；跳至 4 后迟到的 3、重复的 4 均不得倒写。
    const next = transfer(4, [project([requirement(irId, "# 第四版", 4), requirement(otherId, "# 最新正文", 4)])]);
    await send(next);
    await boot.readCatalogue(true);
    await send(transfer(3, [project([requirement(irId, "# 第三版", 3), requirement(otherId, "# 迟到正文", 3)])]));
    await send(next);
    await rmdir(otherDeliverable);
    await boot.readCatalogue(true);
    expect(readFileSync(deliverable, "utf8")).toBe("# 第四版");
    expect(readFileSync(otherDeliverable, "utf8")).toBe("# 最新正文");
    expect(boot.readRedHandoffStatus()).toMatchObject({ sequence: 4, status: "landed", pendingProjects: [] });

    const conflict = transfer(4, [project([])]);
    await send(conflict);
    await expect(boot.readCatalogue(true)).rejects.toThrow("同一交接序号的内容冲突");
    await rm(inboxFile(exchange, conflict));

    await send(transfer(5, [project([requirement(otherId, "# 最新正文", 4)])]));
    const final = await boot.readCatalogue(true);
    expect(final.requirements.map(({ id }) => id)).toEqual([otherId]);
    expect(boot.store.get<WorkflowState>("workflow")?.requirements.find(({ id }) => id === irId)).toBeDefined();
    expect(readFileSync(design, "utf8")).toBe("red design");
    expect(readFileSync(deliverable, "utf8")).toBe("# 第四版");
    expect(boot.readRedHandoffStatus()).toMatchObject({ sequence: 5, status: "landed", pendingProjects: [] });
  } finally {
    boot.store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
