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
  levels: Record<ModelLevelRole, ModelLevelChoice | null>;
  /** 无独立角色时，SDK 随当前主模型选择的子代理及各候选对应的实际档位。 */
  followsMain?: ModelLevelRole[];
  models: {
    providerId: string;
    modelId: string;
    thoughts: string[];
    defaultThought: string;
    inheritedThoughts?: Partial<Record<ModelLevelRole, string>>;
  }[];
}
export interface ModelLevelChange {
  revision: string;
  role: ModelLevelRole;
  selection: ModelLevelChoice;
}
export interface WebModelSelectionService {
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
] as const satisfies readonly (keyof WebModelSelectionService)[];

export const CHAT_MODEL_METHODS = [
  ...WEB_MODEL_SELECTION_METHODS,
  "getModelLevels",
  "setModelLevel",
] as const satisfies readonly (keyof WebModelSelectionService)[];
export const IModelSelectionService = createServiceDescriptor<WebModelSelectionService>(
  ServiceChannels.ModelSelection,
);
