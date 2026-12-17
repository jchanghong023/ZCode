import { useState } from "react";
import { ChevronDown, Folders, MessageCircle, MessagesSquare, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import aireqMarkUrl from "@/assets/aireq-mark.png";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useAIReq } from "../AIReqContext.js";
import { type AIReqMainView } from "../contract.js";
import { AIReqRecentDiscussions } from "./AIReqRecentDiscussions.js";

export function AIReqTopNavigation({
  overviewReleaseId,
  hasFreeDiscussion,
}: {
  overviewReleaseId?: string;
  hasFreeDiscussion: boolean;
}) {
  const ai = useAIReq()!;
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const selected = ai.mainView === "chat" ? "proposals" : ai.mainView;
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const permissionsSelected = selected === "roles" || selected === "allowlist";
  const projectId = ai.selection.projectId ?? ai.view?.projects[0]?.id;
  function go(view: AIReqMainView) {
    if (
      view === "proposals" &&
      projectId &&
      (ai.mainView === "projectProgress" || !ai.selection.projectId)
    ) {
      ai.openProject(projectId, ai.mainView === "projectProgress" ? overviewReleaseId : undefined);
    } else {
      ai.navigate(() => ai.setMainView(view));
    }
  }
  function page(view: AIReqMainView, label: string, Icon: typeof Folders) {
    return (
      <Button
        type="button"
        size="lg"
        variant="ghost"
        data-aireq-motion-nav=""
        data-aireq-nav-selected={selected === view ? "" : undefined}
        // 进入讨论时这里只标示所属分区，当前页面由最近讨论中的具体条目标记。
        aria-current={ai.mainView === view ? "page" : undefined}
        disabled={
          view === "proposals" &&
          (!projectId || (ai.mainView === "projectProgress" && !ai.selectionReady))
        }
        onClick={() => go(view)}
        className="h-9 gap-1 px-1.5 xl:gap-2 xl:px-3 text-foreground-subtle focus-visible:border-input-border-focused data-aireq-nav-selected:bg-selected data-aireq-nav-selected:font-semibold data-aireq-nav-selected:text-foreground"
      >
        <Icon aria-hidden="true" className="size-4" />
        <span data-aireq-motion-label="">{label}</span>
      </Button>
    );
  }
  return (
    <>
      <div className="mr-1 flex shrink-0 items-center gap-2 pr-2 border-r border-border xl:mr-2 xl:pr-4">
        <img src={aireqMarkUrl} alt="" draggable={false} className="size-7 object-contain" />
        <span className="font-semibold text-ui-lg">{zh ? "AI 需求协作" : "AI Requirements"}</span>
      </div>
      {page("projectProgress", zh ? "项目总览" : "Project overview", Folders)}
      {page("proposals", zh ? "需求共创" : "Co-creation", MessagesSquare)}
      <AIReqRecentDiscussions key={JSON.stringify([ai.mainView, ai.settingsOpen, ai.selection])} />
      {hasFreeDiscussion &&
        page("freeDiscussion", zh ? "自由讨论" : "Free discussion", MessageCircle)}
      <div className="ml-auto shrink-0 border-r border-border pr-1 xl:pr-2">
        <DropdownMenu modal={false} open={permissionsOpen} onOpenChange={setPermissionsOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="lg"
              variant="ghost"
              data-aireq-motion-nav=""
              data-aireq-nav-selected={permissionsSelected ? "" : undefined}
              // 菜单展开时由具体页面项标记当前位置，触发器只保留视觉选中。
              aria-current={permissionsSelected && !permissionsOpen ? "page" : undefined}
              className="h-9 gap-1.5 px-2 text-foreground-subtle data-aireq-nav-selected:bg-selected data-aireq-nav-selected:text-foreground"
            >
              <ShieldCheck aria-hidden="true" className="size-4" />
              <span data-aireq-motion-label="">{zh ? "权限管理" : "Permissions"}</span>
              <ChevronDown aria-hidden="true" className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" aria-label={zh ? "权限管理" : "Permissions"}>
            <DropdownMenuItem
              onSelect={() => go("roles")}
              aria-current={selected === "roles" ? "page" : undefined}
            >
              {zh ? "项目角色" : "Project roles"}
            </DropdownMenuItem>
            {ai.view?.roleAdministrator === true && (
              <DropdownMenuItem
                onSelect={() => go("allowlist")}
                aria-current={selected === "allowlist" ? "page" : undefined}
              >
                {zh ? "系统白名单" : "System allowlist"}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}
