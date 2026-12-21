import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { SdkModules } from "./omp-sdk.js";

const logger = createServiceLogger("omp-sdk");

const dirsId = "@oh-my-pi/pi-utils/dirs";
const sdkId = "@oh-my-pi/pi-coding-agent/sdk";
const settingsId = "@oh-my-pi/pi-coding-agent/config/settings";
const modelRolesId = "@oh-my-pi/pi-coding-agent/config/model-roles";
const modelResolverId = "@oh-my-pi/pi-coding-agent/config/model-resolver";
const modelPresetsId = "@oh-my-pi/pi-coding-agent/config/model-presets";
export const OPTIONAL_SDK_MODULE_ID =
  "@oh-my-pi/pi-coding-agent/modes/controllers/composer-prediction-controller";

export function optionalSdkModuleAvailable(from: string): boolean {
  try {
    Bun.resolveSync(OPTIONAL_SDK_MODULE_ID, from);
    return true;
  } catch {
    // 该功能不属于旧 SDK 的核心会话接口。
    return false;
  }
}

type SdkNamespace = Record<string, any>;
type Binding = { id: string; read: (namespace: SdkNamespace | undefined) => unknown };

function computerSettings() {
  const flag = process.env["ZCODE_OMP_COMPUTER"];
  if (flag === undefined) return;
  const enabled = flag === "1";
  return { "browser.enabled": enabled, "computer.enabled": enabled };
}

function checkedFunction(namespace: SdkNamespace | undefined, name: string) {
  const entry = namespace?.[name];
  if (typeof entry !== "function") {
    throw new Error(`OMP SDK 的公开接口与此版本的服务不兼容：${name}。`);
  }
  return entry;
}

function exportedFunction(id: string, name: string): Binding {
  return { id, read: (namespace) => checkedFunction(namespace, name) };
}

function exportedWithMethods(id: string, name: string, ...methods: string[]): Binding {
  return {
    id,
    read(namespace) {
      const entry = namespace?.[name];
      for (const method of methods) checkedFunction(entry, method);
      return entry;
    },
  };
}

// 源码启动和离线包原先各自映射 SDK，后者漏掉了会话和评审所需接口。
// 每条同时声明模块入口、装载后返回的符号以及运行时校验；类型检查覆盖 SdkModules 的全部键。
export const SDK_MODULE_SPECS = {
  createAgentSession: exportedFunction(sdkId, "createAgentSession"),
  discoverAuthStorage: {
    id: sdkId,
    read(namespace) {
      return typeof namespace?.discoverAuthStorage === "function"
        ? namespace.discoverAuthStorage
        : undefined;
    },
  },
  createAuthStorageSettingsSync: exportedFunction(
    "@oh-my-pi/pi-coding-agent/session/auth-broker-config",
    "createAuthStorageSettingsSync",
  ),
  bindSessionModelPreset: {
    id: modelPresetsId,
    read(namespace) {
      const defaultPreset = checkedFunction(namespace, "defaultSessionModelPreset");
      return (settings: Parameters<SdkModules["bindSessionModelPreset"]>[0]) => {
        checkedFunction(settings as unknown as SdkNamespace, "setSessionModelPreset");
        settings.setSessionModelPreset(defaultPreset(settings));
      };
    },
  },
  createSessionCommands: exportedFunction(
    "@oh-my-pi/pi-coding-agent/sdk-commands",
    "createSessionCommands",
  ),
  ModelsConfigFile: exportedWithMethods(
    "@oh-my-pi/pi-coding-agent/config/models-config",
    "ModelsConfigFile",
    "getMtimeMs",
    "invalidate",
  ),
  getAgentDir: exportedFunction(dirsId, "getAgentDir"),
  withFileLock: exportedFunction("@oh-my-pi/pi-utils/file-lock", "withFileLock"),
  disabledProvidersSetting: exportedWithMethods(
    "@oh-my-pi/pi-coding-agent/config/model-settings",
    "cfgDisabledProviders",
    "get",
    "set",
  ),
  resolveModelOverride: exportedFunction(modelResolverId, "resolveModelOverride"),
  resolveModelRoleValue: exportedFunction(modelResolverId, "resolveModelRoleValue"),
  builtinModelRoleIds: {
    id: modelRolesId,
    read(namespace) {
      const ids = namespace?.MODEL_ROLE_IDS;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
        throw new Error("OMP SDK 的公开接口与此版本的服务不兼容：MODEL_ROLE_IDS。");
      }
      return ids;
    },
  },
  getKnownRoleIds: exportedFunction(modelRolesId, "getKnownRoleIds"),
  getRoleInfo: exportedFunction(modelRolesId, "getRoleInfo"),
  resolveConfiguredThinkingLevel: exportedFunction(
    "@oh-my-pi/pi-coding-agent/thinking/levels",
    "resolveConfiguredThinkingLevel",
  ),
  getDefaultThinkingLevel: {
    id: "@oh-my-pi/pi-coding-agent/session/settings",
    read(namespace) {
      const setting = namespace?.cfgDefaultThinkingLevel;
      checkedFunction(setting, "get");
      return (settings: Parameters<SdkModules["getDefaultThinkingLevel"]>[0]) =>
        setting.get(settings);
    },
  },
  newSessionThinkingLevel: {
    id: "@oh-my-pi/pi-coding-agent/thinking/levels",
    read(namespace) {
      const resolve = checkedFunction(namespace, "newSessionThinkingLevel");
      const parse = checkedFunction(namespace, "parseConfiguredThinkingLevel");
      const resolveDefault: SdkModules["newSessionThinkingLevel"] = (
        model,
        roleLevel,
        configuredDefault,
      ) => resolve(model, roleLevel, parse(configuredDefault));
      return resolveDefault;
    },
  },
  discoverContextFiles: exportedFunction(sdkId, "discoverContextFiles"),
  ComposerPredictionController: {
    id: OPTIONAL_SDK_MODULE_ID,
    read: (namespace) => namespace && checkedFunction(namespace, "ComposerPredictionController"),
  },
  AgentRegistry: {
    id: sdkId,
    read(namespace) {
      const registry = namespace?.AgentRegistry;
      if (registry !== undefined) checkedFunction(registry, "global");
      return registry;
    },
  },
  runSubprocess: exportedFunction("@oh-my-pi/pi-coding-agent/task/executor", "runSubprocess"),
  isolatedSettings: {
    id: settingsId,
    read(namespace) {
      const settings = namespace?.Settings;
      checkedFunction(settings, "isolated");
      const computer = computerSettings();
      return (overrides: Record<string, unknown>) =>
        settings.isolated(computer ? { ...overrides, ...computer } : overrides);
    },
  },
  replaceSessionRoles: {
    id: "@oh-my-pi/pi-coding-agent/config/model-settings",
    read(namespace) {
      const setting = namespace?.cfgModelRoles;
      checkedFunction(setting, "override");
      // overrideModelRoles 只合并，已移除的角色会残留；整表替换才能恢复继承。
      const replace: SdkModules["replaceSessionRoles"] = (settings, roles) =>
        setting.override(settings, roles);
      return replace;
    },
  },
  loadSessionSettings: {
    id: settingsId,
    read(namespace) {
      const settings = namespace?.Settings;
      checkedFunction(settings, "loadIsolated");
      for (const method of [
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
      ])
        checkedFunction(settings?.prototype, method);
      const computer = computerSettings();
      return async (cwd: string, roles?: RoleModels) => {
        const scoped = await settings.loadIsolated({ cwd });
        // 探测需要可持久化的原设置；会话即使初始没有选择，也须隔离后续切换，避免临时角色成为授权来源。
        if (!roles) return scoped;
        return scoped.overlay({ modelRoles: roles, ...computer }, { derived: true });
      };
    },
  },
  EventBus: exportedFunction("@oh-my-pi/pi-coding-agent/utils/event-bus", "EventBus"),
  SessionObserverRegistry: exportedFunction(
    "@oh-my-pi/pi-coding-agent/task/session-observer-registry",
    "SessionObserverRegistry",
  ),
  isSessionTreeRef: exportedFunction(
    "@oh-my-pi/pi-coding-agent/registry/persisted-agents",
    "isSessionTreeRef",
  ),
  vibeParentSession: exportedFunction("@oh-my-pi/pi-coding-agent/vibe/mode", "vibeParentSession"),
  VibeSessionRegistry: exportedWithMethods(
    "@oh-my-pi/pi-coding-agent/vibe/runtime",
    "VibeSessionRegistry",
    "global",
  ),
  parseWorkModeId: exportedFunction(
    "@oh-my-pi/pi-coding-agent/work-modes/definitions",
    "parseWorkModeId",
  ),
  createPersistedSubagentReviverFactory: exportedFunction(
    "@oh-my-pi/pi-coding-agent/task/persisted-revive",
    "createPersistedSubagentReviverFactory",
  ),
  getSessionsDir: exportedFunction(dirsId, "getSessionsDir"),
  SessionManager: exportedWithMethods(
    "@oh-my-pi/pi-coding-agent/session/session-manager",
    "SessionManager",
    "create",
    "listAll",
    "open",
    "inMemory",
  ),
  getSupportedEfforts: exportedFunction(
    "@oh-my-pi/pi-catalog/model-thinking",
    "getSupportedEfforts",
  ),
  calculateTokensPerSecond: exportedFunction(
    "@oh-my-pi/pi-coding-agent/utils/token-rate",
    "calculateTokensPerSecond",
  ),
  buildSkillCommandPrompt: exportedFunction(
    "@oh-my-pi/pi-coding-agent/modes/skill-command",
    "buildSkillCommandPrompt",
  ),
} satisfies Record<keyof SdkModules, Binding>;

export async function loadSdkModules(
  load: (id: string) => Promise<SdkNamespace | undefined>,
  profile: string | undefined,
  legacyProfile?: string | undefined,
): Promise<SdkModules> {
  const loadModule = async (moduleId: string) => {
    try {
      return await load(moduleId);
    } catch (error) {
      logger.error(undefined, "OMP SDK module load failed", {
        operation: "load-sdk",
        stage: "import-module",
        moduleId,
        error: diagnosticError(error),
      });
      throw error;
    }
  };
  const dirs = await loadModule(dirsId);
  // SDK 导入时会把无效环境值当成默认 profile；显式配置错误必须在启动时失败。
  if (profile !== undefined || legacyProfile !== undefined) {
    try {
      if (typeof dirs?.resolveProfileEnv === "function")
        dirs.resolveProfileEnv(profile, legacyProfile);
      else
        checkedFunction(dirs, "normalizeProfileName")(
          profile !== undefined ? profile : legacyProfile,
        );
    } catch (error) {
      logger.error(undefined, "OMP SDK profile rejected", {
        operation: "load-sdk",
        stage: "normalize-profile",
        error: diagnosticError(error),
      });
      throw error;
    }
  }
  const namespaces = new Map<string, Promise<SdkNamespace | undefined>>([
    [dirsId, Promise.resolve(dirs)],
  ]);
  return Object.fromEntries(
    await Promise.all(
      Object.entries(SDK_MODULE_SPECS).map(async ([name, spec]) => {
        let namespace = namespaces.get(spec.id);
        if (!namespace) {
          namespace = loadModule(spec.id);
          namespaces.set(spec.id, namespace);
        }
        const resolved = await namespace;
        try {
          return [name, spec.read(resolved)] as const;
        } catch (error) {
          logger.error(undefined, "OMP SDK module contract mismatch", {
            operation: "load-sdk",
            stage: "bind-export",
            moduleId: spec.id,
            exportName: name,
            reason: "incompatible-sdk-export",
          });
          throw error;
        }
      }),
    ),
  ) as unknown as SdkModules;
}
