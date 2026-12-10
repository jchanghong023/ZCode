import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { memo, useState, type ReactNode } from "react";
import { TID_LOGIN_TRIGGER, TID_TASK_SETTINGS_BUTTON } from "@zcode/shared/test-ids";
import { Avatar, AvatarFallback } from "@/components/ui/avatar.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { ChevronDown, Maximize, Settings, User, ZoomIn, ZoomOut } from "lucide-react";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatCommandShortcutLabel } from "@/lib/keyboardShortcuts.js";

interface WorkspaceSidebarFooterProps {
  onSettingsButtonClick?: () => void;
  settingsButtonMode?: "settings" | "back";
  className?: string;
  customMenuContent: ReactNode;
  profileLabel: ReactNode;
  profileAvatar?: ReactNode;
  profileDescription?: ReactNode;
  profileAriaLabel: string;
  compact?: boolean;
}

function WorkspaceSidebarFooterZoomMenu() {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ZoomIn className="size-4" />
        {intl.formatMessage({ id: "sidebar.settings.interfaceZoom" })}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48">
        <DropdownMenuItem onSelect={() => platform.changeInterfaceZoom("in")}>
          <ZoomIn className="size-4" />
          {intl.formatMessage({ id: "titleBar.menu.view.zoomIn" })}
          <DropdownMenuShortcut className="text-ui-sm text-foreground-subtle">
            {formatCommandShortcutLabel("+")}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => platform.changeInterfaceZoom("out")}>
          <ZoomOut className="size-4" />
          {intl.formatMessage({ id: "titleBar.menu.view.zoomOut" })}
          <DropdownMenuShortcut className="text-ui-sm text-foreground-subtle">
            {formatCommandShortcutLabel("-")}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => platform.changeInterfaceZoom("reset")}>
          <Maximize className="size-4" />
          {intl.formatMessage({ id: "titleBar.menu.view.actualSize" })}
          <DropdownMenuShortcut className="text-ui-sm text-foreground-subtle">
            {formatCommandShortcutLabel("0")}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export const WorkspaceSidebarFooter = memo(function WorkspaceSidebarFooterComponent({
  onSettingsButtonClick,
  settingsButtonMode = "settings",
  className,
  customMenuContent,
  profileLabel,
  profileAvatar,
  profileDescription,
  profileAriaLabel,
  compact = false,
}: WorkspaceSidebarFooterProps) {
  const { intl } = useZCodeIntl();
  const profileContent = (
    <>
      {profileAvatar ?? (
        <Avatar size="default">
          <AvatarFallback className="bg-background text-foreground">
            <User className="size-4" />
          </AvatarFallback>
        </Avatar>
      )}
      <div className={cn("min-w-0 flex-1 overflow-hidden text-left", compact && "sr-only")}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            data-aireq-control-label=""
            className="min-w-0 truncate text-ui-base font-semibold text-foreground"
          >
            {profileLabel}
          </span>
        </div>
        {profileDescription != null ? (
          <div className="truncate text-ui-xs text-foreground-subtle">{profileDescription}</div>
        ) : null}
      </div>
    </>
  );
  const settingsButtonLabel =
    settingsButtonMode === "back"
      ? intl.formatMessage({ id: "workspace.backToWorkspace" })
      : intl.formatMessage({ id: "settings.title" });
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileTrigger = (
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size="lg"
        className={cn(
          "min-w-0 flex-1 justify-start gap-2 overflow-hidden rounded-tl-2xl rounded-bl-2xl border-0 pl-0 focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:ring-inset aria-expanded:bg-hover",
          compact && "size-10 flex-none justify-center rounded-xl p-0",
        )}
        data-testid={TID_LOGIN_TRIGGER}
        aria-label={profileAriaLabel}
      >
        {profileContent}
        {!compact && <ChevronDown aria-hidden="true" className="size-3.5 text-foreground-subtle" />}
      </Button>
    </DropdownMenuTrigger>
  );
  return (
    // footer 被 Settings 复用，页面专属边距由调用方传入，避免修改共享默认样式。
    <footer
      className={cn(
        "flex shrink-0 flex-col gap-2.5 px-4 pt-2 pb-4",
        compact && "items-center px-2",
        className,
      )}
    >
      <div className={cn("flex min-w-0 gap-2", compact && "flex-col items-center gap-1")}>
        <DropdownMenu open={profileMenuOpen} onOpenChange={setProfileMenuOpen}>
          {/* 保留统一的账户菜单入口；紧凑侧栏还需在键盘聚焦时显示名称。 */}
          {compact ? (
            <ControlHintTooltip title={profileAriaLabel} side="right">
              {profileTrigger}
            </ControlHintTooltip>
          ) : (
            profileTrigger
          )}
          {/* Bugfix: 菜单内容保持挂载，避免每次点击头像菜单都重建 footer 内部状态。 */}
          <DropdownMenuContent
            align="start"
            className="w-max min-w-50 max-w-[calc(100vw-2rem)]"
            forceMount
          >
            {customMenuContent}
            <WorkspaceSidebarFooterZoomMenu />
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex shrink-0 items-center gap-1.5">
          <ControlHintTooltip title={settingsButtonLabel}>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              data-testid={TID_TASK_SETTINGS_BUTTON}
              aria-label={settingsButtonLabel}
              disabled={!onSettingsButtonClick}
              onClick={onSettingsButtonClick}
            >
              <Settings className="size-4" />
            </Button>
          </ControlHintTooltip>
        </div>
      </div>
    </footer>
  );
});
