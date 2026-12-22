import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "bun:test";
import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import { deleteCloudDragonRequirement } from "../../packages/server/src/aireq/clouddragon.js";
import { recordRequirementEdit, readRequirementEdits } from "../../packages/server/src/aireq/requirement-operations.js";
import { openProduction } from "../../packages/server/src/aireq/production-store.js";
import { AIReqService } from "../../packages/server/src/aireq/service.js";
import { seedAnonymousAllowlist } from "../anonymous-allowlist.js";

// 仅使用本测试自启的隔离离线云龙与业务库，不连 ST_BASE_URL，也不触碰共享项目数据。
it("黄区增删云龙需求：权限、幂等、真实回查、待核对与本地历史", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-mutations-"));
  const cloudDragonDb = join(root, "clouddragon.sqlite");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DB", cloudDragonDb);
  vi.stubEnv("ZCODE_EMBEDDED_CLOUDDRAGON", "0");
  seedAnonymousAllowlist(join(root, "yellow"));
  const store = openProduction("yellow", join(root, "yellow"), join(root, "exchange"));
  const service = new AIReqService({
    publish: async () => ({
      status: "confirmed",
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
  const admin = { employeeId: AIREQ_ROLE_ADMINISTRATOR, clientId: "mutations-admin" };
  const outsider = { employeeId: "a00000020", clientId: "mutations-outsider" };
  const projectId = "gmockdev01";
  const otherProjectId = "gmockdev02";
  const domainId = "900001";
  const page = {};
  const operation = (label: string) => `${label}-${crypto.randomUUID()}`;
  const listed = (id: string) => {
    const result = spawnSync(
      process.execPath,
      ["scripts/mock-clouddragon/cli.mjs", "--project", projectId, "ir", "list", "--all", "--compact"],
      { encoding: "utf8", env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: cloudDragonDb } },
    );
    expect(result.status, result.stderr).toBe(0);
    const groups = JSON.parse(result.stdout).data.domains as {
      items: { businessNo: string }[];
    }[];
    return groups.some((group) => group.items.some((item) => item.businessNo === id));
  };
  try {
    expect((await service.bootstrap(admin, page)).capabilities.canDeleteCloudRequirements).toBe(
      true,
    );

    await expect(
      service.call(
        outsider,
        "requirements.create",
        [{ projectId, domainId, title: "无权限创建", operationId: operation("denied") }],
        page,
      ),
    ).rejects.toThrow();
    expect(listed("IR20990101000001")).toBe(true);

    const title = `ST 新建 ${crypto.randomUUID()}`;
    const createOperation = operation("create");
    const created = await service.call(
      admin,
      "requirements.create",
      [{ projectId, domainId, title, operationId: createOperation }],
      page,
    );
    expect(created.status).toBe("confirmed");
    expect(created.irId).toMatch(/^IR\d+$/);
    expect(listed(created.irId!)).toBe(true);
    const irId = created.irId!;

    // 同一编号与同一参数返回原回执；改参数复用编号被拒绝且不写云龙。
    const repeated = await service.call(
      admin,
      "requirements.create",
      [{ projectId, domainId, title, operationId: createOperation }],
      page,
    );
    expect(repeated).toEqual(created);
    await expect(
      service.call(
        admin,
        "requirements.create",
        [{ projectId, domainId, title: "复用编号的其他需求", operationId: createOperation }],
        page,
      ),
    ).rejects.toThrow();
    expect(listed(irId)).toBe(true);

    await service.call(admin, "projects.refreshSnapshot", [{ projectId }], page);
    await expect(
      service.call(
        outsider,
        "requirements.delete",
        [{ projectId, irId, operationId: operation("denied-delete") }],
        page,
      ),
    ).rejects.toThrow("此操作需要当前项目的开发或测试角色。");
    await expect(
      service.call(
        admin,
        "requirements.delete",
        [{ projectId: otherProjectId, irId, operationId: operation("cross-project") }],
        page,
      ),
    ).rejects.toThrow();
    expect(listed(irId)).toBe(true);

    // 本地字段历史不随云龙删除消失。
    recordRequirementEdit({ projectId, irId }, [
      { field: "name", label: "标题", before: "旧标题", after: title },
    ]);
    const deleteOperation = operation("delete");
    const deleted = await service.call(
      admin,
      "requirements.delete",
      [{ projectId, irId, operationId: deleteOperation }],
      page,
    );
    expect(deleted).toMatchObject({ status: "confirmed", irId });
    expect(listed(irId)).toBe(false);
    expect(readRequirementEdits({ projectId, irId })).toHaveLength(1);
    const repeatedDelete = await service.call(
      admin,
      "requirements.delete",
      [{ projectId, irId, operationId: deleteOperation }],
      page,
    );
    expect(repeatedDelete).toMatchObject({ status: "confirmed", irId });

    // 回执不明时保留待核对，重复请求不重放。
    const pendingTitle = `ST 待核对 ${crypto.randomUUID()}`;
    const pendingCreate = await service.call(
      admin,
      "requirements.create",
      [{ projectId, domainId, title: pendingTitle, operationId: operation("pending-create") }],
      page,
    );
    expect(pendingCreate.status).toBe("confirmed");
    const pendingIrId = pendingCreate.irId!;
    await service.call(admin, "projects.refreshSnapshot", [{ projectId }], page);
    vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED", "1");
    const pendingOperation = operation("pending-delete");
    const pending = await service.call(
      admin,
      "requirements.delete",
      [{ projectId, irId: pendingIrId, operationId: pendingOperation }],
      page,
    );
    expect(pending).toMatchObject({ status: "pending", irId: pendingIrId });
    expect(listed(pendingIrId)).toBe(true);
    expect(
      await service.call(
        admin,
        "requirements.delete",
        [{ projectId, irId: pendingIrId, operationId: pendingOperation }],
        page,
      ),
    ).toMatchObject({ status: "pending", irId: pendingIrId });
    expect(listed(pendingIrId)).toBe(true);
    vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED", "0");

    // 沿用本页已读的离线目录；正式模式的删除入口和 RPC 都不能执行，也不会连接云龙。
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", undefined);
    expect((await service.bootstrap(admin, page)).capabilities).toMatchObject({
      canEditCloudRequirements: true,
      canDeleteCloudRequirements: false,
    });
    await expect(
      service.call(
        admin,
        "requirements.delete",
        [{ projectId, irId: pendingIrId, operationId: operation("unsupported-delete") }],
        page,
      ),
    ).rejects.toThrow("正式删除接口待正式确认，暂不可用。");

    // 红区不调用删除命令。
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "disabled");
    await expect(
      deleteCloudDragonRequirement({ projectId, irId: pendingIrId, domain: domainId }),
    ).rejects.toThrow(/不连接云龙/);
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
    expect(listed(pendingIrId)).toBe(true);
    expect(store.get<string>("zone")).toBe("yellow");
  } finally {
    store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
