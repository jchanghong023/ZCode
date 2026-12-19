import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { digestValue } from "../../../packages/server/src/aireq/content-digest.js";
import {
  catalogueFromTransfer,
  transferFilename,
  type ReceivedCatalogue,
  type TransferPackage,
} from "../../../packages/server/src/aireq/file-exchange.js";
import {
  queueSharedDocument,
  sharedPublicationPrefix,
} from "../../../packages/server/src/aireq/project-files.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";

async function bootRed(redRoot: string, exchange: string) {
  // 新模块实例重新从同一 SQLite 和本地交接文件恢复，不复用旧收件器的内存状态。
  vi.resetModules();
  const { readCatalogue, startRedZoneImport } =
    await import("../../../packages/server/src/aireq/workflow.js");
  const { openProduction } = await import("../../../packages/server/src/aireq/production-store.js");
  // 日志出口和发送端也必须与刚重载的工作流共用同一个模块实例。
  const { startServiceLogs } =
    await import("../../../packages/server/src/production/service-logs.js");
  const { fileTransfer, withTransferSource } =
    await import("../../../packages/server/src/aireq/file-exchange.js");
  return {
    readCatalogue,
    startRedZoneImport,
    startServiceLogs,
    fileTransfer,
    withTransferSource,
    store: openProduction("red", redRoot, exchange),
  };
}

const source = (irId: string) => ({
  businessNo: irId,
  name: "需求",
  description: "交接描述",
  creator: "e12345678",
  submitter: "e12345678",
  createDate: "2026-01-01",
  domain: "1",
});

const repository = (storage: string) => ({
  revision: 0,
  repositoryUrl: "",
  defaultBranch: "",
  workDirectory: storage,
  storageDirectory: storage,
});

// 定版证据：版本与最近定版一致，正文才允许进入红区。
const v1Activity = { version: 1, lastConfirmedVersion: 1, updatedAt: "2026-01-01T00:00:00Z" };
const v2Activity = { version: 2, lastConfirmedVersion: 2, updatedAt: "2026-01-02T00:00:00Z" };

function transfer(data: TransferPackage["data"]): TransferPackage {
  return { data, digest: digestValue(data) };
}

// 用真实 SQLite 和文件验证恢复及重试；两区交接由 test/st/project-workspace.test.ts 验证。
it.each([{ scenario: "旧版接纳文件" }, { scenario: "水位已提交但接纳文件尚未更名" }])(
  "红区启动先恢复接纳来源，投递成功才出队：$scenario",
  async ({ scenario }) => {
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
      bootstrap.set("repositories", [
        [noBody.projectId, repository(storage)],
        [ready.projectId, repository(storage)],
      ]);
      // noDir 有正文但无目录；noBody 有目录但无正文；ready 两项齐全。
      const packet = transfer({
        format: 2,
        sequence: 1,
        projects: [
          {
            id: noDir.projectId,
            name: "无目录项目",
            requirements: [{ source: source(noDir.irId), markdown: body, irDocument: v1Activity }],
          },
          {
            id: ready.projectId,
            name: "项目",
            requirements: [
              { source: source(ready.irId), markdown: body, irDocument: v1Activity },
              { source: source(blocked.irId), markdown: body, irDocument: v1Activity },
            ],
          },
        ],
      });
      if (scenario === "旧版接纳文件") {
        await writeFile(join(redRoot, "aireq-transfer-accepted.json"), JSON.stringify(packet));
      } else {
        await writeFile(
          join(redRoot, "aireq-transfer-pending.json"),
          JSON.stringify({ ...packet, sourceDigest: packet.digest }),
        );
      }
      bootstrap.set("received-catalogue", catalogueFromTransfer(packet));
    } finally {
      bootstrap.db.close();
    }

    const { store, readCatalogue, startRedZoneImport, startServiceLogs } = await bootRed(
      redRoot,
      exchange,
    );
    let stop: (() => void) | undefined;
    let stopLogs = startServiceLogs(root);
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
      expect(
        readFileSync(join(storage, "docs", "areq", ready.irId, "requirements.md"), "utf8"),
      ).toBe(body);
      await readCatalogue(true); // 重试同一故障不重复告警。
      await rmdir(blockedPath);
      await readCatalogue(true);
      expect(readFileSync(blockedPath, "utf8")).toBe(body);
      expect(queued()).toEqual(new Set(retained));
      stopLogs?.();
      stopLogs = undefined;
      const warnings = readFileSync(join(root, "logs", "warn_aireq.log"), "utf8");
      const landed = readFileSync(join(root, "logs", "info_aireq.log"), "utf8");
      expect(warnings.trimEnd().split("\n")).toHaveLength(1);
      expect(warnings).toMatch(/automatic.*sequence: 1.*write-document.*document-path-occupied/);
      expect(landed).toMatch(/Transfer documents landed.*manual.*sequence: 1/);
      for (const value of [body.trim(), blocked.irId, storage, "e12345678", "requirements.md"]) {
        expect(warnings).not.toContain(value);
        expect(landed).not.toContain(value);
      }
    } finally {
      stopLogs?.();
      stop?.();
      store.db.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.each([
  { mode: "同进程重试", inbox: "收件文件消失" },
  { mode: "重启", inbox: "收件文件变旧" },
  { mode: "重启", inbox: "收件文件被更新" },
])("红区交接事务回滚后 $mode 可恢复正文和原始水位：$inbox", async ({ mode, inbox }) => {
  const root = await mkdtemp(join(tmpdir(), "aireq-red-pending-"));
  const redRoot = join(root, "red");
  const exchange = join(root, "exchange");
  const storage = join(root, "storage");
  const projectId = "project-delivery";
  const path = join(exchange, transferFilename);
  const ir = source("IR900001");
  const retained = source("IR900002");
  // 版本与最近定版不一致：只有来源活动记录，没有定版依据。
  const oldActivity = { version: 2, lastConfirmedVersion: 1, updatedAt: "2026-01-02T00:00:00Z" };
  const oldBody = "# 第一份正文\n";
  const newBody = "# 没有来源信息的新正文\n";
  const retainedBody = "# 没有随后交接的正文\n";
  const initial = transfer({
    format: 2,
    sequence: 1,
    projects: [
      {
        id: projectId,
        name: "最初项目",
        requirements: [
          { source: ir, markdown: oldBody, irDocument: v1Activity },
          { source: retained, markdown: retainedBody, irDocument: v1Activity },
        ],
      },
    ],
  });
  const interrupted = transfer({
    format: 2,
    sequence: 2,
    projects: [
      {
        id: projectId,
        name: "待恢复项目",
        requirements: [
          { source: ir, markdown: newBody, irDocument: v2Activity },
          { source: retained },
        ],
      },
    ],
  });
  const newer = transfer({
    format: 2,
    sequence: 3,
    projects: [
      {
        id: projectId,
        name: "后续项目",
        requirements: [
          // 没有对应的正文，不能将孤立的来源信息套用到前次收到的正文上。
          { source: ir, irDocument: oldActivity },
          { source: retained },
        ],
      },
    ],
  });
  const send = (packet: TransferPackage) => writeFile(path, JSON.stringify(packet));
  const readBody = (irId: string) =>
    readFileSync(join(storage, "docs", "areq", irId, "requirements.md"), "utf8");

  let boot: Awaited<ReturnType<typeof bootRed>> | undefined;
  try {
    await mkdir(join(storage, "docs", "areq"), { recursive: true });
    const bootstrap = new ProductionStore("red", redRoot, exchange);
    try {
      bootstrap.set("repositories", [[projectId, repository(storage)]]);
    } finally {
      bootstrap.db.close();
    }
    boot = await bootRed(redRoot, exchange);
    await send(initial);
    await boot.readCatalogue(true);
    expect(readBody(ir.businessNo)).toBe(oldBody);
    // 水位写入后，拦截同一事务内的工作流写入，确保 SQLite 真实回滚。
    const stopLogs = boot.startServiceLogs(root);
    try {
      boot.store.db.exec(`CREATE TRIGGER reject_workflow BEFORE INSERT ON records
        WHEN NEW.name = 'workflow'
        BEGIN SELECT RAISE(ABORT, '交接事务失败'); END`);
      await send(interrupted);
      await expect(boot.readCatalogue(true)).rejects.toThrow("交接事务失败");
    } finally {
      stopLogs?.();
    }
    const warnings = readFileSync(join(root, "logs", "warn_aireq.log"), "utf8");
    expect(warnings).toMatch(/receive.*manual.*sequence: 2.*commit.*SQLITE_CONSTRAINT/);
    expect(warnings).not.toContain("交接事务失败");
    expect(boot.store.get<ReceivedCatalogue>("received-catalogue")?.sequence).toBe(1);
    expect(readBody(ir.businessNo)).toBe(oldBody);
    boot.store.db.exec("DROP TRIGGER reject_workflow");

    if (inbox === "收件文件消失") await rm(path);
    else await send(inbox === "收件文件变旧" ? initial : newer);
    if (mode === "重启") {
      boot.store.db.close();
      boot = undefined;
      boot = await bootRed(redRoot, exchange);
      boot.startRedZoneImport(boot.store)();
    }
    const recovered = await boot.readCatalogue(true);
    const latest = inbox === "收件文件被更新" ? newer : interrupted;
    expect(recovered.projects.map((project) => project.name)).toEqual([
      latest.data.projects[0]!.name,
    ]);
    expect(recovered.requirements.find((row) => row.id === ir.businessNo)?.irDocument).toEqual(
      v2Activity,
    );
    expect(
      recovered.requirements.find((row) => row.id === retained.businessNo)?.irDocument,
    ).toEqual(v1Activity);
    expect(readBody(ir.businessNo)).toBe(newBody);
    expect(readBody(retained.businessNo)).toBe(retainedBody);
    expect(boot.store.get<ReceivedCatalogue>("received-catalogue")).toMatchObject({
      sequence: latest.data.sequence,
      digest: latest.digest,
    });
    expect(JSON.stringify(boot.store.db.query("SELECT value FROM records").all())).not.toContain(
      newBody.trim(),
    );

    if (latest === interrupted) {
      await send(interrupted);
      expect((await boot.readCatalogue(true)).projects[0]?.name).toBe("待恢复项目");
      const conflict = transfer({
        ...interrupted.data,
        projects: [
          {
            ...interrupted.data.projects[0]!,
            requirements: [
              { source: ir, markdown: newBody, irDocument: v2Activity },
              { source: retained, markdown: retainedBody, irDocument: v1Activity },
            ],
          },
        ],
      });
      // 这个包与保留正文后的本地副本等价，但与原始收件包冲突。
      await send(conflict);
      await expect(boot.readCatalogue(true)).rejects.toThrow("同一交接序号的内容冲突");
    }
  } finally {
    boot?.store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("无定版依据的正文不进入红区，只有真实定版才导入", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-red-evidence-"));
  const redRoot = join(root, "red");
  const exchange = join(root, "exchange");
  const storage = join(root, "storage");
  const projectId = "project-evidence";
  const ir = source("IR900010");
  const path = join(exchange, transferFilename);
  const documentPath = join(storage, "docs", "areq", ir.businessNo, "requirements.md");
  const draftBody = "# 无定版依据的草稿正文\n";
  const confirmedBody = "# 定版正文\n";
  const draftActivity = { version: 2, lastConfirmedVersion: 1, updatedAt: "2026-01-02T00:00:00Z" };
  type IrDocument = NonNullable<
    TransferPackage["data"]["projects"][number]["requirements"][number]["irDocument"]
  >;
  const entry = (name: string, markdown: string, irDocument?: IrDocument) => ({
    id: projectId,
    name,
    requirements: [{ source: ir, markdown, ...(irDocument ? { irDocument } : {}) }],
  });
  let boot: Awaited<ReturnType<typeof bootRed>> | undefined;
  let stopLogs: (() => void) | undefined;
  try {
    await mkdir(join(storage, "docs", "areq"), { recursive: true });
    const bootstrap = new ProductionStore("red", redRoot, exchange);
    try {
      bootstrap.set("repositories", [[projectId, repository(storage)]]);
    } finally {
      bootstrap.db.close();
    }
    boot = await bootRed(redRoot, exchange);

    stopLogs = boot.startServiceLogs(root);
    const malformed = "private-inbox-bytes";
    await boot.readCatalogue(true); // 没有新文件不是告警。
    await writeFile(path, malformed);
    await expect(boot.readCatalogue(true)).rejects.toThrow("交接包数据格式无效");
    await writeFile(path, JSON.stringify({ data: { sequence: 1, content: malformed } }));
    await expect(boot.readCatalogue(true)).rejects.toThrow("交接包数据格式无效");

    // 完全没有版本记录：正文只能停在收件包，不写入红区材料目录。
    await writeFile(
      path,
      JSON.stringify(
        transfer({ format: 2, sequence: 1, projects: [entry("无版本项目", draftBody)] }),
      ),
    );
    let catalogue = await boot.readCatalogue(true);
    expect(
      catalogue.requirements.find((row) => row.id === ir.businessNo)?.irDocument,
    ).toBeUndefined();
    expect(existsSync(documentPath)).toBe(false);

    // 有来源活动但版本与最近定版不一致，同样没有定版依据。
    await writeFile(
      path,
      JSON.stringify(
        transfer({
          format: 2,
          sequence: 2,
          projects: [entry("草稿项目", draftBody, draftActivity)],
        }),
      ),
    );
    catalogue = await boot.readCatalogue(true);
    expect(
      catalogue.requirements.find((row) => row.id === ir.businessNo)?.irDocument,
    ).toBeUndefined();
    expect(existsSync(documentPath)).toBe(false);

    // 版本与最近定版一致时才真正带入正文；真实黄区发送和红区接纳共用包序号。
    const yellow = new ProductionStore("yellow", join(root, "yellow"), exchange);
    try {
      yellow.set("outgoing-sequence", 2);
      const sender = boot.fileTransfer(yellow);
      const snapshot = {
        projects: [
          {
            projectId,
            projectName: "定版项目",
            requirements: [
              { source: ir, requirementsMarkdown: confirmedBody, irDocument: v1Activity },
            ],
          },
        ],
      };
      expect(await sender.publish(snapshot)).toEqual({
        status: "completed",
        projectCount: 1,
        count: 1,
        documentCount: 1,
      });
      catalogue = await boot.readCatalogue(true);
      await boot.readCatalogue(true); // 同一序号的同一包不是告警。
      await rm(path);
      await mkdir(path); // 原子更名的目标是目录，跨平台必然失败。
      await expect(
        boot.withTransferSource("automatic", () => sender.publish(snapshot)),
      ).rejects.toThrow();
      await rmdir(path);
    } finally {
      yellow.db.close();
    }
    expect(catalogue.requirements.find((row) => row.id === ir.businessNo)?.irDocument).toEqual(
      v1Activity,
    );
    expect(readFileSync(documentPath, "utf8")).toBe(confirmedBody);
    expect(boot.store.get<ReceivedCatalogue>("received-catalogue")?.sequence).toBe(3);
    stopLogs?.();
    stopLogs = undefined;
    const warnings = readFileSync(join(root, "logs", "warn_aireq.log"), "utf8")
      .trimEnd()
      .split("\n");
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/receive.*manual.*parse.*invalid-json/);
    expect(warnings[1]).toMatch(/receive.*manual.*validate.*sequence: 1.*invalid-envelope/);
    expect(warnings[2]).toMatch(/send.*automatic.*sequence: 4.*rename.*reason:/);
    const info = readFileSync(join(root, "logs", "info_aireq.log"), "utf8");
    for (const event of ["package sent", "package accepted", "documents landed"]) {
      expect(info).toMatch(new RegExp(`${event}.*sequence: 3`));
    }
    for (const value of [confirmedBody.trim(), malformed, ir.businessNo, exchange, "e12345678"]) {
      expect(warnings.join("\n") + info).not.toContain(value);
    }
  } finally {
    stopLogs?.();
    boot?.store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
