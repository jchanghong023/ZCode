import { ChevronDown, Folder } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@zcode/ui/web-chat-view";

export function ChatDirectory({ directory, draft }: { directory: string; draft: boolean }) {
  const isDefault = directory === ".";
  const label = draft ? (directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory) : directory;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="workspace-chip" aria-label="查看工作目录">
          <Folder size={15} aria-hidden="true" />
          <span className="chat-path">
            <bdi dir="ltr">{isDefault ? "默认目录" : label}</bdi>
          </span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        aria-label="当前工作目录"
        className="max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-2rem)] overflow-y-auto break-all"
      >
        {isDefault ? "默认目录（服务端工作目录根）" : directory}
      </PopoverContent>
    </Popover>
  );
}
