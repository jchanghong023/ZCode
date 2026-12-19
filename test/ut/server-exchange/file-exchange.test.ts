import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { digestValue } from "../../../packages/server/src/aireq/content-digest.js";
import type { CloudDragonRequirement } from "../../../packages/server/src/aireq/clouddragon.js";
import {
  catalogueFromTransfer,
  confirmedRequirementBody,
  fileTransfer,
  promotePendingTransfer,
  readAcceptedTransfer,
  readNewTransfer,
  readPendingTransfer,
  stageTransfer,
  transferFilename,
  type TransferPackage,
} from "../../../packages/server/src/aireq/file-exchange.js";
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
function writePacket(store: ProductionStore, value: unknown, name = transferFilename) {
  writeFileSync(
    join(store.exchange, name),
    typeof value === "string" ? value : JSON.stringify(value),
  );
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
    const older = packet([project("p1", [{ source: source() }])], { sequence: 1 });
    expect(readNewTransfer(store, { ...current, sequence: 9 }, "manual")).toBeUndefined();
    void older;
    const conflicting = packet([project("p1", [{ source: source({ name: "不同内容" }) }])]);
    writePacket(store, conflicting);
    expect(() => readNewTransfer(store, current, "manual")).toThrow("同一交接序号的内容冲突");
  });

  it("坏 JSON、摘要不符、评论混入和结构错误分别拒绝", () => {
    const { store } = fixture("red");
    writePacket(store, "{坏 JSON");
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("交接包数据格式无效");

    const pkg = packet([project("p1", [{ source: source() }])]);
    writePacket(store, { ...pkg, digest: "0".repeat(64) });
    expect(() => readNewTransfer(store, undefined, "automatic")).toThrow("交接包完整性校验失败");

    const withComments = packet([
      project("p1", [{ source: source({ comments: [{ id: "c1" }] }) }]),
    ]);
    writePacket(store, withComments);
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow("交接包数据格式无效");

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
    mkdirSync(join(store.exchange, transferFilename));
    expect(() => readNewTransfer(store, undefined, "manual")).toThrow(
      "无法读取红区收件目录中的交接包",
    );
  });
});

describe("待提交与已接纳文件的暂存恢复", () => {
  it("暂存时为缺少正文的条目沿用同项目同 IR 的旧正文并重算摘要", () => {
    const { store } = fixture("red");
    const previous = packet([
      project("p1", [
        { source: source(), markdown: "# 旧正文", irDocument: confirmed },
        { source: source({ businessNo: "IR1002" }) },
      ]),
      project("p2", [{ source: source({ businessNo: "IR1003" }), markdown: "# 别项目正文" }]),
    ]);
    const next = packet(
      [
        project("p1", [
          { source: source({ name: "新名" }) },
          // 已有新正文的条目不被旧正文覆盖。
          { source: source({ businessNo: "IR1002" }), markdown: "# 新正文" },
        ]),
        // 相同业务号只在原项目沿用，不跨项目借用。
        project("p2", [{ source: source({ businessNo: "IR1001" }) }]),
      ],
      { sequence: 2 },
    );
    const pending = stageTransfer(store, next, previous, "manual");
    expect(pending.sourceDigest).toBe(next.digest);
    expect(pending.digest).not.toBe(next.digest);
    expect(pending.data.projects[0]?.requirements[0]).toMatchObject({
      markdown: "# 旧正文",
      irDocument: confirmed,
    });
    expect(pending.data.projects[0]?.requirements[1]?.markdown).toBe("# 新正文");
    expect(pending.data.projects[1]?.requirements[0]?.markdown).toBeUndefined();
    expect(readPendingTransfer(store, "manual")).toEqual(pending);

    promotePendingTransfer(store);
    expect(readPendingTransfer(store, "manual")).toBeUndefined();
    expect(readAcceptedTransfer(store, "manual")).toEqual(pending);
  });

  it("没有可沿用正文时暂存摘要保持原包摘要，缺失的接纳/待提交文件返回空", () => {
    const { store } = fixture("red");
    expect(readAcceptedTransfer(store, "manual")).toBeUndefined();
    expect(readPendingTransfer(store, "manual")).toBeUndefined();
    const pkg = packet([project("p1", [{ source: source() }])]);
    const pending = stageTransfer(store, pkg, undefined, "automatic");
    expect(pending).toEqual({ ...pkg, sourceDigest: pkg.digest });
    const previousNoBody = packet([project("p1", [{ source: source({ name: "旧" }) }])]);
    const pending2 = stageTransfer(store, pkg, previousNoBody, "automatic");
    expect(pending2.digest).toBe(pkg.digest);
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
    await expect(transfer.publish(snapshot())).resolves.toEqual({
      status: "completed",
      projectCount: 2,
      count: 2,
      documentCount: 1,
    });
    const stored = JSON.parse(
      readFileSync(join(store.exchange, transferFilename), "utf8"),
    ) as TransferPackage;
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

    await expect(transfer.publish({ projects: [] })).resolves.toEqual({
      status: "completed",
      projectCount: 0,
      count: 0,
      documentCount: 0,
    });
    const again = JSON.parse(
      readFileSync(join(store.exchange, transferFilename), "utf8"),
    ) as TransferPackage;
    expect(again.data.sequence).toBe(2);
    expect(again.data.projects).toEqual([]);
  });

  it("红区不允许发布，非法快照在分配序号前被拒绝且不落盘", async () => {
    const red = fixture("red");
    await expect(fileTransfer(red.store).publish(snapshot())).rejects.toThrow(
      "只允许黄区向红区发送交接包",
    );
    expect(existsSync(join(red.store.exchange, transferFilename))).toBe(false);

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
    expect(existsSync(join(yellow.store.exchange, transferFilename))).toBe(false);
  });

  it("写入失败仍消耗序号，下一次发布跳过该序号且不复用已发布序号", async () => {
    const { store } = fixture("yellow");
    const transfer = fileTransfer(store);
    await transfer.publish(snapshot());
    rmSync(store.exchange, { recursive: true, force: true });
    await expect(transfer.publish(snapshot())).rejects.toThrow();
    expect(store.get<number>("outgoing-sequence")).toBe(2);
    mkdirSync(store.exchange, { recursive: true });
    await transfer.publish(snapshot());
    const stored = JSON.parse(
      readFileSync(join(store.exchange, transferFilename), "utf8"),
    ) as TransferPackage;
    expect(stored.data.sequence).toBe(3);
  });
});
