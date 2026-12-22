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
export interface WebModelSelectionService {
  getSessionModelLevels(input: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): Promise<ModelLevelsView>;
  getModelLevels(input?: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId?: string;
  }): Promise<ModelLevelsView>;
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
  "getModelLevels",
] as const satisfies readonly (keyof WebModelSelectionService)[];
export const IModelSelectionService = createServiceDescriptor<WebModelSelectionService>(
  ServiceChannels.ModelSelection,
);
