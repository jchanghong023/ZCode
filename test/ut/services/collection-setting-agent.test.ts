import { describe, expect, it, vi } from "vitest";
import { Emitter } from "@zcode/rpc";
import {
  ServiceCollection,
  type ServiceExposurePolicy,
} from "../../../packages/services/src/collection.js";
import { createServiceDescriptor } from "../../../packages/services/src/descriptors.js";
import {
  createDefaultWebAppSettings,
  webAppSettingsPatchSchema,
} from "../../../packages/services/src/setting/setting.js";
import { isEffectiveDevelopmentNodeEnv } from "../../../packages/services/src/runtime-tools/nodeEnv.js";
import {
  FREE_DISCUSSION_AGENT_EVENTS,
  FREE_DISCUSSION_PROTOCOL,
  WEB_AIREQ_AGENT_EVENTS,
  WEB_AIREQ_AGENT_METHODS,
  WEB_CHAT_AGENT_EVENTS,
  WEB_CHAT_AGENT_METHODS,
  zcodeAgentSendSubagentTextParamsSchema,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import {
  readAIReqProject,
  subscribeAIReqProjection,
} from "../../../packages/services/src/aireq/contract.example.js";
import type { IAIReqService } from "../../../packages/services/src/aireq/contract.js";
import {
  AIREQ_AGENT_DETAILS,
  AIREQ_AGENT_ROLES,
  AIREQ_CLOUD_PROPOSAL_COLUMNS,
  AIREQ_EMPLOYEE_ACCOUNT_PATTERN,
  AIREQ_EMPLOYEE_NUMBER_PATTERN,
  AIREQ_PROPOSAL_COLUMNS,
} from "../../../packages/services/src/aireq/types.js";
import type { IChannelServer } from "@zcode/rpc";

function fakeServer() {
  const registered = new Map<string, unknown>();
  const server = {
    registerChannel: vi.fn((name: string, channel: unknown) => {
      registered.set(name, channel);
    }),
  } as unknown as IChannelServer;
  return { server, registered };
}

describe("ServiceCollection 注册与读取", () => {
  it("register 可链式调用，get 取回同一实例，后注册同名覆盖先注册", () => {
    const col = new ServiceCollection();
    const d = createServiceDescriptor<{ v: number }>("c1");
    const first = { v: 1 };
    const second = { v: 2 };
    expect(col.register(d, first)).toBe(col);
    expect(col.get(d)).toBe(first);
    col.register(d, second);
    expect(col.get(d)).toBe(second);
    expect(col.getOptional(d)).toBe(second);
  });

  it("未注册时 get 抛带 channel 名的错误，getOptional 返回 undefined 不抛", () => {
    const col = new ServiceCollection();
    const d = createServiceDescriptor<unknown>("missing/chan");
    expect(() => col.get(d)).toThrow("Service not registered: missing/chan");
    expect(col.getOptional(d)).toBeUndefined();
  });

  it("按 channelName 而非描述符对象身份命中", () => {
    const col = new ServiceCollection();
    const inst = { ok: true };
    col.register(createServiceDescriptor("same"), inst);
    expect(col.get(createServiceDescriptor("same"))).toBe(inst);
  });
});

describe("ServiceCollection.exposeOnChannelServer 暴露策略", () => {
  function collectionWith() {
    const col = new ServiceCollection();
    const pingA = vi.fn(async () => "A");
    const pingB = vi.fn(async () => "B");
    col.register(createServiceDescriptor("svc/a"), {
      ping: pingA,
      secret: vi.fn(async () => "sa"),
    });
    col.register(createServiceDescriptor("svc/b"), { ping: pingB });
    return { col, pingA, pingB };
  }

  it("无策略时全部注册服务都暴露", () => {
    const { col } = collectionWith();
    const f = fakeServer();
    col.exposeOnChannelServer(f.server);
    expect([...f.registered.keys()].sort()).toEqual(["svc/a", "svc/b"]);
  });

  it("allowedChannels 只放行集合内频道", () => {
    const { col } = collectionWith();
    const f = fakeServer();
    col.exposeOnChannelServer(f.server, new Map(), { allowedChannels: new Set(["svc/b"]) });
    expect([...f.registered.keys()]).toEqual(["svc/b"]);
    const empty = fakeServer();
    col.exposeOnChannelServer(empty.server, new Map(), { allowedChannels: new Set<string>() });
    expect(empty.registered.size).toBe(0);
  });

  it("allowedMembers 存在时未登记成员映射的服务整体不发布；已登记服务只暴露白名单成员", async () => {
    const { col, pingA } = collectionWith();
    const f = fakeServer();
    const policy: ServiceExposurePolicy = {
      allowedMembers: new Map([
        ["svc/a", { methods: new Set(["ping"]), events: new Set<string>() }],
      ]),
    };
    col.exposeOnChannelServer(f.server, new Map(), policy);
    expect([...f.registered.keys()]).toEqual(["svc/a"]);
    const channel = f.registered.get("svc/a") as {
      call(ctx: unknown, cmd: string, args?: unknown[]): Promise<unknown>;
    };
    await expect(channel.call(undefined, "ping", [])).resolves.toBe("A");
    expect(() => channel.call(undefined, "secret", [])).toThrow("此操作暂不可用。");
    expect(pingA).toHaveBeenCalledTimes(1);
  });

  it("overrides 替换被暴露实例，但注册表里的原实例不变", async () => {
    const { col, pingA } = collectionWith();
    const overridePing = vi.fn(async () => "OVERRIDE");
    const f = fakeServer();
    col.exposeOnChannelServer(f.server, new Map([["svc/a", { ping: overridePing }]]));
    const channel = f.registered.get("svc/a") as {
      call(ctx: unknown, cmd: string, args?: unknown[]): Promise<unknown>;
    };
    await expect(channel.call(undefined, "ping", [])).resolves.toBe("OVERRIDE");
    expect(pingA).not.toHaveBeenCalled();
    const original = col.get<{ ping(): Promise<string> }>(createServiceDescriptor("svc/a"));
    await expect(original.ping()).resolves.toBe("A");
  });

  it("空集合不暴露任何频道也不抛错", () => {
    const f = fakeServer();
    new ServiceCollection().exposeOnChannelServer(f.server);
    expect(f.registered.size).toBe(0);
  });
});

describe("Web 设置投影", () => {
  it("默认设置包含通用字段（locale/theme）且剥离全部宿主字段", () => {
    const settings = createDefaultWebAppSettings();
    expect(settings.locale).toBeDefined();
    expect(settings.theme).toBeDefined();
    for (const key of [
      "httpProxy",
      "httpProxyNoProxy",
      "terminalFontFamily",
      "integratedTerminalShell",
      "desktopZoomLevel",
      "sourceServers",
      "connectionProfiles",
      "recentProjects",
      "lastActiveWorkspace",
      "dataBaseDir",
      "taskAutoArchiveResetVersion",
      "modelIoFullRetentionEnabled",
    ]) {
      expect(settings, key).not.toHaveProperty(key);
    }
  });

  it("每次调用返回新对象且互不影响（无共享模块状态）", () => {
    const a = createDefaultWebAppSettings();
    const b = createDefaultWebAppSettings();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    a.locale = "en-US";
    expect(createDefaultWebAppSettings().locale).not.toBe("en-US");
  });

  it("patch schema 接受通用字段补丁，拒绝宿主字段与未知字段", () => {
    expect(webAppSettingsPatchSchema.safeParse({}).success).toBe(true);
    expect(webAppSettingsPatchSchema.safeParse({ locale: "en-US" }).success).toBe(true);
    expect(webAppSettingsPatchSchema.safeParse({ httpProxy: "http://x" }).success).toBe(false);
    expect(webAppSettingsPatchSchema.safeParse({ sourceServers: [] }).success).toBe(false);
    expect(webAppSettingsPatchSchema.safeParse({ taskAutoArchiveResetVersion: 1 }).success).toBe(
      false,
    );
    expect(webAppSettingsPatchSchema.safeParse({ totallyUnknownField: 1 }).success).toBe(false);
    expect(webAppSettingsPatchSchema.safeParse({ locale: "not-a-locale" }).success).toBe(false);
  });
});

describe("isEffectiveDevelopmentNodeEnv", () => {
  it("仅 ZCODE_RUNTIME_ENV=development（大小写/空白不敏感）为真", () => {
    expect(isEffectiveDevelopmentNodeEnv({ ZCODE_RUNTIME_ENV: "development" })).toBe(true);
    expect(isEffectiveDevelopmentNodeEnv({ ZCODE_RUNTIME_ENV: " Development " })).toBe(true);
    expect(isEffectiveDevelopmentNodeEnv({ ZCODE_RUNTIME_ENV: "production" })).toBe(false);
    expect(isEffectiveDevelopmentNodeEnv({ ZCODE_RUNTIME_ENV: "test" })).toBe(false);
    expect(isEffectiveDevelopmentNodeEnv({ ZCODE_RUNTIME_ENV: "staging" })).toBe(false);
    expect(isEffectiveDevelopmentNodeEnv({})).toBe(false);
    expect(isEffectiveDevelopmentNodeEnv({ NODE_ENV: "development" })).toBe(false);
    expect(
      isEffectiveDevelopmentNodeEnv({ NODE_ENV: "development", ZCODE_RUNTIME_ENV: "production" }),
    ).toBe(false);
  });
});

describe("Web Agent 方法/事件清单", () => {
  it("AIReq 清单含最近讨论与 Skill 目录，不含 Chat 专属最近会话能力", () => {
    expect(WEB_AIREQ_AGENT_METHODS).toContain("listRecentAIReqDiscussions");
    expect(WEB_AIREQ_AGENT_METHODS).toContain("getSkillReferenceCatalog");
    expect(WEB_AIREQ_AGENT_METHODS).toContain("sendConversationCommandV4");
    expect(WEB_AIREQ_AGENT_METHODS).not.toContain("listRecentChatSessions");
    expect(WEB_AIREQ_AGENT_METHODS).not.toContain("onDynamicChatTurnState");
  });

  it("Chat 清单含最近会话与附件，不含 AIReq 讨论能力；两清单共有同一组会话通道", () => {
    expect(WEB_CHAT_AGENT_METHODS).toContain("listRecentChatSessions");
    expect(WEB_CHAT_AGENT_METHODS).toContain("attachmentBeginV4");
    expect(WEB_CHAT_AGENT_METHODS).not.toContain("listRecentAIReqDiscussions");
    expect(WEB_CHAT_AGENT_METHODS).not.toContain("getSkillReferenceCatalog");
    const shared = WEB_AIREQ_AGENT_METHODS.filter((m) =>
      WEB_CHAT_AGENT_METHODS.includes(m as never),
    );
    expect(shared).toContain("helloConversationV4");
    expect(shared).toContain("subscribeConversationV4");
    expect(shared).toContain("getConversationCommandCatalog");
  });

  it("各清单无重复项，方法与事件不重叠；自由讨论事件在 AIReq 事件之上追加", () => {
    for (const list of [WEB_AIREQ_AGENT_METHODS, WEB_CHAT_AGENT_METHODS]) {
      expect(new Set(list).size).toBe(list.length);
    }
    expect(WEB_AIREQ_AGENT_EVENTS).toEqual(["onDynamicConversationFrame"]);
    expect(WEB_CHAT_AGENT_EVENTS).toContain("onDynamicConversationFrame");
    expect(WEB_CHAT_AGENT_EVENTS).toContain("onDynamicChatTurnState");
    expect(FREE_DISCUSSION_AGENT_EVENTS).toEqual([
      ...WEB_AIREQ_AGENT_EVENTS,
      "onDynamicFreeDiscussionChanged",
    ]);
    for (const ev of [...WEB_CHAT_AGENT_EVENTS, ...FREE_DISCUSSION_AGENT_EVENTS]) {
      expect(WEB_AIREQ_AGENT_METHODS).not.toContain(ev);
      expect(WEB_CHAT_AGENT_METHODS).not.toContain(ev);
    }
    expect(FREE_DISCUSSION_PROTOCOL).toBe("aireq.free-discussion");
  });
});

describe("zcodeAgentSendSubagentTextParamsSchema", () => {
  const valid = {
    workspacePath: "/w",
    sessionId: "s1",
    agentId: "a1",
    text: "你好",
    commandId: "cmd-1",
  };

  it("合法参数（含可选 workspaceIdentity/remoteSessionId）通过", () => {
    expect(zcodeAgentSendSubagentTextParamsSchema.safeParse(valid).success).toBe(true);
    expect(
      zcodeAgentSendSubagentTextParamsSchema.safeParse({
        ...valid,
        workspaceIdentity: "wid",
        remoteSessionId: "rs1",
      }).success,
    ).toBe(true);
  });

  it("空白正文、空 agentId、缺失字段、额外字段都被拒", () => {
    for (const bad of [
      { ...valid, text: "   " },
      { ...valid, text: "" },
      { ...valid, agentId: "" },
      { ...valid, commandId: "" },
      { ...valid, extra: 1 },
      { workspacePath: "/w", sessionId: "s1", agentId: "a1", text: "x" },
    ]) {
      expect(zcodeAgentSendSubagentTextParamsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("aireq contract.example 消费约定", () => {
  it("readAIReqProject 先 bootstrap 再以 initialProjectId 读 workflow，返回值原样透传", async () => {
    const workflow = { view: { revision: 7 } };
    const bootstrap = { initialProjectId: "p-init" };
    const call = vi.fn(async () => workflow);
    const service = {
      bootstrap: vi.fn(async () => bootstrap),
      call,
    } as unknown as IAIReqService;
    const result = await readAIReqProject(service, { employeeId: "e1", clientId: "c1" });
    expect(service.bootstrap).toHaveBeenCalledWith({ employeeId: "e1", clientId: "c1" });
    expect(call).toHaveBeenCalledWith({ employeeId: "e1", clientId: "c1" }, "readWorkflow", [
      { projectId: "p-init" },
    ]);
    expect(result).toEqual({ bootstrap, workflow });
  });

  it("subscribeAIReqProjection 只让非 presence 事件触发失效，dispose 透传", () => {
    const emitter = new Emitter<{ type: string }>();
    const service = { onDidChange: emitter.event } as unknown as IAIReqService;
    const invalidate = vi.fn();
    const dispose = subscribeAIReqProjection(service, invalidate);
    emitter.fire({ type: "presence" });
    emitter.fire({ type: "workflow" });
    emitter.fire({ type: "prompts" });
    emitter.fire({ type: "presence" });
    expect(invalidate).toHaveBeenCalledTimes(2);
    dispose.dispose();
    emitter.fire({ type: "workflow" });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });
});

describe("aireq 类型常量与模式", () => {
  it("工号模式只接受 8 位数字或 wx+7 位数字；账号模式在此之上加 a 前缀或 9 位数字", () => {
    for (const ok of ["12345678", "wx1234567"])
      expect(AIREQ_EMPLOYEE_NUMBER_PATTERN.test(ok)).toBe(true);
    for (const bad of [
      "1234567",
      "123456789",
      "wx123456",
      "wx12345678",
      "WX1234567",
      "a12345678",
    ]) {
      expect(AIREQ_EMPLOYEE_NUMBER_PATTERN.test(bad), bad).toBe(false);
    }
    for (const ok of ["a12345678", "awx1234567", "123456789"]) {
      expect(AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of ["A12345678", "12345678", "a1234567", "a123456789", "wx1234567"]) {
      expect(AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it("云龙列是 AIReq 列的子集且两组都无重复", () => {
    expect(new Set(AIREQ_CLOUD_PROPOSAL_COLUMNS).size).toBe(AIREQ_CLOUD_PROPOSAL_COLUMNS.length);
    expect(new Set(AIREQ_PROPOSAL_COLUMNS).size).toBe(AIREQ_PROPOSAL_COLUMNS.length);
    for (const col of AIREQ_CLOUD_PROPOSAL_COLUMNS) expect(AIREQ_PROPOSAL_COLUMNS).toContain(col);
  });

  it("四种 Agent 角色都有完整的中英名称与描述，且详情表恰覆盖角色表", () => {
    expect(new Set(AIREQ_AGENT_ROLES).size).toBe(AIREQ_AGENT_ROLES.length);
    expect(Object.keys(AIREQ_AGENT_DETAILS).sort()).toEqual([...AIREQ_AGENT_ROLES].sort());
    for (const role of AIREQ_AGENT_ROLES) {
      const d = AIREQ_AGENT_DETAILS[role];
      expect(d.name.length).toBeGreaterThan(0);
      expect(d.nameEn.length).toBeGreaterThan(0);
      expect(d.description.length).toBeGreaterThan(0);
      expect(d.descriptionEn.length).toBeGreaterThan(0);
      expect(d.name).not.toBe(d.nameEn);
    }
  });
});
