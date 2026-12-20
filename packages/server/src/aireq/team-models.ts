import { statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  AIREQ_TEAM_MODEL_ROLES,
  type AIReqTeamModelRole,
  type AIReqTeamModels,
  type AIReqTeamModelsInput,
} from "@zcode/services/aireq";
import { createServiceLogger } from "@zcode/services/logger";
import type { InstanceStore } from "../production/instance-store.js";
import type { OmpModels } from "../production/omp-models.js";
import type { OmpRoleSettings, SdkModules, Session } from "../production/omp-sdk.js";
import { digestValue } from "./content-digest.js";
import { businessRule } from "./errors.js";

const roles = AIREQ_TEAM_MODEL_ROLES;
const logger = createServiceLogger("aireq.team-models");
const uncertain = () => businessRule("无法确认 OMP 设置是否已保存。请重新读取设置，不要直接重发。");
const isProvider = (value: unknown, id: string) =>
  typeof value === "string" && value.trim().toLowerCase() === id.toLowerCase();

type NativeWrite =
  | { kind: "role"; role: AIReqTeamModelRole; selector: string | null }
  | { kind: "provider"; providerId: string; enabled: boolean };
type Receipt = { digest: string; write: NativeWrite; committed: boolean };

/** This owns AIReq admission and receipts, not OMP model or credential storage. */
export class AIReqTeamModelSettings {
  private defaultRevision?: string;
  private defaultProbe?: Promise<void>;
  constructor(
    private readonly sdk: SdkModules,
    private readonly models: OmpModels,
    private readonly cwd: string,
    private readonly store: Pick<InstanceStore, "get" | "set">,
    private readonly isAdministrator: (employeeId: string) => boolean,
    private readonly setDefault: NonNullable<Parameters<OmpModels["discover"]>[1]>,
  ) {}

  read(employeeId: string): Promise<AIReqTeamModels> {
    this.requireAdministrator(employeeId);
    return this.report("read", () => this.probe((session) => this.view(session)));
  }

  /** Existing session bindings remain untouched. Fresh bindings refresh only when the OMP profile changed. */
  async refreshDefaultIfChanged(): Promise<void> {
    try {
      const revision = this.profileRevision();
      if (revision === this.defaultRevision) return;
      this.defaultProbe ??= this.probe((session) => {
        if (revision === this.profileRevision()) this.publishDefault(session, revision);
      }).finally(() => {
        this.defaultProbe = undefined;
      });
      await this.defaultProbe;
    } catch {
      // Do not make saved discussions or documents depend on model availability.
      this.setDefault(undefined);
    }
  }

  update(employeeId: string, input: AIReqTeamModelsInput): Promise<AIReqTeamModels> {
    this.requireAdministrator(employeeId);
    return this.report("update", async () => {
      const profile = this.sdk.getAgentDir();
      await mkdir(profile, { recursive: true });
      // Yellow and red hosts can share a profile at home. Do not hold OMP's own
      // config.yml lock here: settings.flush() acquires it for the actual native write.
      return this.sdk.withFileLock(join(profile, ".aireq-model-settings"), async () => {
        this.requireAdministrator(employeeId);
        const key = "team-models-receipt:" + JSON.stringify([employeeId, input.operationId]);
        const digest = digestValue([input.revision, input.changes]);
        let receipt = this.store.get<Receipt>(key);
        if (receipt && receipt.digest !== digest)
          throw businessRule("操作编号不能复用于不同输入，请重新操作。");
        if (!receipt) {
          receipt = await this.probe(async (session) => {
            const current = this.view(session);
            if (current.revision !== input.revision)
              throw businessRule("团队模型设置已变化，请重新读取后再保存。");
            const write = this.prepareWrite(session, current, input.changes);
            const receipt: Receipt = {
              digest,
              write,
              committed: this.matches(session.settings, write),
            };
            this.store.set(key, receipt);
            // Store admission before crossing the native write boundary so even a
            // crash or lost response never results in replaying an uncertain write.
            if (!receipt.committed) {
              try {
                this.apply(session.settings, write);
                await session.settings.flush();
              } catch {
                session.settings.cancelPendingSaves();
                throw uncertain();
              }
            }
            return receipt;
          });
        }
        return this.probe((session) => {
          if (!receipt.committed) {
            if (!this.matches(session.settings, receipt.write)) throw uncertain();
            this.publishDefault(session, this.profileRevision());
            this.store.set(key, { ...receipt, committed: true });
          }
          return this.view(session);
        });
      });
    });
  }

  private profileRevision(): string {
    const profile = this.sdk.getAgentDir();
    return digestValue([
      ["config.yml", "config.yaml"].map((file) => {
        const stat = statSync(join(profile, file), { throwIfNoEntry: false });
        return stat && [stat.mtimeMs, stat.ctimeMs, stat.size];
      }),
      this.sdk.ModelsConfigFile.getMtimeMs(),
    ]);
  }

  private publishDefault(session: Session, revision: string) {
    const { preferred } = this.models.inspectCatalogue(this.cwd, session);
    this.setDefault(preferred && { ...preferred, reasoning: "default" });
    this.defaultRevision = revision;
  }

  private requireAdministrator(employeeId: string) {
    if (!this.isAdministrator(employeeId))
      throw businessRule("只有管理员可以管理团队模型和提供商。");
  }

  private probe<T>(read: (session: Session) => T | Promise<T>): Promise<T> {
    return this.models.probe(this.cwd, "team-model-settings", read, false);
  }

  private async report<T>(operation: "read" | "update", run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Error && "publicMessage" in error && error.publicMessage === true)
        throw error;
      // SDK/SQLite exceptions can carry native configuration; never publish their payload here.
      logger.warn(undefined, "Team model settings unavailable", { operation });
      throw businessRule(
        operation === "read"
          ? "无法读取 OMP 模型设置，请稍后重新读取。"
          : "无法确认团队模型设置，请重新读取后核对。",
      );
    }
  }

  private view(session: Session): AIReqTeamModels {
    const { modelRegistry, settings } = session;
    const configuredDisabled = settings.getGlobalSettings().disabledProviders;
    const disabled = Array.isArray(configuredDisabled) ? configuredDisabled : [];
    const providers = new Set(this.sdk.disabledProvidersSetting.get(settings));
    for (const id of disabled) if (typeof id === "string") providers.add(id);
    const available = modelRegistry.getAvailable("all");
    for (const { provider } of available) providers.add(provider);
    const roleInfo = roles.map((role) => [role, this.sdk.getRoleInfo(role, settings)] as const);
    return {
      revision: digestValue([
        this.profileRevision(),
        disabled,
        roles.map((role) => [settings.getGlobalModelRole(role), settings.getModelRole(role)]),
      ]),
      roles: roles.map((role) => {
        const model =
          role === "default" ? session.model : session.resolveRoleModelWithThinking(role).model;
        return {
          role,
          hasOverride: settings.getGlobalModelRole(role) !== undefined,
          ...(model && { model: { providerId: model.provider, modelId: model.id } }),
        };
      }),
      providers: Array.from(providers)
        .sort()
        .map((id) => ({
          id,
          enabled: !disabled.some((value) => isProvider(value, id)),
        })),
      models: available.flatMap((model) => {
        const supported = roleInfo.filter(([, info]) => info.accepts(model)).map(([role]) => role);
        return supported.length
          ? [{ providerId: model.provider, modelId: model.id, name: model.name, roles: supported }]
          : [];
      }),
    };
  }

  private prepareWrite(
    session: Session,
    view: AIReqTeamModels,
    change: AIReqTeamModelsInput["changes"],
  ): NativeWrite {
    if (change.kind === "provider") {
      if (!view.providers.some(({ id }) => id === change.providerId))
        throw businessRule("此提供商不在 OMP 目录中，请重新读取设置。");
      return { kind: "provider", providerId: change.providerId, enabled: change.enabled };
    }
    const { role, selection } = change;
    const { settings, modelRegistry } = session;
    const source = settings.getModelRoleProvenance(role);
    if (source !== "default" && source !== "global")
      throw businessRule("此角色受更高优先级的 OMP 配置控制，不能在此覆盖。");
    if (!selection) return { kind: "role", role, selector: null };
    const { providerId, modelId } = selection;
    const selector = `${providerId}/${modelId}`;
    const { accepts } = this.sdk.getRoleInfo(role, settings);
    const resolved = this.sdk.resolveModelRoleValue(
      selector,
      modelRegistry.getAvailable("all").filter(accepts),
      { settings },
    );
    if (
      resolved.model?.provider !== providerId ||
      resolved.model.id !== modelId ||
      resolved.explicitThinkingLevel
    )
      throw businessRule("该模型不适用于此角色或当前不可用。");
    return { kind: "role", role, selector };
  }

  private matches(settings: OmpRoleSettings, write: NativeWrite) {
    if (write.kind === "role")
      return (settings.getGlobalModelRole(write.role) ?? null) === write.selector;
    const disabled = settings.getGlobalSettings().disabledProviders;
    return (
      (Array.isArray(disabled) && disabled.some((value) => isProvider(value, write.providerId))) !==
      write.enabled
    );
  }

  private apply(settings: OmpRoleSettings, write: NativeWrite) {
    if (write.kind === "role") {
      settings.setModelRole(write.role, write.selector ?? undefined);
      return;
    }
    const existing = settings.getGlobalSettings().disabledProviders;
    const disabled = Array.isArray(existing)
      ? existing.filter((value) => !isProvider(value, write.providerId))
      : [];
    if (!write.enabled) disabled.push(write.providerId);
    // Preserve path-scoped provider entries and settings that the web UI doesn't expose.
    this.sdk.disabledProvidersSetting.set(settings, disabled);
  }
}
