import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type {
  ModelLevelChoice,
  ModelLevelRole,
  ModelLevelsView,
  WebModelSelectionService,
} from "@zcode/services";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { modelSelectionSchema, type ModelSelection } from "@zcode/shared/model-selection";
import { modelUnavailable, unsupportedThinkingLevel } from "./omp-errors.js";
import type { Model, SdkModules, Session } from "./omp-sdk.js";

const logger = createServiceLogger("omp-model-levels");

const sessionRoles = ["default", "smol", "slow", "task"] as const satisfies readonly ModelLevelRole[];
const modelId = z.string().min(1).max(1024).trim();
const changeSchema = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  role: z.string().min(1).max(1024),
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

function chatThoughts(sdk: SdkModules, model: Model, persistedRole = false): string[] {
  if (!model.reasoning) return ["default"];
  const thoughts = new Set<string>(persistedRole ? ["default", "off"] : ["off"]);
  if (!persistedRole || !model.thinking?.unverified) thoughts.add("auto");
  for (const effort of sdk.getSupportedEfforts(model)) thoughts.add(effort);
  return [...thoughts];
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

function defaultRoleEffort(sdk: SdkModules, session: Session, model: Model): string | undefined {
  const role = session.resolveRoleModelWithThinking("default");
  const roleLevel =
    role.explicitThinkingLevel &&
    role.model?.provider === model.provider &&
    role.model.id === model.id
      ? role.thinkingLevel
      : undefined;
  return sdk.newSessionThinkingLevel(model, roleLevel, sdk.getDefaultThinkingLevel(session.settings));
}

export function applyOmpEffort(
  sdk: SdkModules,
  session: Session,
  configuredModel: Model,
  requestedEffort?: string,
) {
  if (requestedEffort === "default") {
    // SDK 切换模型会携带旧档位，恢复日志也会优先读旧档位；用 SDK 的新会话规则重算。
    session.setThinkingLevel(defaultRoleEffort(sdk, session, configuredModel), false);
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

function readLevels(
  sdk: SdkModules,
  session: Session,
  scope: "global" | "session",
  defaultSelection?: ModelSelection,
): ModelLevelsView {
  const { settings, modelRegistry } = session;
  const roles =
    scope === "global"
      ? [...new Set([...sessionRoles, ...sdk.getKnownRoleIds(settings)])]
      : [...sessionRoles];
  const configuredThinking = sdk.getDefaultThinkingLevel(settings);
  const defaultThought = (model: Model, configured?: string) =>
    effectiveThought(
      sdk,
      model,
      sdk.newSessionThinkingLevel(model, configured, configuredThinking),
    );
  const catalogue = modelRegistry.getAvailable("all");
  const candidates = new Map<Model, string[]>();
  const unavailable: NonNullable<ModelLevelsView["unavailable"]> = Object.create(null);
  const roleGroups: NonNullable<ModelLevelsView["roleGroups"]> = Object.create(null);
  const levels = Object.fromEntries(
    roles.map((role): [string, ModelLevelChoice | null] => {
      const { accepts, section } = sdk.getRoleInfo(role, settings);
      const pool = catalogue.filter((model) => {
        if (!accepts(model)) return false;
        const compatible = candidates.get(model);
        if (compatible) compatible.push(role);
        else candidates.set(model, [role]);
        return true;
      });
      if (scope === "global") {
        roleGroups[role] = sdk.builtinModelRoleIds.includes(role)
          ? section === "kind"
            ? "special"
            : "chat"
          : "custom";
      }
      if (scope === "session" && role === "default") {
        const selection = defaultSelection ?? chatDefaultSelection(sdk, session);
        if (selection) {
          const model = pool.find(
            (candidate) =>
              candidate.provider === selection.providerId && candidate.id === selection.modelId,
          );
          if (model) {
            const thought = selection.options?.reasoningLevel;
            const configured =
              !thought || thought === "default" ? defaultRoleEffort(sdk, session, model) : thought;
            return [role, choice(model, effectiveThought(sdk, model, configured))];
          }
          unavailable[role] = "unavailable";
          return [role, null];
        }
      }
      const configured = settings.getModelRole(role);
      // 用 OMP 的角色选择器解析别名、候选链和显式档位，不把子代理声明当成角色绑定。
      const resolved = sdk.resolveModelRoleValue(configured ?? `@${role}`, pool, { settings });
      if (resolved.model) {
        return [role, choice(resolved.model, defaultThought(resolved.model, resolved.thinkingLevel))];
      }
      unavailable[role] = configured ? "unavailable" : "unconfigured";
      return [role, null];
    }),
  );
  const state = [
    scope,
    session.sessionManager.getCwd(),
    configuredThinking,
    roles.map((role) => [
      role,
      settings.getGlobalModelRole(role),
      settings.getProjectModelRole(role),
      settings.getModelRole(role),
      settings.getModelRoleProvenance(role),
    ]),
  ];
  return {
    revision: createHmac("sha256", revisionKey).update(JSON.stringify(state)).digest("hex"),
    roles,
    levels,
    unavailable,
    ...(scope === "global" && { roleGroups }),
    models: Array.from(candidates, ([model, roles]) => ({
      roles,
      providerId: model.provider,
      modelId: model.id,
      thoughts: chatThoughts(sdk, model, scope === "global"),
      defaultThought: defaultThought(model),
    })).sort(
      (a, b) => a.providerId.localeCompare(b.providerId) || a.modelId.localeCompare(b.modelId),
    ),
  };
}

export function readSessionModelLevels(
  sdk: SdkModules,
  session: Session,
  defaultSelection?: ModelSelection,
): ModelLevelsView {
  return readLevels(sdk, session, "session", defaultSelection);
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
      const operation = change ? "write-role-setting" : "read-role-settings";
      let stage = "open-probe";
      try {
        const target =
          change &&
          (await this.probe(cwd, async (session) => {
            stage = "resolve-role-selection";
            const { role, selection } = change;
            const view = readLevels(this.sdk, session, "global");
            if (view.revision !== change.revision)
              throw new ChatModelLevelsError("OMP 设置已变化，请刷新后重试。");
            if (!view.roles.includes(role))
              throw new ChatModelLevelsError("OMP 模型角色不可用。");
            const model = view.models.find(
              (item) =>
                item.providerId === selection.providerId &&
                item.modelId === selection.modelId &&
                item.roles.includes(role),
            );
            if (!model?.thoughts.includes(selection.thought))
              throw new ChatModelLevelsError("模型或思考档位与此角色不兼容。");
            const base = `${selection.providerId}/${selection.modelId}`;
            const value = selection.thought === "default" ? base : `${base}:${selection.thought}`;
            const { settings, modelRegistry } = session;
            const source = settings.getModelRoleProvenance(role);
            if (source !== "default" && source !== "global") {
              throw new ChatModelLevelsError(
                "此角色受更高优先级的项目或 OMP 配置控制，不能在此覆盖。",
              );
            }
            // OMP 将相同拼法的字面模型 ID 优先于思考后缀。
            const { accepts } = this.sdk.getRoleInfo(role, settings);
            const resolved = this.sdk.resolveModelRoleValue(
              value,
              modelRegistry.getAvailable("all").filter(accepts),
              { settings },
            );
            if (
              resolved.model?.provider !== selection.providerId ||
              resolved.model.id !== selection.modelId ||
              (selection.thought !== "default" && !resolved.explicitThinkingLevel)
            ) {
              throw new ChatModelLevelsError("OMP 无法按此模型和思考档位解析该角色。");
            }
            try {
              stage = "set-role";
              settings.setModelRole(role, value);
              stage = "flush-settings";
              await settings.flush();
            } catch (error) {
              settings.cancelPendingSaves();
              throw error;
            }
            return { role, value };
          }));
        stage = "open-probe";
        return await this.probe(cwd, (session) => {
          stage = target ? "verify-settings" : "read-settings";
          // SDK 的同键并发保护可以跳过陈旧写入而不抛错，必须重读核对落盘值。
          if (
            target &&
            (session.settings.getGlobalModelRole(target.role) !== target.value ||
              session.settings.getModelRole(target.role) !== target.value)
          ) {
            logger.warn(undefined, "OMP role setting not confirmed", {
              operation,
              stage,
              reason: "persisted-selection-mismatch",
            });
            throw new ChatModelLevelsError("未能确认已保存，请重新读取 OMP 设置。");
          }
          const view = readLevels(this.sdk, session, directory ? "session" : "global");
          this.updateCatalogue(cwd, session);
          return view;
        });
      } catch (error) {
        if (error instanceof ChatModelLevelsError) throw error;
        if (stage !== "open-probe") {
          logger.warn(undefined, "OMP model settings failed", {
            operation,
            stage,
            error: diagnosticError(error),
          });
        }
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
