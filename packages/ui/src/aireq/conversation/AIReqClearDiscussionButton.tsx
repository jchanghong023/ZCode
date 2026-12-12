import { Trash2 } from "lucide-react";
import { useState } from "react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import type { ConversationSnapshot } from "@zcode/shared/zcode-protocol-v4";

export function AIReqClearDiscussionButton({
  snapshot,
  disabled,
  onClear,
}: {
  snapshot: ConversationSnapshot;
  disabled: boolean;
  onClear(logEpoch: string, seq: number): Promise<void>;
}) {
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const label = zh ? "清空聊天记录" : "Clear chat history";
  const [target, setTarget] = useState<{ logEpoch: string; seq: number } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const unavailable = disabled || !snapshot.rows.totalCount;
  // 打开确认后保持原水位；新快照只能让旧确认失效，不能替换待提交的清空范围。
  const changed =
    target !== null && (snapshot.logEpoch !== target.logEpoch || snapshot.seq !== target.seq);
  const updated = zh
    ? "讨论记录已更新，请返回查看记录后重新确认。"
    : "This discussion has changed. Review the current messages before confirming again.";

  async function clear() {
    if (!target || pending || unavailable || changed || error) return;
    setPending(true);
    try {
      await onClear(target.logEpoch, target.seq);
      setTarget(null);
    } catch (cause) {
      setError(
        formatUserFacingError(
          cause,
          zh
            ? "未能确认清空，请返回查看当前讨论。"
            : "Could not confirm the result. Return to the discussion to review it.",
        ),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (pending) return;
        if (!open) {
          setTarget(null);
          setError("");
        } else if (!unavailable) {
          setTarget({ logEpoch: snapshot.logEpoch, seq: snapshot.seq });
        }
      }}
    >
      <ControlHintTooltip title={label}>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-disabled={unavailable}
            className="text-foreground-subtle hover:text-destructive aria-disabled:opacity-50"
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </AlertDialogTrigger>
      </ControlHintTooltip>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {zh ? "清空这场讨论的聊天记录？" : "Clear this discussion’s chat history?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {zh
              ? "所有参与者都会回到讨论的初始页面。文件和业务记录会保留。"
              : "Everyone will return to the start of this discussion. Files and business records will be kept."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!pending && (changed || error) && (
          <p role="alert" className="text-ui-sm text-destructive">
            {changed ? updated : error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {changed || error ? (zh ? "返回讨论" : "Back to discussion") : zh ? "取消" : "Cancel"}
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={pending || unavailable || changed || Boolean(error)}
            onClick={() => void clear()}
          >
            {pending ? (zh ? "正在清空…" : "Clearing…") : label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
