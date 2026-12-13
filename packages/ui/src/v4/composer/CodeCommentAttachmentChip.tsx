import { Code2Icon, MessageSquareTextIcon } from "lucide-react";
import type { AttachmentHoverCardContentProps } from "@/components/ai-elements/attachments.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { CodeCommentComposerAttachment } from "@/lib/codeCommentContext.js";
import { ContextAttachmentPill } from "@/v4/composer/ContextAttachmentPill.js";

function getContextKey(comment: CodeCommentComposerAttachment) {
  return `${comment.workspaceIdentity?.trim() || comment.workspacePath}\0${comment.id}`;
}

export function CodeCommentAttachmentChip({
  comments,
  contentAlign = "start",
}: {
  comments: readonly CodeCommentComposerAttachment[];
  contentAlign?: AttachmentHoverCardContentProps["align"];
}) {
  const { intl } = useZCodeIntl();
  if (comments.length === 0) return null;

  const label = intl.formatMessage(
    {
      id: comments.length === 1 ? "chat.codeComments.one" : "chat.codeComments.many",
    },
    { count: String(comments.length) },
  );

  return (
    <ContextAttachmentPill
      contentAlign={contentAlign}
      icon={<MessageSquareTextIcon className="size-4 shrink-0 text-foreground-subtle" />}
      label={label}
    >
      {comments.map((comment) => {
        const lineLabel =
          comment.startLine === comment.endLine
            ? `L${comment.startLine}`
            : `L${comment.startLine}-L${comment.endLine}`;
        return (
          <div
            key={getContextKey(comment)}
            className="flex min-h-7 cursor-default gap-2 rounded-lg px-2 py-1 text-ui-base/relaxed text-foreground hover:bg-menu-hover"
          >
            <Code2Icon className="mt-1 size-4 shrink-0 text-foreground-subtle" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{comment.sourceTitle}</span>
                <span className="shrink-0 font-mono text-ui-base text-foreground-subtle">
                  {lineLabel}
                </span>
              </div>
              <div className="truncate font-mono text-ui-base text-foreground-subtlest">
                {comment.sourcePath ?? comment.sourceTitle}
              </div>
              {comment.comment.trim() ? (
                <div className="line-clamp-2 text-ui-base/relaxed text-foreground-subtle">
                  {comment.comment}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </ContextAttachmentPill>
  );
}
