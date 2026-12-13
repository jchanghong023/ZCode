import { usePlatform } from "@/hooks/usePlatform.js";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";

export function ToolDetailSection({
  label,
  value,
  children,
}: {
  label: string;
  value?: string;
  children: ReactNode;
}) {
  const { writeClipboardText } = usePlatform();
  const { intl } = useZCodeIntl();
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  // 失败状态必须记住失败的是哪个值：否则结果更新或值变 undefined 后，错误仍挂在新区块上，
  // 甚至没有复制按钮时留下一条孤儿错误。
  const [copyFailedValue, setCopyFailedValue] = useState<string | null>(null);
  const copied = value !== undefined && copiedValue === value;
  const copyFailed = value !== undefined && copyFailedValue === value;
  const copyLabel = intl.formatMessage({
    id: copied ? "chat.message.copy.copied" : "chat.message.copy",
  });
  return (
    <section
      data-fallback-section
      className="min-w-0 space-y-2 [&+section]:border-t [&+section]:border-border [&+section]:pt-3"
    >
      <header className="flex min-h-6 items-center justify-between gap-2 text-ui-sm text-foreground-subtle">
        <h4>{label}</h4>
        {value !== undefined ? (
          <Button
            variant="ghost"
            size="icon-md"
            aria-label={`${copyLabel} ${label}`}
            title={copyLabel}
            onClick={async () => {
              try {
                await writeClipboardText(value);
                setCopiedValue(value);
                setCopyFailedValue(null);
              } catch {
                setCopiedValue(null);
                setCopyFailedValue(value);
              }
            }}
          >
            {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </Button>
        ) : null}
      </header>
      {copyFailed ? (
        <p role="status" className="text-ui-sm text-destructive">
          {intl.formatMessage({ id: "chat.toolCall.fallback.copyFailed" })}
        </p>
      ) : null}
      <div
        data-fallback-scroll
        className="max-h-60 min-w-0 overflow-auto text-ui-base text-foreground-subtle"
      >
        {children}
      </div>
    </section>
  );
}
