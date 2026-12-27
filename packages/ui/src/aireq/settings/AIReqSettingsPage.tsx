import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Bot, Folders, Palette, HelpCircle } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { AppearanceSectionContent } from "@/settingsCodePreview.js";
import { useZCodeStore } from "@/store/StoreProvider.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  SETTINGS_FRAME_CONTENT_CLASSNAME,
  SettingsPageFrame,
  SettingsSidebarButton,
} from "@/settings/SettingsPageParts.js";
import {
  SettingsSearch,
  SettingsSearchTargetContext,
  type SettingsSearchId,
  type SettingsSearchSection,
} from "@/settings-search/index.js";
import { SETTINGS_SECTIONS, type SettingsSectionId } from "@/lib/settingsNavigation.js";
import { AIREQ_PAGE_TITLE_CLASSNAME } from "../shell/pageLayout.js";
import { AIReqPersonalizationSettings } from "./AIReqPersonalizationSettings.js";
import { AIReqTeamModelSettings } from "./AIReqTeamModelSettings.js";
import { useAIReq } from "../AIReqContext.js";
import { useAIReqDataSource } from "../data-source.js";
import { AIReqProjectSettings } from "./AIReqProjectSettings.js";
import { AIReqSettingsTarget } from "./AIReqSettingsTarget.js";
import type { AIReqSettingsDraftActions } from "../contract.js";

export const AIREQ_SETTINGS_MAIN_ID = "aireq-settings-main";

type AIReqNavigationGuard = (navigate: () => void) => void;
const sectionDisplay = {
  appearance: { zh: "外观", en: "Appearance", icon: Palette },
  projects: { zh: "项目配置", en: "Project configuration", icon: Folders },
  personalization: { zh: "AI 配置", en: "AI configuration", icon: Bot },
} satisfies Record<SettingsSectionId, { zh: string; en: string; icon: typeof Palette }>;

function Appearance() {
  const theme = useZCodeStore((s) => s.theme);
  const setTheme = useZCodeStore((s) => s.setTheme);
  const codePreviewSettings = useZCodeStore((s) => s.codePreviewSettings);
  const setCodePreviewSettings = useZCodeStore((s) => s.setCodePreviewSettings);
  const uiFontSizePx = useZCodeStore((s) => s.uiFontSizePx);
  const setUiFontSizePx = useZCodeStore((s) => s.setUiFontSizePx);
  return (
    <AppearanceSectionContent
      {...{
        theme,
        setTheme,
        codePreviewSettings,
        setCodePreviewSettings,
        uiFontSizePx,
        setUiFontSizePx,
      }}
    />
  );
}

export function AIReqSettingsPage({
  active,
  onClose,
  section,
  onSectionChange,
  onHelp,
  onNavigationGuardChange,
}: {
  active: boolean;
  onClose: () => void;
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
  onHelp: (returnFocusTo?: HTMLButtonElement | null) => void;
  onNavigationGuardChange?: (guard: AIReqNavigationGuard | null) => void;
}) {
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const showRepository = useAIReqDataSource().capabilities.canConfigureProjectRepository;
  const administrator = useAIReq()?.view?.roleAdministrator === true;
  const [isTeamSettings, setTeamSettings] = useState(false);
  const language = zh ? "zh" : "en";
  const aiSection = section === "personalization";
  const contentRef = useRef<HTMLElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  // 覆盖层打开会隐藏旧焦点；给键盘用户一个可见且可直接退出的位置。
  useLayoutEffect(() => {
    if (active) backButtonRef.current?.focus({ preventScroll: true });
  }, [active]);
  const searchSections = useMemo(() => {
    const items = {
      appearance: undefined,
      projects: [
        {
          id: "aireq.projects",
          label: showRepository
            ? zh
              ? "云龙项目和本地仓库配置"
              : "CloudDragon projects and local repository configuration"
            : zh
              ? "云龙项目和工作目录"
              : "CloudDragon projects and working directories",
          keywords: [
            "项目名称",
            "工作目录",
            "project",
            "working directory",
            ...(showRepository ? ["仓库", "远程仓库", "默认分支", "repository", "branch"] : []),
          ],
        },
      ],
      personalization: [
        {
          id: "aireq.instructions.agent",
          label: zh ? "选择 Agent" : "Select Agent",
          keywords: ["角色", "选择智能体", "agent", "role"],
        },
        {
          id: "aireq.instructions.prompt",
          label: zh ? "追加指令" : "Additional instructions",
          keywords: ["共享指令", "Agent 指令", "提示词", "系统提示词", "prompt", "instructions"],
        },
        ...(administrator
          ? [
              {
                id: "aireq.team-models" as const,
                label: zh ? "团队模型" : "Team models",
                keywords: ["默认模型", "OMP", "default model"],
              },
            ]
          : []),
      ],
    } as const satisfies Record<SettingsSectionId, SettingsSearchSection["items"]>;
    return SETTINGS_SECTIONS.map((id) => ({
      id,
      label: sectionDisplay[id][language],
      items: items[id],
    }));
  }, [administrator, language, zh, showRepository]);
  useLayoutEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [section]);
  const action = useRef<AIReqSettingsDraftActions | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const returnFocus = useRef<{ target: HTMLElement; preventScroll: boolean } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [canSave, setCanSave] = useState(false);
  const [canDiscard, setCanDiscard] = useState(true);
  const [saveBlockedReason, setSaveBlockedReason] = useState<string>();
  const [error, setError] = useState("");
  const [searchTarget, setSearchTarget] = useState<{ id: SettingsSearchId } | null>(null);
  useLayoutEffect(() => {
    if (active) return;
    // 离开设置后旧搜索定位已消费；重进设置不能重放滚动、聚焦或高亮。
    setSearchTarget(null);
  }, [active]);
  const updateActions = useCallback((next: AIReqSettingsDraftActions | null) => {
    action.current = next;
    setCanSave(next?.canSave !== false);
    setCanDiscard(next?.canDiscard !== false);
    setSaveBlockedReason(next?.saveBlockedReason);
  }, []);
  const guard = useCallback<AIReqNavigationGuard>((navigate) => {
    if (pending.current || busyRef.current || action.current?.canDiscard === false) return;
    if (!action.current) {
      navigate();
      return;
    }
    pending.current = navigate;
    returnFocus.current =
      document.activeElement instanceof HTMLElement
        ? { target: document.activeElement, preventScroll: true }
        : null;
    setError("");
    setConfirm(true);
  }, []);
  useEffect(() => {
    if (!active) return;
    onNavigationGuardChange?.(guard);
    return () => onNavigationGuardChange?.(null);
  }, [active, guard, onNavigationGuardChange]);
  const finish = useCallback(() => {
    const next = pending.current;
    pending.current = null;
    action.current = null;
    // 已接纳的导航由目标页面或 Shell 恢复最终焦点，不能再被原入口抢回。
    returnFocus.current = null;
    setConfirm(false);
    next?.();
  }, []);
  const focusInvalidProjectField = useCallback((field: HTMLInputElement) => {
    if (!pending.current) {
      field.focus();
      return;
    }
    // 离开确认会锁住焦点；先取消本次导航，再把焦点交给底层表单的无效输入。
    pending.current = null;
    returnFocus.current = { target: field, preventScroll: false };
    setConfirm(false);
  }, []);
  // 快捷键曾绕过门禁结算；所有入口共用保存动作与同步忙锁，成功后仅消费一次 pending。
  const save = useCallback(async () => {
    const current = action.current;
    if (busyRef.current || current?.canSave === false) return;
    // 说明自动保存可能在确认框打开后完成；已无脏动作时直接结算原导航。
    if (!current) {
      if (pending.current) finish();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (await current.save()) {
        if (pending.current) finish();
      } else if (pending.current) {
        setError("保存失败，请检查当前权限、大小限制或连接状态后重试。");
      }
    } catch (cause) {
      setError(formatUserFacingError(cause, "保存失败，请检查输入或连接状态后重试。"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [finish]);
  useEffect(() => {
    if (!active) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!action.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const saveShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      void save();
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("keydown", saveShortcut);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("keydown", saveShortcut);
    };
  }, [active, save]);
  const navigate = (next: SettingsSectionId) => {
    if (next === section) return;
    guard(() => {
      // 旧搜索目标不能跨分区保留，否则返回外观时重新挂载会再次抢焦点。
      setSearchTarget(null);
      onSectionChange(next);
    });
  };
  return (
    <SettingsSearchTargetContext.Provider value={searchTarget}>
      {/* 固定窄栏和纵向按钮导致设置导航偏离 base；复用共享框架与导航控件恢复原有布局。 */}
      <SettingsPageFrame
        rootProps={{
          "data-testid": "aireq-settings",
          "data-active-section": section,
          // 只覆盖宽屏目录；内联列宽会压过共享框架的图标栏和紧凑布局。
          className: "lg:grid-cols-[256px_minmax(0,1fr)]",
        }}
        backButton={
          <Button
            ref={backButtonRef}
            type="button"
            variant="ghost"
            size="lg"
            aria-label={zh ? "返回工作区" : "Return to workspace"}
            className="m-1 w-[calc(100%-0.5rem)] justify-start gap-2 rounded-xl bg-surface px-1.5 text-remote-foreground-muted hover:bg-surface-hover hover:text-foreground max-lg:m-1 max-lg:size-10 max-lg:justify-center max-lg:px-0"
            onClick={() => guard(onClose)}
          >
            <ArrowLeft className="size-4" />
            <span className="max-lg:sr-only">{zh ? "返回工作区" : "Return to workspace"}</span>
          </Button>
        }
        search={
          <SettingsSearch
            sections={searchSections}
            active={active}
            onSelect={({ section: targetSection, setting }) => {
              // 搜索结果沿用同一分区标识和离开门禁，接纳后才更换分区及定位目标。
              guard(() => {
                onSectionChange(targetSection);
                setTeamSettings(setting === "aireq.team-models");
                setSearchTarget(setting ? { id: setting } : null);
              });
            }}
          />
        }
        navigationLabel={zh ? "设置分区" : "Settings categories"}
        navigation={
          <div className="flex flex-col gap-1 compact-web:w-max compact-web:flex-row">
            {searchSections.map(({ id, label }) => (
              <SettingsSidebarButton
                key={id}
                icon={sectionDisplay[id].icon}
                label={label}
                active={section === id}
                aria-current={section === id ? "page" : undefined}
                onClick={() => navigate(id)}
              >
                <span className="truncate text-ui-base text-foreground">{label}</span>
              </SettingsSidebarButton>
            ))}
          </div>
        }
        help={
          <Button
            variant="ghost"
            size="icon"
            aria-label="帮助"
            onClick={(event) => onHelp(event.currentTarget)}
          >
            <HelpCircle className="size-4" />
          </Button>
        }
      >
        <main
          ref={contentRef}
          id={AIREQ_SETTINGS_MAIN_ID}
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
        >
          <div className={`${SETTINGS_FRAME_CONTENT_CLASSNAME} flex min-w-0 flex-col gap-8`}>
            <h1 className={AIREQ_PAGE_TITLE_CLASSNAME}>{sectionDisplay[section][language]}</h1>
            {aiSection ? (
              <div className="mt-6 space-y-6">
                {administrator && (
                  <div
                    role="group"
                    aria-label={zh ? "AI 配置范围" : "AI configuration scope"}
                    className="flex flex-wrap gap-2"
                  >
                    <Button
                      type="button"
                      variant={isTeamSettings ? "ghost" : "secondary"}
                      aria-pressed={!isTeamSettings}
                      onClick={() => {
                        if (isTeamSettings)
                          guard(() => {
                            setSearchTarget(null);
                            setTeamSettings(false);
                          });
                      }}
                    >
                      {zh ? "Agent 指令" : "Agent instructions"}
                    </Button>
                    <Button
                      type="button"
                      variant={isTeamSettings ? "secondary" : "ghost"}
                      aria-pressed={isTeamSettings}
                      onClick={() => {
                        if (!isTeamSettings)
                          guard(() => {
                            setSearchTarget(null);
                            setTeamSettings(true);
                          });
                      }}
                    >
                      {zh ? "团队模型" : "Team models"}
                    </Button>
                  </div>
                )}
                {administrator && isTeamSettings ? (
                  active ? (
                    <AIReqTeamModelSettings onDraftActionsChange={updateActions} />
                  ) : null
                ) : (
                  <>
                    <h2 className="sr-only">{zh ? "Agent 指令" : "Agent instructions"}</h2>
                    <AIReqPersonalizationSettings
                      active={active}
                      onDraftActionsChange={updateActions}
                    />
                  </>
                )}
              </div>
            ) : (
              <div key={section} className="space-y-8">
                {section === "appearance" ? (
                  <Appearance />
                ) : (
                  <AIReqSettingsTarget id="aireq.projects" className="space-y-8">
                    <AIReqProjectSettings
                      guard={guard}
                      active={active}
                      onDraftActionsChange={updateActions}
                      onInvalidField={focusInvalidProjectField}
                    />
                  </AIReqSettingsTarget>
                )}
              </div>
            )}
          </div>
        </main>
      </SettingsPageFrame>
      <Dialog
        open={confirm}
        onOpenChange={(open) => {
          if (!open && !busy) {
            pending.current = null;
            setConfirm(false);
          }
        }}
      >
        <DialogContent
          className="max-w-md"
          showCloseButton={!busy}
          onCloseAutoFocus={(event) => {
            const focus = returnFocus.current;
            returnFocus.current = null;
            if (focus?.target.isConnected) {
              event.preventDefault();
              focus.target.focus({ preventScroll: focus.preventScroll });
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>保存更改？</DialogTitle>
            <DialogDescription>
              当前更改尚未保存。保存成功后才会离开；取消将保留所有草稿。
            </DialogDescription>
          </DialogHeader>
          {saveBlockedReason && (
            <p role="alert" className="text-ui-sm text-destructive">
              {saveBlockedReason}
            </p>
          )}
          {error && (
            <p role="alert" className="text-ui-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                pending.current = null;
                setConfirm(false);
              }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={busy || !canDiscard}
              onClick={() => {
                const current = action.current;
                if (current?.canDiscard === false) return;
                current?.discard();
                finish();
              }}
            >
              丢弃
            </Button>
            <Button disabled={busy || !canSave} onClick={() => void save()}>
              {busy ? "保存中…" : "保存并离开"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSearchTargetContext.Provider>
  );
}
