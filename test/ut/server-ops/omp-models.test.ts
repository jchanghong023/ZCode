import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  readOmpDefaultModel,
  setOmpDefaultModel,
} from "../../../packages/server/src/aireq/agent-models.js";
import { OmpModels } from "../../../packages/server/src/production/omp-models.js";
import type {
  Model,
  OmpRoleSettings,
  SdkModules,
  Session,
} from "../../../packages/server/src/production/omp-sdk.js";

const m1: Model = { provider: "p", id: "m1", name: "Reasoning model", reasoning: true };
const m2: Model = { provider: "p", id: "m2", name: "Text model", reasoning: false };

interface HarnessState {
  mtime: number | null;
  model: Model | undefined;
  models: Model[];
  createError?: Error;
  availableError?: Error;
  disposeError?: Error;
  readError?: Error;
  sessions: Session[];
  authClose: ReturnType<typeof vi.fn>;
  disposeCalls: number;
}

function fakeSettings(): OmpRoleSettings {
  const values = new Map<string, string>();
  return {
    getModelRole: (role) => values.get(role),
    getGlobalModelRole: (role) => values.get(role),
    getProjectModelRole: () => undefined,
    getModelRoleProvenance: () => "default",
    setModelRole: (role, value) => {
      if (value === undefined) values.delete(role);
      else values.set(role, value);
    },
    setSessionModelPreset: vi.fn(),
    getGlobalSettings: () => ({ disabledProviders: [] }),
    flush: async () => {},
    cancelPendingSaves: () => {},
    reloadFromDisk: async () => {},
  } as OmpRoleSettings;
}

function makeHarness() {
  const state: HarnessState = {
    mtime: 100,
    model: m1,
    models: [m1, m2],
    sessions: [],
    authClose: vi.fn(),
    disposeCalls: 0,
  };
  const settings = fakeSettings();
  const sessionManager = { getSessionId: () => "sess-42", getCwd: () => "/work" };
  const createAgentSession = vi.fn(async (options: Record<string, unknown>) => {
    if (state.createError) throw state.createError;
    const session = {
      model: state.model,
      thinkingLevel: undefined,
      settings,
      configuredThinkingLevel: () => "low",
      resolveRoleModelWithThinking: () => ({ model: state.model, explicitThinkingLevel: false }),
      sessionManager,
      modelRegistry: {
        getAvailable: () => {
          if (state.availableError) throw state.availableError;
          return [...state.models];
        },
        find: (provider: string, id: string) =>
          state.models.find((m) => m.provider === provider && m.id === id),
        // provider-usage registry 形状（同一对象）。
        getProviderBaseUrl: () => undefined,
        authStorage: {
          close: state.authClose,
          credentials: {
            revalidate: async () => {},
            snapshot: () => ({ credentials: [] }),
          },
          keys: { source: () => undefined },
          usage: {
            providerFor: () => undefined,
            reports: async () => [],
            authRejection: () => undefined,
          },
        },
      },
      dispose: vi.fn(async () => {
        state.disposeCalls++;
        if (state.disposeError) throw state.disposeError;
      }),
    } as unknown as Session;
    state.sessions.push(session);
    void options;
    return { session };
  });
  const sdk = {
    ModelsConfigFile: {
      getMtimeMs: vi.fn(() => state.mtime),
      invalidate: vi.fn(),
    },
    SessionManager: { inMemory: vi.fn(() => sessionManager) },
    loadSessionSettings: vi.fn(async () => settings),
    bindSessionModelPreset: vi.fn((target: OmpRoleSettings) =>
      target.setSessionModelPreset({ preset: "default" }),
    ),
    createAuthStorageSettingsSync: vi.fn(),
    createAgentSession,
    discoverAuthStorage: vi.fn(async () => ({ close: state.authClose })),
    getSupportedEfforts: (model: Model) => (model.reasoning ? ["low", "high"] : []),
    resolveConfiguredThinkingLevel: (_m: Model, thought: string) => thought,
    newSessionThinkingLevel: (_m: Model, roleLevel: string | undefined, def: string) =>
      roleLevel ?? def,
    getDefaultThinkingLevel: () => "medium",
    getKnownRoleIds: () => ["smol"],
    builtinModelRoleIds: ["default", "smol", "slow", "task"],
    getRoleInfo: () => ({ section: "chat" as const, accepts: () => true }),
    resolveModelRoleValue: (value: string, pool: Model[]) => {
      const model = pool.find(
        (m) => value === `${m.provider}/${m.id}` || value.startsWith(`${m.provider}/${m.id}:`),
      );
      if (!model) return { explicitThinkingLevel: false };
      const thought = value.slice(`${model.provider}/${model.id}`.length).replace(/^:/, "");
      return {
        model,
        ...(thought ? { thinkingLevel: thought } : {}),
        explicitThinkingLevel: Boolean(thought),
      };
    },
    replaceSessionRoles: vi.fn((target: OmpRoleSettings, roles: Record<string, string>) => {
      for (const [role, value] of Object.entries(roles)) target.setModelRole(role, value);
    }),
  } as unknown as SdkModules;
  return { sdk, state, settings, createAgentSession };
}

const capturedStages: unknown[] = [];

beforeEach(() => {
  setOmpDefaultModel(undefined);
  capturedStages.length = 0;
  setServiceLogWriter((_level, _prefix, args) => {
    const meta = args[1] as { stage?: unknown } | undefined;
    if (meta?.stage) capturedStages.push(meta.stage);
  });
});

afterEach(() => {
  setServiceLogWriter(undefined);
  setOmpDefaultModel(undefined);
  vi.restoreAllMocks();
});

it("probe：会话参数、设置加载、dispose 与结果透传；mtime 未变不重复 invalidate", async () => {
  const { sdk, state, settings } = makeHarness();
  const models = new OmpModels(sdk);
  const result = await models.probe("/work", "op", (session) => session.model?.id, {
    smol: "p/m2",
  });
  expect(result).toBe("m1");
  expect(state.disposeCalls).toBe(1);
  const createOptions = (sdk.createAgentSession as ReturnType<typeof vi.fn>).mock
    .calls[0]![0] as Record<string, unknown>;
  expect(createOptions.cwd).toBe("/work");
  expect(createOptions.agentId).toBe("zcode-probe-sess-42");
  expect(createOptions.settings).toBe(settings);
  expect(createOptions.bindProcessState).toBe(false);
  expect(createOptions.enableMCP).toBe(false);
  expect(createOptions.enableLsp).toBe(false);
  expect(sdk.loadSessionSettings).toHaveBeenCalledWith("/work", { smol: "p/m2" });
  expect(sdk.bindSessionModelPreset).toHaveBeenCalledWith(settings);
  expect(settings.setSessionModelPreset).toHaveBeenCalledWith({ preset: "default" });
  expect(sdk.discoverAuthStorage).toHaveBeenCalledTimes(1);
  expect(state.authClose).toHaveBeenCalledTimes(1);
  expect(sdk.ModelsConfigFile.invalidate).toHaveBeenCalledTimes(1);

  await models.probe("/work", "op", () => "again");
  expect(sdk.ModelsConfigFile.invalidate).toHaveBeenCalledTimes(1);

  state.mtime = 200;
  await models.probe("/work", "op", () => "third");
  expect(sdk.ModelsConfigFile.invalidate).toHaveBeenCalledTimes(2);
});

it("probe：创建失败原样抛出并记录阶段；已打开的 authStorage 被关闭", async () => {
  const { sdk, state } = makeHarness();
  state.createError = new Error("create exploded");
  const models = new OmpModels(sdk);
  await expect(models.probe("/work", "discover-models", () => 1)).rejects.toThrow(
    "create exploded",
  );
  expect(state.disposeCalls).toBe(0);
  expect(sdk.discoverAuthStorage).toHaveBeenCalledTimes(1);
  expect(state.authClose).toHaveBeenCalledTimes(1);
  expect(capturedStages).toContain("create-probe-session");
});

it("probe provider-usage：打开带 usageLogger 的 authStorage，dispose 后关闭；read 抛错时也关闭", async () => {
  const { sdk, state } = makeHarness();
  const models = new OmpModels(sdk);
  await models.probe("/work", "provider-usage", () => "ok");
  expect(sdk.discoverAuthStorage).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({
      cwd: "/work",
      authStorageOptions: { usageLogger: expect.objectContaining({ warn: expect.any(Function) }) },
    }),
  );
  expect(state.authClose).toHaveBeenCalledTimes(1);

  await expect(
    models.probe("/work", "provider-usage", () => {
      throw new Error("read exploded");
    }),
  ).rejects.toThrow("read exploded");
  expect(state.authClose).toHaveBeenCalledTimes(2);
  expect(state.disposeCalls).toBe(2);
});

it("probe：创建失败时已打开的 authStorage 被关闭；dispose 失败被记录并抛出", async () => {
  const { sdk, state } = makeHarness();
  const models = new OmpModels(sdk);
  state.createError = new Error("create exploded");
  await expect(models.probe("/work", "provider-usage", () => 1)).rejects.toThrow(
    "create exploded",
  );
  expect(state.authClose).toHaveBeenCalledTimes(1);
  state.createError = undefined;

  state.disposeError = new Error("dispose exploded");
  await expect(models.probe("/work", "op", () => "ok")).rejects.toThrow("dispose exploded");
  expect(capturedStages).toContain("dispose-probe-session");
});

it("discover 成功：登记目录缓存、设置默认模型，当前模型不在可用列表时补入", async () => {
  const { sdk, state } = makeHarness();
  state.models = [m2];
  const models = new OmpModels(sdk);
  await models.discover("/work", setOmpDefaultModel);
  expect(readOmpDefaultModel()).toEqual({ providerId: "p", modelId: "m1", reasoning: "default" });
  expect(models.chatDefaultConfig("/work")).toMatchObject({ provider: "p", model: "m1" });
  expect(models.config()).toMatchObject({ provider: "p", model: "m1", thought: "default" });
  expect(models.prepareChatModelCatalogue("/work")).toBeUndefined();
});

it("discover 失败：吞掉错误、目录缓存为空、默认模型清空", async () => {
  const { sdk, state } = makeHarness();
  state.createError = new Error("no provider configured");
  const models = new OmpModels(sdk);
  setOmpDefaultModel({ providerId: "p", modelId: "m2", reasoning: "default" });
  await expect(models.discover("/work", setOmpDefaultModel)).resolves.toBeUndefined();
  expect(readOmpDefaultModel()).toBeUndefined();
  expect(models.chatDefaultConfig("/work")).toBeNull();
  expect(models.config()).toBeNull();
});

it("refreshSessionModelCatalogue 成功 true、失败 false；prepare 对未知目录返回 Promise", async () => {
  const { sdk, state } = makeHarness();
  const models = new OmpModels(sdk);
  await expect(models.refreshSessionModelCatalogue("/work")).resolves.toBe(true);
  state.createError = new Error("boom");
  await expect(models.refreshSessionModelCatalogue("/other")).resolves.toBe(false);

  const fresh = new OmpModels(makeHarness().sdk);
  const pending = fresh.prepareChatModelCatalogue("/new-work");
  expect(pending).toBeInstanceOf(Promise);
  await expect(pending).resolves.toBe(true);
});

it("config：推理档位校验、无推理模型只接受 default、未知模型返回 null", async () => {
  const { sdk } = makeHarness();
  const models = new OmpModels(sdk);
  await models.discover("/work");
  expect(
    models.config({ providerId: "p", modelId: "m1", options: { reasoningLevel: "high" } }),
  ).toMatchObject({
    thought: "high",
    thoughtLevels: ["default", "off", "auto", "low", "high"],
  });
  expect(
    models.config({ providerId: "p", modelId: "m1", options: { reasoningLevel: "bogus" } }),
  ).toBeNull();
  expect(
    models.config({ providerId: "p", modelId: "m2", options: { reasoningLevel: "high" } }),
  ).toBeNull();
  expect(models.config({ providerId: "p", modelId: "m2" })).toMatchObject({ thought: "default" });
  expect(models.config({ providerId: "p", modelId: "ghost" })).toBeNull();
});

it("supportsRoleModels：已知角色与选择器校验，default 角色被排除，空表为真", async () => {
  const { sdk } = makeHarness();
  const models = new OmpModels(sdk);
  await expect(models.supportsRoleModels({ smol: "p/m1:high" }, "/work")).resolves.toBe(true);
  await expect(models.supportsRoleModels({ smol: "p/m1:bogus" }, "/work")).resolves.toBe(false);
  await expect(models.supportsRoleModels({ default: "p/m1" }, "/work")).resolves.toBe(false);
  await expect(models.supportsRoleModels({ other: "p/m1" }, "/work")).resolves.toBe(false);
  await expect(models.supportsRoleModels({}, "/work")).resolves.toBe(true);
});

it("providerUsage：无默认目录拒绝，并发共享同一探测、完成后再探测，失败转通用文案", async () => {
  const { sdk, state } = makeHarness();
  const models = new OmpModels(sdk);
  expect(() => models.providerUsage()).toThrow(
    expect.objectContaining({ code: "fault.omp.modelUnavailable" }),
  );

  await models.discover("/work");
  const created = (sdk.createAgentSession as ReturnType<typeof vi.fn>).mock.calls.length;
  const first = models.providerUsage();
  const second = models.providerUsage();
  expect(second).toBe(first);
  await expect(first).resolves.toEqual({ accounts: [] });
  expect((sdk.createAgentSession as ReturnType<typeof vi.fn>).mock.calls.length).toBe(created + 1);

  await models.providerUsage();
  expect((sdk.createAgentSession as ReturnType<typeof vi.fn>).mock.calls.length).toBe(created + 2);

  state.availableError = new Error("registry exploded at /private/path");
  await expect(models.providerUsage()).rejects.toThrow("无法读取提供商额度。");
  await expect(models.providerUsage()).rejects.not.toThrow("registry exploded");
});

it("getSessionModelLevels：无覆盖时 effective 即 inherited；有 roleModels 时整表替换后读有效值", async () => {
  const { sdk, settings } = makeHarness();
  const models = new OmpModels(sdk);
  const plain = await models.getSessionModelLevels("/work");
  expect(plain.levels.default).toEqual({ providerId: "p", modelId: "m1", thought: "low" });
  expect(plain.inherited).toEqual(plain.levels);
  expect(sdk.replaceSessionRoles).not.toHaveBeenCalled();

  settings.setModelRole("smol", "p/m1");
  const withRoles = await models.getSessionModelLevels("/work", undefined, { smol: "p/m2" });
  expect(sdk.replaceSessionRoles).toHaveBeenCalledWith(settings, { smol: "p/m2" });
  expect(withRoles.inherited?.smol).toEqual({ providerId: "p", modelId: "m1", thought: "off" });
  expect(withRoles.levels.smol).toEqual({ providerId: "p", modelId: "m2", thought: "default" });

  const withDefault = await models.getSessionModelLevels("/work", {
    providerId: "p",
    modelId: "m2",
  });
  expect(withDefault.levels.default).toEqual({
    providerId: "p",
    modelId: "m2",
    thought: "default",
  });
  expect(withDefault.inherited?.default).toEqual({
    providerId: "p",
    modelId: "m1",
    thought: "low",
  });
  expect(sdk.loadSessionSettings).toHaveBeenLastCalledWith("/work", {});
});

it("discover 并发切换目录分别探测，迟到结果不覆盖当前目录默认模型", async () => {
  const { sdk, state, createAgentSession } = makeHarness();
  const original = createAgentSession.getMockImplementation()!;
  const first = Promise.withResolvers<{ session: Session }>();
  createAgentSession.mockImplementationOnce(() => first.promise);
  const models = new OmpModels(sdk);
  const one = models.discover("/one", setOmpDefaultModel);
  await vi.waitFor(() => expect(createAgentSession).toHaveBeenCalledTimes(1));
  state.model = m2;
  await expect(models.discover("/two", setOmpDefaultModel)).resolves.toBeUndefined();
  expect(createAgentSession).toHaveBeenCalledTimes(2);
  expect(readOmpDefaultModel()).toMatchObject({ providerId: "p", modelId: "m2" });
  state.model = m1;
  first.resolve(await original({}));
  await expect(one).resolves.toBeUndefined();
  expect(readOmpDefaultModel()).toMatchObject({ providerId: "p", modelId: "m2" });
  expect(models.chatDefaultConfig("/one")).toMatchObject({ provider: "p", model: "m1" });
  expect(models.chatDefaultConfig("/two")).toMatchObject({ provider: "p", model: "m2" });
});

it("discover 迟到失败不删除期间已刷新的目录缓存", async () => {
  const { sdk, createAgentSession } = makeHarness();
  const pending = Promise.withResolvers<{ session: Session }>();
  createAgentSession.mockImplementationOnce(() => pending.promise);
  const models = new OmpModels(sdk);
  setOmpDefaultModel({ providerId: "p", modelId: "m2", reasoning: "default" });
  const discover = models.discover("/work", setOmpDefaultModel);
  await vi.waitFor(() => expect(createAgentSession).toHaveBeenCalledTimes(1));
  await expect(models.refreshSessionModelCatalogue("/work")).resolves.toBe(true);
  expect(models.chatDefaultConfig("/work")).toMatchObject({ provider: "p", model: "m1" });
  pending.reject(new Error("late probe failure"));
  await expect(discover).resolves.toBeUndefined();
  expect(models.chatDefaultConfig("/work")).toMatchObject({ provider: "p", model: "m1" });
});

it("getView 在 discover 后投影目录与偏好选择；getModelLevels 委托 chatModels", async () => {
  const { sdk } = makeHarness();
  const models = new OmpModels(sdk);
  await expect(models.getModelLevels()).rejects.toThrow("OMP 尚未初始化。");
  await models.discover("/work");
  const view = await models.getView();
  expect(view.preferredSelection).toMatchObject({ providerId: "p", modelId: "m1" });
  expect(view.effectiveSelection).toMatchObject({ providerId: "p", modelId: "m1" });
  await expect(models.getModelLevels({ workspacePath: "/work" })).resolves.toMatchObject({
    levels: expect.objectContaining({ default: expect.objectContaining({ modelId: "m1" }) }),
  });
});
