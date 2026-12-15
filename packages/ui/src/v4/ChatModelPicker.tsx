import { useMemo } from "react";
import type { WebModelSelectionView } from "@zcode/services";
import type { ModelSelection } from "@zcode/shared/model-selection";
import { getThoughtLevelLabel } from "../chat-input-toolbar/thoughtLevelOptions.js";
import { useZCodeIntl } from "../i18n/IntlProvider.js";
import { resolveModelThoughtOption } from "../lib/modelThoughtOption.js";
import { buildRegistryModelSelectGroups } from "../lib/modelSelectionGroups.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "../lib/zcodeCustomModelValue.js";
import { ModelConfigSelect } from "../ModelConfigSelect.js";

const isItemLocked = () => false;

export function ChatModelPicker({
  catalog,
  compactLabel = false,
  selection,
  pending,
  disabled,
  browseOnly = false,
  focusSelectorOnClose,
  onSelect,
}: {
  catalog: WebModelSelectionView;
  compactLabel?: boolean;
  selection: ModelSelection | null;
  pending: boolean;
  disabled: boolean;
  browseOnly?: boolean;
  focusSelectorOnClose: string;
  onSelect: (selection: ModelSelection) => void;
}) {
  const { intl } = useZCodeIntl();
  const groups = useMemo(() => buildRegistryModelSelectGroups("glm", catalog), [catalog]);
  const thought =
    selection &&
    resolveModelThoughtOption({
      modelSelectionView: catalog,
      providerId: selection.providerId,
      modelId: selection.modelId,
      currentValue: selection.options?.reasoningLevel,
    });
  const defaultLabel = intl.formatMessage({ id: "chat.toolbar.model.label" });

  return (
    <ModelConfigSelect
      modelGroups={groups}
      normalizedValue={
        selection ? encodeCustomModelValue(selection.providerId, selection.modelId) : ""
      }
      triggerLabel={selection?.modelId ?? defaultLabel}
      tooltipTitle={defaultLabel}
      showCurrentModelInHint={compactLabel}
      showManageModelsAction={false}
      disabled={disabled || pending}
      pending={pending}
      isItemLocked={isItemLocked}
      lockReasonMessage="当前回合结束后可切换模型。"
      triggerClassName="chat-model-trigger max-w-full"
      triggerLabelClassName={
        compactLabel
          ? "inline-block min-w-0 truncate text-left @max-[36rem]/composer:max-w-14 group-data-[composer-model-icon=true]/toolbar:hidden"
          : "inline-block min-w-0 truncate text-left"
      }
      contentAlign="end"
      focusSelectorOnClose={focusSelectorOnClose}
      composerOptions={{
        browseOnly,
        keepThoughtLabel: compactLabel,
        providerLabel: intl.formatMessage({ id: "chat.toolbar.combined.provider" }),
        modelsLabel: intl.formatMessage({ id: "chat.toolbar.combined.models" }),
        effortLabel: intl.formatMessage({ id: "chat.toolbar.combined.effort" }),
        selectModelLabel: defaultLabel,
        levels:
          thought?.options?.map((entry) => ({
            value: entry.value,
            label: getThoughtLevelLabel(intl, "glm", thought, entry),
          })) ?? [],
        value: String(thought?.currentValue ?? ""),
        onValueChange: (level) => {
          if (selection) onSelect({ ...selection, options: { reasoningLevel: level } });
        },
      }}
      onValueChange={(value) => {
        const model = decodeCustomModelValue(value);
        if (!model?.modelName) return;
        const option = resolveModelThoughtOption({
          modelSelectionView: catalog,
          providerId: model.providerId,
          modelId: model.modelName,
          currentValue: selection?.options?.reasoningLevel,
        });
        const level = String(option?.currentValue || option?.options?.at(-1)?.value || "");
        onSelect({
          providerId: model.providerId,
          modelId: model.modelName,
          ...(level ? { options: { reasoningLevel: level } } : {}),
        });
      }}
    />
  );
}
