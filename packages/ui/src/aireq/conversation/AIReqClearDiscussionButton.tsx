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

  async function clear() {
    if (!target || pending) return;
    setPending(true);
    setError("");
    try {
      await onClear(target.logEpoch, target.seq);
      setTarget(null);
    } catch (cause) {
      setError(
        formatUserFacingError(
          cause,
          zh ? "清空失败，请重试。" : "Could not clear the history. Try again.",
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
        {error && (
          <p role="alert" className="text-ui-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => void clear()}
          >
            {pending ? (zh ? "正在清空…" : "Clearing…") : label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
