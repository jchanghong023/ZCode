import { useEffect, useRef } from "react";
import { ChevronDown, History } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useAIReq } from "../AIReqContext.js";
import { useRecentDiscussions } from "./useRecentDiscussions.js";

function activityLabel(elapsed: number, zh: boolean) {
  const minutes = Math.max(0, Math.floor(elapsed / 60_000));
  if (minutes === 0) return zh ? "刚刚" : "Just now";
  const [value, unit, unitZh] =
    minutes < 60
      ? ([minutes, "minute", "分钟"] as const)
      : minutes < 1440
        ? ([Math.floor(minutes / 60), "hour", "小时"] as const)
        : ([Math.floor(minutes / 1440), "day", "天"] as const);
  return zh ? `${value} ${unitZh}前` : new Intl.RelativeTimeFormat("en").format(-value, unit);
}

export function AIReqRecentDiscussions() {
  const { locale } = useZCodeIntl();
  const ai = useAIReq()!;
  const { open, list, onOpenChange, retry } = useRecentDiscussions();
  const menuRef = useRef<HTMLDivElement>(null);
  const focusFirstOnLoad = useRef(false);

  useEffect(() => {
    if (!open || list.state !== "ready" || !focusFirstOnLoad.current) return;
    focusFirstOnLoad.current = false;
    const menu = menuRef.current;
    // 键盘打开时条目尚未挂载，Radix 只能先聚焦容器。首批结果到达后接续这一次焦点进入。
    if (menu && menu.ownerDocument.activeElement === menu) {
      menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
  }, [open, list.state]);

  const zh = locale === "zh-CN";
  const label = zh ? "最近讨论" : "Recent discussions";
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (!next) focusFirstOnLoad.current = false;
        onOpenChange(next);
      }}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          onKeyDown={(event) => {
            if (open) return;
            if (event.key === "ArrowUp") {
              // Radix 的菜单触发器只处理 Enter／空格／ArrowDown，上方向键需要自行打开并接续首条聚焦。
              event.preventDefault();
              focusFirstOnLoad.current = true;
              onOpenChange(true);
            } else if (["Enter", " ", "ArrowDown"].includes(event.key)) {
              focusFirstOnLoad.current = true;
            }
          }}
          onPointerDown={() => {
            focusFirstOnLoad.current = false;
          }}
          size="lg"
          variant="ghost"
          className="h-9 shrink-0 gap-1.5 px-2 text-foreground-subtle focus-visible:border-input-border-focused data-[state=open]:bg-hover data-[state=open]:text-foreground xl:gap-2 xl:px-3"
        >
          <History aria-hidden="true" className="hidden size-4 xl:block" />
          {label}
          <ChevronDown aria-hidden="true" className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={menuRef}
        aria-label={label}
        sideOffset={6}
        className="w-[25rem] max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))]"
      >
        <p className="px-3 py-1.5 text-ui-sm text-foreground-subtle">
          {zh ? "跨项目讨论" : "Discussions across projects"}
        </p>
        {list.state === "loading" ? (
          <p role="status" className="px-3 py-4 text-ui-sm text-foreground-subtle">
            {zh ? "正在读取最近讨论…" : "Loading recent discussions…"}
          </p>
        ) : list.state === "error" ? (
          <DropdownMenuItem
            aria-disabled={list.retrying}
            onSelect={(event) => {
              event.preventDefault();
              retry();
            }}
          >
            {list.retrying
              ? zh
                ? "正在重试…"
                : "Retrying…"
              : zh
                ? "最近讨论读取失败，重试"
                : "Could not load discussions. Retry"}
          </DropdownMenuItem>
        ) : list.entries.length === 0 ? (
          <p className="px-3 py-4 text-ui-sm text-foreground-subtle">
            {zh
              ? "在需求共创发起讨论后，可从这里继续。"
              : "Start a discussion in Co-creation to resume it here."}
          </p>
        ) : (
          list.entries.map((entry) => {
            const phase =
              entry.phase === "requirements"
                ? zh
                  ? "需求讨论"
                  : "Requirements"
                : zh
                  ? "方案讨论"
                  : "Solution";
            // 无 Agent 的分享链接由服务端选阶段；只标记当前目标已读到的会话。
            const current =
              ai.mainView === "chat" &&
              ai.selectionReady &&
              ai.selection.projectId === entry.projectId &&
              ai.selection.irId === entry.irId &&
              ai.session?.phase === entry.phase;
            return (
              <DropdownMenuItem
                key={JSON.stringify([entry.projectId, entry.irId, entry.phase])}
                aria-current={current ? "page" : undefined}
                textValue={entry.title}
                className="min-w-0 cursor-pointer items-start justify-between gap-3 px-3 py-2.5 aria-[current=page]:bg-selected aria-[current=page]:data-[highlighted]:bg-hover"
                onSelect={() =>
                  ai.openRecentDiscussion({
                    projectId: entry.projectId,
                    irId: entry.irId,
                    releaseId: entry.releaseId || undefined,
                    discussionPhase: entry.phase,
                  })
                }
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="line-clamp-2 wrap-anywhere font-medium" title={entry.title}>
                    {entry.title}
                  </span>
                  <span className="flex min-w-0 flex-wrap gap-x-1.5 text-ui-sm text-foreground-subtle">
                    <span className="min-w-0 truncate" title={entry.projectName}>
                      {entry.projectName}
                    </span>
                    <span>{phase}</span>
                    <span className="font-mono">{entry.irId}</span>
                    {current && (
                      <span className="font-medium text-foreground">
                        {zh ? "当前讨论" : "Current discussion"}
                      </span>
                    )}
                    {entry.participated && (
                      <span className="font-medium text-foreground">
                        {zh ? "我参与过" : "Participated"}
                      </span>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-0.5 whitespace-nowrap text-ui-sm text-foreground-subtle tabular-nums">
                  {entry.running && (
                    <span className="flex items-center gap-1.5 font-medium text-foreground">
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                      {zh ? "正在处理" : "In progress"}
                    </span>
                  )}
                  <time dateTime={new Date(entry.lastActivityAt).toISOString()}>
                    {activityLabel(list.asOf - entry.lastActivityAt, zh)}
                  </time>
                </span>
              </DropdownMenuItem>
            );
          })
        )}
        {list.state === "ready" && list.refresh && (
          <div className="mt-1 border-t border-border pt-1">
            <p role="status" className="px-3 py-1.5 text-ui-sm text-foreground-subtle">
              {list.refresh === "retrying"
                ? zh
                  ? "正在重试…"
                  : "Retrying…"
                : zh
                  ? "刷新失败。"
                  : "Refresh failed. "}
              {zh ? "上次更新 " : "Last updated "}
              <time dateTime={new Date(list.asOf).toISOString()}>
                {new Date(list.asOf).toLocaleTimeString(locale)}
              </time>
            </p>
            <DropdownMenuItem
              aria-disabled={list.refresh === "retrying"}
              onSelect={(event) => {
                event.preventDefault();
                if (list.refresh === "failed") retry();
              }}
            >
              {zh ? "重试刷新" : "Retry refresh"}
            </DropdownMenuItem>
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
