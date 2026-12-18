import { useId } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import type { DocumentCommentDelivery } from "./document-comment-delivery.js";

type DeliverySnapshot = ReturnType<DocumentCommentDelivery["snapshot"]>;

/** 定版需求正文的发送确认入口：核对版本、补发未确认部分和权限提示。 */
export function AIReqDocumentSendActions({
  visible,
  document,
  canSendDocument,
  disabled,
  zh,
  onPrepare,
  onSend,
}: {
  visible: boolean;
  document: DeliverySnapshot;
  canSendDocument: boolean;
  disabled: boolean;
  zh: boolean;
  onPrepare(): void;
  onSend(): void;
}) {
  const permissionHintId = useId();
  if (!visible) return null;
  return (
    <>
      {!canSendDocument && (
        <p id={permissionHintId} className="text-ui-caption text-foreground-subtle">
          {zh ? "只有本项目开发成员可以发送需求正文。" : "Only project developers can post."}
        </p>
      )}
      {document.phase === "remaining" ? (
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !canSendDocument}
          aria-describedby={!canSendDocument ? permissionHintId : undefined}
          onClick={onSend}
        >
          {zh
            ? `补发剩余 ${document.total - document.sent} 条`
            : `Send remaining ${document.total - document.sent}`}
        </Button>
      ) : (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              aria-describedby={!canSendDocument ? permissionHintId : undefined}
              disabled={disabled || !canSendDocument || document.phase === "unknown"}
              onClick={onPrepare}
            >
              {zh ? "将本需求正文发到云龙评论" : "Post document to CloudDragon"}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent overlayClassName="z-[70]" className="z-[70]">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {zh ? "将需求正文发到云龙评论？" : "Post to CloudDragon?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {document.phase === "loading"
                  ? zh
                    ? "正在核对最新已定版版本…"
                    : "Checking the latest confirmed version…"
                  : document.phase === "unavailable"
                    ? zh
                      ? "此 IR 尚无已定版的需求正文，不能发送。"
                      : "This IR has no confirmed requirements document to send."
                    : document.phase === "ready"
                      ? zh
                        ? `将本需求已定版 V${document.version} 的正文全文发送为云龙评论。`
                        : `Posts the confirmed V${document.version} document to CloudDragon.`
                      : zh
                        ? "请重新核对已定版版本后再发送。"
                        : "Recheck the confirmed version before posting."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
              <AlertDialogAction
                type="button"
                disabled={disabled || !canSendDocument || document.phase !== "ready"}
                onClick={onSend}
              >
                {zh ? "确认发送" : "Confirm and post"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/** 发送各阶段的可见反馈，写入未确认时以 alert 呈现。 */
export function AIReqDocumentSendStatus({
  document,
  zh,
}: {
  document: DeliverySnapshot;
  zh: boolean;
}) {
  if (document.phase === "idle") return null;
  return (
    <p
      role={
        [
          "read-error",
          "unavailable",
          "unknown",
          "remaining",
          "version-changed",
          "batch-rejected",
        ].includes(document.phase)
          ? "alert"
          : "status"
      }
      className="text-ui-caption text-foreground-subtle"
    >
      {document.phase === "loading" &&
        (zh ? "正在核对已定版需求正文…" : "Checking the confirmed document…")}
      {document.phase === "unavailable" &&
        (zh
          ? "此 IR 尚无已定版的需求正文，不能发送。"
          : "This IR has no confirmed requirements document to send.")}
      {document.phase === "version-changed" &&
        (zh
          ? "定版版本已变化，请重新核对后再发送。"
          : "The confirmed version changed. Recheck before posting.")}
      {document.phase === "batch-rejected" &&
        (zh
          ? formatUserFacingError(document.failure, "本次未发送，请重新核对后再发送。")
          : "Nothing was posted. Recheck the confirmed document before posting.")}
      {document.phase === "read-error" &&
        formatUserFacingError(
          document.failure,
          zh ? "读取需求文档失败。" : "Could not read the requirements document.",
        )}
      {document.phase === "sending" &&
        (zh
          ? `正在发送 V${document.version}，已发送 ${document.sent}/${document.total} 条。`
          : `Sending V${document.version}: ${document.sent}/${document.total} posted.`)}
      {document.phase === "unknown" &&
        (zh
          ? `已发送 ${document.sent}/${document.total} 条，第 ${document.sent + 1} 条写入未确认，暂不能补发。请重新加载评论核对。`
          : `${document.sent}/${document.total} posted. Part ${document.sent + 1} is unconfirmed and cannot be resent yet. Reload comments to check.`)}
      {document.phase === "remaining" &&
        (zh
          ? `V${document.version} 已发送 ${document.sent}/${document.total} 条，剩余部分等待补发。`
          : `V${document.version}: ${document.sent}/${document.total} posted. The remaining parts can be sent manually.`)}
      {document.phase === "done" &&
        (zh
          ? `需求文档 V${document.version} 已发送，共 ${document.total} 条评论。`
          : `Requirements V${document.version} posted in ${document.total} comment(s).`)}
    </p>
  );
}
