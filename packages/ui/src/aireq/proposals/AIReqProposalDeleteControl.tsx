import { createUuid } from "@zcode/shared";
import { forwardRef, useImperativeHandle, useRef, useState, type RefObject } from "react";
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
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReq } from "../AIReqContext.js";
import { type AIReqRequirementGroup } from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";

export type AIReqProposalDeleteControlHandle = { open(): void };

type Props = {
  item: AIReqRequirementGroup;
  zh: boolean;
  actionTrigger: RefObject<HTMLButtonElement | null>;
};

/** 拥有删除云龙需求的完整确认流程：操作号、防重、失败与待核对状态及确认弹窗。 */
export const AIReqProposalDeleteControl = forwardRef<AIReqProposalDeleteControlHandle, Props>(
  function AIReqProposalDeleteControl({ item, zh, actionTrigger }, ref) {
    const ai = useAIReq()!;
    const source = useAIReqDataSource();
    const [deleting, setDeleting] = useState(false);
    const [deletingBusy, setDeletingBusy] = useState(false);
    const [deleteError, setDeleteError] = useState<string>();
    const [deletePending, setDeletePending] = useState(false);
    const deleteOperation = useRef<string | null>(null);
    const projectName = ai.view?.projects.find((project) => project.id === item.projectId)?.name;

    useImperativeHandle(ref, () => ({
      open() {
        setDeleteError(undefined);
        setDeletePending(false);
        deleteOperation.current = createUuid();
        setDeleting(true);
      },
    }));

    async function confirmDelete() {
      if (deletingBusy || !deleteOperation.current) return;
      const operationId = deleteOperation.current;
      setDeletingBusy(true);
      setDeleteError(undefined);
      setDeletePending(false);
      try {
        const result = await source.deleteRequirement({
          projectId: item.projectId,
          irId: item.id,
          operationId,
        });
        await ai.refreshProjects(true);
        if (result.status === "pending") {
          setDeletePending(true);
        } else {
          setDeleting(false);
          deleteOperation.current = null;
        }
      } catch (cause) {
        setDeleteError(
          formatUserFacingError(cause, zh ? "删除云龙需求失败。" : "Could not delete the IR."),
        );
      } finally {
        setDeletingBusy(false);
      }
    }

    return (
      <AlertDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open && deletingBusy) return;
          setDeleting(open);
          if (!open) {
            deleteOperation.current = null;
            setDeleteError(undefined);
            setDeletePending(false);
          }
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            actionTrigger.current?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {zh ? "删除云龙需求？" : "Delete the IR in CloudDragon?"}
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-1 whitespace-normal break-words">
              <span className="block">
                {zh ? "项目" : "Project"}: {projectName ?? item.projectId}
              </span>
              <span className="block font-mono">
                {zh ? "编号" : "IR"}: {item.id}
              </span>
              <span className="block">
                {zh ? "标题" : "Title"}: {item.title}
              </span>
              <span className="block">
                {zh
                  ? "删除后该需求从本页列表移出；已有的需求正文、版本、讨论和评审仍保留，取消不会写入云龙。"
                  : "The IR leaves this list on success. Its saved document, versions, discussion and reviews remain; cancel writes nothing."}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p role="alert" className="text-ui-caption text-destructive">
              {deleteError}
            </p>
          )}
          {deletePending && (
            <p role="status" className="text-ui-caption text-foreground-subtle">
              {zh
                ? "云龙删除结果待核对，已刷新本页；确认前不会再次删除。"
                : "The delete result is pending. This page was refreshed; it will not be repeated."}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingBusy}>
              {zh ? (deletePending ? "关闭" : "取消") : deletePending ? "Close" : "Cancel"}
            </AlertDialogCancel>
            <AlertDialogAction
              type="button"
              disabled={deletingBusy || deletePending}
              onClick={() => void confirmDelete()}
            >
              {deletingBusy
                ? zh
                  ? "删除中…"
                  : "Deleting…"
                : zh
                  ? "确认删除"
                  : "Confirm delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  },
);
