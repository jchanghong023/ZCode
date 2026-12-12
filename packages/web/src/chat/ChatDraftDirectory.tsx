import { Folder } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@zcode/ui/web-chat-view";

export function ChatDraftDirectory({ directory }: { directory: string }) {
  const isDefault = directory === ".";
  const label = isDefault ? "默认目录" : (directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="workspace-chip draft-workspace-chip" aria-label="查看工作目录">
          <Folder size={15} aria-hidden="true" />
          <span>{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        aria-label="当前工作目录"
        className="max-w-[calc(100vw-2rem)] break-all"
      >
        {isDefault ? "默认目录（服务端工作目录根）" : directory}
      </PopoverContent>
    </Popover>
  );
}
