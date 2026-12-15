import { SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";
import type { WebModelSelectionView } from "@zcode/services";
import { TEXT_MODEL_ROLES, type RoleModels } from "@zcode/shared/zcode-protocol-v4";
import { ModelConfigSelect, type ModelSelectGroup } from "@/ModelConfigSelect.js";
import { Button } from "@/components/ui/button.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";

interface RoleModelsProps {
  catalog?: WebModelSelectionView | null;
  value?: RoleModels;
  revision?: number;
  disabled?: boolean;
  browseOnly?: boolean;
  lockedRole?: keyof RoleModels;
  onApply: (roles: RoleModels, revision: number | undefined) => Promise<void>;
}

const inheritItems = [{ key: "inherit", value: "", name: "沿用 OMP 配置" }];
const modelOnlyOptions = {
  modelOnly: true,
  providerLabel: "供应商",
  modelsLabel: "模型",
  selectModelLabel: "选择模型",
  effortLabel: "",
  levels: [],
  value: "",
  onValueChange() {},
};
const isItemLocked = () => false;

function RoleModelPicker({
  groups,
  label,
  batch = false,
  selected,
  disabled,
  browseOnly,
  onSelect,
}: {
  groups: readonly ModelSelectGroup[];
  label: string;
  batch?: boolean;
  selected?: string;
  disabled: boolean;
  browseOnly: boolean;
  onSelect: (model: string | undefined) => void;
}) {
  const split = selected?.indexOf("/") ?? -1;
  const normalizedValue =
    selected && split > 0
      ? encodeCustomModelValue(selected.slice(0, split), selected.slice(split + 1))
      : "";
  const selectedItem = groups
    .find((group) => group.items.some((item) => item.value === normalizedValue))
    ?.items.find((item) => item.value === normalizedValue);
  const triggerLabel = batch
    ? "为可修改的角色选择同一模型"
    : (selectedItem?.name ?? (selected ? selected + "（不可用）" : "沿用 OMP 配置"));
  return (
    <div className="grid min-w-0 gap-1 text-ui-caption">
      <span>{label}</span>
      <ModelConfigSelect
        composerOptions={{ ...modelOnlyOptions, browseOnly }}
        modelGroups={groups}
        normalizedValue={normalizedValue}
        triggerLabel={triggerLabel}
        accessibleLabel={label}
        triggerTestId={"role-model-" + label}
        triggerClassName="min-w-0 w-full rounded-md border border-input-border bg-input px-2 text-foreground focus-visible:border-input-border-focused max-md:min-h-12"
        triggerLabelClassName="min-w-0 truncate text-left"
        leadingItems={batch ? undefined : inheritItems}
        contentAlign="start"
        showManageModelsAction={false}
        // 修复：角色模型菜单位于 Dialog 内，关闭后应把焦点交还 Dialog 触发器；
        // 默认去找聊天输入框会把键盘焦点带出对话框。
        focusSelectorOnClose={null}
        isItemLocked={isItemLocked}
        lockReasonMessage=""
        disabled={disabled}
        onValueChange={(value) => {
          if (!value) {
            onSelect(undefined);
            return;
          }
          const model = decodeCustomModelValue(value);
          if (model?.modelName) onSelect(model.providerId + "/" + model.modelName);
        }}
      />
    </div>
  );
}

export function ConversationRoleModels({
  catalog,
  value,
  revision,
  disabled,
  browseOnly = false,
  lockedRole,
  onApply,
}: RoleModelsProps) {
  // 回复中版本持续推进。仅浏览时跟随快照，实际编辑后再固定草稿和版本。
  const [draft, setEdit] = useState<{ roles: RoleModels; revision?: number } | "view" | null>(null);
  const edit = draft === "view" ? { roles: value ?? {}, revision } : draft;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const groups = useMemo(
    () =>
      catalog
        ? buildRegistryModelSelectGroups("glm", catalog).filter(({ items }) => items.length)
        : [],
    [catalog],
  );

  const pickerDisabled = saving || disabled === true;
  const fieldsDisabled = pickerDisabled || browseOnly;

  function setEditableRoles(model?: string) {
    if (!edit) return;
    const roles: RoleModels = {};
    for (const role of TEXT_MODEL_ROLES) {
      // 批量操作保留当前评审占用的角色，与逐项选择的禁用规则一致。
      const next = role === lockedRole ? edit.roles[role] : model;
      if (next) roles[role] = next;
    }
    setEdit({ ...edit, roles });
  }

  async function apply() {
    if (!edit || fieldsDisabled) return;
    setSaving(true);
    setError("");
    try {
      await onApply(edit.roles, edit.revision);
      setEdit(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法确认保存结果，请重新打开核对。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={edit !== null}
      onOpenChange={(open) => {
        if (saving) return;
        setError("");
        setEdit(open ? "view" : null);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          aria-label="配置角色模型"
          title="配置角色模型"
          // 修复：窄屏触控目标至少 48×48，此前只有图标自身的 28px 命中区。
          className="max-md:min-h-12 max-md:min-w-12"
          disabled={disabled || groups.length === 0}
        >
          <SlidersHorizontal aria-hidden="true" />
        </Button>
      </DialogTrigger>
      {edit ? (
        <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>配置角色模型</DialogTitle>
            <DialogDescription>
              {browseOnly ? "回复中仅可查看，结束后可修改。" : "仅影响此会话的后续回合，不改变主模型。"}
              {lockedRole ? `当前评审正在使用 ${lockedRole.toUpperCase()}，结束后可修改。` : null}
            </DialogDescription>
          </DialogHeader>
          <div data-role-model-fields className="min-h-0 space-y-3 overflow-y-auto p-px">
            <RoleModelPicker
              groups={groups}
              label="批量选择"
              batch
              disabled={pickerDisabled}
              browseOnly={browseOnly}
              onSelect={(model) => {
                if (model) setEditableRoles(model);
              }}
            />
            <div className="grid gap-2 sm:grid-cols-2">
              {TEXT_MODEL_ROLES.map((role) => (
                <RoleModelPicker
                  key={role}
                  groups={groups}
                  label={role.toUpperCase()}
                  selected={edit.roles[role]}
                  disabled={pickerDisabled || role === lockedRole}
                  browseOnly={browseOnly}
                  onSelect={(model) => {
                    const roles = { ...edit.roles };
                    if (model) roles[role] = model;
                    else delete roles[role];
                    setEdit({ ...edit, roles });
                  }}
                />
              ))}
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-ui-base text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              className="max-md:min-h-12"
              disabled={
                fieldsDisabled ||
                !TEXT_MODEL_ROLES.some((role) => role !== lockedRole && edit.roles[role])
              }
              onClick={() => setEditableRoles()}
            >
              恢复继承
            </Button>
            <Button
              type="button"
              className="max-md:min-h-12"
              disabled={fieldsDisabled}
              onClick={() => void apply()}
            >
              {saving ? "正在应用…" : "应用"}
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
