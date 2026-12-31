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
    // 写入已确认或目录已核实后都只刷新列表，不提供再次删除。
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
    const directoryVerified = zh
      ? "已核对：该需求不在项目目录。"
      : "Verified: this IR is no longer in the project catalogue.";
    const status =
      receipt?.status === "pending"
        ? zh
          ? `云龙删除结果待核对${refreshFailed ? "，列表未更新" : ""}。刷新项目不会再次删除。`
          : `The delete result is pending${refreshFailed ? " and the list did not update" : ""}. Refresh projects to verify without deleting again.`
        : receipt?.status === "absent" && refreshFailed
          ? directoryVerified + (zh
              ? "列表未更新，请刷新项目。"
              : " The list did not update. Refresh projects.")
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

    async function refreshDelete(verify: boolean): Promise<"absent" | undefined> {
      await ai.refreshProjects(true);
      if (!verify) return;
      // 从该页刚刷新的快照读取原项目全量，不用当前筛选范围推断删除。
      const { projectId, id } = item;
      const view = await source.readWorkflow({ projectId });
      if (
        view.projects.some((project) => project.id === projectId) &&
        !view.releaseReadFailures?.includes(projectId) &&
        !view.requirements.some((row) => row.projectId === projectId && row.id === id)
      ) return "absent";
    }

    async function refreshOnly() {
      if (inFlight.current || operation?.inFlight) return;
      inFlight.current = true;
      setDeletingBusy(true);
      try {
        if ((await refreshDelete(true)) === "absent" && mutations.discard(key)) {
          setDeleting(false);
          toast(directoryVerified, { variant: "info" });
        }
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
          (receipt) => refreshDelete(receipt.status === "pending"),
        );
        if (result === "confirmed" || result === "absent") setDeleting(false);
        if (result === "absent") toast(directoryVerified, { variant: "info" });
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
                  ? "这条需求将从云龙中删除，并从本页列表移出。AIReq 中已有的需求正文、版本、讨论和评审仍保留。取消不会写入云龙。"
                  : "Deleting removes this IR from CloudDragon and this list. AIReq keeps its saved document, versions, discussion and reviews. Cancel writes nothing to CloudDragon."}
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
                  // 有回执后同一按钮只刷新目录，危险色仅用于仍会提交删除的操作。
                  variant={receipt ? "default" : "destructive"}
                  disabled={deletingBusy}
                  onClick={(event) => {
                    // 列表刷新并已核实目录后才关闭；未知时保留核对入口。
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
