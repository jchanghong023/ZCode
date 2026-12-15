import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type {
  ModelLevelChoice,
  ModelLevelRole,
  ModelLevelsView,
  WebModelSelectionService,
} from "@zcode/services";
import { modelSelectionSchema, type ModelSelection } from "@zcode/shared/model-selection";
import { modelUnavailable, unsupportedThinkingLevel } from "./omp-errors.js";
import type { Model, SdkModules, Session } from "./omp-sdk.js";

const roles = ["default", "slow", "task", "smol"] as const satisfies readonly ModelLevelRole[];
const modelId = z.string().min(1).max(1024).trim();
const changeSchema = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  role: z.enum(roles),
  selection: z.strictObject({
    providerId: modelId,
    modelId,
    thought: z.string().min(1).max(32),
  }),
});
const directorySchema = z.strictObject({ workspacePath: z.string().min(1).max(4096) }).optional();
const revisionKey = randomBytes(32);
const selector = ({ provider, id }: Model) => `${provider}/${id}`;
const choice = (model: Model, thought: string): ModelLevelChoice => ({
  providerId: model.provider,
  modelId: model.id,
  thought,
});

class ChatModelLevelsError extends Error {
  readonly publicMessage = true;
}

function chatThoughts(sdk: SdkModules, model: Model): string[] {
  return model.reasoning
    ? [...new Set(["off", "auto", ...sdk.getSupportedEfforts(model)])]
    : ["default"];
}

export function supportsRoleSelector(sdk: SdkModules, models: readonly Model[], value?: string) {
  return (
    value !== undefined &&
    models.some((model) => {
      const key = selector(model);
      return (
        value === key ||
        chatThoughts(sdk, model).some(
          (thought) => thought !== "default" && value === `${key}:${thought}`,
        )
      );
    })
  );
}

function effectiveThought(sdk: SdkModules, model: Model, thought: string | undefined): string {
  if (!model.reasoning) return "default";
  if (thought === "auto") return "auto";
  const resolved = thought && sdk.resolveConfiguredThinkingLevel(model, thought);
  return resolved && chatThoughts(sdk, model).includes(resolved) ? resolved : "off";
}

export function chatDefaultSelection(
  sdk: SdkModules,
  session: Session,
): ModelSelection | undefined {
  const { model } = session;
  if (!model) return;
  const configured = session.configuredThinkingLevel();
  const thought = effectiveThought(
    sdk,
    model,
    configured === "auto" ? configured : (session.thinkingLevel ?? configured),
  );
  return {
    providerId: model.provider,
    modelId: model.id,
    options: { reasoningLevel: thought },
  };
}

export function applyOmpEffort(
  sdk: SdkModules,
  session: Session,
  configuredModel: Model,
  requestedEffort?: string,
) {
  if (requestedEffort === "default") {
    // SDK 切换模型会携带旧档位，恢复日志也会优先读旧档位；用 SDK 的新会话规则重算。
    const role = session.resolveRoleModelWithThinking("default");
    const roleLevel =
      role.explicitThinkingLevel &&
      role.model?.provider === configuredModel.provider &&
      role.model.id === configuredModel.id
        ? role.thinkingLevel
        : undefined;
    session.setThinkingLevel(
      sdk.newSessionThinkingLevel(
        configuredModel,
        roleLevel,
        sdk.getDefaultThinkingLevel(session.settings),
      ),
      false,
    );
  } else if (requestedEffort !== undefined) {
    if (!session.getAvailableEffortSelectors().includes(requestedEffort))
      throw unsupportedThinkingLevel();
    session.setThinkingLevel(requestedEffort, false);
  }
}

export async function applyTemporaryModel(
  sdk: SdkModules,
  session: Session,
  config: { provider: string; model: string; thought: string },
) {
  const model = session.modelRegistry.find(config.provider, config.model);
  if (!model) throw modelUnavailable();
  // 与 TUI 临时选择共用当前 AgentSession；不能只改下次 prompt 的参数。
  if (session.model?.id !== model.id || session.model.provider !== model.provider)
    await session.setModelTemporary(model);
  if (session.model?.id !== model.id || session.model.provider !== model.provider)
    throw modelUnavailable();
  applyOmpEffort(sdk, session, session.model, config.thought);
}

function readLevels(sdk: SdkModules, session: Session): ModelLevelsView {
  const { settings } = session;
  const configuredThinking = sdk.getDefaultThinkingLevel(settings);
  const defaultThought = (model: Model, configured?: string) =>
    effectiveThought(
      sdk,
      model,
      sdk.newSessionThinkingLevel(model, configured, configuredThinking),
    );
  const models = session.getAvailableModels();
  const main = chatDefaultSelection(sdk, session);
  const overrides = sdk.getAgentModelOverrides(settings);
  const followedRoles = new Map<ModelLevelRole, string | undefined>();
  function resolveRole(role: Exclude<ModelLevelRole, "default">): ModelLevelChoice | null {
    // 与 SDK 的子代理启动相同：内置执行/评审采用其定义的角色和档位，
    // 未配置的别名是否沿用主代理由 SDK 的选择器决定。
    const name = role === "slow" ? "reviewer" : role;
    const agent = role === "smol" ? undefined : sdk.getBundledAgent(name);
    const selection =
      agent &&
      sdk.resolveEffectiveAgentModelSelection({
        agentModel: agent.model,
        settingsOverride: overrides[name],
        settings,
        activeModelPattern: session.model && selector(session.model),
      });
    if (selection && selection.source === undefined && session.model) {
      followedRoles.set(role, agent?.thinkingLevel);
      return choice(session.model, defaultThought(session.model, agent?.thinkingLevel));
    }
    const resolved = sdk.resolveModelOverride(
      selection?.patterns ?? [`@${role}`],
      session.modelRegistry,
      settings,
    );
    if (!resolved.model) return null;
    const thought = resolved.explicitThinkingLevel
      ? resolved.thinkingLevel
      : (agent?.thinkingLevel ?? resolved.thinkingLevel);
    return choice(resolved.model, defaultThought(resolved.model, thought));
  }

  const levels: ModelLevelsView["levels"] = {
    default: main
      ? {
          providerId: main.providerId,
          modelId: main.modelId,
          thought: main.options?.reasoningLevel ?? "default",
        }
      : null,
    slow: resolveRole("slow"),
    task: resolveRole("task"),
    smol: resolveRole("smol"),
  };
  // 只对四个角色的配置和继承档位取版本；模型目录刷新不构成配置写入。
  const state = [
    configuredThinking,
    overrides["reviewer"],
    overrides["task"],
    roles.map((role) => [
      settings.getGlobalModelRole(role),
      settings.getProjectModelRole(role),
      settings.getModelRole(role),
      settings.getModelRoleProvenance(role),
    ]),
  ];
  return {
    revision: createHmac("sha256", revisionKey).update(JSON.stringify(state)).digest("hex"),
    levels,
    ...(followedRoles.size > 0 && { followsMain: [...followedRoles.keys()] }),
    models: models
      .map((model) => ({
        providerId: model.provider,
        modelId: model.id,
        thoughts: chatThoughts(sdk, model),
        defaultThought: defaultThought(model),
        ...(followedRoles.size > 0 && {
          inheritedThoughts: Object.fromEntries(
            [...followedRoles].map(([role, configured]) => [
              role,
              defaultThought(model, configured),
            ]),
          ),
        }),
      }))
      .sort(
        (a, b) => a.providerId.localeCompare(b.providerId) || a.modelId.localeCompare(b.modelId),
      ),
  };
}

type Probe = <T>(cwd: string, read: (session: Session) => T | Promise<T>) => Promise<T>;

export class OmpChatModelLevels {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly sdk: SdkModules,
    private readonly probe: Probe,
    private readonly defaultDirectory: () => string | undefined,
    private readonly knownDirectory: (directory: string) => boolean,
    private readonly updateCatalogue: (cwd: string, session: Session) => void,
  ) {}

  async read(args: readonly unknown[]): Promise<ModelLevelsView> {
    const parsed = directorySchema.safeParse(args[0]);
    if (args.length > 1 || !parsed.success) throw new ChatModelLevelsError("模型查询参数无效。");
    const directory = parsed.data?.workspacePath;
    if (directory && !this.knownDirectory(directory))
      throw new ChatModelLevelsError("无法读取此工作目录的模型。");
    return this.run(directory);
  }

  async write(args: readonly unknown[]): Promise<ModelLevelsView> {
    const parsed = changeSchema.safeParse(args[0]);
    if (args.length !== 1 || !parsed.success) throw new ChatModelLevelsError("模型设置参数无效。");
    return this.run(undefined, parsed.data);
  }

  turnSelection(cwd: string): Promise<ModelSelection> {
    return this.probe(cwd, (session) => {
      const selected = chatDefaultSelection(this.sdk, session);
      if (!selected) throw modelUnavailable();
      this.updateCatalogue(cwd, session);
      return selected;
    });
  }

  private run(directory?: string, change?: z.infer<typeof changeSchema>): Promise<ModelLevelsView> {
    const run = this.queue.then(async () => {
      const cwd = directory ?? this.defaultDirectory();
      if (!cwd) throw new ChatModelLevelsError("OMP 尚未初始化。");
      try {
        const target =
          change &&
          (await this.probe(cwd, async (session) => {
            const { role, selection } = change;
            const view = readLevels(this.sdk, session);
            if (view.revision !== change.revision)
              throw new ChatModelLevelsError("OMP 设置已变化，请刷新后重试。");
            const model = view.models.find(
              (item) =>
                item.providerId === selection.providerId && item.modelId === selection.modelId,
            );
            if (!model?.thoughts.includes(selection.thought))
              throw new ChatModelLevelsError("模型或思考档位不可用。");
            const base = `${selection.providerId}/${selection.modelId}`;
            const value = selection.thought === "default" ? base : `${base}:${selection.thought}`;
            const { settings } = session;
            const source = settings.getModelRoleProvenance(role);
            if (
              source !== "default" &&
              source !== "global" &&
              settings.getModelRole(role) !== value
            ) {
              throw new ChatModelLevelsError(
                "此角色受更高优先级的项目或 OMP 配置控制，不能在此覆盖。",
              );
            }
            try {
              settings.setModelRole(role, value);
              await settings.flush();
            } catch (error) {
              settings.cancelPendingSaves();
              throw error;
            }
            return { role, value };
          }));
        return await this.probe(cwd, (session) => {
          // SDK 的同键并发保护可以跳过陈旧写入而不抛错，必须重读核对落盘值。
          if (
            target &&
            (session.settings.getGlobalModelRole(target.role) !== target.value ||
              session.settings.getModelRole(target.role) !== target.value)
          ) {
            throw new ChatModelLevelsError("未能确认已保存，请重新读取 OMP 设置。");
          }
          const view = readLevels(this.sdk, session);
          this.updateCatalogue(cwd, session);
          return view;
        });
      } catch (error) {
        if (error instanceof ChatModelLevelsError) throw error;
        throw new ChatModelLevelsError(
          change ? "OMP 设置未能保存，请刷新后重试。" : "无法读取 OMP 模型设置。",
        );
      }
    });
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }
}

export interface OmpModelCatalogue {
  models: Model[];
  preferred?: ModelSelection;
  chatDefault?: ModelSelection;
}

const legacySelection = z.strictObject({ selection: modelSelectionSchema.nullable() }).optional();

export function projectModelSelectionView(
  args: Parameters<WebModelSelectionService["getView"]>,
  { models, preferred }: OmpModelCatalogue,
  levels: (model: Model) => string[],
  selection: (wanted?: ModelSelection) => ModelSelection | undefined,
) {
  if (args.length > 1)
    throw Object.assign(new Error("模型目录查询最多接收一个参数。"), { code: "INVALID_ARGUMENT" });
  const wanted = legacySelection.parse(args[0])?.selection ?? preferred;
  const effective = selection(wanted);
  const view: Awaited<ReturnType<WebModelSelectionService["getView"]>> = {
    revision: 1,
    providers: [...new Set(models.map((model) => model.provider))].map((providerId) => ({
      providerId,
      providerName: providerId,
      config: {},
      models: models
        .filter((model) => model.provider === providerId)
        .map((model) => ({
          modelId: model.id,
          config: {
            properties: { inputFormat: { supportsImage: model.input?.includes("image") ?? false } },
            optionSpecs: { reasoningLevel: { values: levels(model) } },
          },
        })),
    })),
    ...(preferred && { preferredSelection: preferred }),
    effectiveSelection: effective ?? null,
    ...(!effective && {
      selectionIssue: !wanted
        ? "selection-missing"
        : models.some(
              (model) => model.id === wanted.modelId && model.provider === wanted.providerId,
            )
          ? "reasoning-level-not-supported"
          : "model-not-found",
    }),
  };
  return view;
}
