import { DownloadIcon, FileIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function PublishedFileResult({
  file,
}: {
  file: { id: string; name: string; size: number };
}) {
  const { downloadPublishedFile } = usePlatform();
  const { intl, locale } = useZCodeIntl();

  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1">
      <FileIcon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-ui-base font-medium wrap-anywhere">{file.name}</div>
        <div className="text-ui-sm text-foreground-subtle tabular-nums">
          {file.size.toLocaleString(locale)} B
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        className="min-h-[var(--chat-touch-target)] min-w-[var(--chat-touch-target)]"
        onClick={() => {
          void downloadPublishedFile(file.id).catch(() => {
            toast(intl.formatMessage({ id: "chat.toolCall.publishedFile.openFailed" }), {
              variant: "warning",
            });
          });
        }}
      >
        <DownloadIcon aria-hidden="true" />
        {intl.formatMessage({ id: "chat.toolCall.publishedFile.download" })}
      </Button>
    </div>
  );
}
