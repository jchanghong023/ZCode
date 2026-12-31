import { useState } from "react";
import { DownloadIcon, FileIcon, ImageOffIcon } from "lucide-react";
import type { PublishedImageMediaType } from "@zcode/shared/zcode-protocol-v4";
import { TimelineImagePreviewDialog } from "@/components/ai-elements/timeline-image-preview.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function PublishedFileResult({
  file,
}: {
  file: { id: string; name: string; size: number; mediaType?: PublishedImageMediaType };
}) {
  const platform = usePlatform();
  const { intl, locale } = useZCodeIntl();
  const [failedPreviewSrc, setFailedPreviewSrc] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewSrc = file.mediaType ? platform.publishedFilePreviewUrl?.(file.id) : undefined;
  const previewFailed = previewSrc !== undefined && failedPreviewSrc === previewSrc;
  const download = () => {
    void platform.downloadPublishedFile(file.id).catch(() => {
      toast(intl.formatMessage({ id: "chat.toolCall.publishedFile.openFailed" }), {
        variant: "warning",
      });
    });
  };
  const details = (
    <>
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
        onClick={download}
      >
        <DownloadIcon aria-hidden="true" />
        {intl.formatMessage({ id: "chat.toolCall.publishedFile.download" })}
      </Button>
    </>
  );

  if (previewSrc === undefined) {
    return (
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1">
        <FileIcon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
        {details}
      </div>
    );
  }

  return (
    <>
      <div className="flex w-fit max-w-full flex-col overflow-hidden rounded-lg border border-border">
        {previewFailed ? (
          <div className="flex min-w-0 items-center gap-2 border-b border-border bg-surface px-2 py-2 text-ui-sm text-foreground-subtle">
            <ImageOffIcon aria-hidden="true" className="size-4 shrink-0" />
            <span>{intl.formatMessage({ id: "codeViewer.imageUnavailable" })}</span>
          </div>
        ) : (
          <button
            type="button"
            aria-label={`${intl.formatMessage({ id: "chat.attachments.preview.open" })}: ${file.name}`}
            aria-haspopup="dialog"
            className="flex min-h-[var(--chat-touch-target)] min-w-[var(--chat-touch-target)] w-fit max-w-full cursor-zoom-in items-center justify-center overflow-hidden border-b border-border bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setPreviewOpen(true)}
          >
            <img
              className="block h-auto max-h-80 w-auto max-w-full object-contain"
              src={previewSrc}
              alt={file.name}
              loading="lazy"
              decoding="async"
              onError={() => setFailedPreviewSrc(previewSrc)}
            />
          </button>
        )}
        <div className="flex min-w-0 items-center gap-2 px-2 py-1">{details}</div>
      </div>
      {previewFailed ? null : (
        <TimelineImagePreviewDialog
          initialIndex={0}
          items={[{ alt: file.name, filename: file.name, mediaType: file.mediaType, src: previewSrc }]}
          onOpenChange={setPreviewOpen}
          open={previewOpen}
        />
      )}
    </>
  );
}
