import type { EffectiveModelSelectionResult, ModelSelection } from "./model-selection.js";

export interface ProviderConfigObject {
  readonly group?: "standard-personal" | "zai-family" | "bigmodel-family" | null;
  readonly logo?: { type: "builtin"; key: string } | null;
  readonly access?:
    | {
        type: "api-key" | "zhipu-coding-plan-api-key";
        apiKey?: string | null;
        apiKeyManagementUrl?: string | null;
      }
    | {
        type: "zhipu-account";
        accountType?: "zai" | "bigmodel" | null;
        mode?:
          | "start-plan"
          | "individual-coding-plan"
          | "team-coding-plan"
          | "off-peak"
          | "highspeed"
          | null;
        entitled?: boolean | null;
      }
    | null;
  readonly api?: {
    type?: "anthropic-messages" | "openai-chat-completions" | "openai-responses" | null;
    baseUrl?: string | null;
    headers?: Readonly<Record<string, string>> | null;
  } | null;
  readonly builtinModelIds?: readonly string[] | null;
  readonly personalModelIds?: readonly string[] | null;
  readonly modelOrder?: readonly string[] | null;
  readonly visibility?: "visible" | "hidden" | null;
}

export interface ModelSelectionViewInput {
  readonly selection: ModelSelection | null;
}

export interface ModelSelectionView extends Partial<EffectiveModelSelectionResult> {
  readonly revision: number;
  readonly providers: readonly {
    readonly providerName?: string | null;
    readonly templateId?: string | null;
    readonly providerId: string;
    readonly config: ProviderConfigObject;
    readonly models: readonly {
      readonly modelId: string;
      readonly config: {
        readonly properties: { readonly inputFormat: { supportsImage: boolean } };
        readonly optionSpecs: { readonly reasoningLevel: { values: readonly string[] } };
      };
    }[];
  }[];
  readonly preferredSelection?: ModelSelection;
}
