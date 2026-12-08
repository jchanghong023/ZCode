import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { TEXT_MODEL_ROLES, type RoleModels } from "@zcode/shared/zcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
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
  catalog?: {
    readonly providers: readonly {
      readonly providerId: string;
      readonly models: readonly { readonly modelId: string }[];
    }[];
  } | null;
  value?: RoleModels;
  revision?: number;
  disabled?: boolean;
  onApply: (roles: RoleModels, revision: number | undefined) => Promise<void>;
}

const selectClass =
  "min-w-0 w-full rounded-md border border-input-border bg-input px-2 py-1.5 text-ui-base text-foreground focus-visible:border-input-border-focused max-sm:min-h-12";

export function ConversationRoleModels({
  catalog,
  value,
  revision,
  disabled,
  onApply,
}: RoleModelsProps) {
  const [edit, setEdit] = useState<{ roles: RoleModels; revision?: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const models =
    catalog?.providers.flatMap(({ providerId, models }) =>
      models.map(({ modelId }) => `${providerId}/${modelId}`),
    ) ?? [];

  async function apply() {
    if (!edit || saving || disabled) return;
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
        setEdit(open ? { roles: value ?? {}, revision } : null);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          aria-label="配置角色模型"
          title="配置角色模型"
          disabled={disabled || models.length === 0}
        >
          <SlidersHorizontal aria-hidden="true" />
        </Button>
      </DialogTrigger>
      {edit ? (
        <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>配置角色模型</DialogTitle>
            <DialogDescription>仅影响此会话的后续回合，不改变主模型。</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto p-px">
            <label className="grid gap-1 text-ui-caption">
              批量选择
              <select
                className={selectClass}
                value=""
                disabled={saving}
                onChange={({ currentTarget }) => {
                  const model = currentTarget.value;
                  setEdit({
                    ...edit,
                    roles: model
                      ? Object.fromEntries(TEXT_MODEL_ROLES.map((role) => [role, model]))
                      : {},
                  });
                }}
              >
                <option value="" disabled>
                  为所有角色选择同一模型
                </option>
                {models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-2 sm:grid-cols-2">
              {TEXT_MODEL_ROLES.map((role) => {
                const selected = edit.roles[role];
                return (
                  <label key={role} className="grid min-w-0 gap-1 text-ui-caption">
                    {role.toUpperCase()}
                    <select
                      className={selectClass}
                      value={selected ?? ""}
                      disabled={saving}
                      onChange={({ currentTarget }) => {
                        const roles = { ...edit.roles };
                        if (currentTarget.value) roles[role] = currentTarget.value;
                        else delete roles[role];
                        setEdit({ ...edit, roles });
                      }}
                    >
                      <option value="">沿用 OMP 配置</option>
                      {selected && !models.includes(selected) ? (
                        <option value={selected} disabled>
                          {selected}（不可用）
                        </option>
                      ) : null}
                      {models.map((model) => (
                        <option key={model} value={model}>
                          {model}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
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
              className="max-sm:min-h-12"
              disabled={saving || !Object.keys(edit.roles).length}
              onClick={() => setEdit({ ...edit, roles: {} })}
            >
              恢复继承
            </Button>
            <Button
              type="button"
              className="max-sm:min-h-12"
              disabled={saving || disabled}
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
