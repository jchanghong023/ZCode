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

export interface WebModelSelectionService {
  getView(input?: ModelSelectionViewInput): Promise<WebModelSelectionView>;
}

export const WEB_MODEL_SELECTION_METHODS = [
  "getView",
] as const satisfies readonly (keyof WebModelSelectionService)[];

export const IModelSelectionService = createServiceDescriptor<WebModelSelectionService>(
  ServiceChannels.ModelSelection,
);
