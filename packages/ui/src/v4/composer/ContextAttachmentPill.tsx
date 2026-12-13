import type { HTMLAttributes, ReactNode } from "react";
import { XIcon } from "lucide-react";
import {
  AttachmentHoverCard,
  AttachmentHoverCardContent,
  AttachmentHoverCardTrigger,
  type AttachmentHoverCardContentProps,
} from "@/components/ai-elements/attachments.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";

const pillClassName =
  "flex h-8 max-w-full items-center rounded-full bg-surface text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover";
const contentClassName =
  "w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-tooltip p-1 text-tooltip-foreground shadow-md ring-0";

export type ContextAttachmentPillProps = {
  children: ReactNode;
  contentAlign?: AttachmentHoverCardContentProps["align"];
  icon: ReactNode;
  /** 详情中包含可操作控件时，不能用禁止内容获得 Tab 焦点的 HoverCard。 */
  interactive?: boolean;
  label: string;
  triggerProps?: Omit<HTMLAttributes<HTMLDivElement>, "children"> &
    Partial<Record<`data-${string}`, string | number>>;
} &
  // 历史引用不提供移除操作，也无需构造仅用于移除按钮的无障碍名称。
  (
    | { onRemoveAll?: undefined; removeLabel?: undefined }
    | { onRemoveAll?: () => void; removeLabel: string }
  );

/**
 * 上下文附件共享同一个 pill 与详情浮层外壳，避免各类型复制布局和交互样式。
 * 详情挂载到 Portal，消息附件容器中只留下一个 pill 节点。
 */
export function ContextAttachmentPill({
  children,
  contentAlign = "start",
  icon,
  interactive,
  label,
  onRemoveAll,
  removeLabel,
  triggerProps,
}: ContextAttachmentPillProps) {
  const title = (
    <span className="flex min-w-0 items-center gap-1.5">
      {icon}
      <span className="truncate">{label}</span>
    </span>
  );
  const details = <div className="max-h-64 overflow-y-auto">{children}</div>;

  if (interactive || onRemoveAll) {
    return (
      <Popover>
        {/* HoverCard 会阻止触屏点击并移除详情操作的 Tab 焦点；可操作引用用显式弹层。 */}
        <PopoverAnchor asChild>
          <div {...triggerProps} className={cn(pillClassName, onRemoveAll && "pr-1")}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="h-8 min-w-0 shrink cursor-pointer justify-start rounded-full pl-3"
                aria-label={label}
              >
                {title}
              </Button>
            </PopoverTrigger>
            {onRemoveAll ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="rounded-full text-foreground-subtle"
                aria-label={removeLabel}
                title={removeLabel}
                onClick={onRemoveAll}
              >
                <XIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </PopoverAnchor>
        <PopoverContent
          align={contentAlign}
          side="top"
          aria-label={label}
          className={contentClassName}
        >
          {details}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <AttachmentHoverCard>
      <AttachmentHoverCardTrigger asChild>
        <div
          {...triggerProps}
          aria-label={label}
          className={cn(
            pillClassName,
            "cursor-pointer px-3 select-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
          )}
          role="button"
          tabIndex={0}
        >
          {title}
        </div>
      </AttachmentHoverCardTrigger>
      <AttachmentHoverCardContent align={contentAlign} side="top" className={contentClassName}>
        {details}
      </AttachmentHoverCardContent>
    </AttachmentHoverCard>
  );
}
