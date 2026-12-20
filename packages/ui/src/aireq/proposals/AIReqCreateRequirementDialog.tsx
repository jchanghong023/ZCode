import { useId, useRef, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { toast } from "@/components/ui/toast.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReq } from "../AIReqContext.js";
import { hasDevelopmentOrTestingRole } from "../contract.js";
import { useAIReqDataSource, useRequirementMutations } from "../data-source.js";
import { getEmployeeId } from "../identity.js";

export interface AIReqRequirementDomainOption {
  id: string;
  name?: string;
}

export function AIReqCreateRequirementDialog({
  zh,
  projectId,
  projectName,
  domains,
  disabled,
}: {
  zh: boolean;
  projectId?: string;
  projectName?: string;
  domains: AIReqRequirementDomainOption[];
  disabled: boolean;
}) {
  const ai = useAIReq()!;
  const source = useAIReqDataSource();
  const mutations = useRequirementMutations();
  const [open, setOpen] = useState(false);
  const [domainId, setDomainId] = useState("");
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmingAbandon, setConfirmingAbandon] = useState(false);
  const inFlight = useRef(false);
  const trimmed = title.trim();
  const key = JSON.stringify([projectId, domainId, trimmed]);
  const operation = mutations.get(key);
  const receipt = operation?.receipt;
  const refreshFailed = operation?.refreshFailed;
  // 回执已确认时只能刷新；结果不明（待核对或未收到回执）才可放弃本次核对。
  const unresolved =
    !!operation && (receipt ? receipt.status === "pending" : !!operation.submitFailure);
  const locked = saving || !!receipt || unresolved;
  const error = operation?.submitFailure
    ? formatUserFacingError(
        operation.submitFailure.cause,
        zh
          ? "未收到创建回执，请核对后重试。"
          : "No create receipt. Check the result before retrying.",
      )
    : undefined;
  const currentProject = useRef(projectId);
  currentProject.current = projectId;
  const domainIdLabelId = useId();
  const titleId = useId();
  const hintId = useId();
  const permitted =
    !!projectId &&
    hasDevelopmentOrTestingRole(ai.view, projectId, getEmployeeId()) &&
    source.capabilities.canEditCloudRequirements;
  const canCreate = permitted && domains.length > 0;
  const disabledReason = !permitted
    ? zh
      ? "仅本项目开发、测试或管理员可创建需求。"
      : "Only this project’s developers, testers and administrators can create IRs."
    : domains.length === 0
      ? zh
        ? "当前项目没有可用需求域，请刷新项目。"
        : "This project has no requirement domain. Refresh projects."
      : disabled
        ? zh
          ? "项目正在更新，请稍候。"
          : "Projects are updating. Try again shortly."
        : undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !projectId ||
      !domainId ||
      !trimmed ||
      inFlight.current ||
      operation?.inFlight ||
      (!receipt && !canCreate)
    )
      return;
    // 关窗或重新进入列表后可继续核对，项目与需求空间不同的同名需求互不影响。
    const draft = { domainId, title };
    mutations.creationDrafts.set(projectId, draft);
    inFlight.current = true;
    setSaving(true);
    try {
      const result = await mutations.run(
        key,
        (operationId) =>
          source.createRequirement({ projectId, domainId, title: trimmed, operationId }),
        () => ai.refreshProjects(true),
      );
      if (result !== "confirmed") return;
      if (mutations.creationDrafts.get(projectId) === draft)
        mutations.creationDrafts.delete(projectId);
      // 换项目后的迟到回执不能再清空新项目的输入。
      if (projectId !== currentProject.current) return;
      setOpen(false);
      toast(zh ? "已创建云龙需求并更新本页。" : "IR created and this page updated.", {
        variant: "success",
      });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  async function refreshOnly() {
    if (inFlight.current || operation?.inFlight) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await ai.refreshProjects(true);
    } catch (cause) {
      toast(
        formatUserFacingError(
          cause,
          zh ? "目录刷新失败，请稍后重试。" : "Could not refresh projects. Try again.",
        ),
        { variant: "warning" },
      );
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function abandon() {
    if (!mutations.discard(key)) return;
    // 只结束本次核对：保留创建输入，不撤销、不重发；下次提交使用新的操作号。
    setConfirmingAbandon(false);
  }

  const reference = receipt?.irId
    ? ` ${zh ? "业务号" : "IR"}: ${receipt.irId}`
    : receipt && "id" in receipt && receipt.id
      ? ` ${zh ? "内部 ID" : "Internal ID"}: ${receipt.id}`
      : "";
  const status =
    receipt?.status === "pending"
      ? zh
        ? `云龙创建结果待核对${refreshFailed ? "，列表未更新" : ""}。刷新项目不会再次创建。`
        : `The create result is pending${refreshFailed ? " and the list did not update" : ""}. Refresh projects to verify without creating again.`
      : refreshFailed
        ? zh
          ? "已创建云龙需求，但列表未更新。请刷新项目核对，不要重新创建。"
          : "The IR was created, but the list did not update. Refresh projects to verify."
        : undefined;
  const submitLabel = receipt
    ? saving
      ? zh
        ? "刷新中…"
        : "Refreshing…"
      : zh
        ? "刷新项目"
        : "Refresh projects"
    : saving
      ? zh
        ? "提交中…"
        : "Submitting…"
      : zh
        ? "确认创建"
        : "Confirm create";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (inFlight.current) return;
        if (next) {
          const draft = projectId ? mutations.creationDrafts.get(projectId) : undefined;
          setDomainId(draft?.domainId ?? "");
          setTitle(draft?.title ?? "");
        }
        setConfirmingAbandon(false);
        setOpen(next);
      }}
    >
      <div className="flex flex-col items-end gap-0.5">
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={disabled || !canCreate}
            title={disabledReason}
            aria-describedby={disabledReason ? hintId : undefined}
          >
            <Plus aria-hidden="true" />
            {zh ? "新建需求" : "New IR"}
          </Button>
        </DialogTrigger>
        {disabledReason && (
          <span id={hintId} className="text-ui-caption text-foreground-subtle">
            {disabledReason}
          </span>
        )}
      </div>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{zh ? "新建云龙需求" : "Create an IR in CloudDragon"}</DialogTitle>
          <DialogDescription className="whitespace-normal">
            {zh
              ? `在「${projectName ?? projectId ?? ""}」的需求空间创建，成功后刷新本页列表和统计；没有版本时归入未分配。`
              : `Create the IR in a requirement domain of ${projectName ?? projectId ?? ""}. This page refreshes on success; IRs without a release appear as unassigned.`}
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={domainIdLabelId}>{zh ? "需求空间" : "Requirement domain"}</Label>
            {/* 待核对或已写入的回执存在时锁定输入：改标题/域会换幂等键，以新操作号再建一条。 */}
            <Select value={domainId} onValueChange={setDomainId} disabled={locked}>
              <SelectTrigger id={domainIdLabelId} className="w-full">
                <SelectValue placeholder={zh ? "请选择" : "Select"} />
              </SelectTrigger>
              <SelectContent position="popper" align="start" className="z-[90]">
                {domains.map((domain) => (
                  <SelectItem key={domain.id} value={domain.id}>
                    {domain.name?.trim() || domain.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={titleId}>{zh ? "需求标题" : "IR title"}</Label>
            <Input
              id={titleId}
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
              readOnly={locked}
              required
              maxLength={512}
              placeholder={zh ? "填写非空标题" : "Enter a title"}
              aria-describedby={error ? `${titleId}-error` : undefined}
              aria-invalid={error ? true : undefined}
            />
            {error && (
              <p id={`${titleId}-error`} role="alert" className="text-ui-caption text-destructive">
                {error}
              </p>
            )}
            {status && (
              <p role="status" className="text-ui-caption text-foreground-subtle">
                {status}
                {reference}
              </p>
            )}
          </div>
          {confirmingAbandon && (
            <p className="text-ui-caption text-warning">
              {zh
                ? "原创建请求可能已经生效，再次提交可能重复。确认后只结束本次核对，保留当前输入，不撤销也不重发请求。"
                : "The original create request may already have taken effect, so submitting again could duplicate it. Confirming only ends this check; the input stays and nothing is undone or resent."}
            </p>
          )}
          <DialogFooter>
            {confirmingAbandon ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => setConfirmingAbandon(false)}
                >
                  {zh ? "继续核对" : "Keep checking"}
                </Button>
                <Button type="button" variant="warning" disabled={saving} onClick={abandon}>
                  {zh ? "确认放弃核对" : "Confirm abandon"}
                </Button>
              </>
            ) : (
              <>
                <DialogClose asChild>
                  <Button type="button" variant="ghost" disabled={saving}>
                    {receipt ? (zh ? "关闭" : "Close") : zh ? "取消" : "Cancel"}
                  </Button>
                </DialogClose>
                {unresolved && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving}
                    onClick={() => setConfirmingAbandon(true)}
                  >
                    {zh ? "放弃核对" : "Abandon verification"}
                  </Button>
                )}
                {operation?.submitFailure && !receipt && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void refreshOnly()}
                  >
                    {zh ? "刷新项目" : "Refresh projects"}
                  </Button>
                )}
                <Button
                  type="submit"
                  disabled={saving || !domainId || !trimmed || (!receipt && !canCreate)}
                >
                  {submitLabel}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
