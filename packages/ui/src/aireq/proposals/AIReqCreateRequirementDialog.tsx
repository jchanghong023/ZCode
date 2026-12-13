import { useId, useRef, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { createUuid } from "@zcode/shared";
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
import { useAIReqDataSource } from "../data-source.js";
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
  const [open, setOpen] = useState(false);
  const [domainId, setDomainId] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [pendingReference, setPendingReference] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const operation = useRef<{ key: string; operationId: string } | null>(null);
  const submittedProject = useRef<string | null>(null);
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
    const trimmed = title.trim();
    if (!projectId || !domainId || !trimmed || !canCreate || inFlight.current || pending) return;
    const key = JSON.stringify([projectId, domainId, trimmed]);
    submittedProject.current = projectId;
    const previous = operation.current;
    const operationId =
      previous && previous.key === key ? previous.operationId : createUuid();
    operation.current = { key, operationId };
    inFlight.current = true;
    setSaving(true);
    setError("");
    setPending(false);
    try {
      const result = await source.createRequirement({
        projectId,
        domainId,
        title: trimmed,
        operationId,
      });
      await ai.refreshProjects(true);
      // 换项目后的迟到回执不能再清空新项目的输入。
      if (submittedProject.current !== currentProject.current) return;
      if (result.status === "pending") {
        setPending(true);
        setPendingReference(
          [
            result.irId && `${zh ? "业务号" : "IR"}: ${result.irId}`,
            result.id && `${zh ? "内部 ID" : "Internal ID"}: ${result.id}`,
          ]
            .filter(Boolean)
            .join("；"),
        );
      } else {
        setOpen(false);
        setDomainId("");
        setTitle("");
        operation.current = null;
        toast(
          zh ? "已创建云龙需求并更新本页。" : "IR created and this page updated.",
          { variant: "success" },
        );
      }
    } catch (cause) {
      if (submittedProject.current !== currentProject.current) return;
      setError(
        formatUserFacingError(cause, zh ? "创建云龙需求失败。" : "Could not create the IR."),
      );
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (inFlight.current) return;
        if (next) {
          setDomainId("");
          setTitle("");
          setError("");
          setPending(false);
          setPendingReference("");
          operation.current = null;
          submittedProject.current = null;
        }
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
            <Select value={domainId} onValueChange={setDomainId} disabled={saving}>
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
              readOnly={saving}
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
            {pending && (
              <p role="status" className="text-ui-caption text-foreground-subtle">
                {zh
                  ? `云龙创建结果待核对，已刷新本页；确认前不会再次创建。${pendingReference}`
                  : `The create result is pending. This page was refreshed; it will not be repeated. ${pendingReference}`}
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={saving}>
                {zh ? "取消" : "Cancel"}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={saving || pending || !domainId || !title.trim()}>
              {saving ? (zh ? "提交中…" : "Submitting…") : zh ? "确认创建" : "Confirm create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
