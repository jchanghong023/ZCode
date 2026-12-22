import { X } from "lucide-react";
import { Button } from "@zcode/ui/button";

export function ChatLocalResult({
  result,
  focusSelectorOnDismiss,
  onDismiss,
}: {
  result: { name: string; output: string };
  focusSelectorOnDismiss: string;
  onDismiss: () => void;
}) {
  return (
    <div className="chat-dock-notice flex items-start justify-between gap-2">
      <div className="min-w-0" role="status">
        <strong>/{result.name}</strong>
        <div className="local-command-output">{result.output}</div>
      </div>
      {result.name === "session" && (
        <Button
          type="button"
          size="icon-lg"
          variant="ghost"
          className="chat-local-command-dismiss"
          aria-label="关闭会话查询结果"
          onClick={(event) => {
            // 键盘关闭后继续编辑；指针操作不抢焦点。
            if (event.detail === 0) {
              event.currentTarget
                .closest(".chat-main")
                ?.querySelector<HTMLElement>(focusSelectorOnDismiss)
                ?.focus();
            }
            onDismiss();
          }}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
