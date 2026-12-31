import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import {
  cloudDragonProposalFields,
  type CloudDragonRequirement,
} from "../../../packages/server/src/aireq/clouddragon.js";
import { digestValue } from "../../../packages/server/src/aireq/content-digest.js";
import {
  stageTransfer,
  transferPackageFilename,
  type TransferPackage,
} from "../../../packages/server/src/aireq/file-exchange.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { sharedPublicationPrefix } from "../../../packages/server/src/aireq/project-files.js";
import { createRedZoneReceiver, readPersistedRedHandoffStatus } from "../../../packages/server/src/aireq/zone-receiver.js";
import type {
  RequirementGroup,
  WorkflowState,
} from "../../../packages/server/src/aireq/workflow-state.js";

const roots: string[] = [];
const stores: ProductionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.db.close();
    } catch {
      // 清理失败不替代测试结论。
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const source: CloudDragonRequirement = {
  businessNo: "IR1001",
  name: "需求一",
  description: "说明一",
  creator: "creator1",
  submitter: "submitter1",
  createDate: "2026-01-01",
  domain: "900001",
};
function existingRequirement(): RequirementGroup {
  return {
    id: "IR1001",
    projectId: "p1",
    title: "需求一",
    originalText: "说明一",
    sourceDescription: "说明一",
    submittedBy: "submitter1",
    releaseId: "",
    createdAt: "2026-01-01",
    cloudFields: cloudDragonProposalFields(source, "支付域"),
    documentPath: "docs/areq/IR1001/requirements.md",
    revision: 7,
    srIds: [],
    sessions: [],
    documentHistory: [],
    documentReviews: [],
  } as RequirementGroup;
}
function packet(
  overrides: {
    format?: 1 | 2;
    sequence?: number;
    markdown?: string;
    irDocument?: { version: number; lastConfirmedVersion: number; updatedAt: string };
  } = {},
): TransferPackage {
  const data: TransferPackage["data"] = {
    format: overrides.format ?? 2,
    sequence: overrides.sequence ?? 1,
    projects: [
      {
        id: "p1",
        name: "项目p1",
        requirements: [
          {
            source,
            domainName: "支付域",
            ...(overrides.markdown === undefined
              ? {}
              : { markdown: overrides.markdown, irDocument: overrides.irDocument }),
          },
        ],
      },
    ],
  };
  return { data, digest: digestValue(data) };
}
const v1 = { version: 1, lastConfirmedVersion: 1, updatedAt: "2026-01-01T00:00:00Z" };

function fixture(zone: "red" | "yellow") {
  const root = mkdtempSync(join(tmpdir(), "aireq-receiver-"));
  roots.push(root);
  const store = new ProductionStore(zone, join(root, "data"), join(root, "exchange"));
  stores.push(store);
  let state: WorkflowState = {
    revision: 1,
    projects: [],
    projectRoleMembers: [],
    requirements: [existingRequirement()],
  };
  const installed: WorkflowState[] = [];
  const queued: { irId: string; sequence: number }[] = [];
  let notifications = 0;
  let restored = 0;
  const receiver = createRedZoneReceiver({
    current: () => state,
    isLanded: (row) => queued.some(({ irId }) => irId === row.id),
    install: (next) => {
      installed.push(next);
      state = next;
    },
    queueShared: (_store, row, sequence) => {
      queued.push({ irId: row.id, sequence });
    },
    notify: () => { notifications++; },
    restore: () => {
      restored += 1;
    },
  });
  return {
    store,
    receiver,
    installed,
    queued,
    notifications: () => notifications,
    restored: () => restored,
    state: () => state,
    writeIncoming: (value: TransferPackage, bytes = JSON.stringify(value)) =>
      writeFileSync(join(store.exchange, transferPackageFilename(value)), bytes),
  };
}

describe("红区接纳的状态推进", () => {
  it("空收件箱先建立投影，后续非显式读取复用同一投影对象", async () => {
    const env = fixture("red");
    const first = await env.receiver.read(env.store, false);
    expect(first.projects).toEqual([]);
    expect(first.requirements).toEqual([]);
    expect(env.receiver.importedSequence()).toBeUndefined();
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBeUndefined();
    await expect(env.receiver.read(env.store, false)).resolves.toBe(first);
    expect(env.installed).toEqual([]);
  });

  it("已定版正文完成暂存、提交、投递排队和接纳，重复显式读取保持幂等", async () => {
    const env = fixture("red");
    env.writeIncoming(packet({ markdown: "# 定版正文", irDocument: v1 }));
    const projection = await env.receiver.read(env.store, true);
    expect(projection.requirements).toHaveLength(1);
    expect(env.installed).toHaveLength(1);
    expect(env.queued).toEqual([{ irId: "IR1001", sequence: 1 }]);
    expect(env.notifications()).toBe(1);
    expect(env.receiver.importedSequence()).toBe(1);
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 定版正文");
    expect(env.state().requirements[0]).toMatchObject({
      revision: 8,
      irDocument: v1,
    });
    expect(existsSync(join(env.store.root, "aireq-transfer-accepted.json"))).toBe(true);
    expect(existsSync(join(env.store.root, "aireq-transfer-pending.json"))).toBe(false);

    await env.receiver.read(env.store, true);
    expect(env.installed).toHaveLength(1);
    expect(env.queued).toHaveLength(1);
    expect(env.notifications()).toBe(1);
  });

  it("更高序号但目录、正文与定版活动均未变化时只推进水位，不重新安装投递", async () => {
    const env = fixture("red");
    env.writeIncoming(packet({ markdown: "# 定版正文", irDocument: v1, sequence: 1 }));
    await env.receiver.read(env.store, true);
    env.writeIncoming(packet({ markdown: "# 定版正文", irDocument: v1, sequence: 2 }));
    await env.receiver.read(env.store, true);
    expect(env.receiver.importedSequence()).toBe(2);
    expect(env.installed).toHaveLength(1);
    expect(env.notifications()).toBe(2);
    expect(env.queued).toHaveLength(1);
    expect(env.state().requirements[0]?.revision).toBe(8);
  });

  it("拒绝格式二草稿，格式一正文仅更新目录且不排队投递", async () => {
    const draft = fixture("red");
    draft.writeIncoming(
      packet({
        markdown: "# 草稿",
        irDocument: { version: 2, lastConfirmedVersion: 1, updatedAt: v1.updatedAt },
      }),
    );
    await expect(draft.receiver.read(draft.store, true)).rejects.toThrow("缺失或未定版");
    expect(draft.installed).toHaveLength(0);
    expect(draft.queued).toEqual([]);
    expect(draft.receiver.readImportedRequirement("p1", "IR1001")).toBeUndefined();
    expect(draft.state().requirements[0]?.irDocument).toBeUndefined();

    const legacy = fixture("red");
    legacy.writeIncoming(packet({ format: 1, markdown: "# 旧包正文", irDocument: v1 }));
    await legacy.receiver.read(legacy.store, true);
    expect(legacy.queued).toEqual([]);
    expect(legacy.receiver.readImportedRequirement("p1", "IR1001")).toBeUndefined();
    expect(legacy.state().requirements[0]?.irDocument).toBeUndefined();
  });

  it("接纳回退定版包但保留本地正式正文，更新定版时解除冲突", async () => {
    const env = fixture("red");
    const current = { version: 5, lastConfirmedVersion: 5, updatedAt: "2026-02-01T00:00:00Z" };
    env.writeIncoming(packet({ markdown: "# 已接纳", irDocument: current }));
    await env.receiver.read(env.store, true);

    env.writeIncoming(packet({
      sequence: 2,
      markdown: "# 旧版本正文",
      irDocument: { version: 3, lastConfirmedVersion: 3, updatedAt: "2026-01-03T00:00:00Z" },
    }));
    await env.receiver.read(env.store, true);
    expect(env.receiver.status(env.store)).toMatchObject({
      acceptedSequence: 2,
      basisConflicts: [{ projectId: "p1", irId: "IR1001", incomingVersion: 3, acceptedVersion: 5 }],
    });
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 已接纳");
    expect(env.state().requirements[0]?.irDocument).toEqual(current);
    expect(env.queued).toEqual([{ irId: "IR1001", sequence: 1 }]);

    const next = { version: 6, lastConfirmedVersion: 6, updatedAt: "2026-03-01T00:00:00Z" };
    env.writeIncoming(packet({ sequence: 3, markdown: "# 新定版", irDocument: next }));
    await expect(env.receiver.read(env.store, true)).resolves.toMatchObject({
      requirements: [{ id: "IR1001", irDocument: next }],
    });
    expect(env.receiver.importedSequence()).toBe(3);
    expect(env.receiver.status(env.store).basisConflicts).toEqual([]);
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 新定版");
    expect(env.queued).toEqual([{ irId: "IR1001", sequence: 1 }, { irId: "IR1001", sequence: 3 }]);
  });
});

describe("红区接收的恢复与故障隔离", () => {
  it("待提交文件在新接收器启动读取时先提交再转为已接纳", async () => {
    const env = fixture("red");
    stageTransfer(
      env.store,
      packet({ markdown: "# 恢复正文", irDocument: v1 }),
      "manual",
    );
    const projection = await env.receiver.read(env.store, true);
    expect(projection.requirements).toHaveLength(1);
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 恢复正文");
    expect(env.installed).toHaveLength(1);
    expect(existsSync(join(env.store.root, "aireq-transfer-pending.json"))).toBe(false);
    expect(existsSync(join(env.store.root, "aireq-transfer-accepted.json"))).toBe(true);
  });

  it("已接纳文件高于持久化水位时按旧版恢复路径重新提交", async () => {
    const env = fixture("red");
    writeFileSync(
      join(env.store.root, "aireq-transfer-accepted.json"),
      JSON.stringify(packet({ markdown: "# 已接纳恢复", irDocument: v1 })),
    );
    await env.receiver.read(env.store, true);
    expect(env.receiver.importedSequence()).toBe(1);
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 已接纳恢复");
    expect(env.queued).toEqual([{ irId: "IR1001", sequence: 1 }]);
  });

  it("接纳后收件文件损坏时自动读取沿用旧投影，显式刷新才报错且不推进状态", async () => {
    const env = fixture("red");
    env.writeIncoming(packet({ markdown: "# 定版正文", irDocument: v1 }));
    const projection = await env.receiver.read(env.store, true);
    env.writeIncoming(packet({ sequence: 2 }), "{损坏");
    await expect(env.receiver.read(env.store, false)).resolves.toBe(projection);
    await expect(env.receiver.read(env.store, true)).rejects.toThrow("交接包数据格式无效");
    expect(env.installed).toHaveLength(1);
    expect(env.receiver.importedSequence()).toBe(1);
    expect(env.receiver.status(env.store)).toMatchObject({
      status: "failed", sequence: 2, acceptedSequence: 1, acceptedAt: expect.any(Number),
    });
  });

  it("停机查询同时显示最近接纳时间、随后接收失败及各项目待投递原因", async () => {
    const env = fixture("red");
    env.writeIncoming(packet({ markdown: "# 定版正文", irDocument: v1 }));
    await env.receiver.read(env.store, true);
    const acceptedAt = env.receiver.status(env.store).updatedAt;
    for (const [projectId, reason] of [["p1", "工作目录未配置"], ["p2", "正文路径被占用"]] as const)
      env.store.set(sharedPublicationPrefix + JSON.stringify([projectId, "IR1001"]), { projectId, irId: "IR1001", reason });
    env.writeIncoming(packet({ sequence: 3 }), "{");
    await expect(env.receiver.read(env.store, true)).rejects.toThrow("交接包数据格式无效");
    expect(readPersistedRedHandoffStatus(env.store)).toMatchObject({
      status: "failed", sequence: 3, acceptedSequence: 1, acceptedAt, reason: "交接包数据格式无效。",
      pendingProjects: ["p1", "p2"], pendingProjectReasons: { p1: "工作目录未配置", p2: "正文路径被占用" },
    });
  });

  it("扫描失败无法识别收件编号时不误报为已接纳编号", async () => {
    const env = fixture("red");
    env.writeIncoming(packet());
    await env.receiver.read(env.store, true);
    renameSync(env.store.exchange, env.store.exchange + ".prior");
    writeFileSync(env.store.exchange, "路径被占用");
    await expect(env.receiver.read(env.store, true)).rejects.toThrow("无法读取红区收件目录");
    expect(env.receiver.status(env.store)).toMatchObject({ status: "failed", sequence: undefined });
    expect(env.receiver.importedSequence()).toBe(1);
  });

  it("重复项目的收件包被拒绝，目录水位和已安装状态不变", async () => {
    const env = fixture("red");
    const duplicate = packet({ markdown: "# 正文", irDocument: v1 });
    duplicate.data.projects.push({ ...duplicate.data.projects[0]! });
    duplicate.digest = digestValue(duplicate.data);
    env.writeIncoming(duplicate);
    await expect(env.receiver.read(env.store, true)).rejects.toThrow("重复项目或 IR");
    expect(env.installed).toEqual([]);
    expect(env.receiver.importedSequence()).toBeUndefined();
    expect(env.store.get("received-catalogue")).toBeUndefined();
  });
});

describe("红区接收器启动", () => {
  it("启动恢复失败后进入排空，普通读取与刷新都不能重新接纳或补投", async () => {
    const env = fixture("red");
    const pendingPath = join(env.store.root, "aireq-transfer-pending.json");
    writeFileSync(pendingPath, "{");
    const stop = env.receiver.start(env.store);
    stop();
    const failure = env.receiver.status(env.store);
    expect(failure.status).toBe("failed");
    env.receiver.drain();
    rmSync(pendingPath);
    env.writeIncoming(packet({ markdown: "# 不可接收", irDocument: v1 }));
    await expect(env.receiver.read(env.store, false)).rejects.toThrow("服务正在停止");
    await expect(env.receiver.read(env.store, true)).rejects.toThrow("服务正在停止");
    expect(env.receiver.status(env.store)).toEqual(failure);
    expect(env.restored()).toBe(0);
    expect(env.queued).toEqual([]);
    expect(env.store.get("received-catalogue")).toBeUndefined();
  });

  it("只停轮询仍可手动接收，排空时只读已有投影", async () => {
    const env = fixture("red");
    const stop = env.receiver.start(env.store);
    stop();
    env.writeIncoming(packet({ markdown: "# 手动接收", irDocument: v1 }));
    const catalogue = await env.receiver.read(env.store, true);
    env.receiver.drain();
    env.writeIncoming(packet({ sequence: 2 }));
    expect(await env.receiver.read(env.store, false)).toBe(catalogue);
    expect(env.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 手动接收");
    expect(env.receiver.importedSequence()).toBe(1);
  });

  it("黄区拒绝启动监听，红区同步恢复后由所有者执行恢复回调", async () => {
    const yellow = fixture("yellow");
    expect(() => yellow.receiver.start(yellow.store)).toThrow("只有红区可接收交接包");

    const red = fixture("red");
    const stop = red.receiver.start(red.store);
    try {
      expect(red.restored()).toBe(1);
      red.writeIncoming(packet({ markdown: "# 启动后正文", irDocument: v1 }));
      await red.receiver.read(red.store, true);
      expect(red.receiver.readImportedRequirement("p1", "IR1001")).toBe("# 启动后正文");
    } finally {
      stop();
    }
  });
});
