import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { SdkModules } from "./omp.js";
import { prepareOmpSdkArchive } from "./sdk-archive.js";

export interface OmpRoleSettings {
  overrideModelRolesWhole(roles: RoleModels, options: { untrusted: true }): void;
}

export async function loadOmpSdk(): Promise<SdkModules> {
  const root = await realpath(await prepareOmpSdkArchive());
  const load = async (id: string) => {
    const entry = await realpath(Bun.resolveSync(id, root));
    const fromRoot = relative(root, entry);
    if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + sep)) {
      throw new Error(`OMP SDK 归档内缺少公开入口 ${id}。`);
    }
    return import(pathToFileURL(entry).href);
  };
  const dirs = await load("@oh-my-pi/pi-utils/dirs");
  const predictionId = "@oh-my-pi/pi-coding-agent/modes/controllers/composer-prediction-controller";
  let predictionAvailable = true;
  try {
    Bun.resolveSync(predictionId, root);
  } catch {
    // 该功能不属于旧 SDK 的核心会话接口。
    predictionAvailable = false;
  }
  const profile = process.env["OMP_PROFILE"];
  // SDK 导入时会把无效环境值当成默认 profile；显式配置错误必须在启动时失败。
  if (profile !== undefined) dirs.normalizeProfileName(profile);
  const [
    sdk,
    sessions,
    thinking,
    task,
    settings,
    events,
    vibeMode,
    vibeRuntime,
    workModes,
    revive,
    tokenRate,
    skillCommands,
    predictions,
    modelResolver,
  ] = await Promise.all([
    load("@oh-my-pi/pi-coding-agent/sdk"),
    load("@oh-my-pi/pi-coding-agent/session/session-manager"),
    load("@oh-my-pi/pi-catalog/model-thinking"),
    load("@oh-my-pi/pi-coding-agent/task/executor"),
    load("@oh-my-pi/pi-coding-agent/config/settings"),
    load("@oh-my-pi/pi-coding-agent/utils/event-bus"),
    load("@oh-my-pi/pi-coding-agent/vibe/mode"),
    load("@oh-my-pi/pi-coding-agent/vibe/runtime"),
    load("@oh-my-pi/pi-coding-agent/work-modes/definitions"),
    load("@oh-my-pi/pi-coding-agent/task/persisted-revive"),
    load("@oh-my-pi/pi-coding-agent/utils/token-rate"),
    load("@oh-my-pi/pi-coding-agent/modes/skill-command"),
    predictionAvailable ? load(predictionId) : undefined,
    load("@oh-my-pi/pi-coding-agent/config/model-resolver"),
  ]);
  const modules: SdkModules = {
    createAgentSession: sdk.createAgentSession,
    resolveModelOverride: modelResolver.resolveModelOverride,
    discoverContextFiles: sdk.discoverContextFiles,
    ComposerPredictionController: predictions?.ComposerPredictionController,
    AgentRegistry: sdk.AgentRegistry,
    runSubprocess: task.runSubprocess,
    isolatedSettings: (overrides) => settings.Settings.isolated(overrides),
    loadSessionSettings: async (cwd, roles) => {
      const scoped = await settings.Settings.loadIsolated({ cwd });
      // 浏览器只覆写路由，不得向 OMP 申请额外的模型授权。
      if (roles) scoped.overrideModelRolesWhole(roles, { untrusted: true });
      return scoped;
    },
    EventBus: events.EventBus,
    vibeParentSession: vibeMode.vibeParentSession,
    VibeSessionRegistry: vibeRuntime.VibeSessionRegistry,
    parseWorkModeId: workModes.parseWorkModeId,
    createPersistedSubagentReviverFactory: revive.createPersistedSubagentReviverFactory,
    getSessionsDir: dirs.getSessionsDir,
    SessionManager: sessions.SessionManager,
    getSupportedEfforts: thinking.getSupportedEfforts,
    calculateTokensPerSecond: tokenRate.calculateTokensPerSecond,
    buildSkillCommandPrompt: skillCommands.buildSkillCommandPrompt,
  };
  if (
    [
      modules.createAgentSession,
      modules.resolveModelOverride,
      modules.discoverContextFiles,
      modules.runSubprocess,
      settings.Settings?.isolated,
      settings.Settings?.loadIsolated,
      settings.Settings?.prototype?.overrideModelRolesWhole,
      modules.EventBus,
      modules.vibeParentSession,
      modules.VibeSessionRegistry?.global,
      modules.parseWorkModeId,
      modules.createPersistedSubagentReviverFactory,
      modules.SessionManager?.create,
      modules.SessionManager?.listAll,
      modules.SessionManager?.open,
      modules.SessionManager?.inMemory,
      modules.getSupportedEfforts,
      modules.getSessionsDir,
      modules.calculateTokensPerSecond,
      modules.buildSkillCommandPrompt,
    ].some((entry) => typeof entry !== "function")
  ) {
    throw new Error("OMP SDK ZIP 的公开接口与此版本的服务不兼容。");
  }
  return modules;
}
