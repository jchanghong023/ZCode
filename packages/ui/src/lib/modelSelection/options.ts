import type { ModelSelection } from "@zcode/shared";

interface ModelWithReasoningOptions {
  readonly config: {
    readonly optionSpecs: { readonly reasoningLevel: { readonly values: readonly string[] } };
  };
}

interface ModelSelectionCompletionView {
  readonly providers: readonly {
    readonly providerId: string;
    readonly models: readonly (ModelWithReasoningOptions & { readonly modelId: string })[];
  }[];
}

type ModelSelectionValidation =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "reasoning-level-missing";
      readonly providerId: string;
      readonly modelId: string;
    }
  | {
      readonly ok: false;
      readonly code: "reasoning-level-not-supported";
      readonly providerId: string;
      readonly modelId: string;
      readonly reasoningLevel: string;
      readonly supportedLevels: readonly string[];
    };

/** 仅在用户主动选模型或全新初始化时构造最高档；不能用于恢复已有选择。 */
export function completeNewModelSelection(
  registry: ModelSelectionCompletionView,
  selection: ModelSelection,
): ModelSelection | undefined {
  const model = registry.providers
    .find((provider) => provider.providerId === selection.providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
  const reasoningLevel = model?.config.optionSpecs.reasoningLevel.values.at(-1);
  if (!reasoningLevel) return undefined;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: { reasoningLevel },
  };
}

export function validateModelSelectionOptions(
  model: ModelWithReasoningOptions,
  selection: ModelSelection,
): ModelSelectionValidation {
  const reasoningLevel = selection.options?.reasoningLevel;
  const reasoningSpec = model.config.optionSpecs.reasoningLevel;
  if (reasoningLevel === undefined) {
    return {
      ok: false,
      code: "reasoning-level-missing",
      providerId: selection.providerId,
      modelId: selection.modelId,
    };
  }
  if (!reasoningSpec.values.includes(reasoningLevel)) {
    return {
      ok: false,
      code: "reasoning-level-not-supported",
      providerId: selection.providerId,
      modelId: selection.modelId,
      reasoningLevel,
      supportedLevels: Object.freeze([...reasoningSpec.values]),
    };
  }
  return { ok: true };
}
