import { AIReqSidePaneProvider, useAIReqSidePane } from "../side-pane/AIReqSidePaneContext.js";
import { AIReqSidePaneHost } from "../side-pane/AIReqSidePaneHost.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { useZCodeStore } from "@/store/StoreProvider.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  readLastSettingsSectionPreference,
  writeLastSettingsSectionPreference,
  type SettingsSectionId as Section,
} from "@/lib/settingsNavigation.js";
import { clearAIReqObjectLink, useAIReq } from "../AIReqContext.js";
import { AIReqProposalListActions } from "../proposals/AIReqProposalListActions.js";
import { AIReqProposalTable } from "../proposals/AIReqProposalTable.js";
import { AIReqProjectDocumentsPage } from "../projects/AIReqProjectDocumentsPage.js";
import { AIREQ_SETTINGS_MAIN_ID, AIReqSettingsPage } from "../settings/AIReqSettingsPage.js";
import { AIReqWorkspaceFooter } from "./AIReqWorkspaceFooter.js";
import { AIReqWorkflowHelp } from "./AIReqWorkflowHelp.js";
import { AIReqTopNavigation } from "./AIReqTopNavigation.js";
import { useRecentReleaseOverview } from "../projects/useRecentReleaseOverview.js";
import { ScopedPageTitle } from "./ScopedPageTitle.js";
import { AIReqRolesPage } from "./AIReqRolesPage.js";
import { AIReqAllowlistPage } from "./AIReqAllowlistPage.js";
import { AIReqMotion } from "./AIReqMotion.js";
import { AIReqProposalWorkspace } from "./AIReqProposalWorkspace.js";
import { AIReqWorkspaceActiveContext } from "./AIReqWorkspaceActiveContext.js";
import type { AIReqApplicationProps } from "../contract.js";

type AIReqShellProps = Pick<AIReqApplicationProps, "freeDiscussion"> & { onLogout(): void };

export function AIReqShell(props: AIReqShellProps) {
  return (
    <AIReqSidePaneProvider>
      <AIReqShellContent {...props} />
    </AIReqSidePaneProvider>
  );
}
function AIReqShellContent({ onLogout, freeDiscussion }: AIReqShellProps) {
  const motionRoot = useRef<HTMLDivElement>(null);
  const performanceMode = useZCodeStore((state) => state.performanceMode);
  const theme = useZCodeStore((state) => state.theme);
  const mainContent = useRef<HTMLDivElement>(null);
  const ai = useAIReq()!;
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const { setNavigationGuard } = ai;
  const overview = useRecentReleaseOverview();
  const settingsOpen = ai.settingsOpen;
  const discussionOpen = ai.mainView === "freeDiscussion";
  const discussionActive = discussionOpen && !settingsOpen;
  const skipTargetId = settingsOpen ? AIREQ_SETTINGS_MAIN_ID : "aireq-main";
  const pane = useAIReqSidePane();
  const fullView =
    pane.isOpen && pane.fullView && (ai.mainView === "proposals" || ai.mainView === "chat");
  const proposalId = ai.mainView === "chat" ? ai.selection.irId : undefined;
  const focusAgent = proposalId ? ai.selection.discussionPhase : undefined;
  const focusRoute = JSON.stringify([
    ai.mainView,
    proposalId && pane.scopeKey,
    proposalId,
    proposalId && ai.selection.srId,
    focusAgent,
  ]);
  const focusSource = useRef<{
    route: string;
    proposalId?: string;
    agent?: typeof focusAgent;
  }>(undefined);
  const pendingMainFocus = useRef<{ proposalId?: string; agent?: typeof focusAgent } | null>(null);
  useLayoutEffect(() => {
    const previous = focusSource.current;
    focusSource.current = {
      route: focusRoute,
      proposalId,
      agent: focusAgent,
    };
    if (previous?.route !== focusRoute) {
      pendingMainFocus.current = {
        proposalId:
          ai.mainView === "proposals" || ai.mainView === "projectProgress"
            ? previous?.proposalId
            : undefined,
        agent: previous?.agent,
      };
    }
    const target = pendingMainFocus.current;
    if (!target || (!discussionOpen && !ai.selectionReady) || settingsOpen || !mainContent.current)
      return;
    // 页面切换会卸载原按钮。返回列表优先恢复原行；被筛选掉时读列表标题。
    const heading = [...mainContent.current.querySelectorAll("h1")].find(
      (element) => !element.closest("[hidden], [inert]"),
    );
    const entrances = target.proposalId
      ? [
          ...mainContent.current.querySelectorAll<HTMLButtonElement>(
            ai.mainView === "projectProgress"
              ? "[data-aireq-overview-entry]"
              : "[data-aireq-proposal-entry]",
          ),
        ].filter(
          (element) =>
            (element.dataset.aireqProposalEntry ?? element.dataset.aireqOverviewEntry) ===
              target.proposalId &&
            !element.disabled &&
            !element.closest("[hidden], [inert]") &&
            element.getClientRects().length > 0,
        )
      : [];
    const row =
      entrances.find(
        (element) => element.dataset.aireqAgent === (target.agent ?? "requirements"),
      ) ?? entrances[0];
    const focusTarget = row ?? heading ?? (discussionOpen ? mainContent.current : null);
    if (!focusTarget) return;
    pendingMainFocus.current = null;
    if (heading && focusTarget === heading) heading.tabIndex = -1;
    focusTarget.focus({ preventScroll: !row });
  }, [
    ai.mainView,
    ai.selectionReady,
    discussionOpen,
    focusRoute,
    proposalId,
    focusAgent,
    settingsOpen,
  ]);
  const settingsReturnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (settingsOpen || !settingsReturnFocus.current) return;
    // 覆盖层隐藏入口后浏览器会丢失焦点；先解除 inert，再回到实际入口。
    const target = settingsReturnFocus.current;
    settingsReturnFocus.current = null;
    if (target.isConnected && !target.closest("[hidden], [inert]")) target.focus();
    else
      motionRoot.current
        ?.querySelector<HTMLButtonElement>(
          "#aireq-navigation button[aria-label='设置'], #aireq-navigation button[aria-label='Settings']",
        )
        ?.focus();
  }, [settingsOpen]);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [proposalsMounted, setProposalsMounted] = useState(false);
  const [settingsSection, setSettingsSection] = useState<Section>(
    readLastSettingsSectionPreference,
  );
  const [help, setHelp] = useState<"settings" | "workbench" | null>(null);
  const helpReturnFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    // 浏览器后退隐藏设置时，挂在 body 下的设置帮助也必须退出。
    if (!settingsOpen && help === "settings") setHelp(null);
  }, [help, settingsOpen]);
  useEffect(() => {
    if (ai.mainView === "proposals") setProposalsMounted(true);
  }, [ai.mainView]);
  const guardChange = useCallback(
    (guard: ((action: () => void) => void) | null) => {
      setNavigationGuard(guard);
    },
    [setNavigationGuard],
  );
  const navigate = (action: () => void) => ai.navigate(action);
  const commitSettingsSection = useCallback((section: Section) => {
    setSettingsSection(section);
    writeLastSettingsSectionPreference(section);
  }, []);
  const openSettings = useCallback(
    (section?: Section) => {
      settingsReturnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      ai.navigate(() => {
        if (section) commitSettingsSection(section);
        ai.openSettings();
        setSettingsMounted(true);
      });
    },
    [ai, commitSettingsSection],
  );
  const openHelp = (returnFocusTo?: HTMLButtonElement | null) => {
    // 帮助只覆盖当前页面，不应触发离开设置时的草稿确认。
    helpReturnFocus.current = returnFocusTo ?? null;
    setHelp(settingsOpen ? "settings" : "workbench");
  };
  const project = ai.view?.projects.find((item) => item.id === ai.selection.projectId);
  // 切项目后的旧投影不包含目标列表，不能先展示零条和空态。
  const listLoading = !ai.selectionReady && ai.mainView === "proposals";
  // 首次部分失败会固定在本页目录中，普通 readWorkflow 只会再次读取这份失败快照。
  const failedProject =
    ai.selection.projectId && ai.view?.releaseReadFailures?.includes(ai.selection.projectId);
  const retryRead = listLoading && (failedProject || !ai.view) ? ai.refreshProjects : ai.refresh;
  const listFeedback = (
    <div role="status" className="m-auto space-y-3 p-6 text-foreground-subtle">
      <p>
        {ai.pending
          ? zh
            ? "正在读取需求…"
            : "Loading requirements…"
          : zh
            ? "需求尚未读取，请重试。"
            : "Requirements are not loaded. Retry to continue."}
      </p>
      {!ai.pending && (
        <Button variant="outline" onClick={() => void retryRead()}>
          {zh ? "重试" : "Retry"}
        </Button>
      )}
    </div>
  );
  let content;
  if (ai.mainView === "projectProgress")
    content = <AIReqProjectDocumentsPage overview={overview} />;
  else if (ai.mainView === "roles") content = <AIReqRolesPage />;
  else if (ai.mainView === "allowlist") content = <AIReqAllowlistPage />;
  else if (!discussionOpen && !project && ai.view && ai.selectionReady)
    content = (
      <div className="m-auto space-y-3 p-6 text-foreground-subtle">
        <p>{zh ? "请选择一个云龙项目。" : "Select a CloudDragon project."}</p>
        <Button variant="outline" onClick={() => navigate(() => ai.setMainView("projectProgress"))}>
          {zh ? "返回项目列表" : "Back to projects"}
        </Button>
      </div>
    );
  else if (ai.mainView === "proposals") content = null;
  else if (ai.mainView === "chat")
    content = <AIReqProposalWorkspace key={focusRoute} active={!settingsOpen} />;

  return (
    <div
      ref={motionRoot}
      data-aireq-color-motion={performanceMode ? undefined : ""}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-win-alt"
    >
      <AIReqMotion rootRef={motionRoot} />
      {/* 键盘用户可从顶栏直接到主内容；跳过链接只在聚焦时可见，不新增导航 owner。 */}
      <a
        href={`#${skipTargetId}`}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-popover focus:px-3 focus:py-1.5 focus:text-ui-base focus:text-foreground focus:shadow-md"
        onClick={(event) => {
          event.preventDefault();
          const main = event.currentTarget.ownerDocument.getElementById(skipTargetId);
          main?.focus();
          main?.scrollIntoView({ block: "start" });
        }}
      >
        {zh ? "跳到主内容" : "Skip to main content"}
      </a>
      {/* 设置只隐藏工作台，保留会话、附件与面板；导航仍只有 Context 一个所有者。 */}
      <div
        hidden={settingsOpen}
        inert={settingsOpen}
        aria-hidden={settingsOpen}
        className={
          settingsOpen
            ? "hidden"
            : "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
        }
      >
        <nav
          id="aireq-navigation"
          aria-label={zh ? "AIReq 工作台导航" : "AIReq workspace navigation"}
          data-testid="aireq-workflow-root"
          className="relative z-10 flex min-h-12 shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-card px-2 py-1.5 text-ui-base xl:gap-1 xl:px-4 2xl:px-6"
        >
          <AIReqTopNavigation
            overviewReleaseId={overview.release?.id}
            hasFreeDiscussion={Boolean(freeDiscussion)}
          />
          <AIReqWorkspaceFooter
            onOpenSettings={() => openSettings()}
            onLogout={() =>
              ai.navigate(() => {
                // 切工号不能沿用上一个身份的显式对象目标。
                clearAIReqObjectLink();
                onLogout();
              })
            }
            onHelp={openHelp}
          />
        </nav>
        <div
          ref={mainContent}
          id="aireq-main"
          tabIndex={-1}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
        >
          {freeDiscussion && ai.freeDiscussionKey > 0 && (
            <div
              hidden={!discussionActive}
              inert={!discussionActive}
              className={
                discussionActive ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : "hidden"
              }
            >
              {freeDiscussion(discussionActive, ai.freeDiscussionKey, theme)}
            </div>
          )}
          <div
            hidden={discussionOpen}
            inert={discussionOpen}
            data-aireq-themed-page={ai.mainView === "proposals" ? "proposals" : undefined}
            className={
              discussionOpen
                ? "hidden"
                : "flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-4 pb-3 has-data-[aireq-split]:bg-border/50 has-data-[aireq-split=chat]:pt-2 has-data-[aireq-split]:pb-2 xl:px-6"
            }
          >
            {ai.mainView === "proposals" && (project || listLoading) && !fullView && (
              <header className="mb-5 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <ScopedPageTitle
                  withRelease
                  title={zh ? "需求共创" : "Co-creation"}
                  showCount={!listLoading}
                />
                {!listLoading && <AIReqProposalListActions zh={zh} />}
              </header>
            )}
            {!fullView && ai.linkError && (
              <div
                role="alert"
                className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-ui-sm text-destructive"
              >
                {ai.linkError}
                <Button variant="ghost" onClick={ai.clearLinkError}>
                  {zh ? "关闭" : "Dismiss"}
                </Button>
              </div>
            )}
            {!fullView && ai.view?.cloudCatalogue && (
              <div
                role="alert"
                className="mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border px-3 py-2 text-ui-caption"
              >
                <span>
                  {ai.view.cloudCatalogue === "saved"
                    ? zh
                      ? "云龙目录暂不可用。可继续查阅上次读取的项目、文档和讨论；刷新成功后才能交接或修改云龙数据。"
                      : "Yunlong is unavailable. You can read saved projects, documents, and discussions. Refresh before handing off or changing Yunlong data."
                    : zh
                      ? "尚未读到云龙项目目录。云龙恢复后，请刷新项目。"
                      : "No Yunlong project directory is available yet. Refresh after Yunlong recovers."}
                </span>
                <Button variant="outline" disabled={ai.pending} onClick={() => void ai.refreshProjects()}>
                  {zh ? "重新读取云龙目录" : "Retry Yunlong"}
                </Button>
              </div>
            )}
            {!fullView && ai.error && (
              <div
                role="alert"
                className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-ui-sm text-destructive"
              >
                {ai.error}
                <Button variant="ghost" onClick={() => void retryRead()}>
                  {zh ? "重试" : "Retry"}
                </Button>
              </div>
            )}
            <AIReqSidePaneHost>
              <div
                data-aireq-motion-main=""
                className="@container/conversation flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none"
              >
                <AIReqWorkspaceActiveContext.Provider value={!settingsOpen && !discussionOpen}>
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {!ai.view && ai.pending ? (
                      <div role="status" className="m-auto">
                        {zh ? "正在读取项目…" : "Loading projects…"}
                      </div>
                    ) : (
                      content
                    )}
                    {(proposalsMounted || ai.mainView === "proposals") && (
                      <>
                        {ai.mainView === "proposals" && listLoading && listFeedback}
                        <div
                          hidden={ai.mainView !== "proposals" || !project || listLoading}
                          inert={
                            ai.mainView !== "proposals" || !project || listLoading || settingsOpen
                          }
                          aria-hidden={ai.mainView !== "proposals" || !project || listLoading}
                          className={
                            ai.mainView === "proposals" && project && !listLoading
                              ? "flex min-h-0 flex-1 flex-col"
                              : "hidden"
                          }
                        >
                          <AIReqProposalTable key={ai.selection.projectId} />
                        </div>
                      </>
                    )}
                  </div>
                </AIReqWorkspaceActiveContext.Provider>
              </div>
            </AIReqSidePaneHost>
          </div>
        </div>
      </div>
      {settingsMounted && (
        <div
          hidden={!settingsOpen}
          inert={!settingsOpen}
          aria-hidden={!settingsOpen}
          className={settingsOpen ? "flex min-h-0 flex-1 flex-col" : "hidden"}
        >
          <AIReqSettingsPage
            active={settingsOpen}
            section={settingsSection}
            onSectionChange={commitSettingsSection}
            onClose={ai.closeSettings}
            onHelp={openHelp}
            onNavigationGuardChange={guardChange}
          />
        </div>
      )}
      <AIReqWorkflowHelp
        open={help === "workbench" || (help === "settings" && settingsOpen)}
        onOpenChange={(open) => {
          if (!open) setHelp(null);
        }}
        returnFocusRef={helpReturnFocus}
      />
    </div>
  );
}
