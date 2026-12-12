import {
  isZCodeAgentProvider,
  resolveModelProviderFamilySpecByProviderId,
  zcodeProviderAccountAccessSchema,
  type ZCodeProviderAccountAccess,
  type ZCodeProvider,
} from "@zcode/shared";
import type { WebModelSelectionView } from "@zcode/services";
import type { ModelSelectGroup } from "@/ModelConfigSelect.js";
import { encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import { shouldShowModelVisionBadge } from "@/lib/modelVisionBadge.js";

export interface ModelProviderGroupLabelOptions {
  apiKeyLabel?: string;
  apiKeyBadgeLabel?: string;
  codingPlanLabel?: string;
  codingPlanBadgeLabel?: string;
  startPlanLabel?: string;
  startPlanBadgeLabel?: string;
  teamPlanBadgeLabel?: string;
  teamPlanFallbackLabel?: string;
}

export function buildRegistryModelSelectGroups(
  selectedProvider: ZCodeProvider,
  view: WebModelSelectionView,
  labels: ModelProviderGroupLabelOptions = {},
): ModelSelectGroup[] {
  if (!isZCodeAgentProvider(selectedProvider)) return [];

  // 修复：Web 目录已由服务端筛选；缺少可选 API 元数据不代表该供应商不可用。
  return view.providers.map((provider) => {
    const accountAccess = zcodeProviderAccountAccessSchema.safeParse(provider.config.access);
    const accountPresentation = accountAccess.success
      ? getRegistryAccountProviderGroupPresentation(provider.providerId, accountAccess.data, labels)
      : null;

    // 合并菜单仍需区分同名供应商的接入方式；API 标识直接来自 access，不能从名称猜测。
    const labelBadge =
      accountPresentation?.labelBadge ??
      (provider.config.access?.type === "api-key" ||
      provider.config.access?.type === "zhipu-coding-plan-api-key"
        ? (labels.apiKeyBadgeLabel ?? "API")
        : undefined);

    return {
      key: `registry-provider:${provider.providerId}`,
      label: accountPresentation?.label || provider.providerName?.trim() || provider.providerId,
      ...(provider.config.logo ? { logo: provider.config.logo } : {}),
      ...(labelBadge ? { labelBadge } : {}),
      ...(accountPresentation ? { directItems: true } : {}),
      items: provider.models.map(({ modelId, config }) => ({
        key: `registry-provider:${provider.providerId}:${modelId}`,
        value: encodeCustomModelValue(provider.providerId, modelId),
        name: modelId,
        ...(shouldShowModelVisionBadge(
          modelId,
          config.properties?.inputFormat?.supportsImage,
          provider.config.access,
        )
          ? { supportsVisionInput: true }
          : {}),
      })),
    };
  });
}

function getRegistryAccountProviderGroupPresentation(
  providerId: string,
  access: ZCodeProviderAccountAccess,
  labels: ModelProviderGroupLabelOptions,
): Pick<ModelSelectGroup, "label" | "labelBadge"> {
  const familySpec = resolveModelProviderFamilySpecByProviderId(providerId);
  const label = familySpec?.label ?? providerId;
  if (access.mode === "start-plan") {
    // 分组标题同样走调用方翻译，不能在中文界面固定显示英文 Start Plan。
    return {
      label: labels.startPlanLabel ?? "Start Plan",
      labelBadge: labels.startPlanBadgeLabel ?? "Free",
    };
  }
  if (access.mode === "team-coding-plan") {
    return { label, labelBadge: labels.teamPlanBadgeLabel ?? "Team" };
  }
  return { label, labelBadge: labels.codingPlanBadgeLabel ?? "Individual" };
}
