import type {
  AIReqCreateRequirementInput,
  AIReqDeleteRequirementInput,
  AIReqRequirementFieldChange,
} from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it, vi } from "bun:test";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import {
  clearRequirementMutation,
  moveRequirementEditHistory,
  readRequirementEdits,
  readRequirementMutation,
  recordRequirementEdit,
  saveRequirementMutation,
} from "../../../packages/server/src/aireq/requirement-operations.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import type * as CloudDragonModule from "../../../packages/server/src/aireq/clouddragon.js";
import {
  ADMIN,
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  type Harness,
} from "./harness.js";

const cloud = vi.hoisted(() => ({
  createCloudDragonRequirement: vi.fn(),
  deleteCloudDragonRequirement: vi.fn(),
  readCloudDragonProjects: vi.fn(),
  readCloudDragonRequirements: vi.fn(),
}));

// 只替换云龙端口；操作回执、页面目录与本地事务均为真实实现。
vi.mock("../../../packages/server/src/aireq/clouddragon.js", async (importOriginal) => {
  const actual = await importOriginal<typeof CloudDragonModule>();
  return {
    ...actual,
    createCloudDragonRequirement: cloud.createCloudDragonRequirement,
    deleteCloudDragonRequirement: cloud.deleteCloudDragonRequirement,
    readCloudDragonProjects: cloud.readCloudDragonProjects,
    readCloudDragonRequirements: cloud.readCloudDragonRequirements,
  };
});

const cloudIr = {
  businessNo: IR,
  domain: "900001",
  name: "云龙需求",
  description: "",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};

let harness: Harness;
let service: AIReqService;

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
  });
  service = new AIReqService({
    publish: async () => ({
      status: "confirmed",
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
  cloud.readCloudDragonProjects.mockResolvedValue([{ id: PROJECT, name: "工作流测试项目" }]);
  cloud.readCloudDragonRequirements.mockResolvedValue({
    items: [cloudIr],
    domainNames: new Map([
      ["900001", "需求域一"],
      ["900002", "需求域二"],
    ]),
  });
});

afterAll(async () => {
  await harness.cleanup();
});

it("需求创建先落 pending 回执，成功后同编号同参数不重复调用云龙", async () => {
  // 未加载页面目录时不能绕过目录校验直接写入。
  await expect(
    service.call(
      ADMIN,
      "requirements.create",
      [
        {
          projectId: PROJECT,
          domainId: "900001",
          title: "未加载页面",
          operationId: "create-no-page",
        },
      ],
      {},
    ),
  ).rejects.toThrow("请先加载当前项目后再操作。");

  await service.bootstrap(ADMIN);

  await expect(
    service.call(OUTSIDER, "requirements.create", [
      { projectId: PROJECT, domainId: "900001", title: "无权创建", operationId: "create-outsider" },
    ]),
  ).rejects.toThrow("此操作需要当前项目的开发或测试角色。");
  expect(cloud.createCloudDragonRequirement).not.toHaveBeenCalled();
  expect(
    readRequirementMutation(OUTSIDER, "create-outsider", {
      projectId: PROJECT,
      domainId: "900001",
      title: "无权创建",
      operationId: "create-outsider",
    }),
  ).toBeUndefined();

  await expect(
    service.call(ADMIN, "requirements.create", [
      {
        projectId: PROJECT,
        domainId: "999999",
        title: "错域需求",
        operationId: "create-bad-domain",
      },
    ]),
  ).rejects.toThrow("该需求域不属于当前项目，请刷新项目后重试。");
  expect(cloud.createCloudDragonRequirement).not.toHaveBeenCalled();

  const input: AIReqCreateRequirementInput = {
    projectId: PROJECT,
    domainId: "900001",
    title: "新需求",
    operationId: "create-1",
  };
  let seenPending: unknown;
  cloud.createCloudDragonRequirement.mockImplementationOnce(
    async (value: AIReqCreateRequirementInput) => {
      seenPending = readRequirementMutation(ADMIN, value.operationId, value);
      return { status: "confirmed" as const, irId: "IR900200" };
    },
  );
  await expect(service.call(ADMIN, "requirements.create", [input])).resolves.toEqual({
    status: "confirmed",
    irId: "IR900200",
  });
  expect(seenPending).toEqual({ status: "pending" });
  expect(cloud.createCloudDragonRequirement).toHaveBeenCalledTimes(1);
  expect(cloud.createCloudDragonRequirement).toHaveBeenCalledWith(input);
  expect(readRequirementMutation(ADMIN, "create-1", input)).toEqual({
    status: "confirmed",
    irId: "IR900200",
  });

  await expect(service.call(ADMIN, "requirements.create", [input])).resolves.toEqual({
    status: "confirmed",
    irId: "IR900200",
  });
  expect(cloud.createCloudDragonRequirement).toHaveBeenCalledTimes(1);

  await expect(
    service.call(ADMIN, "requirements.create", [{ ...input, title: "换了标题" }]),
  ).rejects.toThrow("操作编号已用于其他需求操作，请刷新后重试。");
  expect(cloud.createCloudDragonRequirement).toHaveBeenCalledTimes(1);

  // 幂等键包含客户端身份：另一客户端可用同编号完成自己的创建。
  const otherClient = { ...ADMIN, clientId: "server-workflow-admin-2" };
  cloud.createCloudDragonRequirement.mockImplementationOnce(async () => ({
    status: "confirmed" as const,
    irId: "IR900201",
  }));
  await expect(service.call(otherClient, "requirements.create", [input])).resolves.toEqual({
    status: "confirmed",
    irId: "IR900201",
  });
  expect(cloud.createCloudDragonRequirement).toHaveBeenCalledTimes(2);
});

it("云龙明确失败释放操作编号，未知结果保留 pending 供回查", async () => {
  const input: AIReqCreateRequirementInput = {
    projectId: PROJECT,
    domainId: "900002",
    title: "会失败的需求",
    operationId: "create-flaky",
  };
  cloud.createCloudDragonRequirement.mockRejectedValueOnce(new Error("云龙明确拒绝写入"));
  await expect(service.call(DEV, "requirements.create", [input])).rejects.toThrow(
    "云龙明确拒绝写入",
  );
  expect(readRequirementMutation(DEV, "create-flaky", input)).toBeUndefined();

  cloud.createCloudDragonRequirement.mockResolvedValueOnce({ status: "pending" as const });
  await expect(service.call(DEV, "requirements.create", [input])).resolves.toEqual({
    status: "pending",
  });
  expect(readRequirementMutation(DEV, "create-flaky", input)).toEqual({ status: "pending" });
  const calls = cloud.createCloudDragonRequirement.mock.calls.length;
  await expect(service.call(DEV, "requirements.create", [input])).resolves.toEqual({
    status: "pending",
  });
  expect(cloud.createCloudDragonRequirement.mock.calls.length).toBe(calls);
});

it("同一需求删除并发时第二次被拒绝，待删除完成回执可重放", async () => {
  const gate = Promise.withResolvers<{ status: "confirmed" }>();
  let entered = false;
  cloud.deleteCloudDragonRequirement.mockImplementationOnce(async () => {
    entered = true;
    return gate.promise;
  });
  const first: AIReqDeleteRequirementInput = {
    projectId: PROJECT,
    irId: IR,
    operationId: "delete-1",
  };
  const pending = service.call(DEV, "requirements.delete", [first]);
  await vi.waitFor(() => expect(entered).toBe(true));

  await expect(
    service.call(DEV, "requirements.delete", [{ ...first, operationId: "delete-2" }]),
  ).rejects.toThrow("该需求正在处理，请稍后操作。");
  expect(cloud.deleteCloudDragonRequirement).toHaveBeenCalledTimes(1);

  gate.resolve({ status: "confirmed" });
  await expect(pending).resolves.toEqual<unknown>({ status: "confirmed" });
  await expect(service.call(DEV, "requirements.delete", [first])).resolves.toEqual<unknown>({
    status: "confirmed",
  });
  expect(cloud.deleteCloudDragonRequirement).toHaveBeenCalledTimes(1);

  await expect(
    service.call(DEV, "requirements.delete", [
      { projectId: PROJECT, irId: "IR900999", operationId: "delete-missing" },
    ]),
  ).rejects.toThrow("当前项目不存在该需求。");
  expect(
    readRequirementMutation(DEV, "delete-missing", {
      projectId: PROJECT,
      irId: "IR900999",
      operationId: "delete-missing",
    }),
  ).toBeUndefined();
});

it("需求操作回执按身份与指纹隔离并真实落库", () => {
  const fingerprint = { projectId: PROJECT, title: "指纹" };
  saveRequirementMutation(DEV, "op-direct", fingerprint, { status: "pending" });
  expect(readRequirementMutation(DEV, "op-direct", fingerprint)).toEqual({ status: "pending" });
  expect(() =>
    readRequirementMutation(DEV, "op-direct", { projectId: PROJECT, title: "其他" }),
  ).toThrow("操作编号已用于其他需求操作，请刷新后重试。");
  expect(
    readRequirementMutation({ ...DEV, clientId: "another-client" }, "op-direct", fingerprint),
  ).toBeUndefined();
  expect(
    readRequirementMutation({ ...DEV, employeeId: OUTSIDER.employeeId }, "op-direct", fingerprint),
  ).toBeUndefined();

  const key = `requirement-mutation:${JSON.stringify([DEV.employeeId, DEV.clientId, "op-direct"])}`;
  expect(harness.store.get(key)).toMatchObject({ result: { status: "pending" } });

  clearRequirementMutation(DEV, "op-direct");
  expect(readRequirementMutation(DEV, "op-direct", fingerprint)).toBeUndefined();
  expect(harness.store.get(key)).toBeUndefined();
});

it("编辑历史只在有变更时记录并可整段搬移，重复搬移不重复追加", () => {
  const source = { projectId: PROJECT, irId: IR };
  const destination = { projectId: PROJECT, irId: "IR900300" };
  const change = (after: string): AIReqRequirementFieldChange => ({
    field: "name",
    label: "标题",
    before: null,
    after,
  });

  withAIReqIdentity(DEV, () => {
    recordRequirementEdit(source, []);
    expect(readRequirementEdits(source)).toEqual([]);
    recordRequirementEdit(source, [change("草稿一")]);
    recordRequirementEdit(source, [change("草稿二")]);
  });

  const edits = readRequirementEdits(source);
  expect(edits).toHaveLength(2);
  expect(edits.map(({ changes }) => changes[0]?.after)).toEqual(["草稿一", "草稿二"]);
  expect(edits[0]).toMatchObject({
    type: "editFields",
    employeeId: DEV.employeeId,
    employeeNumber: DEV_NUMBER,
    employeeName: { zh: "开发甲" },
  });
  expect(edits[0]?.id).not.toBe(edits[1]?.id);
  expect(Number.isNaN(Date.parse(edits[0]!.occurredAt))).toBe(false);

  withAIReqIdentity(OUTSIDER, () => recordRequirementEdit(destination, [change("已有目标记录")]));
  moveRequirementEditHistory(destination, destination);
  expect(readRequirementEdits(destination)).toHaveLength(1);

  moveRequirementEditHistory(source, destination);
  expect(readRequirementEdits(source)).toEqual([]);
  expect(readRequirementEdits(destination).map(({ changes }) => changes[0]?.after)).toEqual([
    "已有目标记录",
    "草稿一",
    "草稿二",
  ]);

  // 来源已清空后再次搬移是空操作，不会复制第二份历史。
  moveRequirementEditHistory(source, destination);
  expect(readRequirementEdits(destination)).toHaveLength(3);
});
