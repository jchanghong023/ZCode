import { useId, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { AIReqHandoffProgress, handoffLabel } from "../AIReqHandoffProgress.js";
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
} from "../contract.js";
import { AIReqCreateRequirementDialog } from "./AIReqCreateRequirementDialog.js";

export function AIReqProposalListActions({ zh }: { zh: boolean }) {
  const ai = useAIReq()!;
  const { capabilities } = useAIReqDataSource();
  const { projectRefresh, redSync, syncRequirementList } =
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
        <AIReqHandoffProgress zh={zh} />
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
