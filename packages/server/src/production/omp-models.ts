import { resolve } from "node:path";
import type {
  ModelLevelsView,
  WebModelSelectionService,
} from "@zcode/services";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import type { ModelSelection } from "@zcode/shared/model-selection";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { Model, SdkModules, Session } from "./omp-sdk.js";
import { disposeOmpSession } from "./omp-runtime-observations.js";
import {
  OmpChatModelLevels,
  chatDefaultSelection,
  projectModelSelectionView,
  readSessionModelLevels,
  supportsRoleSelector,
  type OmpModelCatalogue,
} from "./omp-chat-model-levels.js";

const logger = createServiceLogger("omp-models");

function logProbeFailure(operation: string, stage: string, error: unknown) {
  logger.warn(undefined, "OMP model probe failed", { operation, stage, error: diagnosticError(error) });
}

async function disposeProbe(
  session: Session,
  authStorage: { close(): void } | undefined,
  operation: string,
): Promise<void> {
  try {
    await disposeOmpSession(session, authStorage);
  } catch (error) {
    logProbeFailure(operation, "dispose-probe-session", error);
    throw error;
  }
}

export interface OmpModelConfig {
  provider: string;
  model: string;
  thought: string;
  thoughtLevels: string[];
  modelSelection: ModelSelection;
}

type PublishModelDefault = (
  model: { providerId: string; modelId: string; reasoning: "default" } | undefined,
) => void;

export interface DefaultModelProbe {
  checkedAt: string;
  available: boolean;
  reason?: string;
  code?: string;
}

export class OmpModels {
  private lastDefaultProbe?: DefaultModelProbe;
  private probeGeneration = 0;

  get defaultModelProbe(): DefaultModelProbe | undefined {
    return this.lastDefaultProbe;
  }
  private readonly catalogues = new Map<string, OmpModelCatalogue>();
  private defaultDirectory?: string;
  private publishModelDefault?: PublishModelDefault;
  private readonly defaultProbes = new Map<string, Promise<void>>();
  private modelsMtime?: number | null;
  readonly chatModels: OmpChatModelLevels;

  constructor(private readonly sdk: SdkModules) {
    this.chatModels = new OmpChatModelLevels(
      sdk,
      (cwd, read) => this.probe(cwd, "model-levels", read),
      () => this.defaultDirectory,
      (cwd) => this.catalogues.has(resolve(cwd)),
      (cwd, session) => this.inspectCatalogue(cwd, session),
    );
  }

  async probe<T>(
    cwd: string,
    operation: string,
    read: (session: Session) => T | Promise<T>,
    roles?: RoleModels,
  ): Promise<T> {
    // 探测使用 SDK 的内存会话。仅发送时才建立可恢复的 OMP 会话文件。
    // 同路径的新注册表会复用 SDK 的文件缓存，但初始时间戳取自当前磁盘。
    // 必须在构造会话前使旧缓存失效，否则终端新增的模型会被误报为不可用。
    // 仅观察默认工作区的 SDK 内存探测；实际业务会话可能显式切换过模型，不能用来判断默认值。
    const observeDefault = (operation === "discover-models" || operation === "refresh-models" ||
      operation === "team-model-settings") && resolve(cwd) === this.defaultDirectory;
    const generation = observeDefault ? ++this.probeGeneration : undefined;
    const failed = (error: unknown) => {
      if (generation !== this.probeGeneration) return;
      const { reason, code } = diagnosticError(error);
      this.lastDefaultProbe = { checkedAt: new Date().toISOString(), available: false, reason, code };
    };
    let stage = "read-model-config";
    let session: Session;
    let authStorage: { close(): void } | undefined;
    try {
      const file = this.sdk.ModelsConfigFile;
      const mtime = file.getMtimeMs();
      if (mtime !== this.modelsMtime) {
        file.invalidate();
        this.modelsMtime = mtime;
      }
      const manager = this.sdk.SessionManager.inMemory(cwd);
      stage = "load-settings";
      const settings = await this.sdk.loadSessionSettings(cwd, roles);
      // 探测会话不接管进程状态，但仍须按 OMP 配置的默认 preset 解析角色。
      stage = "bind-session-preset";
      this.sdk.bindSessionModelPreset(settings);
      if (this.sdk.discoverAuthStorage) {
        stage = "open-credentials";
        authStorage = await this.sdk.discoverAuthStorage(undefined, { cwd, settings });
      }
      stage = "create-probe-session";
      ({ session } = await this.sdk.createAgentSession({
        cwd,
        sessionManager: manager,
        agentId: `zcode-probe-${manager.getSessionId()}`,
        settings,
        ...(authStorage && { authStorage }),
        enableMCP: false,
        enableLsp: false,
        bindProcessState: false,
      }));
    } catch (error) {
      logProbeFailure(operation, stage, error);
      failed(error);
      authStorage?.close();
      throw error;
    }
    try {
      // 团队设置读写失败不等于模型不可用；只观察业务回调执行前 SDK 选中的默认模型。
      const available = observeDefault && !!session.model;
      const result = await read(session);
      if (generation === this.probeGeneration) {
        this.lastDefaultProbe = {
          checkedAt: new Date().toISOString(), available, reason: available ? undefined : "not-configured",
        };
      }
      return result;
    } catch (error) {
      if (operation !== "team-model-settings") failed(error);
      throw error;
    } finally {
      await disposeProbe(session, authStorage, operation);
    }
  }
  inspectCatalogue(cwd: string, session: Session): OmpModelCatalogue {
    try {
      const model = session.model;
      const preferred = model ? { providerId: model.provider, modelId: model.id } : undefined;
      const models = [...session.modelRegistry.getAvailable()];
      if (model && !models.some((m) => m.provider === model.provider && m.id === model.id))
        models.push(model);
      const catalogue = { models, preferred, chatDefault: chatDefaultSelection(this.sdk, session) };
      this.catalogues.set(resolve(cwd), catalogue);
      return catalogue;
    } catch (error) {
      logProbeFailure("model-catalogue", "read-registry", error);
      throw error;
    }
  }
  discover(cwd: string, setDefault?: PublishModelDefault): Promise<void> {
    const directory = resolve(cwd);
    if (directory !== this.defaultDirectory) this.lastDefaultProbe = undefined;
    this.defaultDirectory = directory;
    if (setDefault) this.publishModelDefault = setDefault;
    return this.discoverDefault(this.defaultDirectory);
  }

  private discoverDefault(cwd: string): Promise<void> {
    const key = resolve(cwd);
    const existing = this.defaultProbes.get(key);
    if (existing) return existing;
    const previousCatalogue = this.catalogues.get(key);
    // 模型暂不可用不阻止启动；之后再次打开模型选择器应重新探测，不固定空目录。
    const probe = this.probe(
      key,
      "discover-models",
      (session) => this.inspectCatalogue(key, session),
    )
      .then(
        ({ preferred }) => {
          if (key === this.defaultDirectory)
            this.publishModelDefault?.(preferred && { ...preferred, reasoning: "default" });
        },
        () => {
          // 迟到的失败不能删除探测期间更新的目录缓存。
          if (this.catalogues.get(key) === previousCatalogue) this.catalogues.delete(key);
          if (key === this.defaultDirectory) this.publishModelDefault?.(undefined);
        },
      )
      .finally(() => {
        if (this.defaultProbes.get(key) === probe) this.defaultProbes.delete(key);
      });
    this.defaultProbes.set(key, probe);
    return probe;
  }

  prepareChatModelCatalogue(cwd: string): Promise<boolean> | undefined {
    if (this.catalogues.get(resolve(cwd))?.models.length) return;
    // SQLite 恢复会话但不恢复进程内目录缓存，切换模型前须探测该项目。
    return this.refreshSessionModelCatalogue(cwd);
  }

  refreshSessionModelCatalogue(cwd: string): Promise<boolean> {
    return this.probe(cwd, "refresh-models", (session) => this.inspectCatalogue(cwd, session)).then(
      () => true,
      () => false,
    );
  }

  async getSessionModelLevels(
    cwd: string,
    defaultSelection?: ModelSelection,
    roleModels?: RoleModels,
  ): Promise<ModelLevelsView> {
    return this.probe(
      cwd,
      "session-model-levels",
      (session) => {
        const inherited = readSessionModelLevels(this.sdk, session);
        if (!defaultSelection && !roleModels) return { ...inherited, inherited: inherited.levels };
        if (roleModels) this.sdk.replaceSessionRoles(session.settings, roleModels);
        const effective = readSessionModelLevels(this.sdk, session, defaultSelection);
        return { ...effective, inherited: inherited.levels };
      },
      {},
    );
  }

  private catalogue(cwd?: string): OmpModelCatalogue {
    return (
      this.catalogues.get(cwd ? resolve(cwd) : (this.defaultDirectory ?? "")) ?? { models: [] }
    );
  }
  supportsRoleModels(roles: RoleModels, cwd: string): Promise<boolean> {
    return this.probe(
      cwd,
      "validate-session-roles",
      (session) => {
        const known = new Set(this.sdk.getKnownRoleIds(session.settings));
        const models = session.modelRegistry.getAvailable("all");
        return Object.entries(roles).every(
          ([role, selector]) =>
            role !== "default" &&
            known.has(role) &&
            supportsRoleSelector(
              this.sdk,
              models.filter(this.sdk.getRoleInfo(role, session.settings).accepts),
              selector,
            ),
        );
      },
    );
  }
  chatDefaultConfig(cwd?: string) {
    const selection = this.catalogue(cwd).chatDefault;
    return selection ? this.config(selection, cwd) : null;
  }
  private levels(model: Model) {
    return model.reasoning
      ? ["default", "off", "auto", ...this.sdk.getSupportedEfforts(model)]
      : ["default"];
  }
  config(selection?: ModelSelection, cwd?: string): OmpModelConfig | null {
    const { models, preferred } = this.catalogue(cwd);
    const wanted = selection ?? preferred;
    if (!wanted) return null;
    const model = models.find((m) => m.provider === wanted.providerId && m.id === wanted.modelId);
    if (!model) return null;
    const thought = wanted.options?.reasoningLevel ?? "default";
    const thoughtLevels = this.levels(model);
    if (!thoughtLevels.includes(thought)) return null;
    return {
      provider: model.provider,
      model: model.id,
      thought,
      thoughtLevels,
      modelSelection: wanted,
    };
  }
  getModelLevels = (...args: [input?: { workspacePath: string }]) => this.chatModels.read(args);
  getView: WebModelSelectionService["getView"] = async (...args) => {
    const cwd = this.defaultDirectory;
    if (cwd && !this.catalogue().models.length) await this.discoverDefault(cwd);
    return projectModelSelectionView(
      args,
      this.catalogue(),
      (model) => this.levels(model),
      (wanted) => this.config(wanted)?.modelSelection,
    );
  };
}
