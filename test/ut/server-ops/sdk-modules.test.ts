import { afterEach, expect, it, vi } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  loadSdkModules,
  OPTIONAL_SDK_MODULE_ID,
  SDK_MODULE_SPECS,
} from "../../../packages/server/src/production/sdk-modules.js";

const dirsId = "@oh-my-pi/pi-utils/dirs";
const sdkId = "@oh-my-pi/pi-coding-agent/sdk";
const settingsId = "@oh-my-pi/pi-coding-agent/config/settings";
const modelRolesId = "@oh-my-pi/pi-coding-agent/config/model-roles";
const modelResolverId = "@oh-my-pi/pi-coding-agent/config/model-resolver";
const modelPresetsId = "@oh-my-pi/pi-coding-agent/config/model-presets";

type Namespace = Record<string, unknown>;

function fakeNamespaces() {
  const settingsPrototype = Object.fromEntries(
    [
      "overlay",
      "getModelRole",
      "getGlobalModelRole",
      "getProjectModelRole",
      "getModelRoleProvenance",
      "setModelRole",
      "setSessionModelPreset",
      "getGlobalSettings",
      "flush",
      "cancelPendingSaves",
      "reloadFromDisk",
    ].map((name) => [name, vi.fn()]),
  );
  const namespaces = new Map<string, Namespace>([
    [
      dirsId,
      {
        normalizeProfileName: vi.fn((profile?: string) => {
          const normalized = profile?.trim();
          if (!normalized || normalized === "default") return undefined;
          if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalized))
            throw new Error("invalid profile");
          return normalized;
        }),
        getSessionsDir: vi.fn(() => "/sessions"),
        getAgentDir: vi.fn(() => "/agent"),
      },
    ],
    [
      sdkId,
      {
        createAgentSession: vi.fn(async () => ({})),
        discoverAuthStorage: vi.fn(async () => ({ close: () => {} })),
        discoverContextFiles: vi.fn(),
        AgentRegistry: { global: vi.fn(() => ({})) },
      },
    ],
    [
      modelRolesId,
      {
        MODEL_ROLE_IDS: ["default", "smol"],
        getKnownRoleIds: vi.fn(() => ["default"]),
        getRoleInfo: vi.fn(),
      },
    ],
    [
      settingsId,
      {
        Settings: {
          isolated: vi.fn((overrides: unknown) => ({ overrides })),
          loadIsolated: vi.fn(async () => ({ overlay: vi.fn((o: unknown) => o) })),
          prototype: settingsPrototype,
        },
      },
    ],
    [
      modelResolverId,
      {
        resolveModelOverride: vi.fn(),
        resolveModelRoleValue: vi.fn(),
      },
    ],
    [
      modelPresetsId,
      { defaultSessionModelPreset: vi.fn(() => ({ preset: "default" })) },
    ],
    [
      "@oh-my-pi/pi-coding-agent/session/auth-broker-config",
      { createAuthStorageSettingsSync: vi.fn() },
    ],
    [
      "@oh-my-pi/pi-coding-agent/config/models-config",
      { ModelsConfigFile: { getMtimeMs: vi.fn(() => 1), invalidate: vi.fn() } },
    ],
    [
      "@oh-my-pi/pi-coding-agent/config/model-settings",
      {
        cfgModelRoles: { override: vi.fn() },
        cfgDisabledProviders: { get: vi.fn(), set: vi.fn() },
      },
    ],
    ["@oh-my-pi/pi-utils/file-lock", { withFileLock: vi.fn() }],
    [
      "@oh-my-pi/pi-coding-agent/thinking/levels",
      {
        resolveConfiguredThinkingLevel: vi.fn(),
        newSessionThinkingLevel: vi.fn(() => "resolved"),
        parseConfiguredThinkingLevel: vi.fn((value: string) => `parsed:${value}`),
      },
    ],
    [
      "@oh-my-pi/pi-coding-agent/session/settings",
      { cfgDefaultThinkingLevel: { get: vi.fn(() => "medium") } },
    ],
    [OPTIONAL_SDK_MODULE_ID, { ComposerPredictionController: class {} }],
    ["@oh-my-pi/pi-coding-agent/sdk-commands", { createSessionCommands: vi.fn() }],
    ["@oh-my-pi/pi-coding-agent/task/executor", { runSubprocess: vi.fn() }],
    ["@oh-my-pi/pi-coding-agent/utils/event-bus", { EventBus: class {} }],
    [
      "@oh-my-pi/pi-coding-agent/task/session-observer-registry",
      { SessionObserverRegistry: class {} },
    ],
    ["@oh-my-pi/pi-coding-agent/registry/persisted-agents", { isSessionTreeRef: vi.fn() }],
    ["@oh-my-pi/pi-coding-agent/vibe/mode", { vibeParentSession: vi.fn() }],
    ["@oh-my-pi/pi-coding-agent/vibe/runtime", { VibeSessionRegistry: { global: vi.fn() } }],
    ["@oh-my-pi/pi-coding-agent/work-modes/definitions", { parseWorkModeId: vi.fn() }],
    [
      "@oh-my-pi/pi-coding-agent/task/persisted-revive",
      { createPersistedSubagentReviverFactory: vi.fn() },
    ],
    [
      "@oh-my-pi/pi-coding-agent/session/session-manager",
      {
        SessionManager: {
          create: vi.fn(),
          listAll: vi.fn(),
          open: vi.fn(),
          inMemory: vi.fn(),
        },
      },
    ],
    ["@oh-my-pi/pi-catalog/model-thinking", { getSupportedEfforts: vi.fn(() => []) }],
    ["@oh-my-pi/pi-coding-agent/utils/token-rate", { calculateTokensPerSecond: vi.fn() }],
    ["@oh-my-pi/pi-coding-agent/modes/skill-command", { buildSkillCommandPrompt: vi.fn() }],
  ]);
  return namespaces;
}

function loaderFor(namespaces: Map<string, Namespace>) {
  const load = vi.fn(async (id: string) => namespaces.get(id));
  return load;
}

const captured: { stage: unknown; moduleId: unknown }[] = [];

afterEach(() => {
  delete process.env.ZCODE_OMP_COMPUTER;
  vi.unstubAllEnvs();
  setServiceLogWriter(undefined);
  captured.length = 0;
  vi.restoreAllMocks();
});

function captureLogs() {
  setServiceLogWriter((_level, _prefix, args) => {
    const meta = args[1] as { stage?: unknown; moduleId?: unknown } | undefined;
    captured.push({ stage: meta?.stage, moduleId: meta?.moduleId });
  });
}

it("完整假 SDK 下所有绑定齐备且同模块只加载一次", async () => {
  const namespaces = fakeNamespaces();
  const load = loaderFor(namespaces);
  const sdk = await loadSdkModules(load, undefined);
  expect(Object.keys(sdk).sort()).toEqual(Object.keys(SDK_MODULE_SPECS).sort());
  const sdkNamespace = namespaces.get(sdkId)!;
  expect(sdk.createAgentSession).toBe(sdkNamespace.createAgentSession);
  expect(sdk.discoverContextFiles).toBe(sdkNamespace.discoverContextFiles);
  expect(load.mock.calls.filter(([id]) => id === dirsId)).toHaveLength(1);
  expect(load.mock.calls.filter(([id]) => id === sdkId)).toHaveLength(1);
  expect(load.mock.calls.filter(([id]) => id === settingsId)).toHaveLength(1);
  const roleIds = sdk.builtinModelRoleIds;
  expect(roleIds).toEqual(["default", "smol"]);
});

it("必需导出缺失或类型错误时拒绝并指明符号名", async () => {
  const namespaces = fakeNamespaces();
  namespaces.set(sdkId, { discoverContextFiles: vi.fn() });
  await expect(loadSdkModules(loaderFor(namespaces), undefined)).rejects.toThrow(
    /createAgentSession/,
  );
  await expect(loadSdkModules(loaderFor(namespaces), undefined)).rejects.toThrow(/不兼容/);

  const badRoles = fakeNamespaces();
  badRoles.set(modelRolesId, {
    MODEL_ROLE_IDS: "default",
    getKnownRoleIds: vi.fn(),
    getRoleInfo: vi.fn(),
  });
  await expect(loadSdkModules(loaderFor(badRoles), undefined)).rejects.toThrow(/MODEL_ROLE_IDS/);

  const badModelsConfig = fakeNamespaces();
  badModelsConfig.set("@oh-my-pi/pi-coding-agent/config/models-config", {
    ModelsConfigFile: { getMtimeMs: vi.fn() },
  });
  await expect(loadSdkModules(loaderFor(badModelsConfig), undefined)).rejects.toThrow(/invalidate/);
});

it("可选接口可为 undefined：discoverAuthStorage 与 AgentRegistry 缺席不失败，AgentRegistry 无 global 失败", async () => {
  const namespaces = fakeNamespaces();
  const sdkNamespace = { ...(namespaces.get(sdkId) as Namespace) };
  delete sdkNamespace.discoverAuthStorage;
  delete sdkNamespace.AgentRegistry;
  namespaces.set(sdkId, sdkNamespace);
  const sdk = await loadSdkModules(loaderFor(namespaces), undefined);
  expect(sdk.discoverAuthStorage).toBeUndefined();
  expect(sdk.AgentRegistry).toBeUndefined();

  const broken = fakeNamespaces();
  broken.set(sdkId, { ...(broken.get(sdkId) as Namespace), AgentRegistry: {} });
  await expect(loadSdkModules(loaderFor(broken), undefined)).rejects.toThrow(/global/);
});

it("可选模块命名空间缺席时绑定为 undefined，命名空间存在但导出缺失时拒绝", async () => {
  const namespaces = fakeNamespaces();
  namespaces.delete(OPTIONAL_SDK_MODULE_ID);
  const sdk = await loadSdkModules(loaderFor(namespaces), undefined);
  expect(sdk.ComposerPredictionController).toBeUndefined();

  const broken = fakeNamespaces();
  broken.set(OPTIONAL_SDK_MODULE_ID, {});
  await expect(loadSdkModules(loaderFor(broken), undefined)).rejects.toThrow(
    /ComposerPredictionController/,
  );
});

it("loader 拒绝时记录 import-module 阶段并原样抛出", async () => {
  captureLogs();
  const namespaces = fakeNamespaces();
  const failure = new Error("module exploded");
  const load = vi.fn(async (id: string) => {
    if (id === modelResolverId) throw failure;
    return namespaces.get(id);
  });
  await expect(loadSdkModules(load, undefined)).rejects.toBe(failure);
  expect(captured).toContainEqual({ stage: "import-module", moduleId: modelResolverId });
});

it("profile 校验 OMP_PROFILE 与 PI_PROFILE 回退，非法值记录 normalize-profile 并拒绝", async () => {
  const namespaces = fakeNamespaces();
  const normalize = namespaces.get(dirsId)!.normalizeProfileName as ReturnType<typeof vi.fn>;
  await loadSdkModules(loaderFor(namespaces), undefined, undefined);
  expect(normalize).not.toHaveBeenCalled();

  await loadSdkModules(loaderFor(namespaces), "glm");
  expect(normalize).toHaveBeenCalledExactlyOnceWith("glm");

  await loadSdkModules(loaderFor(namespaces), undefined, "glm");
  expect(normalize).toHaveBeenLastCalledWith("glm");

  // OMP_PROFILE 显式为空时按 SDK 语义选择默认 profile，不再看 PI_PROFILE。
  await loadSdkModules(loaderFor(namespaces), "", "BAD PROFILE");
  expect(normalize).toHaveBeenLastCalledWith("");

  // OMP_PROFILE 优先于旧 PI_PROFILE。
  await loadSdkModules(loaderFor(namespaces), "glm", "BAD PROFILE");

  captureLogs();
  await expect(loadSdkModules(loaderFor(namespaces), "BAD PROFILE")).rejects.toThrow(
    "invalid profile",
  );
  expect(captured).toContainEqual({ stage: "normalize-profile", moduleId: undefined });

  await expect(loadSdkModules(loaderFor(namespaces), undefined, "BAD PROFILE")).rejects.toThrow(
    "invalid profile",
  );
});

it("ZCODE_OMP_COMPUTER 影响 isolatedSettings 与 loadSessionSettings 的覆盖值", async () => {
  vi.stubEnv("ZCODE_OMP_COMPUTER", "1");
  const namespaces = fakeNamespaces();
  const sdk = await loadSdkModules(loaderFor(namespaces), undefined);
  const settings = namespaces.get(settingsId)!.Settings as {
    isolated: ReturnType<typeof vi.fn>;
    loadIsolated: ReturnType<typeof vi.fn>;
  };
  sdk.isolatedSettings({ keep: 1 });
  expect(settings.isolated).toHaveBeenCalledWith({
    keep: 1,
    "browser.enabled": true,
    "computer.enabled": true,
  });

  const roles = { smol: "p/m" };
  const scoped = { overlay: vi.fn((value: unknown) => ({ value })) };
  settings.loadIsolated.mockResolvedValue(scoped);
  await expect(sdk.loadSessionSettings("/work", roles)).resolves.toEqual({
    value: { modelRoles: roles, "browser.enabled": true, "computer.enabled": true },
  });
  expect(scoped.overlay).toHaveBeenCalledWith(expect.anything(), { derived: true });

  // 无 roles 时不 overlay。
  await expect(sdk.loadSessionSettings("/work")).resolves.toBe(scoped);
});

it("未设置 ZCODE_OMP_COMPUTER 时不注入 computer 开关；值为 0 时显式禁用", async () => {
  delete process.env.ZCODE_OMP_COMPUTER;
  const namespaces = fakeNamespaces();
  const sdk = await loadSdkModules(loaderFor(namespaces), undefined);
  const settings = namespaces.get(settingsId)!.Settings as {
    isolated: ReturnType<typeof vi.fn>;
  };
  const overrides = { keep: 1 };
  sdk.isolatedSettings(overrides);
  expect(settings.isolated.mock.calls[0]?.[0]).toBe(overrides);

  vi.stubEnv("ZCODE_OMP_COMPUTER", "0");
  const offNamespaces = fakeNamespaces();
  const offSdk = await loadSdkModules(loaderFor(offNamespaces), undefined);
  offSdk.isolatedSettings({});
  const offSettings = offNamespaces.get(settingsId)!.Settings as {
    isolated: ReturnType<typeof vi.fn>;
  };
  expect(offSettings.isolated).toHaveBeenCalledWith({
    "browser.enabled": false,
    "computer.enabled": false,
  });
});

it("派生绑定：默认思考档位、newSessionThinkingLevel 三参组合、replaceSessionRoles 整表替换", async () => {
  const namespaces = fakeNamespaces();
  const sdk = await loadSdkModules(loaderFor(namespaces), undefined);

  const settingsNs = namespaces.get("@oh-my-pi/pi-coding-agent/session/settings")! as {
    cfgDefaultThinkingLevel: { get: ReturnType<typeof vi.fn> };
  };
  const fakeSettings = { marker: true };
  expect(sdk.getDefaultThinkingLevel(fakeSettings as never)).toBe("medium");
  expect(settingsNs.cfgDefaultThinkingLevel.get).toHaveBeenCalledWith(fakeSettings);

  const levelsNs = namespaces.get("@oh-my-pi/pi-coding-agent/thinking/levels")! as {
    newSessionThinkingLevel: ReturnType<typeof vi.fn>;
    parseConfiguredThinkingLevel: ReturnType<typeof vi.fn>;
  };
  const model = { provider: "p", id: "m" };
  expect(sdk.newSessionThinkingLevel(model as never, "high", "auto")).toBe("resolved");
  expect(levelsNs.parseConfiguredThinkingLevel).toHaveBeenCalledWith("auto");
  expect(levelsNs.newSessionThinkingLevel).toHaveBeenCalledWith(model, "high", "parsed:auto");

  const modelSettingsNs = namespaces.get("@oh-my-pi/pi-coding-agent/config/model-settings")! as {
    cfgModelRoles: { override: ReturnType<typeof vi.fn> };
  };
  const roles = { default: "p/m" };
  sdk.replaceSessionRoles(fakeSettings as never, roles);
  expect(modelSettingsNs.cfgModelRoles.override).toHaveBeenCalledWith(fakeSettings, roles);

  const presetSettings = {
    setSessionModelPreset: vi.fn(),
  };
  const presetsNs = namespaces.get(modelPresetsId)! as {
    defaultSessionModelPreset: ReturnType<typeof vi.fn>;
  };
  sdk.bindSessionModelPreset(presetSettings as never);
  expect(presetsNs.defaultSessionModelPreset).toHaveBeenCalledWith(presetSettings);
  expect(presetSettings.setSessionModelPreset).toHaveBeenCalledWith({ preset: "default" });
});
