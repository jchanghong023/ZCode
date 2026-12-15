import { Check, ChevronDown, Folder } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@zcode/ui/button";
import { Input } from "@zcode/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@zcode/ui/web-chat-view";

function focusPathField(field: HTMLInputElement | null) {
  field?.focus();
}

export function ChatProjectPicker({
  directory,
  projectPaths,
  onSelect,
}: {
  directory: string;
  projectPaths: readonly string[];
  onSelect: (directory: string) => void;
}) {
  const [popup, setPopup] = useState<{ boundary: Element | null | undefined } | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreTriggerFocus = useRef(false);

  function select(next: string) {
    restoreTriggerFocus.current = true;
    onSelect(next);
    setPopup(null);
  }

  return (
    <Popover
      open={popup !== null}
      onOpenChange={(next) => {
        if (!next) {
          setPopup(null);
          return;
        }
        setPath(null);
        restoreTriggerFocus.current = false;
        // 窄屏侧栏在安全区内；Portal 里的弹层也以它为碰撞边界。
        setPopup({ boundary: triggerRef.current?.closest(".chat-sidebar") });
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="sm"
          className="chat-project-trigger max-w-full gap-1.5"
          aria-label={directory === "." ? "选择项目" : `选择项目：${directory}`}
          title={directory === "." ? undefined : directory}
        >
          <Folder aria-hidden="true" />
          <span className="chat-path truncate">
            <bdi dir="ltr">{directory === "." ? "选择项目" : directory}</bdi>
          </span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionBoundary={popup?.boundary}
        aria-label="选择项目"
        onEscapeKeyDown={() => {
          restoreTriggerFocus.current = true;
        }}
        onPointerDownOutside={() => {
          restoreTriggerFocus.current = false;
        }}
        onCloseAutoFocus={(event) => {
          if (!restoreTriggerFocus.current) return;
          restoreTriggerFocus.current = false;
          event.preventDefault();
          const trigger = triggerRef.current;
          if (!trigger?.isConnected || trigger.disabled) return;
          // 手动步骤卸载可能让焦点落到 body；如果焦点已去了别的控件，不抢回来。
          const { activeElement, body } = trigger.ownerDocument;
          if (
            activeElement === body ||
            (event.target instanceof HTMLElement && event.target.contains(activeElement))
          ) {
            trigger.focus({ preventScroll: true });
          }
        }}
        className="chat-project-popover max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) gap-1 overflow-y-auto"
      >
        {path === null ? (
          <>
            {projectPaths.map((projectPath) => (
              <Button
                key={projectPath}
                type="button"
                variant="ghost"
                size="sm"
                className="w-full shrink-0 justify-start"
                title={projectPath === "." ? undefined : projectPath}
                aria-pressed={directory === projectPath}
                onClick={() => select(projectPath)}
              >
                <Folder aria-hidden="true" />
                <span className="chat-path min-w-0 flex-1 truncate text-left">
                  <bdi dir="ltr">{projectPath === "." ? "默认工作目录" : projectPath}</bdi>
                </span>
                {directory === projectPath && <Check aria-hidden="true" />}
              </Button>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full shrink-0 justify-start"
              onClick={() => setPath(directory === "." ? "" : directory)}
            >
              选择其他目录…
            </Button>
          </>
        ) : (
          <div className="min-w-0 space-y-1.5">
            <form
              className="flex shrink-0 gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                const selected = path.trim();
                if (selected) select(selected);
              }}
            >
              <Input
                ref={focusPathField}
                className="max-md:text-ui-lg"
                aria-label="工作目录路径"
                placeholder="输入目录路径"
                spellCheck={false}
                value={path}
                onChange={(event) => setPath(event.target.value)}
              />
              <Button type="submit" className="shrink-0" disabled={!path.trim()}>
                应用
              </Button>
            </form>
            <div className="chat-project-manual-actions hidden">
              <p className="chat-project-hint">
                输入工作目录路径，支持默认工作目录下的相对目录或绝对目录。
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="chat-project-cancel w-full"
                onClick={() => {
                  restoreTriggerFocus.current = true;
                  setPopup(null);
                }}
              >
                取消
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
