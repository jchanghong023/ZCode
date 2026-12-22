import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AIREQ_ROLE_ADMINISTRATOR, type AIReqRequirementFieldEdit } from "@zcode/services/aireq";
import { expect, it, vi } from "bun:test";
import { openProduction } from "../../../packages/server/src/aireq/production-store.js";
import { readRequirementEdits } from "../../../packages/server/src/aireq/requirement-operations.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";

const cloud = vi.hoisted(() => ({
  editCloudDragonRequirement: vi.fn(),
  readCloudDragonProjects: vi.fn(),
  readCloudDragonRequirements: vi.fn(),
}));

// 只替换云龙端口，保留真实目录投影和操作历史存储。
vi.mock("../../../packages/server/src/aireq/clouddragon.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../packages/server/src/aireq/clouddragon.js")>();
  return {
    ...actual,
    editCloudDragonRequirement: cloud.editCloudDragonRequirement,
    readCloudDragonProjects: cloud.readCloudDragonProjects,
    readCloudDragonRequirements: cloud.readCloudDragonRequirements,
  };
});

const projectId = "gmockwrite01";
const irId = "IR20990101000999";
const domain = "900001";
const identity = { employeeId: AIREQ_ROLE_ADMINISTRATOR, clientId: "aireq-edit-history-ut" };
const ir = {
  businessNo: irId,
  domain,
  name: "需求",
  description: "",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};
const edit: AIReqRequirementFieldEdit = {
  field: "name",
  value: "草稿",
  format: "text",
  expected: "需求",
};
const changes = [{ field: "name", label: "标题", before: null, after: "草稿" }];

it("操作历史只记确认写入，换域定位失败也不丢记录", async () => {
  cloud.readCloudDragonProjects.mockResolvedValue([{ id: projectId, name: "开发测试项目" }]);
  cloud.readCloudDragonRequirements.mockResolvedValue({
    items: [ir],
    domainNames: new Map([
      [domain, "原需求域"],
      ["900002", "目标需求域"],
    ]),
  });
  cloud.editCloudDragonRequirement.mockResolvedValueOnce({ ir, status: "conflict", changes });

  const root = await mkdtemp(join(tmpdir(), "aireq-edit-history-"));
  const store = openProduction("yellow", join(root, "yellow"), join(root, "exchange"));
  try {
    const service = new AIReqService({
      publish: async () => ({
        status: "confirmed",
        sequence: 1,
        projectCount: 0,
        count: 0,
        documentCount: 0,
      }),
    });
    const page = {};
    const target = { projectId, irId };

    const conflicted = await service.call(identity, "requirements.editField", [target, edit], page);
    expect(conflicted.status).toBe("conflict");
    expect(readRequirementEdits(target)).toEqual([]);

    // 回执确认的写入仍须记入操作历史。
    cloud.editCloudDragonRequirement.mockResolvedValueOnce({
      ir: { ...ir, name: "草稿" },
      status: "confirmed",
      changes,
    });
    const confirmed = await service.call(identity, "requirements.editField", [target, edit], page);
    expect(confirmed.status).toBe("confirmed");
    expect(readRequirementEdits(target)).toHaveLength(1);

    // 换域写入已确认但目录回读失败：按最近一次目录确认的目标域归属搬移此前和本次记录。
    const movedIrId = "IR20990101001000";
    cloud.editCloudDragonRequirement.mockResolvedValueOnce({
      ir: { ...ir, businessNo: movedIrId, domain: "900002" },
      status: "confirmed",
      changes,
    });
    cloud.readCloudDragonRequirements.mockRejectedValueOnce(new Error("云龙目录读取失败"));
    await expect(
      service.call(identity, "requirements.editField", [target, edit], page),
    ).rejects.toThrow("已更新需求空间");
    const movedTarget = { projectId, irId: movedIrId };
    expect(readRequirementEdits(target)).toEqual([]);
    expect(readRequirementEdits(movedTarget)).toHaveLength(2);

    // 目标域在现有目录中无唯一归属时不能猜项目，但审计记录必须留在旧键下。
    const unknownIrId = "IR20990101001001";
    cloud.editCloudDragonRequirement.mockResolvedValueOnce({
      ir: { ...ir, businessNo: unknownIrId, domain: "900099" },
      status: "confirmed",
      changes,
    });
    cloud.readCloudDragonRequirements.mockRejectedValueOnce(new Error("云龙目录读取失败"));
    await expect(
      service.call(identity, "requirements.editField", [target, edit], page),
    ).rejects.toThrow("已更新需求空间");
    expect(readRequirementEdits({ projectId, irId: unknownIrId })).toEqual([]);
    expect(readRequirementEdits(target)).toHaveLength(1);
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
