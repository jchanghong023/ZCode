import { useCallback, useEffect, useRef, useState } from "react";
import { createUuid } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import type {
  AIReqSettingsDraftActions,
  AIReqTeamModelRole,
  AIReqTeamModels,
  AIReqTeamModelsInput,
} from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";
import { AIReqSettingsTarget } from "./AIReqSettingsTarget.js";

const roleNames = {
  default: ["主代理", "Main agent"],
  slow: ["审查", "Review"],
  task: ["执行", "Task"],
  smol: ["轻量", "Lightweight"],
} as const satisfies Record<AIReqTeamModelRole, readonly [string, string]>;

type Change = AIReqTeamModelsInput["changes"];

export function AIReqTeamModelSettings({
  onDraftActionsChange,
}: {
  onDraftActionsChange: (actions: AIReqSettingsDraftActions | null) => void;
}) {
  const source = useAIReqDataSource();
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const [modelSettings, setModelSettings] = useState<AIReqTeamModels>();
  const [draft, setDraft] = useState<AIReqTeamModelsInput>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const saving = useRef(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let current = true;
    void source.readTeamModels().then(
      (value) => {
        if (!current) return;
        setModelSettings(value);
        setLoading(false);
      },
      (cause: unknown) => {
        if (!current) return;
        setModelSettings(undefined);
        setError(
          formatUserFacingError(
            cause,
            zh ? "无法读取团队模型设置。" : "Could not load team model settings.",
          ),
        );
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [reload, source, zh]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!draft || saving.current) return false;
    saving.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setModelSettings(await source.updateTeamModels(draft));
      setDraft(undefined);
      setNotice(zh ? "已保存团队模型设置。" : "Team model settings saved.");
      return true;
    } catch (cause) {
      setError(
        formatUserFacingError(
          cause,
          zh
            ? "未能确认保存，请重新读取设置。"
            : "Could not confirm the save. Load settings again to check.",
        ),
      );
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }, [draft, source, zh]);

  useEffect(() => {
    onDraftActionsChange(
      draft
        ? { canSave: !busy, canDiscard: !busy, save, discard: () => setDraft(undefined) }
        : null,
    );
    return () => onDraftActionsChange(null);
  }, [busy, draft, onDraftActionsChange, save]);

  function choose(changes: Change) {
    if (!modelSettings || saving.current) return;
    setDraft({ revision: modelSettings.revision, changes, operationId: createUuid() });
    setError("");
    setNotice("");
  }

  function refresh() {
    setDraft(undefined);
    setLoading(true);
    setError("");
    setNotice("");
    setReload((attempt) => attempt + 1);
  }

  return (
    <AIReqSettingsTarget id="aireq.team-models" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-ui-lg font-semibold">{zh ? "团队模型" : "Team models"}</h2>
          <p className="max-w-[65ch] text-ui-base text-foreground-subtle">
            {zh
              ? "修改部署账号的 OMP 默认设置。已启动的工作不切换模型；项目配置和会话临时选择仍优先生效。每次保存一项。"
              : "Change the deployment account’s OMP defaults. Running work keeps its model; project and session choices still take priority. Save one change at a time."}
          </p>
        </div>
        <Button type="button" variant="outline" disabled={busy || loading} onClick={refresh}>
          {draft ? (zh ? "丢弃修改并重新读取" : "Discard and reload") : zh ? "重新读取" : "Reload"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-ui-base text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-ui-base text-success">
          {notice}
        </p>
      )}
      {draft && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setDraft(undefined)}
          >
            {zh ? "放弃修改" : "Discard changes"}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void save()}>
            {busy ? (zh ? "正在保存…" : "Saving…") : zh ? "保存团队配置" : "Save team settings"}
          </Button>
        </div>
      )}
      {loading && (
        <p role="status">{zh ? "正在读取 OMP 模型设置…" : "Loading OMP model settings…"}</p>
      )}
      {modelSettings && (
        <>
          <SettingsGroupCard>
            <h3 className="border-b border-border px-4 py-3 text-ui-base font-semibold">
              {zh ? "默认模型" : "Default models"}
            </h3>
            {!modelSettings.models.length && (
              <p className="px-4 py-3 text-ui-base text-foreground-subtle">
                {zh
                  ? "当前没有可用模型。请检查 OMP 的提供商和连接配置，再重新读取。"
                  : "No models are available. Check provider configuration in OMP, then reload."}
              </p>
            )}
            {modelSettings.roles.map(({ role, model, hasOverride }) => {
              const name = roleNames[role][zh ? 0 : 1];
              const change =
                draft?.changes.kind === "defaultModel" && draft.changes.role === role
                  ? draft.changes
                  : undefined;
              const candidates = modelSettings.models.filter((candidate) =>
                candidate.roles.includes(role),
              );
              const shown =
                model &&
                candidates.find(
                  ({ providerId, modelId }) =>
                    providerId === model.providerId && modelId === model.modelId,
                );
              const selection = change?.selection;
              const selected =
                selection &&
                candidates.findIndex(
                  ({ providerId, modelId }) =>
                    providerId === selection.providerId && modelId === selection.modelId,
                );
              const locked = busy || loading || Boolean(draft && !change);
              return (
                <div
                  key={role}
                  className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 last:border-b-0"
                >
                  <div className="min-w-0 grow">
                    <p className="font-medium">{name}</p>
                    <p className="break-words text-ui-caption text-foreground-subtle">
                      {change?.selection === null
                        ? zh
                          ? "待恢复 OMP 默认"
                          : "Inherit OMP after saving"
                        : `${hasOverride ? (zh ? "已设置" : "Configured") : zh ? "沿用 OMP" : "Inherited from OMP"} · ${shown?.name ?? model?.modelId ?? (zh ? "未解析到模型" : "No resolved model")}`}
                    </p>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Select
                      value={typeof selected === "number" && selected >= 0 ? String(selected) : ""}
                      disabled={locked || candidates.length === 0}
                      onValueChange={(value) => {
                        const { providerId, modelId } = candidates[Number(value)]!;
                        choose({ kind: "defaultModel", role, selection: { providerId, modelId } });
                      }}
                    >
                      <SelectTrigger
                        aria-label={zh ? `${name}默认模型` : `${name} default model`}
                        className="w-64 max-w-full"
                      >
                        <SelectValue placeholder={zh ? "选择模型" : "Choose model"} />
                      </SelectTrigger>
                      <SelectContent>
                        {candidates.map(({ providerId, modelId, name: label }, index) => (
                          <SelectItem
                            key={JSON.stringify([providerId, modelId])}
                            value={String(index)}
                          >
                            {label} · {providerId}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {(hasOverride || change?.selection) && (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={zh ? `${name}恢复默认` : `Restore ${name} default`}
                        disabled={locked || change?.selection === null}
                        onClick={() => choose({ kind: "defaultModel", role, selection: null })}
                      >
                        {zh ? "恢复默认" : "Restore default"}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </SettingsGroupCard>
          <SettingsGroupCard>
            <details className="px-4 py-3">
              <summary className="cursor-pointer rounded-sm font-semibold focus-visible:outline focus-visible:outline-input-border-focused">
                {zh ? "模型提供商" : "Model providers"}
              </summary>
              <p className="mt-2 text-ui-caption text-foreground-subtle">
                {zh
                  ? "启用已在 OMP 中配置的提供商。密钥、端点和其他连接设置仍在 OMP 中管理。"
                  : "Enable providers configured by OMP. Manage keys, endpoints and other connection settings in OMP."}
              </p>
              {modelSettings.providers.length === 0 && (
                <p className="mt-2">
                  {zh ? "OMP 尚未列出提供商。" : "OMP did not list any providers."}
                </p>
              )}
              <div className="mt-2 divide-y divide-border">
                {modelSettings.providers.map(({ id, enabled }) => {
                  const change =
                    draft?.changes.kind === "provider" && draft.changes.providerId === id
                      ? draft.changes
                      : undefined;
                  return (
                    <label
                      key={id}
                      className="flex min-h-9 cursor-pointer items-center justify-between gap-3 py-1"
                    >
                      <span className="min-w-0 break-all">{id}</span>
                      <Checkbox
                        aria-label={zh ? `启用 ${id}` : `Enable ${id}`}
                        checked={change?.enabled ?? enabled}
                        disabled={busy || loading || Boolean(draft && !change)}
                        onCheckedChange={(value) => {
                          const checked = value === true;
                          if (checked === enabled) setDraft(undefined);
                          else choose({ kind: "provider", providerId: id, enabled: checked });
                        }}
                      />
                    </label>
                  );
                })}
              </div>
            </details>
          </SettingsGroupCard>
        </>
      )}
    </AIReqSettingsTarget>
  );
}
