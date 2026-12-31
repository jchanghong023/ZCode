import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReqDataSource } from "../data-source.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { USER_INSTRUCTIONS_MAX_BYTES } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsFormTextarea } from "@/settings/SettingsFormTextarea.js";
import { SettingsFormActions } from "@/settings/SettingsFormActions.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { AIReqDiscardDraftButton } from "./AIReqDiscardDraftButton.js";
import { AIReqPersonalConfigScope } from "./AIReqPersonalConfigScope.js";
import { AIReqSettingsTarget } from "./AIReqSettingsTarget.js";
import {
  AIREQ_AGENT_ROLES,
  AIREQ_AGENT_DETAILS,
  type AIReqSettingsDraftActions,
} from "../contract.js";

const agents = AIREQ_AGENT_ROLES.map((id) => ({ id, ...AIREQ_AGENT_DETAILS[id] }));

export function AIReqPersonalizationSettings({
  active = true,
  onDraftActionsChange,
}: {
  active?: boolean;
  onDraftActionsChange?: (actions: AIReqSettingsDraftActions | null) => void;
}) {
  const source = useAIReqDataSource();
  if (!source.prompts)
    return (
      <p role="alert" className="text-ui-sm text-destructive">
        Agent 指令服务不可用，请检查连接后重新进入设置。
      </p>
    );
  return <PersonalizationContent active={active} onDraftActionsChange={onDraftActionsChange} />;
}

function PersonalizationContent({
  active,
  onDraftActionsChange,
}: {
  active: boolean;
  onDraftActionsChange?: (actions: AIReqSettingsDraftActions | null) => void;
}) {
  const source = useAIReqDataSource();
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const [saved, setSaved] = useState(() => source.prompts!.read().saved);
  const [draft, setDraft] = useState(() => ({ ...source.prompts!.read().saved }));
  const [savedRevision, setSavedRevision] = useState(() => source.prompts!.read().revision);
  const [selected, setSelected] = useState<string>(() => agents[0]?.id ?? "");
  const agentSelectRef = useRef<HTMLButtonElement>(null);
  const selectedAgent = agents.find((agent) => agent.id === selected);
  // 成功与失败共用一个带类型的反馈，避免异常被渲染成普通成功状态。
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const dirtyAgents = agents.filter((agent) => draft[agent.id] !== saved[agent.id]);
  const dirtyCount = dirtyAgents.length;
  const encoder = new TextEncoder();
  const instructionSizes = agents.map((agent) => ({
    agent,
    bytes: encoder.encode(draft[agent.id] ?? "").length,
  }));
  const oversized = instructionSizes.filter(({ bytes }) => bytes > USER_INSTRUCTIONS_MAX_BYTES);
  const currentBytes = instructionSizes.find(({ agent }) => agent.id === selected)?.bytes ?? 0;
  const currentOverage = currentBytes - USER_INSTRUCTIONS_MAX_BYTES;
  const formatNumber = new Intl.NumberFormat(locale);
  const formatOverage = (bytes: number) => {
    const amount = formatNumber.format(bytes);
    if (zh) return `超出 ${amount} 字节`;
    return `${amount} ${bytes === 1 ? "byte" : "bytes"} over the limit`;
  };
  const oversizedSummary = oversized
    .map(({ agent, bytes }) => {
      const name = zh ? agent.name : agent.nameEn;
      return `${name}${zh ? "（" : " ("}${formatOverage(bytes - USER_INSTRUCTIONS_MAX_BYTES)}${zh ? "）" : ")"}`;
    })
    .join(zh ? "、" : ", ");
  const saveBlockedReason = oversizedSummary
    ? zh
      ? `请缩短指令后再保存：${oversizedSummary}。`
      : `Shorten these instructions before saving: ${oversizedSummary}.`
    : undefined;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const focusEditorAfterSwitch = useRef(false);
  useLayoutEffect(() => {
    if (!focusEditorAfterSwitch.current) return;
    focusEditorAfterSwitch.current = false;
    textarea.current?.scrollIntoView({ block: "center" });
    textarea.current?.focus({ preventScroll: true });
  }, [selected]);
  const firstOversizedAgent = oversized[0]?.agent.id;
  const editOversizedInstructions = () => {
    if (!firstOversizedAgent) return;
    if (firstOversizedAgent === selected) {
      textarea.current?.scrollIntoView({ block: "center" });
      textarea.current?.focus({ preventScroll: true });
    } else {
      // 等待切换后的值和错误描述就位，再把焦点移到正确的编辑器。
      focusEditorAfterSwitch.current = true;
      setSelected(firstOversizedAgent);
    }
  };
  const [rereadRequired, setRereadRequired] = useState(false);
  const [rereadPending, setRereadPending] = useState(false);
  const rereadPendingRef = useRef(false);
  const canSave = dirtyCount > 0 && oversized.length === 0;
  const dirty = dirtyCount > 0;
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const draftActions = useRef<AIReqSettingsDraftActions | null>(null);
  // 版本冲突或保存后重读失败时只重建已保存基线；未保存草稿留给显式重试，不盲重放。
  const rereadSaved = async () => {
    if (rereadPendingRef.current) return zh ? "正在重读，请稍候。" : "Reload in progress.";
    rereadPendingRef.current = true;
    setRereadPending(true);
    const previous = saved;
    try {
      await source.refreshIdentity?.();
    } catch (cause) {
      // 重读失败：旧基线与草稿都不动，显式重读入口保留到真正读到新基线为止。
      return formatUserFacingError(
        cause,
        zh ? "重新读取失败，请重试。" : "Could not reload saved instructions.",
      );
    } finally {
      rereadPendingRef.current = false;
      setRereadPending(false);
    }
    const fresh = source.prompts!.read();
    // 以发起时的旧基线为准，用函数式最新草稿判断真正改过的角色（含显式空），再叠到新整表。
    setDraft((current) => {
      const edited = agents
        .filter((agent) => current[agent.id] !== previous[agent.id])
        .map((agent) => agent.id);
      return {
        ...fresh.saved,
        ...Object.fromEntries(edited.map((id) => [id, current[id] ?? ""])),
      };
    });
    setSaved({ ...fresh.saved });
    setSavedRevision(fresh.revision);
    setRereadRequired(false);
    return undefined;
  };
  const save = async () => {
    if (!canSave || savingRef.current || rereadPendingRef.current || rereadRequired) return false;
    savingRef.current = true;
    setSaving(true);
    setMessage(null);
    try {
      await source.prompts!.save(draft, savedRevision);
      // 保存期间编辑器只读；回读可能已包含他人后续修改，旧草稿不能被当作下一次编辑。
      const fresh = source.prompts!.read();
      setSaved(fresh.saved);
      setDraft(fresh.saved);
      setSavedRevision(fresh.revision);
      setRereadRequired(false);
      setMessage({
        kind: "success",
        text: zh ? "追加指令已保存。" : "Appended instructions saved.",
      });
      return true;
    } catch (cause) {
      const failure = formatUserFacingError(
        cause,
        zh ? "指令保存失败，请重试。" : "Could not save instructions. Please retry.",
      );
      // 冲突或已保存但回读失败都先建基线；草稿仍在本页，重读完成前不得用旧 revision 再提交。
      setRereadRequired(true);
      const rereadFailure =
        failure === "追加指令版本已变化，请重新读取。" ? await rereadSaved() : undefined;
      setMessage({
        kind: "error",
        text: rereadFailure
          ? `${failure}${zh ? "；重读失败：" : "; reload failed: "}${rereadFailure}`
          : failure === "追加指令版本已变化，请重新读取。"
            ? zh
              ? "追加指令版本已变化，已重读已保存内容；本次修改仍保留，请重试保存。"
              : "Instructions changed on the server. Saved content was reloaded; your edits are kept for retry."
            : failure,
      });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  draftActions.current = {
    canSave: canSave && !saving && !rereadPending && !rereadRequired,
    canDiscard: !saving && !rereadPending,
    save,
    discard: () => {
      setDraft({ ...saved });
      setMessage(null);
      // 丢弃草稿后没有未保存内容，继续阻塞保存会让唯一可走的“放弃”变成死胡同。
      setRereadRequired(false);
    },
  };
  useEffect(() => {
    onDraftActionsChange?.(
      // 保存中的旧快照不能与继续编辑、丢弃离开并发，否则会丢失未接纳输入。
      dirty || saving || rereadRequired
        ? {
            canSave: canSave && !saving && !rereadPending && !rereadRequired,
            canDiscard: !saving && !rereadPending,
            saveBlockedReason,
            save: () => draftActions.current?.save() ?? false,
            discard: () => draftActions.current?.discard(),
          }
        : null,
    );
  }, [
    dirty,
    canSave,
    saving,
    rereadPending,
    rereadRequired,
    saveBlockedReason,
    onDraftActionsChange,
  ]);
  useEffect(() => () => onDraftActionsChange?.(null), [onDraftActionsChange]);
  if (!agents.length)
    return (
      <div className="space-y-8" data-testid="aireq-personalization-settings">
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {zh ? "暂无可配置的 Agent。" : "No Agents are available."}
        </p>
      </div>
    );
  return (
    <div className="space-y-8" data-testid="aireq-personalization-settings">
      <AIReqPersonalConfigScope>
        <p>
          {zh
            ? "为各 Agent 追加团队共享的指令和工作约定，不替换内置指令。"
            : "Add shared team instructions and working conventions for each Agent without replacing built-in instructions."}
        </p>
      </AIReqPersonalConfigScope>
      <AIReqSettingsTarget id="aireq.instructions.agent" className="space-y-2">
        <Label htmlFor="personalization-agent">{zh ? "选择 Agent" : "Select Agent"}</Label>
        <Select
          value={selected}
          disabled={saving}
          onValueChange={(value) => {
            setSelected(value);
            setMessage(null);
          }}
        >
          <SelectTrigger
            ref={agentSelectRef}
            id="personalization-agent"
            size="lg"
            className="w-full sm:w-72"
            aria-describedby="personalization-agent-description"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {zh ? agent.name : agent.nameEn}
                {draft[agent.id] !== saved[agent.id] && (zh ? " · 未保存" : " · Unsaved")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          id="personalization-agent-description"
          className="text-ui-sm leading-6 text-foreground-subtle"
        >
          {zh ? selectedAgent?.description : selectedAgent?.descriptionEn}
        </p>
      </AIReqSettingsTarget>
      <AIReqSettingsTarget id="aireq.instructions.prompt" className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Label htmlFor="agent-system-prompt-append">
            {zh ? "追加指令" : "Additional instructions"}
          </Label>
          <span id="agent-prompt-size" className="text-ui-sm text-foreground-subtle">
            {currentBytes < 1024 || currentOverage > 0
              ? `${formatNumber.format(currentBytes)} B`
              : `${(currentBytes / 1024).toFixed(1)} KB`}{" "}
            / {USER_INSTRUCTIONS_MAX_BYTES / 1024} KB
          </span>
        </div>
        <SettingsFormTextarea
          ref={textarea}
          id="agent-system-prompt-append"
          className="h-48 field-sizing-fixed overflow-y-auto [@media(min-height:800px)]:h-64"
          spellCheck={false}
          value={draft[selected] ?? ""}
          readOnly={saving}
          placeholder={
            zh ? "输入追加给当前 Agent 的指令。" : "Enter additional instructions for this Agent."
          }
          aria-describedby={
            currentOverage > 0
              ? "agent-prompt-help agent-prompt-size agent-prompt-error"
              : "agent-prompt-help agent-prompt-size"
          }
          aria-invalid={currentOverage > 0}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((current) => ({ ...current, [selected]: value }));
            setMessage(null);
          }}
        />
        <p id="agent-prompt-help" className="text-ui-sm text-foreground-subtle">
          {zh ? "留空则不追加指令。" : "Leave empty to add no instructions."}
        </p>
        {currentOverage > 0 && (
          <p id="agent-prompt-error" className="text-ui-sm text-destructive">
            {formatOverage(currentOverage)}
          </p>
        )}
      </AIReqSettingsTarget>
      <div
        className={`space-y-2 border-t border-border bg-background py-3 ${dirty || message ? "sticky bottom-0 z-10" : ""}`}
      >
        {saveBlockedReason && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p role="alert" className="text-ui-sm leading-5 text-destructive">
              {saveBlockedReason}
            </p>
            <Button variant="link" onClick={editOversizedInstructions}>
              {zh ? "编辑超限指令" : "Edit over-limit instructions"}
            </Button>
          </div>
        )}
        <SettingsFormActions
          leadingAction={
            dirty ? (
              <p role="status" className="text-ui-sm leading-5 text-foreground-subtle">
                {zh ? "未保存：" : "Unsaved: "}
                {dirtyAgents
                  .map((agent) => (zh ? agent.name : agent.nameEn))
                  .join(zh ? "、" : ", ")}
                {zh ? "。保存适用于全部草稿。" : ". Saving applies to all drafts."}
              </p>
            ) : null
          }
        >
          <Button
            size="lg"
            disabled={!canSave || saving || rereadPending || rereadRequired}
            onClick={save}
          >
            {saving ? (zh ? "保存中…" : "Saving…") : zh ? "保存" : "Save"}
          </Button>
          {active && (
            <AIReqDiscardDraftButton
              size="lg"
              disabled={!dirtyCount || saving || rereadPending}
              description={
                (zh ? "将还原以下 Agent 的未保存指令：" : "Revert unsaved instructions for: ") +
                dirtyAgents.map((agent) => (zh ? agent.name : agent.nameEn)).join(zh ? "、" : ", ") +
                (zh ? "，其余指令不变。" : ". Other instructions are unchanged.")
              }
              onDiscard={() => draftActions.current?.discard()}
              focusAfterDiscard={agentSelectRef}
            />
          )}
        </SettingsFormActions>
        {message && (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={`text-ui-sm ${message.kind === "error" ? "text-destructive" : "text-foreground-subtle"}`}
          >
            {message.kind === "error" && (zh ? "保存失败：" : "Save failed: ")}
            {message.text}
          </p>
        )}
        {(rereadRequired || rereadPending) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p
              role={rereadRequired ? "alert" : "status"}
              className={`text-ui-sm ${rereadRequired ? "text-destructive" : "text-foreground-subtle"}`}
            >
              {rereadPending
                ? zh
                  ? "正在重读已保存指令…"
                  : "Reloading saved instructions…"
                : zh
                  ? "已保存指令可能与当前基线不同，请先重读再保存。"
                  : "Saved instructions may differ; reload before saving."}
            </p>
            <Button
              variant="link"
              disabled={rereadPending || saving}
              onClick={() => {
                void rereadSaved().then((failure) =>
                  setMessage(
                    failure
                      ? { kind: "error", text: failure }
                      : {
                          kind: "success",
                          text: zh
                            ? "已重读已保存指令；未保存修改仍保留。"
                            : "Saved instructions reloaded; unsaved edits kept.",
                        },
                  ),
                );
              }}
            >
              {zh ? "重读已保存指令" : "Reload saved instructions"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
