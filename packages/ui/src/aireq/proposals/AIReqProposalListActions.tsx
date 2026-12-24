import { useId, useRef, useState } from "react";
import { Activity, ChevronDown, LoaderCircle, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { getEmployeeId } from "../identity.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReq, useAIReqProposalPageActions } from "../AIReqContext.js";
import { useAIReqDataSource } from "../data-source.js";
import {
  AIREQ_FULL_SYNC_INTERVAL_MINUTES,
  hasDevelopmentAccess,
  type AIReqHandoffStatus,
} from "../contract.js";
import { AIReqCreateRequirementDialog } from "./AIReqCreateRequirementDialog.js";

export function AIReqProposalListActions({ zh }: { zh: boolean }) {
  const ai = useAIReq()!;
  const { capabilities } = useAIReqDataSource();
  const { projectRefresh, redSync, syncRequirementList, handoff, refreshHandoff } =
    useAIReqProposalPageActions()!;
  const refreshing = projectRefresh?.status === "pending";
  const syncing = redSync?.status === "pending";
  const syncDescriptionId = useId();
  const handoffTrigger = useRef<HTMLButtonElement>(null);
  const [confirmSync, setConfirmSync] = useState(false);
  const canSync = hasDevelopmentAccess(ai.view, getEmployeeId());
  const cloudUnavailable = !!ai.view?.cloudCatalogue;
  const syncDisabled = !canSync || refreshing || syncing || cloudUnavailable;
  const syncLabel = zh ? "同步全部项目到红区" : "Sync to red zone (all projects)";

  const refreshError =
    projectRefresh?.status === "failed"
      ? formatUserFacingError(
          projectRefresh.cause,
          zh ? "刷新项目失败，请重试。" : "Could not refresh projects. Try again.",
        )
      : undefined;
  const syncError =
    redSync?.status === "failed"
      ? formatUserFacingError(
          redSync.cause,
          zh ? "红区同步失败。" : "Could not sync to the red zone.",
        )
      : redSync?.status === "unknown"
        ? zh
          ? "手动交接结果未知。请查看本区最新发送进度，不要重复提交。"
          : "Manual handoff result unknown. Check the latest local status before trying again."
        : undefined;
  const receipt = redSync?.status === "succeeded" ? redSync.receipt : undefined;
  const projectNames = ai.view?.projects;
  const handoffNeedsAttention =
    Boolean(handoff?.failure) ||
    handoff?.value?.status === "failed" ||
    handoff?.value?.status === "unknown";
  const handoffLabelText = zh ? "本区交接进度" : "Local handoff status";

  return (
    <div className="flex min-w-0 flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <AIReqCreateRequirementDialog
          zh={zh}
          projectId={ai.selection.projectId}
          projectName={ai.view?.projects.find((p) => p.id === ai.selection.projectId)?.name}
          domains={
            ai.view?.projects.find((p) => p.id === ai.selection.projectId)?.domains ?? []
          }
          disabled={ai.pending || refreshing || syncing || cloudUnavailable}
        />
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={!ai.selection.projectId || ai.pending || refreshing || syncing}
          onClick={() => void ai.refreshProjects()}
          title={zh ? "刷新项目和需求" : "Refresh projects and requirements"}
        >
          <RefreshCw aria-hidden="true" />
          {refreshing ? (zh ? "刷新中…" : "Refreshing…") : zh ? "刷新项目" : "Refresh projects"}
        </Button>
        {capabilities.canSendToRedZone && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={handoffTrigger}
                type="button"
                variant="ghost"
                size="lg"
                aria-busy={syncing}
              >
                {syncing && (
                  <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                )}
                {zh ? "项目交接" : "Project handoff"}
                <ChevronDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-72"
              onCloseAutoFocus={(event) => {
                if (confirmSync) event.preventDefault();
              }}
            >
              <DropdownMenuItem
                aria-describedby={syncDescriptionId}
                disabled={syncDisabled}
                onSelect={() => setConfirmSync(true)}
              >
                <Send aria-hidden="true" />
                {syncLabel}
              </DropdownMenuItem>
              <DropdownMenuLabel
                id={syncDescriptionId}
                className="whitespace-normal text-ui-caption font-normal text-foreground-subtle"
              >
                {zh
                  ? `交接全部项目的 IR、描述和已定版正文。需求定版后立即交接；每 ${AIREQ_FULL_SYNC_INTERVAL_MINUTES} 分钟检查一次，内容变化或上次发送未确认时才自动同步。`
                  : `Sends all projects’ IRs, descriptions and confirmed text immediately after confirmation. Every ${AIREQ_FULL_SYNC_INTERVAL_MINUTES} minutes it checks again and syncs only when the content changed or the previous send was not confirmed.`}
                {!canSync && (
                  <span className="mt-1 block">
                    {zh ? "只有开发成员可以手动同步。" : "Only developers can sync manually."}
                  </span>
                )}
              </DropdownMenuLabel>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="relative"
              aria-label={handoffLabelText}
              title={handoffLabelText}
            >
              <Activity aria-hidden="true" />
              {handoffNeedsAttention && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-destructive"
                />
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label={handoffLabelText}
            className="w-80 max-w-(--radix-popover-content-available-width) gap-2"
          >
            <p className="text-ui-base font-medium">{handoffLabelText}</p>
            <div
              role="status"
              aria-label={handoffLabelText}
              className={
                handoff?.failure
                  ? "text-ui-caption leading-relaxed text-destructive wrap-anywhere"
                  : "text-ui-caption leading-relaxed text-foreground-subtle wrap-anywhere"
              }
            >
              {handoff?.failure ? (
                <>
                  {formatUserFacingError(
                    handoff.failure.cause,
                    zh ? "无法读取交接进度。" : "Could not read handoff status.",
                  )}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => void refreshHandoff()}
                  >
                    {zh ? "重读交接进度" : "Reload handoff status"}
                  </Button>
                </>
              ) : handoff?.value ? (
                <HandoffSummary
                  value={handoff.value}
                  zh={zh}
                  projectName={(id) =>
                    projectNames?.find((project) => project.id === id)?.name ?? id
                  }
                />
              ) : zh ? (
                "正在读取交接进度…"
              ) : (
                "Reading handoff status…"
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <AlertDialog open={confirmSync} onOpenChange={setConfirmSync}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            handoffTrigger.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {zh ? "同步全部项目到红区？" : "Sync all projects to the red zone?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {zh
                ? "这次同步将交接全部项目的 IR、描述和最近已定版的需求正文，不发送草稿。"
                : "This sync sends all projects’ IRs, descriptions and the latest confirmed requirements, not drafts."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              disabled={syncDisabled}
              onClick={() => void syncRequirementList()}
            >
              {zh ? "确认同步" : "Confirm sync"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {refreshError ? (
        <p role="alert" className="text-ui-caption text-destructive">
          {refreshError}
        </p>
      ) : projectRefresh?.status === "succeeded" ? (
        <p role="status" className="text-ui-caption text-foreground-subtle">
          {zh ? "已更新项目和需求。" : "Projects and requirements updated."}
        </p>
      ) : null}
      {receipt && (
        <div className="max-w-full text-right text-ui-caption">
          {receipt.status !== "failed" && (
            <p role="status" className="text-foreground-subtle">
              {zh
                ? `已提交交接：${receipt.projectCount} 个项目，${receipt.count} 条需求，${receipt.documentCount} 份文档。`
                : `Handoff submitted: ${receipt.projectCount} projects, ${receipt.count} requirements, ${receipt.documentCount} documents.`}
            </p>
          )}
          <p
            role={receipt.status === "failed" ? "alert" : "status"}
            aria-label={zh ? "本次手动交接" : "Manual handoff result"}
            className={receipt.status === "failed" ? "text-destructive wrap-anywhere" : "text-foreground-subtle wrap-anywhere"}
          >
            {receipt.status === "failed" && (zh ? "红区同步失败。 " : "Could not sync to the red zone. ")}
            {`#${receipt.sequence} · ${handoffLabel("yellow", receipt.status, zh)}`}
            {receipt.reason && ` · ${receipt.reason}`}
          </p>
        </div>
      )}
      {syncError && (
        <p role="alert" className="text-ui-caption text-destructive">
          {syncError}
        </p>
      )}
    </div>
  );
}

function handoffLabel(zone: AIReqHandoffStatus["zone"], status: AIReqHandoffStatus["status"], zh: boolean) {
  switch (status) {
    case "idle": return zone === "red"
      ? zh ? "尚未收到交接" : "No handoff received"
      : zh ? "尚无发送记录" : "No outgoing handoff";
    case "pending": return zh ? "等待发送" : "Waiting to send";
    case "submitted": return zh ? "已提交发送" : "Submitted for sending";
    case "confirmed": return zh ? "发送已确认" : "Sending confirmed";
    case "failed": return zone === "red"
      ? zh ? "接收失败" : "Receive failed"
      : zh ? "发送失败" : "Sending failed";
    case "unknown": return zh ? "发送结果未知" : "Sending result unknown";
    case "accepted": return zh ? "已接纳，正文待落地" : "Accepted; documents pending";
    case "landed": return zh ? "已接纳，正文已落地" : "Accepted; documents delivered";
  }
}

function HandoffSummary({
  value,
  zh,
  projectName,
}: {
  value: AIReqHandoffStatus;
  zh: boolean;
  projectName(id: string): string;
}) {
  const { zone, status, sequence, updatedAt, projectCount, count, documentCount, reason, pendingProjects } = value;
  const locale = zh ? "zh-CN" : "en-US";
  const label = zone === "red"
    ? (zh ? "红区接收" : "Red zone receive")
    : (zh ? "黄区发送" : "Yellow zone send");
  const outcome = zone === "red" && status === "landed" && documentCount === 0
    ? (zh ? "已接纳，仅目录" : "Catalogue accepted; no documents")
    : handoffLabel(zone, status, zh);
  return (
    <>
      {label}{sequence === undefined ? "" : ` #${sequence}`} · {outcome}
      {updatedAt !== undefined && (
        <>
          {" · "}
          <time dateTime={new Date(updatedAt).toISOString()} title={zh ? "北京时间" : "Beijing time"}>
            {new Date(updatedAt).toLocaleString(locale, { timeZone: "Asia/Shanghai" })}
          </time>
        </>
      )}
      {status !== "idle" && (
        <span>
          {projectCount === undefined ? "" : zh ? ` · ${projectCount} 个项目` : ` · ${projectCount} projects`}
          {count === undefined ? "" : zh ? ` · ${count} 条需求` : ` · ${count} requirements`}
          {zh ? ` · ${documentCount === undefined ? "文档数未知" : `${documentCount} 份文档`}` :
            ` · ${documentCount === undefined ? "document count unknown" : `${documentCount} documents`}`}
        </span>
      )}
      {zone === "red" && !!pendingProjects?.length && (
        <div className="wrap-anywhere">
          {zh ? "待落地项目：" : "Projects awaiting delivery: "}{pendingProjects.map(projectName).join(zh ? "、" : ", ")}
        </div>
      )}
      {reason && <div className="wrap-anywhere">{reason}</div>}
    </>
  );
}
