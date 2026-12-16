import { ServiceChannels } from "@zcode/shared/channels";
import type { ModelSelectionView, ModelSelectionViewInput } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

type ModelSelectionProvider = ModelSelectionView["providers"][number];

type ModelSelectionProviderAccess = NonNullable<ModelSelectionProvider["config"]["access"]>;
type WebModelSelectionProviderAccess =
  | Pick<Exclude<ModelSelectionProviderAccess, { type: "zhipu-account" }>, "type">
  | Pick<
      Extract<ModelSelectionProviderAccess, { type: "zhipu-account" }>,
      "type" | "accountType" | "mode" | "entitled"
    >;

export interface WebModelSelectionView extends Omit<ModelSelectionView, "providers"> {
  readonly providers: ReadonlyArray<
    Omit<ModelSelectionProvider, "templateId" | "config"> & {
      readonly config: Pick<ModelSelectionProvider["config"], "logo"> & {
        readonly access?: WebModelSelectionProviderAccess | null;
        readonly api?: Pick<NonNullable<ModelSelectionProvider["config"]["api"]>, "type"> | null;
      };
    }
  >;
}

export type ModelLevelRole = "default" | "slow" | "task" | "smol";
export interface ModelLevelChoice {
  providerId: string;
  modelId: string;
  thought: string;
}
export interface ModelLevelsView {
  revision: string;
  roles: string[];
  levels: Record<string, ModelLevelChoice | null>;
  roleGroups?: Record<string, "chat" | "special" | "custom">;
  inherited?: Record<string, ModelLevelChoice | null>;
  unavailable?: Record<string, "unconfigured" | "unavailable" | "unknown">;
  models: {
    roles: string[];
    providerId: string;
    modelId: string;
    thoughts: string[];
    defaultThought: string;
  }[];
}
export interface ModelLevelChange {
  revision: string;
  role: string;
  selection: ModelLevelChoice;
}

export interface ProviderUsageView {
  accounts: {
    provider: string;
    /** 仅限服务端生成的脱敏标识。 */
    account: string;
    status: "ok" | "unsupported" | "unavailable" | "failed";
    fetchedAt?: number;
    limits: {
      label: string;
      remaining?: number;
      remainingFraction?: number;
      limit?: number;
      unit: string;
      resetsAt?: number;
      shared?: boolean;
    }[];
  }[];
}

export interface WebModelSelectionService {
  getSessionModelLevels(input: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): Promise<ModelLevelsView>;
  getProviderUsage(): Promise<ProviderUsageView>;
  getModelLevels(input?: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId?: string;
    historyProjectSessionId?: string;
  }): Promise<ModelLevelsView>;
  setModelLevel(change: ModelLevelChange): Promise<ModelLevelsView>;
  getView(input?: ModelSelectionViewInput): Promise<WebModelSelectionView>;
}

export const WEB_MODEL_SELECTION_METHODS = [
  "getView",
  "getSessionModelLevels",
] as const satisfies readonly (keyof WebModelSelectionService)[];

export type SessionModelService = Pick<
  WebModelSelectionService,
  (typeof WEB_MODEL_SELECTION_METHODS)[number]
>;

export const CHAT_MODEL_METHODS = [
  ...WEB_MODEL_SELECTION_METHODS,
  "getProviderUsage",
  "getModelLevels",
  "setModelLevel",
] as const satisfies readonly (keyof WebModelSelectionService)[];
export const IModelSelectionService = createServiceDescriptor<WebModelSelectionService>(
  ServiceChannels.ModelSelection,
);
