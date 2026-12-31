import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { AIReqHandoffStatus } from "@zcode/services/aireq";
import { digestValue } from "../../../packages/server/src/aireq/content-digest.js";
import type { CloudDragonRequirement } from "../../../packages/server/src/aireq/clouddragon.js";
import {
  catalogueFromTransfer,
  confirmedRequirementBody,
  promotePendingTransfer,
  readAcceptedTransfer,
  readNewTransfer,
  readPendingTransfer,
  stageTransfer,
  transferPackageFilename,
  type TransferPackage,
} from "../../../packages/server/src/aireq/file-exchange.js";
import * as greene from "../../../packages/server/src/aireq/greene-transfer.js";
import { HandoffQueue } from "../../../packages/server/src/aireq/handoff-queue.js";
import { fileTransfer, readYellowHandoffStatus } from "../../../packages/server/src/aireq/handoff-sender.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { RequirementListSnapshot } from "../../../packages/server/src/aireq/requirement-list-transfer.js";

const roots: string[] = [];
const stores: ProductionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.db.close();
    } catch {
      // 测试清理不掩盖断言失败。
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(zone: "yellow" | "red" = "yellow") {
  const root = mkdtempSync(join(tmpdir(), "aireq-exchange-"));
  roots.push(root);
  const store = new ProductionStore(zone, join(root, "data"), join(root, "exchange"));
  stores.push(store);
  return { root, store };
}
function source(overrides: Record<string, unknown> = {}): CloudDragonRequirement {
  return {
    businessNo: "IR1001",
    name: "需求一",
    description: "说明一",
    creator: "creator1",
    submitter: "submitter1",
    createDate: "2026-01-01",
    domain: "900001",
    ...overrides,
  } as CloudDragonRequirement;
}
type PacketData = TransferPackage["data"];
function packet(
  projects: PacketData["projects"],
  overrides: Partial<PacketData> = {},
): TransferPackage {
  const data: PacketData = { format: 2, sequence: 1, projects, ...overrides };
  return { data, digest: digestValue(data) };
}
function project(id: string, requirements: PacketData["projects"][number]["requirements"]) {
  return { id, name: `项目${id}`, requirements };
}
const confirmed = { version: 2, lastConfirmedVersion: 2, updatedAt: "2026-01-02T00:00:00Z" };
function writePacket(store: ProductionStore, value: TransferPackage) {
  writeFileSync(join(store.exchange, transferPackageFilename(value)), JSON.stringify(value));
}
/** 待提交与已接纳文件存放在数据根目录，与黄区收件目录不同。 */
function writeStoredPacket(store: ProductionStore, value: unknown, name: string) {
  writeFileSync(join(store.root, name), typeof value === "string" ? value : JSON.stringify(value));
}

describe("交接包目录与定版依据投影", () => {
  it("目录投影按源摘要优先并剔除正文与定版活动，仅保留来源和需求域", () => {
    const pkg = packet([
      project("p1", [
        { source: source(), domainName: "支付域", markdown: "# 正文", irDocument: confirmed },
        { source: source({ businessNo: "IR1002" }) },
      ]),
    ]);
    expect(catalogueFromTransfer({ ...pkg, sourceDigest: "f".repeat(64) })).toEqual({
      sequence: 1,
      digest: "f".repeat(64),
      projects: [
        {
          id: "p1",
          name: "项目p1",
          requirements: [
            { source: source(), domainName: "支付域" },
            { source: source({ businessNo: "IR1002" }), domainName: undefined },
          ],
        },
      ],
    });
    expect(catalogueFromTransfer(pkg).digest).toBe(pkg.digest);
  });

  it("只有格式二、带正文且版本等于最近定版的条目才有定版依据", () => {
    const item = { source: source(), markdown: "# 定版", irDocument: confirmed };
    expect(confirmedRequirementBody(item, 2)).toEqual({
      markdown: "# 定版",
      irDocument: confirmed,
      version: 2,
    });
    expect(confirmedRequirementBody(item, 1)).toBeUndefined();
    expect(confirmedRequirementBody({ ...item, markdown: undefined }, 2)).toBeUndefined();
    expect(confirmedRequirementBody({ ...item, irDocument: undefined }, 2)).toBeUndefined();
    expect(
      confirmedRequirementBody({ ...item, irDocument: { version: 2, lastConfirmedVersion: 1 } }, 2),
    ).toBeUndefined();
    expect(
      confirmedRequirementBody({ ...item, irDocument: { version: 0, lastConfirmedVersion: 0 } }, 2),
    ).toBeUndefined();
    expect(
      confirmedRequirementBody({ ...item, irDocument: { lastConfirmedVersion: 2 } }, 2),
    ).toBeUndefined();
  });

  it("摘要对对象键序不敏感但对数组顺序敏感", () => {
    expect(digestValue({ b: 1, a: { d: 4, c: 3 } })).toBe(digestValue({ a: { c: 3, d: 4 }, b: 1 }));
    expect(digestValue([1, 2])).not.toBe(digestValue([2, 1]));
  });
});

describe("新交接包的接收校验", () => {
  it("文件缺失返回空，更旧或同序号同摘要返回空，同序号异摘要拒绝", () => {
    const { store } = fixture("red");
    expect(readNewTransfer(store, undefined, "manual")).toBeUndefined();
    const pkg = packet([project("p1", [{ source: source() }])]);
    writePacket(store, pkg);
    expect(readNewTransfer(store, undefined, "manual")).toEqual(pkg);
    const current = catalogueFromTransfer(pkg);
    expect(readNewTransfer(store, current, "manual")).toBeUndefined();
    expect(readNewTransfer(store, { ...current, sequence: 9 }, "manual")).toBeUndefined();
    const conflicting = packet([project("p1", [{ source: source({ name: "不同内容" }) }])]);
    writePacket(store, conflicting);
    expect(() => readNewTransfer(store, current, "manual")).toThrow("同一交接序号的内容冲突");
  });

  it("坏 JSON、摘要不符、评论混入和结构错误分别拒绝", () => {
    const { store } = fixture("red");
    const pkg = packet([project("p1", [{ source: source() }])]);
    const path = join(store.exchange, transferPackageFilename(pkg));
    writeFileSync(path, "{坏 JSON");
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("交接包数据格式无效");

    rmSync(path);
    const damaged = { ...pkg, digest: "0".repeat(64) };
    writePacket(store, damaged);
    expect(() => readNewTransfer(store, undefined, "automatic")).toThrow("交接包完整性校验失败");
    rmSync(join(store.exchange, transferPackageFilename(damaged)));

    const withComments = packet([
      project("p1", [{ source: source({ comments: [{ id: "c1" }] }) }]),
    ]);
    writePacket(store, withComments);
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("交接包数据格式无效");
    rmSync(join(store.exchange, transferPackageFilename(withComments)));

    const badFormat = packet([project("p1", [{ source: source() }])], {
      format: 3 as never,
    });
    writePacket(store, badFormat);
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("交接包数据格式无效");
  });

  it("重复项目或同项目重复 IR 被拒绝，相同业务号分属不同项目可接收", () => {
    const { store } = fixture("red");
    writePacket(
      store,
      packet([
        project("p1", [{ source: source() }]),
        project("p1", [{ source: source({ businessNo: "IR1002" }) }]),
      ]),
    );
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("重复项目或 IR");

    writePacket(store, packet([project("p1", [{ source: source() }, { source: source() }])]));
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("重复项目或 IR");

    const crossProject = packet([
      project("p1", [{ source: source() }]),
      project("p2", [{ source: source() }]),
    ]);
    writePacket(store, crossProject);
    expect(readNewTransfer(store, undefined, "manual")).toEqual(crossProject);
  });

  it("收件文件是目录时报告无法读取而不是当作缺失", () => {
    const { store } = fixture("red");
    mkdirSync(join(store.exchange, transferPackageFilename(packet([]))));
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow(
      "无法读取红区收件目录中的交接包",
    );
  });

  it("中间编号的包文件被清理时，后续包照常接纳", () => {
    const { store } = fixture("red");
    const earlier = packet([], { sequence: 2 });
    const later = packet([project("p1", [{ source: source() }])], { sequence: 5 });
    writePacket(store, later);
    expect(readNewTransfer(store, catalogueFromTransfer(earlier), "automatic")).toEqual(later);
  });

  it("读取最新完整包：半包和损坏的更高序号不会掩盖可用包", () => {
    const { store } = fixture("red");
    const current = packet([], { sequence: 2 });
    const valid = packet([project("p1", [{ source: source() }])], { sequence: 5 });
    const damaged = packet([], { sequence: 6 });
    writePacket(store, current);
    writePacket(store, valid);
    writeFileSync(join(store.exchange, transferPackageFilename(damaged)), "{\"data\":");
    writeFileSync(join(store.exchange, "aireq-transfer-7.tmp"), "{未完成");
    expect(readNewTransfer(store, catalogueFromTransfer(current), "automatic")).toEqual(valid);
  });
});

describe("待提交与已接纳文件的暂存恢复", () => {
  it("较新的目录不沿用旧正文，恢复暂存后保留原包摘要及正文", () => {
    const { store } = fixture("red");
    stageTransfer(store, packet([project("p1", [
      { source: source(), markdown: "# 旧正文", irDocument: confirmed },
    ])]), "manual");
    promotePendingTransfer(store);
    const next = packet(
      [
        project("p1", [
          { source: source({ name: "新名" }) },
          { source: source({ businessNo: "IR1002" }), markdown: "# 新正文", irDocument: confirmed },
        ]),
        project("p2", [{ source: source({ businessNo: "IR1001" }) }]),
      ],
      { sequence: 2 },
    );
    const pending = stageTransfer(store, next, "manual");
    expect(pending.sourceDigest).toBe(next.digest);
    expect(pending.digest).toBe(next.digest);
    expect(pending.data.projects[0]?.requirements[0]?.markdown).toBeUndefined();
    expect(pending.data.projects[0]?.requirements[1]?.markdown).toBe("# 新正文");
    expect(pending.data.projects[1]?.requirements[0]?.markdown).toBeUndefined();
    expect(readPendingTransfer(store, "manual")).toEqual(pending);

    promotePendingTransfer(store);
    expect(readPendingTransfer(store, "manual")).toBeUndefined();
    expect(readAcceptedTransfer(store, "manual")).toEqual(pending);
  });

  it("缺失的接纳/待提交文件返回空，只有目录也保持原包摘要", () => {
    const { store } = fixture("red");
    expect(readAcceptedTransfer(store, "manual")).toBeUndefined();
    expect(readPendingTransfer(store, "manual")).toBeUndefined();
    const pkg = packet([project("p1", [{ source: source() }])]);
    const pending = stageTransfer(store, pkg, "automatic");
    expect(pending).toEqual({ ...pkg, sourceDigest: pkg.digest });
  });

  it("待提交与已接纳文件损坏时以已接纳口径报错，待提交缺少来源摘要同样拒绝", () => {
    const { store } = fixture("red");
    writeStoredPacket(store, "{坏", "aireq-transfer-accepted.json");
    expect(() => readAcceptedTransfer(store, "manual")).toThrow("已接纳交接正文的数据格式无效");
    rmSync(join(store.root, "aireq-transfer-accepted.json"));

    const pkg = packet([project("p1", [{ source: source() }])]);
    writeStoredPacket(store, pkg, "aireq-transfer-pending.json");
    expect(() => readPendingTransfer(store, "manual")).toThrow("已接纳交接正文的数据格式无效");
    writeStoredPacket(
      store,
      { ...pkg, digest: "0".repeat(64), sourceDigest: pkg.digest },
      "aireq-transfer-pending.json",
    );
    expect(() => readPendingTransfer(store, "manual")).toThrow("完整性校验失败");
  });
});

function snapshot(): RequirementListSnapshot {
  return {
    projects: [
      {
        projectId: "p1",
        projectName: "项目p1",
        requirements: [
          {
            source: source({ comments: [{ id: "c1", detail: "不应进入交接包" }] }),
            domainName: "支付域",
            requirementsMarkdown: "# 定版正文",
            irDocument: confirmed,
          },
          { source: source({ businessNo: "IR1002" }) },
        ],
      },
      { projectId: "p2", projectName: "空项目", requirements: [] },
    ],
  };
}

describe("黄区交接包发布", () => {
  it("递增序号、剔除评论、统计有正文条目并写入可被接收端校验的文件", async () => {
    const { store } = fixture("yellow");
    const transfer = fileTransfer(store);
    await expect(transfer.publish(snapshot())).resolves.toMatchObject({
      status: "confirmed",
      sequence: 1,
      projectCount: 2,
      count: 2,
      documentCount: 1,
      updatedAt: expect.any(Number),
    });
    const stored = readNewTransfer(store, undefined, "manual")!;
    const firstFile = join(store.exchange, transferPackageFilename(stored));
    const originalBytes = readFileSync(firstFile);
    expect(stored.data).toMatchObject({ format: 2, sequence: 1 });
    expect(stored.digest).toBe(digestValue(stored.data));
    const first = stored.data.projects[0]!.requirements[0]!;
    expect(first.source).not.toHaveProperty("comments");
    expect(first).toMatchObject({
      domainName: "支付域",
      markdown: "# 定版正文",
      irDocument: confirmed,
    });
    expect(readNewTransfer(store, undefined, "manual")).toEqual(stored);

    await expect(transfer.publish({ projects: [] })).resolves.toMatchObject({
      status: "confirmed",
      sequence: 2,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    });
    expect(readFileSync(firstFile)).toEqual(originalBytes);
    const again = readNewTransfer(store, catalogueFromTransfer(stored), "manual")!;
    expect(again.data.sequence).toBe(2);
    expect(again.data.projects).toEqual([]);
  });

  it("红区不允许发布，非法快照在分配序号前被拒绝且不落盘", async () => {
    const red = fixture("red");
    await expect(fileTransfer(red.store).publish(snapshot())).rejects.toThrow(
      "只允许黄区向红区发送交接包",
    );
    expect(readdirSync(red.store.exchange)).toEqual([]);

    const yellow = fixture("yellow");
    const invalid: RequirementListSnapshot = {
      projects: [
        {
          projectId: "p1",
          projectName: "项目p1",
          requirements: [{ source: source({ businessNo: "BAD1" }) }],
        },
      ],
    };
    await expect(fileTransfer(yellow.store).publish(invalid)).rejects.toThrow();
    expect(yellow.store.get("outgoing-sequence")).toBeUndefined();
    expect(readdirSync(yellow.store.exchange)).toEqual([]);
  });

  it("写入失败仍消耗序号，下一次发布跳过该序号且不复用已发布序号", async () => {
    const { store } = fixture("yellow");
    const transfer = fileTransfer(store);
    await transfer.publish(snapshot());
    const offline = join(store.root, "test-offline-inbox");
    renameSync(store.exchange, offline);
    await expect(transfer.publish(snapshot())).resolves.toMatchObject({ sequence: 2, status: "failed" });
    renameSync(offline, store.exchange);
    await expect(transfer.publish(snapshot())).resolves.toMatchObject({ sequence: 3, status: "confirmed" });
    expect(readNewTransfer(store, undefined, "manual")?.data.sequence).toBe(3);
    expect(readdirSync(store.exchange).sort()).toEqual([
      expect.stringMatching(/^aireq-transfer-1-/),
      expect.stringMatching(/^aireq-transfer-3-/),
    ]);
  });

  it("恢复闸门停用旧包，人工核对水位后以新编号提交", async () => {
    const { store } = fixture("yellow");
    const transfer = fileTransfer(store);
    store.set("outgoing-recovery", { previous: 4 });
    await expect(transfer.publish(snapshot())).rejects.toThrow("请先核对恢复前的黄区与红区序号");
    expect(readdirSync(store.exchange)).toEqual([]);
    store.db.query("DELETE FROM records WHERE name=?").run("outgoing-recovery");
    store.set("outgoing-sequence", 9);
    store.set("outgoing-recovery-floor", 9);
    await expect(transfer.publish(snapshot())).resolves.toMatchObject({ sequence: 10, status: "confirmed" });
  });

  it("发布后回执事务中断，恢复核对原编号而不覆盖原包", async () => {
    const { store } = fixture("yellow");
    store.db.exec(`CREATE TRIGGER reject_confirmation BEFORE INSERT ON records
      WHEN NEW.name = 'outgoing-receipt:1' AND json_extract(NEW.value, '$.status') = 'confirmed'
      BEGIN SELECT RAISE(ABORT, 'interrupted-receipt'); END`);
    await expect(fileTransfer(store).publish(snapshot(), { generation: 2 })).rejects.toThrow("interrupted-receipt");
    store.db.exec("DROP TRIGGER reject_confirmation");
    const first = readNewTransfer(store, undefined, "manual")!;
    expect(store.get("outgoing-status")).toMatchObject({ sequence: 1, status: "submitted" });
    expect(store.get("outgoing-covered")).toBeUndefined();
    const firstFile = join(store.exchange, transferPackageFilename(first));
    const firstBytes = readFileSync(firstFile);
    await expect(fileTransfer(store).publish({ projects: [] }, { generation: 4 })).resolves
      .toMatchObject({ sequence: 2, status: "confirmed" });
    expect(store.get("outgoing-receipt:1")).toMatchObject({ sequence: 1, status: "confirmed", documentCount: 1 });
    expect(store.get("outgoing-status")).toMatchObject({ sequence: 2, status: "confirmed", documentCount: 0 });
    expect(store.get("outgoing-covered")).toBe(4);
    expect(readFileSync(firstFile)).toEqual(firstBytes);
  });

  it("排队时较新交接已更新 PI 则拒绝旧页，只有评论不同仍允许手动交接", async () => {
    const { store } = fixture();
    const catalogue = (pi: string, detail: string) => ({
      projects: [{ id: "p1", name: "项目", root: "r", revision: 0, defaultBranch: "main" }],
      requirements: [],
      details: new Map([["p1", new Map([["IR1001", source({ pi, comments: [{ id: "c1", detail }] })]])]]),
      failures: [],
    });
    const old = catalogue("PI1", "原评论");
    const same = catalogue("PI2", "原评论");
    const latest = catalogue("PI2", "新评论");
    const queue = new HandoffQueue(store, fileTransfer(store), async () => latest, (page) => ({
      projects: [{
        projectId: "p1", projectName: "项目",
        requirements: [{ source: page.details.get("p1")!.get("IR1001")! }],
      }],
    }), () => {});
    try {
      queue.observe(old);
      queue.observe(same);
      queue.observe(latest);
      const sent = queue.manual(latest);
      await expect(queue.manual(old)).rejects.toThrow("较新的完整目录已交接");
      expect(await sent).toMatchObject({ status: "confirmed", sequence: 1 });
      await expect(queue.manual(same)).resolves.toMatchObject({ status: "confirmed", sequence: 2 });
      expect(readNewTransfer(store, undefined, "manual")?.data.projects[0]?.requirements[0]?.source.pi).toBe("PI2");

      const edited = catalogue("PI3", "新评论");
      queue.observe(edited, latest);
      await expect(queue.manual(edited)).resolves.toMatchObject({ sequence: 3, status: "confirmed" });
      await expect(queue.manual(latest)).rejects.toThrow("较新的完整目录已交接");
      const fork = catalogue("PI2", "旧页编辑");
      fork.details.get("p1")!.get("IR1001")!.name = "另一页更新标题";
      queue.observe(fork, latest);
      await expect(queue.manual(fork)).rejects.toThrow("较新的完整目录已交接");
      const next = catalogue("PI4", "新评论");
      queue.observe(next, edited);
      await expect(queue.manual(next)).resolves.toMatchObject({ sequence: 4, status: "confirmed" });
    } finally {
      await queue.stop(false);
    }
  });

  it("自动目录检查失败不覆盖确认，恢复后内容相同不重复发包", async () => {
    const { store } = fixture();
    const transfer = fileTransfer(store);
    const empty = { projects: [], requirements: [], details: new Map(), failures: [] };
    await transfer.publish({ projects: [] });
    const before = readYellowHandoffStatus(store);
    const check = async (load: () => Promise<typeof empty>) => {
      const queue = new HandoffQueue(store, transfer, load, () => ({ projects: [] }), () => {});
      queue.wake();
      await queue.stop(false);
    };
    await check(async () => { throw new Error("catalogue unavailable"); });
    expect(readYellowHandoffStatus(store)).toEqual(before);
    await check(async () => empty);
    expect(readYellowHandoffStatus(store)).toEqual(before);
    expect(readdirSync(store.exchange)).toHaveLength(1);
  });

  it("手动探测至发送只计一次在途，停止时排空原请求，不结清后来定版", async () => {
    const { store } = fixture();
    const empty = { projects: [], requirements: [], details: new Map(), failures: [] };
    const probe = Promise.withResolvers<typeof empty>();
    const started = Promise.withResolvers<void>();
    const queue = new HandoffQueue(store, fileTransfer(store), () => {
      started.resolve();
      return probe.promise;
    }, () => ({ projects: [] }), () => {});
    queue.recordIntent();
    const send = queue.manual(empty);
    await started.promise;
    const drained = queue.stop(false);
    const active = queue.active;
    queue.recordIntent();
    probe.resolve(empty);
    await drained;
    expect(active).toBe(1);
    expect(queue.active).toBe(0);
    expect(await send).toMatchObject({ status: "confirmed", sequence: 1 });
    expect(readYellowHandoffStatus(store)).toEqual({ zone: "yellow", status: "pending" });
  });

  it("手动包已含探测期间的新定版，自动检查结清相同内容且不覆盖更晚的意图", async () => {
    const { store } = fixture();
    const transfer = fileTransfer(store);
    store.set("outgoing-intent", 2);
    await transfer.publish(snapshot(), { source: "manual", generation: 1 });
    expect(readYellowHandoffStatus(store)).toMatchObject({ status: "pending" });
    const automatic = transfer.publish(snapshot(), { source: "automatic", generation: 2 });
    store.set("outgoing-intent", 3);
    await expect(automatic).resolves.toMatchObject({ sequence: 1, status: "confirmed" });
    expect(readYellowHandoffStatus(store)).toMatchObject({ status: "pending" });
    await expect(transfer.publish(snapshot(), { source: "automatic", generation: 3 }))
      .resolves.toMatchObject({ sequence: 1, status: "confirmed" });
    expect(readYellowHandoffStatus(store)).toMatchObject({ sequence: 1, status: "confirmed" });
    expect(readdirSync(store.exchange)).toHaveLength(1);
  });

  it("自动检查内容未变化时跳过，手动发送不跳过", async () => {
    const { root, store } = fixture("yellow");
    const transfer = fileTransfer(store);
    const outbox = join(root, "data", "handoff-outgoing");
    const files = () => readdirSync(outbox).filter((name) => name.startsWith("aireq-transfer-"));

    await expect(transfer.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ status: "confirmed", sequence: 1 });
    expect(files()).toHaveLength(1);

    await expect(transfer.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ status: "confirmed", sequence: 1, projectCount: 2, count: 2, documentCount: 1 });
    expect(store.get("outgoing-sequence")).toBe(1);
    expect(files()).toHaveLength(1);

    const changed = snapshot();
    changed.projects[0]!.projectName = "项目p1已改名";
    await expect(transfer.publish(changed, { source: "automatic" }))
      .resolves.toMatchObject({ status: "confirmed", sequence: 2 });
    expect(files()).toHaveLength(2);

    await expect(transfer.publish(changed, { source: "manual" }))
      .resolves.toMatchObject({ status: "confirmed", sequence: 3 });
    expect(files()).toHaveLength(3);
  });

  it("上次发送未确认时相同内容继续自动重试，确认后才跳过", async () => {
    const { store } = fixture("yellow");
    const failed = fileTransfer(store, null);
    await expect(failed.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ status: "failed", sequence: 1 });
    await expect(failed.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ status: "failed", sequence: 2 });
    expect(store.get("outgoing-status")).toMatchObject({ sequence: 2, status: "failed" });

    const transfer = fileTransfer(store);
    await expect(transfer.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ status: "confirmed", sequence: 3 });
    await expect(transfer.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ status: "confirmed", sequence: 3 });
    expect(store.get("outgoing-sequence")).toBe(3);
  });

  it("新交接尚未生成回执时，等待状态不借用上次已确认包的编号、时间和数量", async () => {
    const { store } = fixture("yellow");
    const transfer = fileTransfer(store);
    await expect(transfer.publish(snapshot(), { generation: 1 })).resolves.toMatchObject({
      status: "confirmed", sequence: 1,
    });
    expect(readYellowHandoffStatus(store)).toMatchObject({
      zone: "yellow", status: "confirmed", sequence: 1, projectCount: 2, count: 2, documentCount: 1,
    });
    store.set("outgoing-intent", 2);
    expect(readYellowHandoffStatus(store)).toEqual({ zone: "yellow", status: "pending" });

    const observed: AIReqHandoffStatus[] = [];
    await expect(transfer.publish({ projects: [] }, {
      generation: 2,
      changed: (status) => {
        if (status === "pending") observed.push(readYellowHandoffStatus(store));
      },
    })).resolves.toMatchObject({ status: "confirmed", sequence: 2, projectCount: 0, count: 0, documentCount: 0 });
    expect(observed).toEqual([{
      zone: "yellow", status: "pending", sequence: 2, projectCount: 0, count: 0, documentCount: 0,
      updatedAt: expect.any(Number),
    }]);
  });

  it("恢复水位让旧确认包过时等待时，不显示旧包的编号、时间和数量", async () => {
    const { store } = fixture("yellow");
    const transfer = fileTransfer(store);
    await transfer.publish(snapshot(), { generation: 1 });
    store.set("outgoing-recovery-floor", 1);
    expect(readYellowHandoffStatus(store)).toEqual({ zone: "yellow", status: "pending" });
    await expect(transfer.publish(snapshot(), { source: "automatic", generation: 1 }))
      .resolves.toMatchObject({ sequence: 2, status: "confirmed" });
  });

  it("已结束交接包只保留最近五份文件，回执和未决包不清理", async () => {
    const { root, store } = fixture("yellow");
    const transfer = fileTransfer(store);
    const outbox = join(root, "data", "handoff-outgoing");
    const files = () => readdirSync(outbox).filter((name) => name.startsWith("aireq-transfer-")).sort();

    for (let index = 0; index < 5; index++) await transfer.publish(snapshot());
    store.db.exec(`CREATE TRIGGER reject_six BEFORE INSERT ON records
      WHEN NEW.name = 'outgoing-receipt:6' AND json_extract(NEW.value, '$.status') = 'confirmed'
      BEGIN SELECT RAISE(ABORT, 'interrupted-receipt'); END`);
    await expect(transfer.publish(snapshot())).rejects.toThrow("interrupted-receipt");
    store.db.exec("DROP TRIGGER reject_six");
    const sixth = join(store.exchange, files()[5]!);
    renameSync(sixth, sixth + ".held");
    const changed = { projects: [] };
    await transfer.publish(changed);
    expect(files().map((name) => Number(name.split("-")[2]))).toEqual([2, 3, 4, 5, 6, 7]);
    expect(store.get("outgoing-receipt:6")).toMatchObject({ status: "unknown" });

    // 即使解析后是同一个包，也必须逐字节匹配原件才可确认。
    writeFileSync(sixth, readFileSync(sixth + ".held", "utf8") + "\n");
    await expect(transfer.publish(changed, { source: "automatic" }))
      .resolves.toMatchObject({ sequence: 7, status: "confirmed" });
    expect(store.get("outgoing-receipt:6")).toMatchObject({ status: "unknown" });
    rmSync(sixth);
    renameSync(sixth + ".held", sixth);
    await expect(transfer.publish(changed, { source: "automatic" }))
      .resolves.toMatchObject({ sequence: 7, status: "confirmed" });
    expect(files().map((name) => Number(name.split("-")[2]))).toEqual([3, 4, 5, 6, 7]);
    expect(store.get("outgoing-receipt:2")).toBeDefined();
    expect(store.get("outgoing-receipt:6")).toMatchObject({ status: "confirmed" });
    await expect(transfer.publish(snapshot(), { source: "automatic" }))
      .resolves.toMatchObject({ sequence: 8, status: "confirmed" });
  });

  it("公司传输不可用时明确失败，不投递到家庭目录", async () => {
    const { store } = fixture();
    await expect(fileTransfer(store, null).publish(snapshot())).resolves.toMatchObject({
      status: "failed",
      sequence: 1,
      reason: "公司单向传输工具仅在 Windows 环境可用。",
    });
    expect(readdirSync(store.exchange)).toEqual([]);
  });

  it("公司提交缺少日志检查点时保留未知回执，文件仅留最近五份，不按收件目录确认", async () => {
    const { root, store } = fixture();
    const company = { executable: join(root, "isolated-tool"), logPath: join(root, "isolated-log") };
    const submit = vi.spyOn(greene, "submitGreeneTransfer");
    try {
      submit.mockImplementation(async ({ file }) => {
        writeFileSync(join(store.exchange, file.split(/[\\/]/).at(-1)!), readFileSync(file));
        return { status: "unknown", reason: "receipt-timeout" };
      });
      const transfer = fileTransfer(store, company);
      await transfer.publish(snapshot(), { generation: 1 });
      const outbox = join(store.root, "handoff-outgoing");
      for (let index = 0; index < 5; index++) await transfer.publish(snapshot(), { source: "automatic" });
      expect(submit).toHaveBeenCalledTimes(6);
      expect(readdirSync(outbox).map((name) => Number(name.split("-")[2])).sort()).toEqual([2, 3, 4, 5, 6]);
      expect(store.get("outgoing-receipt:1")).toMatchObject({ status: "unknown", reason: "receipt-timeout" });
      expect(store.get("outgoing-covered")).toBeUndefined();
    } finally {
      submit.mockRestore();
    }
  });

  it("工具结果未知时先核对原编号，迟到证据不应用于下一个编号", async () => {
    const { root, store } = fixture();
    const company = { executable: join(root, "isolated-tool"), logPath: join(root, "isolated-log") };
    const first = "aireq-transfer-1-";
    const second = "aireq-transfer-2-";
    const submit = vi.spyOn(greene, "submitGreeneTransfer");
    const check = vi.spyOn(greene, "reconcileGreeneTransfer");
    const operations: string[] = [];
    submit.mockImplementation(async ({ file, onCheckpoint }) => {
      operations.push(file);
      const filename = file.split(/[\\/]/).at(-1)!;
      await onCheckpoint?.({
        version: 1, filename, offset: 0, logDevice: "1", logInode: "2",
        logBirthNs: "3", prefixSha256: digestValue(""),
      });
      return { status: "unknown", reason: "receipt-timeout" };
    });
    try {
      check.mockImplementation(async ({ file, checkpoint }) => {
        operations.push(file);
        expect(file).toContain(checkpoint.filename);
        return { status: "confirmed" };
      });
      await expect(fileTransfer(store, company).publish(snapshot(), { generation: 1 }))
        .resolves.toMatchObject({ sequence: 1, status: "unknown" });
      await expect(fileTransfer(store, company).publish({ projects: [] }, { generation: 4 }))
        .resolves.toMatchObject({ sequence: 2, status: "unknown" });
      expect(operations).toEqual([
        expect.stringContaining(first),
        expect.stringContaining(first),
        expect.stringContaining(second),
      ]);
      expect(store.get("outgoing-receipt:1")).toMatchObject({ sequence: 1, status: "confirmed" });
      expect(store.get("outgoing-status")).toMatchObject({ sequence: 2, status: "unknown" });
      expect(store.get("outgoing-covered")).toBe(1);
      expect(readdirSync(store.exchange)).toEqual([]);
    } finally {
      submit.mockRestore();
      check.mockRestore();
    }
  });
});
