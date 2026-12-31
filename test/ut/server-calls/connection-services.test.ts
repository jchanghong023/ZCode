import { IZCodeAgentService, ServiceCollection } from "@zcode/services";
import {
  IAIReqService as AIReqDescriptor,
  type AIReqIdentity,
  type AIReqProposalTablePreferences,
  type IAIReqService,
} from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it, vi } from "bun:test";
import {
  createAIReqConnectionEmployeeBinding,
  currentIdentity,
  withAIReqIdentity,
} from "../../../packages/server/src/aireq/identity.js";
import type { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import {
  getConnectionServices,
  registerAIReqConnection,
  AIReqService,
} from "../../../packages/server/src/aireq/service.js";
import {
  configureAIReqAdministrators,
  importSystemAllowlist,
  readSystemAllowlist,
} from "../../../packages/server/src/aireq/system-allowlist.js";
import { allowlistBytes, memberRow } from "../server-access/helpers.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import {
  ADMIN,
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  PROJECT_NAME,
  TESTER_NUMBER,
  type Harness,
} from "../server-workflow/harness.js";

interface NativeRequest {
  sessionId?: string;
  envelope?: { clientId?: string; sessionId?: string };
}

interface NativeStub {
  plainValue: number;
  onCustomEvent: () => void;
  plainMethod: (request: NativeRequest) => unknown;
  getSkillReferenceCatalog: (request: unknown) => Promise<unknown>;
  listRecentAIReqDiscussions: (request?: unknown) => Promise<unknown[]>;
  sendConversationCommandV4: (request: NativeRequest) => unknown;
}

function recentDiscussion(irId: string) {
  return {
    projectId: PROJECT,
    irId,
    releaseId: "release-1",
    phase: "solution",
    projectName: PROJECT_NAME,
    title: "交接需求",
    lastActivityAt: 1,
    running: false,
    participated: true,
  };
}

function seedReceivedCatalogue(store: ProductionStore): void {
  store.set("received-catalogue", {
    sequence: 1,
    digest: "0".repeat(64),
    projects: [
      {
        id: PROJECT,
        name: PROJECT_NAME,
        requirements: [
          {
            source: {
              businessNo: IR,
              name: "交接需求",
              pi: "release-1",
              description: "",
              creator: "",
              submitter: "",
              createDate: "",
              domain: "1",
            },
          },
        ],
      },
    ],
  });
}

let harness: Harness;
let service: AIReqService;
let services: ServiceCollection;
let nativeStub: NativeStub;
let facade: NativeStub;
let scoped: IAIReqService;

beforeAll(async () => {
  harness = await createHarness({ zone: "red", extraSeed: seedReceivedCatalogue });
  service = new AIReqService({
    publish: async () => ({
      status: "confirmed" as const,
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
  nativeStub = {
    plainValue: 42,
    onCustomEvent: vi.fn(),
    plainMethod: (request: NativeRequest) => ({
      employeeId: currentIdentity()?.employeeId,
      clientId: currentIdentity()?.clientId,
      sessionId: request.sessionId,
    }),
    getSkillReferenceCatalog: async () => ({ skills: [{ id: "skill-1" }], total: 99 }),
    listRecentAIReqDiscussions: async () => [
      { ...recentDiscussion(IR), title: "另一页标题", projectName: "另一页项目", releaseId: "release-2" },
      recentDiscussion("IR404404"),
      { ...recentDiscussion(IR), projectId: "project-other" },
    ],
    sendConversationCommandV4: vi.fn((request: NativeRequest) => ({
      sentFor: request.envelope?.clientId,
    })),
  };
  services = new ServiceCollection()
    .register(AIReqDescriptor, service.remote)
    .register(IZCodeAgentService, nativeStub as unknown as IZCodeAgentService);
  const overrides = getConnectionServices(services, DEV);
  facade = overrides.get(IZCodeAgentService.channelName) as unknown as NativeStub;
  scoped = overrides.get(AIReqDescriptor.channelName) as unknown as IAIReqService;
});

afterAll(async () => {
  await harness.cleanup();
});

it("未装配共享业务 owner 时连接服务与连接登记明确失败", () => {
  const fakeRemote = {} as unknown as IAIReqService;
  const unowned = new ServiceCollection()
    .register(AIReqDescriptor, fakeRemote)
    .register(IZCodeAgentService, nativeStub as unknown as IZCodeAgentService);
  expect(() => getConnectionServices(unowned, DEV)).toThrow("AIReq共享业务owner尚未装配。");
  expect(() => registerAIReqConnection(unowned, DEV, "10.0.0.1")).toThrow(
    "AIReq连接owner尚未装配。",
  );
  expect(() =>
    registerAIReqConnection(services, { employeeId: "bad", clientId: "x" }, null),
  ).toThrow("请输入有效工号。");
});

it("scopedBusiness 只接受固定连接身份，额外参数被拒", async () => {
  expect(() =>
    scoped.bootstrap({ employeeId: DEV.employeeId, clientId: "another-client" }),
  ).toThrow("连接身份已变化，请重新进入工作区。");
  expect(() =>
    scoped.bootstrap({ employeeId: OUTSIDER.employeeId, clientId: DEV.clientId }),
  ).toThrow("连接身份已变化，请重新进入工作区。");
  await expect(scoped.bootstrap(DEV)).resolves.toMatchObject({
    capabilities: { canConfigureProjectRepository: true },
  });

  const looseScoped = scoped as unknown as { call: (...args: unknown[]) => unknown };
  expect(() => looseScoped.call(DEV, "readPresence", [], "extra")).toThrow(
    expect.objectContaining({ code: "INVALID_ARGUMENT", publicMessage: true }),
  );
  await expect(scoped.call(DEV, "readPresence", [])).resolves.toMatchObject({ rows: [] });
});

it("原生门面固定连接身份，事件与普通属性原样透传", () => {
  expect(facade.plainValue).toBe(42);
  expect(facade.onCustomEvent).toBe(nativeStub.onCustomEvent);
  expect(facade.plainMethod({})).toEqual({
    employeeId: DEV.employeeId,
    clientId: DEV.clientId,
    sessionId: undefined,
  });
});

it("原生命令拒绝伪造连接编号，读取时不可冒用他人的私有会话", () => {
  const published = sessionRef(PROJECT, IR, "solution").sessionId;
  expect(() =>
    facade.sendConversationCommandV4({ envelope: { clientId: "spoofed-client" } }),
  ).toThrow("连接身份已变化，请重新进入工作区。");
  expect(() => facade.sendConversationCommandV4({})).toThrow("连接身份已变化，请重新进入工作区。");
  expect(nativeStub.sendConversationCommandV4).not.toHaveBeenCalled();

  // 他人草稿会话：原生方法不被触达。
  withAIReqIdentity(DEV, () => service.registerNativeDraft("outsider-draft", () => true));
  const outsiderOverrides = getConnectionServices(services, OUTSIDER);
  const outsiderFacade = outsiderOverrides.get(
    IZCodeAgentService.channelName,
  ) as unknown as NativeStub;
  expect(() => outsiderFacade.plainMethod({ sessionId: "outsider-draft" })).toThrow(
    "会话不存在或当前无法访问，请返回需求重新打开。",
  );
  expect(outsiderFacade.plainMethod({ sessionId: published })).toMatchObject({
    employeeId: OUTSIDER.employeeId,
  });
  expect(outsiderFacade.plainMethod({ envelope: { sessionId: published } })).toMatchObject({
    employeeId: OUTSIDER.employeeId,
  });
});

it("getSkillReferenceCatalog 只回技能列表，最近讨论为未引导的新页加载目录并过滤", async () => {
  await expect(facade.getSkillReferenceCatalog({})).resolves.toEqual({
    skills: [{ id: "skill-1" }],
  });
  const fresh = getConnectionServices(services, DEV).get(
    IZCodeAgentService.channelName,
  ) as NativeStub;
  await expect(fresh.listRecentAIReqDiscussions({})).rejects.toThrow("最近讨论查询不接收参数。");
  await expect(fresh.listRecentAIReqDiscussions()).resolves.toEqual([recentDiscussion(IR)]);
});

it("registerAIReqConnection 登记在线来源，断开后移除且重复断开无害", async () => {
  const disconnect = registerAIReqConnection(services, DEV, "10.0.0.9");
  await expect(service.call(DEV, "readPresence", [])).resolves.toMatchObject({
    rows: [
      expect.objectContaining({
        employeeId: DEV.employeeId,
        employeeNumber: DEV_NUMBER,
        ip: "10.0.0.9",
      }),
    ],
  });
  disconnect();
  await expect(service.call(DEV, "readPresence", [])).resolves.toMatchObject({ rows: [] });
  expect(() => disconnect()).not.toThrow();
});

it("旧账号偏好仅在归属永久固定时保留，已保存的新工号偏好优先", async () => {
  const legacy = {
    columns: ["id"],
    sort: { column: "id", direction: "ascending" },
  } satisfies AIReqProposalTablePreferences;
  const updated = { ...legacy, columns: ["title", "id"] } satisfies AIReqProposalTablePreferences;
  harness.store.set(`table-preferences:${DEV.employeeId}`, legacy);
  harness.store.set(`table-preferences:${ADMIN.employeeId}`, legacy);

  await expect(scoped.call(DEV, "proposalTable.readPreferences", [])).resolves.toBeNull();
  await expect(scoped.call(DEV, "proposalTable.savePreferences", [updated, false])).resolves.toEqual(updated);
  await expect(scoped.call(DEV, "proposalTable.readPreferences", [])).resolves.toEqual(updated);
  expect(harness.store.get(`table-preferences:${DEV.employeeId}`)).toEqual(legacy);
  await expect(service.call(ADMIN, "proposalTable.readPreferences", [])).resolves.toEqual(legacy);
  await expect(
    service.call(ADMIN, "proposalTable.savePreferences", [updated, true]),
  ).resolves.toEqual(legacy);
  await service.call(ADMIN, "proposalTable.savePreferences", [updated, false]);
  await expect(service.call(ADMIN, "proposalTable.readPreferences", [])).resolves.toEqual(updated);
});

it("无效连接身份在构造门面前被拒", () => {
  const invalid: AIReqIdentity = { employeeId: "bad", clientId: "x" };
  expect(() => getConnectionServices(services, invalid)).toThrow("请输入有效工号。");
});

it("追加管理员首次补录本人白名单工号后沿用连接，移除或改绑后仍被拒绝", async () => {
  const account = "g76543210";
  const original = withAIReqIdentity(ADMIN, () => readSystemAllowlist());
  const originalRows = original.members.map((member) => [
    member.account,
    member.employeeNumber,
    member.nameZh,
    member.nameEn,
    member.nickname,
    member.department,
  ]);
  configureAIReqAdministrators([account]);
  const identity: AIReqIdentity = { employeeId: account, clientId: "appended-admin-binding" };
  try {
    const connection = getConnectionServices(services, identity).get(
      AIReqDescriptor.channelName,
    ) as IAIReqService;
    await expect(connection.call(identity, "readPresence", [])).resolves.toMatchObject({ rows: [] });

    // 首次导入含本人白名单只是补录资料，不按换人断开当前连接。
    const added = await allowlistBytes([
      ...originalRows,
      memberRow({ account, employeeNumber: "76543210", nameZh: "追加管理员" }),
    ]);
    await withAIReqIdentity(ADMIN, () => importSystemAllowlist(added, true, original.revision));
    await expect(connection.call(identity, "readPresence", [])).resolves.toMatchObject({ rows: [] });

    // 已绑定工号后从目录移除（即使仍是追加管理员）或改绑另一工号，旧连接都必须拒绝。
    const removed = await allowlistBytes(originalRows);
    await withAIReqIdentity(ADMIN, () =>
      importSystemAllowlist(removed, true, original.revision + 1),
    );
    await expect(
      Promise.resolve().then(() => connection.call(identity, "readPresence", [])),
    ).rejects.toThrow("连接身份已变化，请重新进入工作区。");

    const reassigned = await allowlistBytes([
      ...originalRows,
      memberRow({ account, employeeNumber: "76543211", nameZh: "追加管理员" }),
    ]);
    await withAIReqIdentity(ADMIN, () =>
      importSystemAllowlist(reassigned, true, original.revision + 2),
    );
    await expect(
      Promise.resolve().then(() => connection.call(identity, "readPresence", [])),
    ).rejects.toThrow("连接身份已变化，请重新进入工作区。");

    const binding = createAIReqConnectionEmployeeBinding(undefined);
    expect(binding.sync("76543210")).toBe(true);
    expect(binding.employeeNumber).toBe("76543210");
    expect(binding.sync("76543210")).toBe(true);
    expect(binding.sync(undefined)).toBe(false);
    expect(binding.sync("76543211")).toBe(false);
    const member = createAIReqConnectionEmployeeBinding(DEV_NUMBER);
    expect(member.sync(DEV_NUMBER)).toBe(true);
    expect(member.sync(TESTER_NUMBER)).toBe(false);
  } finally {
    try {
      const latest = withAIReqIdentity(ADMIN, () => readSystemAllowlist());
      const restored = await allowlistBytes(originalRows);
      await withAIReqIdentity(ADMIN, () => importSystemAllowlist(restored, true, latest.revision));
    } finally {
      configureAIReqAdministrators([]);
    }
  }
});
