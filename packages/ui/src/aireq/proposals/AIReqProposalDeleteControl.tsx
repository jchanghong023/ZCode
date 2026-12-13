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
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReq } from "../AIReqContext.js";
import { type AIReqRequirementGroup } from "../contract.js";
import { useAIReqDataSource, useRequirementMutations } from "../data-source.js";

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
    const mutations = useRequirementMutations();
    const [deleting, setDeleting] = useState(false);
    const [deletingBusy, setDeletingBusy] = useState(false);
    const [confirmingAbandon, setConfirmingAbandon] = useState(false);
    const inFlight = useRef(false);
    const key = JSON.stringify([item.projectId, item.id]);
    const operation = mutations.get(key);
    const receipt = operation?.receipt;
    const refreshFailed = operation?.refreshFailed;
    // 回执已确认时只能刷新；结果不明（待核对或未收到回执）才可放弃本次核对。
    const unresolved =
      !!operation && (receipt ? receipt.status === "pending" : !!operation.submitFailure);
    const error = operation?.submitFailure
      ? formatUserFacingError(
          operation.submitFailure.cause,
          zh
            ? "未收到删除回执，请核对后重试。"
            : "No delete receipt. Check the result before retrying.",
        )
      : undefined;
    const status =
      receipt?.status === "pending"
        ? zh
          ? `云龙删除结果待核对${refreshFailed ? "，列表未更新" : ""}。刷新项目不会再次删除。`
          : `The delete result is pending${refreshFailed ? " and the list did not update" : ""}. Refresh projects to verify without deleting again.`
        : refreshFailed
          ? zh
            ? "已删除云龙需求，但列表未更新。请刷新项目核对，不要重新删除。"
            : "The IR was deleted, but the list did not update. Refresh projects to verify."
          : undefined;
    const submitLabel = receipt
      ? deletingBusy
        ? zh
          ? "刷新中…"
          : "Refreshing…"
        : zh
          ? "刷新项目"
          : "Refresh projects"
      : deletingBusy
        ? zh
          ? "删除中…"
          : "Deleting…"
        : zh
          ? "确认删除"
          : "Confirm delete";
    const projectName = ai.view?.projects.find((project) => project.id === item.projectId)?.name;

    useImperativeHandle(ref, () => ({
      open() {
        setConfirmingAbandon(false);
        setDeleting(true);
      },
    }));

    async function refreshOnly() {
      if (inFlight.current || operation?.inFlight) return;
      inFlight.current = true;
      setDeletingBusy(true);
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
        setDeletingBusy(false);
      }
    }

    function abandon() {
      if (!mutations.discard(key)) return;
      // 只结束本次核对，不撤销也不重发删除；再次删除仍需重新确认。
      setConfirmingAbandon(false);
      setDeleting(false);
    }

    async function confirmDelete() {
      if (inFlight.current || operation?.inFlight) return;
      inFlight.current = true;
      setDeletingBusy(true);
      try {
        const result = await mutations.run(
          key,
          (operationId) =>
            source.deleteRequirement({ projectId: item.projectId, irId: item.id, operationId }),
          () => ai.refreshProjects(true),
        );
        if (result === "confirmed") setDeleting(false);
      } finally {
        inFlight.current = false;
        setDeletingBusy(false);
      }
    }

    return (
      <AlertDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open && inFlight.current) return;
          setConfirmingAbandon(false);
          setDeleting(open);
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
          {error && (
            <p role="alert" className="text-ui-caption text-destructive">
              {error}
            </p>
          )}
          {status && (
            <p role="status" className="text-ui-caption text-foreground-subtle">
              {status}
            </p>
          )}
          {confirmingAbandon && (
            <p className="text-ui-caption text-warning">
              {zh
                ? "原删除请求可能已经生效，再次删除可能重复。确认后只结束本次核对，不撤销也不重发删除请求；再次删除仍需重新确认。"
                : "The original delete request may already have taken effect, so deleting again could duplicate it. Confirming only ends this check; nothing is undone or resent, and deleting again still needs confirmation."}
            </p>
          )}
          <AlertDialogFooter>
            {confirmingAbandon ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={deletingBusy}
                  onClick={() => setConfirmingAbandon(false)}
                >
                  {zh ? "继续核对" : "Keep checking"}
                </Button>
                <Button type="button" variant="warning" disabled={deletingBusy} onClick={abandon}>
                  {zh ? "确认放弃核对" : "Confirm abandon"}
                </Button>
              </>
            ) : (
              <>
                <AlertDialogCancel disabled={deletingBusy}>
                  {receipt ? (zh ? "关闭" : "Close") : zh ? "取消" : "Cancel"}
                </AlertDialogCancel>
                {unresolved && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={deletingBusy}
                    onClick={() => setConfirmingAbandon(true)}
                  >
                    {zh ? "放弃核对" : "Abandon verification"}
                  </Button>
                )}
                {operation?.submitFailure && !receipt && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={deletingBusy}
                    onClick={() => void refreshOnly()}
                  >
                    {zh ? "刷新项目" : "Refresh projects"}
                  </Button>
                )}
                <AlertDialogAction
                  type="button"
                  disabled={deletingBusy}
                  onClick={(event) => {
                    // 只有回执和目录刷新都确认后才关闭，待核对时保留原确认框。
                    event.preventDefault();
                    void confirmDelete();
                  }}
                >
                  {submitLabel}
                </AlertDialogAction>
              </>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  },
);
