import { readObjectLink, resolveObjectLink, withoutObjectLink } from "./proposalRoutes.js";
export { clearAIReqObjectLink } from "./proposalRoutes.js";
import type { AIReqContextValue } from "./context-types.js";
export type { AIReqContextValue } from "./context-types.js";
import { useAIReqNavigationActions } from "./shell/useAIReqNavigationActions.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
// HTTP IP 页面没有原生 randomUUID；复用 shared UUID，保留操作 ID 的分配与重试时点。
import { createUuid } from "@zcode/shared";
import type { AIReqMainView as WorkspaceMainView } from "./contract.js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getEmployeeId } from "./identity.js";
import { useAIReqDataSource } from "./data-source.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  AIReqAction,
  AIReqDataSource,
  AIReqHandoffStatus,
  AIReqSelection,
  AIReqRequirementListSyncReceipt,
  AIReqWorkflowView,
} from "./contract.js";

import {
  EMPTY_PROPOSAL_QUERY,
  requirementObjectLink,
  requirementReleaseScope,
  requirementScopeFallback,
  requirementScopeKey,
  restoreNavigationOverlay,
  restoreMainView,
  type AIReqNavigationState,
  type AIReqProposalQuery,
  type NavigationOverlay,
} from "./navigationState.js";

const AIReqContext = createContext<AIReqContextValue | null>(null);
type PageActionState = { status: "pending" | "succeeded" } | { status: "failed"; cause: unknown };
type SyncState =
  | { status: "pending" }
  | { status: "failed"; cause: unknown }
  | { status: "unknown" }
  | { status: "succeeded"; receipt: AIReqRequirementListSyncReceipt };
type HandoffRead = { value?: AIReqHandoffStatus; failure?: { cause: unknown } };
const ProposalPageActionsContext = createContext<{
  projectRefresh?: PageActionState;
  redSync?: SyncState;
  handoff?: HandoffRead;
  refreshHandoff(): Promise<void>;
  syncRequirementList(): Promise<void>;
} | null>(null);
export const useAIReqProposalPageActions = () => useContext(ProposalPageActionsContext);

function sourceScope(source: AIReqDataSource): string {
  return JSON.stringify([source.backend?.id ?? "aireq", source.clientId, getEmployeeId()]);
}
export const useAIReq = () => useContext(AIReqContext);

/** One UI state controller; the entry point owns data and execution authority. */
export function AIReqProvider({ children }: { children: ReactNode }) {
  const source = useAIReqDataSource();
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const { locale } = useZCodeIntl();
  const [navigationOwner] = useState(() => createUuid());
  const initialLink = useRef(readObjectLink());
  const pendingObjectLink = useRef(initialLink.current);
  // 修复：仅显式分享链接可越过默认总览，普通登录不恢复前一工号的页面。
  const [selection, setSelection] = useState<AIReqSelection>(() => ({
    projectId:
      initialLink.current && initialLink.current !== "invalid"
        ? initialLink.current.projectId
        : source.initialProjectId,
  }));
  const selectionRef = useRef(selection);
  const [navigation, setNavigation] = useState<AIReqNavigationState>(() => ({
    index: 0,
    extent: 0,
    mainView: "projectProgress",
    overlay: null,
  }));
  const navigationRef = useRef(navigation);
  const [freeDiscussionKey, setFreeDiscussionKey] = useState(0);
  const historyInitialized = useRef(false);
  const proposalQueries = useRef(new Map<number, AIReqProposalQuery>());
  const [proposalQuery, setProposalQuery] = useState(EMPTY_PROPOSAL_QUERY);
  const getCurrentRequirementScopeKey = useCallback(() => {
    // 总览导航接纳后的回调早于下一次渲染，须按已提交的选择和历史槽判定范围。
    const target = selectionRef.current;
    const query = proposalQueries.current.get(navigationRef.current.index) ?? EMPTY_PROPOSAL_QUERY;
    return requirementScopeKey(target.projectId, requirementReleaseScope(target, query));
  }, []);
  const updateProposalQuery = useCallback(
    (update: (current: AIReqProposalQuery) => AIReqProposalQuery) => {
      const { index, mainView, overlay } = navigationRef.current;
      if (mainView !== "proposals" || overlay) return;
      const next = update(proposalQueries.current.get(index) ?? EMPTY_PROPOSAL_QUERY);
      proposalQueries.current.set(index, next);
      setProposalQuery(next);
    },
    [],
  );
  const recordNavigation = useCallback(
    (
      target: AIReqSelection,
      mainView: WorkspaceMainView,
      overlay: NavigationOverlay = null,
      fromOverview = false,
    ) => {
      const previous = navigationRef.current;
      const next = {
        index: previous.index + 1,
        extent: previous.index + 1,
        mainView,
        overlay,
        discussionFromOverview:
          mainView === "chat" &&
          (fromOverview ||
            (previous.mainView === "chat" && previous.discussionFromOverview === true)),
      };
      window.history.pushState(
        {
          ...window.history.state,
          aiReqSelection: target,
          aiReqBackendId: sourceScope(source),
          aiReqNavigationOwner: navigationOwner,
          aiReqNavigationIndex: next.index,
          aiReqNavigationExtent: next.extent,
          aiReqMainView: mainView,
          aiReqDiscussionFromOverview: next.discussionFromOverview,
          aiReqOverlay: overlay,
        },
        "",
        mainView !== "chat"
          ? withoutObjectLink(new URL(window.location.href))
          : requirementObjectLink(window.location.href, target, target.releaseId),
      );
      navigationRef.current = next;
      setNavigation(next);
      // 后退后另开页面时，浏览器会丢弃前进路径；历史索引可能被新页面复用。
      if (previous.index < previous.extent) {
        for (const index of proposalQueries.current.keys()) {
          if (index >= next.index) proposalQueries.current.delete(index);
        }
      }
      const current = selectionRef.current;
      const savedQuery =
        mainView !== "projectProgress" &&
        previous.mainView !== "projectProgress" &&
        target.projectId &&
        target.projectId === current.projectId
          ? proposalQueries.current.get(previous.index)
          : undefined;
      if (savedQuery) proposalQueries.current.set(next.index, savedQuery);
      setProposalQuery(savedQuery ?? EMPTY_PROPOSAL_QUERY);
    },
    [source, navigationOwner],
  );
  const replaceScopeInCurrentSlot = useCallback(
    (target: AIReqSelection, { index, mainView }: AIReqNavigationState) => {
      const saved = window.history.state;
      if (saved?.aiReqNavigationOwner !== navigationOwner || saved.aiReqNavigationIndex !== index)
        return;
      if (
        saved.aiReqMainView === mainView &&
        JSON.stringify(saved.aiReqSelection) === JSON.stringify(target)
      )
        return;
      window.history.replaceState(
        { ...saved, aiReqSelection: target, aiReqMainView: mainView },
        "",
        mainView === "chat"
          ? requirementObjectLink(window.location.href, target, target.releaseId)
          : withoutObjectLink(new URL(window.location.href)),
      );
    },
    [navigationOwner],
  );
  const [view, setView] = useState<AIReqWorkflowView>();
  const [loadedSelection, setLoadedSelection] = useState<AIReqSelection>();
  const viewRef = useRef(view);
  const [error, setError] = useState<string>();
  const [linkError, setLinkError] = useState<"incomplete" | "not-found">();
  const commandError = useRef<symbol | undefined>(undefined);
  const dismissCommandError = useRef<{ target: AIReqSelection; error: symbol } | undefined>(
    undefined,
  );
  const [pending, setPending] = useState(true);
  const requestRevision = useRef(0);
  const [projectRefresh, setProjectRefresh] = useState<PageActionState>();
  const [redSync, setRedSync] = useState<SyncState>();
  const [handoff, setHandoff] = useState<HandoffRead>();
  const handoffRead = useRef(0);
  const refreshHandoff = useCallback(async () => {
    const revision = ++handoffRead.current;
    const isCurrent = () => revision === handoffRead.current && sourceRef.current === source;
    try {
      const value = await source.readHandoffStatus();
      if (isCurrent()) setHandoff({ value });
    } catch (cause) {
      if (isCurrent()) setHandoff((previous) => ({ ...previous, failure: { cause } }));
    }
  }, [source]);
  const projectRefreshFlight = useRef<Promise<void> | undefined>(undefined);
  const redSyncInFlight = useRef(false);
  const guardRef = useRef<((navigate: () => void) => void) | null>(null);
  const historyReturn = useRef<{ delta: number } | null>(null);
  const approvedHistory = useRef(false);
  const closingOverlay = useRef(false);
  const setNavigationGuard = useCallback((guard: ((navigate: () => void) => void) | null) => {
    guardRef.current = guard;
  }, []);
  const navigate = useCallback((action: () => void) => {
    // 用户已主动导航时，不能让迟到的链接解析再覆盖其选择。
    pendingObjectLink.current = null;
    if (guardRef.current) guardRef.current(action);
    else action();
  }, []);
  const report = useCallback(
    (cause: unknown) => setError(formatUserFacingError(cause, "操作暂时未能完成，请重试。")),
    [],
  );
  const load = useCallback(
    async (
      target: AIReqSelection,
      throwOnError = false,
      refreshProjects = false,
      explicit = false,
    ) => {
      const revision = ++requestRevision.current;
      if (explicit && commandError.current) {
        dismissCommandError.current = { target, error: commandError.current };
      }
      setPending(true);
      try {
        let next = await (refreshProjects
          ? source.refreshProjects(target)
          : source.readWorkflow(target));
        if (revision !== requestRevision.current) return;
        // 初次解析显式分享链接保留原目标及错误；普通范围则和新目录一起提交。
        // 自由讨论只记住返回业务页的范围，后台目录变化不能替用户离开当前会话。
        const keepPage =
          pendingObjectLink.current || navigationRef.current.mainView === "freeDiscussion";
        const currentIR =
          target.projectId &&
          target.irId &&
          target.releaseId &&
          !next.cloudCatalogue &&
          !next.releaseReadFailures?.includes(target.projectId)
            ? next.requirements.find(
                (row) => row.projectId === target.projectId && row.id === target.irId,
              )
            : undefined;
        // 具体版本跟随 IR 迁移；从「全部需求」进入的讨论不额外收窄范围。
        const moved = currentIR && currentIR.releaseId !== target.releaseId;
        let fallback = keepPage || moved ? undefined : requirementScopeFallback(target, next);
        // 首页与项目下线后的总览回退共用默认项目，并写回当前历史槽，避免留下无项目的空总览。
        const nextMainView = fallback?.mainView ?? navigationRef.current.mainView;
        const nextProjectId = fallback ? fallback.selection.projectId : target.projectId;
        if (
          !pendingObjectLink.current &&
          nextMainView === "projectProgress" &&
          !nextProjectId &&
          next.projects[0]
        ) {
          const selection = { projectId: next.projects[0].id };
          // 首载目录已成功，默认项目失败不能连带锁住项目选择器，也不能冒充已加载其需求。
          try {
            next = await source.readWorkflow(selection);
          } catch (cause) {
            if (revision === requestRevision.current && !viewRef.current) {
              viewRef.current = next;
              setView(next);
            }
            throw cause;
          }
          if (revision !== requestRevision.current) return;
          fallback = requirementScopeFallback(selection, next) ?? {
            selection,
            mainView: "projectProgress",
          };
        }
        if (fallback) {
          const current = { ...navigationRef.current, mainView: fallback.mainView };
          navigationRef.current = current;
          selectionRef.current = fallback.selection;
          // 修正原历史槽，后退不会撞上另一个由回退生成的无效入口。
          replaceScopeInCurrentSlot(fallback.selection, current);
          setNavigation(current);
          setSelection(fallback.selection);
          if (!fallback.selection.projectId) {
            proposalQueries.current.delete(current.index);
            setProposalQuery(EMPTY_PROPOSAL_QUERY);
          }
        }
        // 无 Agent 的链接由服务端解析；把实际阶段写回，后续清空会话等命令需要明确目标。
        const phase =
          !fallback && target.irId && !target.discussionPhase
            ? source.resolveSession(next, target)?.phase
            : undefined;
        const resolved =
          phase || moved
            ? {
                ...target,
                ...(phase && { discussionPhase: phase }),
                ...(moved && { releaseId: currentIR.releaseId || undefined }),
              }
            : target;
        if (resolved !== target) {
          selectionRef.current = resolved;
          replaceScopeInCurrentSlot(resolved, navigationRef.current);
          setSelection(resolved);
        }
        viewRef.current = next;
        setView(next);
        // 区分各次导航的读取结果，避免同一对象切换 Agent 时显示旧会话。
        setLoadedSelection(fallback?.selection ?? resolved);
        // 同目标的通知可以抢先完成读回，但不能替用户发起清错，也不能清除后来提交的错误。
        const dismissal = dismissCommandError.current;
        if (dismissal?.target === target) dismissCommandError.current = undefined;
        if (
          !commandError.current ||
          (dismissal?.target === target && dismissal.error === commandError.current)
        ) {
          commandError.current = undefined;
          setError(undefined);
        }
      } catch (cause) {
        if (revision === requestRevision.current) {
          if (dismissCommandError.current?.target === target)
            dismissCommandError.current = undefined;
          if (!refreshProjects && !commandError.current) report(cause);
        }
        if (throwOnError) throw cause;
      } finally {
        if (revision === requestRevision.current) setPending(false);
      }
    },
    [source, report, replaceScopeInCurrentSlot],
  );
  const refresh = useCallback(
    (throwOnError = false) => load(selectionRef.current, throwOnError, false, true),
    [load],
  );
  const refreshProjects = useCallback(
    async (throwOnError = false) => {
      let flight = projectRefreshFlight.current;
      if (!flight) {
        // 刷新按登录页而非发起时的范围结算，即使本次读取已被新范围或通知取代。
        setProjectRefresh({ status: "pending" });
        flight = load(selectionRef.current, true, true)
          .then(
            () => setProjectRefresh({ status: "succeeded" }),
            (cause: unknown) => {
              setProjectRefresh({ status: "failed", cause });
              // 首读失败时共创操作栏尚未挂载，刷新错误仍需显示在页面重试入口。
              if (
                navigationRef.current.mainView !== "proposals" ||
                loadedSelection !== selectionRef.current
              )
                report(cause);
              throw cause;
            },
          )
          .finally(() => {
            projectRefreshFlight.current = undefined;
            if (sourceRef.current === source) void refreshHandoff();
          });
        projectRefreshFlight.current = flight;
      }
      try {
        await flight;
      } catch (cause) {
        if (throwOnError) throw cause;
      }
    },
    [load, loadedSelection, report, refreshHandoff, source],
  );
  const syncRequirementList = useCallback(async () => {
    if (redSyncInFlight.current || projectRefreshFlight.current) return;
    redSyncInFlight.current = true;
    // 列表按项目重挂载，但全量同步的忙态与失败属于同一登录页。
    setRedSync({ status: "pending" });
    try {
      const receipt = await source.syncRequirementList();
      setRedSync({ status: "succeeded", receipt });
    } catch (cause) {
      setRedSync(
        cause instanceof Error && cause.name === "ConnectionClosed"
          ? { status: "unknown" }
          : { status: "failed", cause },
      );
    } finally {
      redSyncInFlight.current = false;
      if (sourceRef.current === source) void refreshHandoff();
    }
  }, [source, refreshHandoff]);
  useEffect(() => {
    const read = () => {
      void load(selectionRef.current);
      void refreshHandoff();
    };
    read();
    const unsubscribe = source.subscribeWorkflow(read);
    return () => {
      unsubscribe();
      handoffRead.current += 1;
      dismissCommandError.current = undefined;
      requestRevision.current += 1;
    };
  }, [source, load, refreshHandoff]);
  const select = useCallback(
    (
      value: AIReqSelection,
      addHistory = true,
      mainView: WorkspaceMainView = "chat",
      fromOverview = false,
    ) => {
      const current = selectionRef.current;
      const reuseProjectRequirements =
        mainView === "proposals" &&
        navigationRef.current.mainView === "proposals" &&
        Boolean(value.projectId) &&
        value.projectId === current.projectId &&
        !current.irId &&
        !value.irId &&
        loadedSelection === current &&
        !pending &&
        viewRef.current !== undefined &&
        !requirementScopeFallback(value, viewRef.current) &&
        !error;
      if (
        addHistory &&
        (JSON.stringify(value) !== JSON.stringify(current) ||
          navigationRef.current.mainView !== mainView)
      )
        recordNavigation(value, mainView, null, fromOverview);
      selectionRef.current = value;
      setSelection(value);
      dismissCommandError.current = undefined;
      commandError.current = undefined;
      setError(undefined);
      setLinkError(undefined);
      if (reuseProjectRequirements) setLoadedSelection(value);
      else void load(value);
    },
    [error, load, loadedSelection, pending, recordNavigation],
  );
  const { setMainView: setBusinessView, openProject, switchProject } = useAIReqNavigationActions({
    navigationRef,
    selectionRef,
    viewRef,
    select,
  });
  const setMainView = useCallback(
    (mainView: WorkspaceMainView) => {
      // 自由讨论只重置聊天选择；清空业务范围会让返回共创时跳到默认项目。
      setBusinessView(mainView);
      if (mainView === "freeDiscussion") setFreeDiscussionKey((key) => key + 1);
    },
    [setBusinessView],
  );
  useEffect(() => {
    const link = pendingObjectLink.current;
    if (!link || !view || !loadedSelection) return;
    // 无目录或项目读取不完整时不能断言对象不存在；保留原地址供刷新和重新载入。
    if (
      link !== "invalid" &&
      (view.cloudCatalogue === "unavailable" || view.releaseReadFailures?.includes(link.projectId))
    )
      return;
    const resolved = link !== "invalid" ? resolveObjectLink(link, view) : undefined;
    if (!resolved && link !== "invalid" && view.cloudCatalogue === "saved") return;
    pendingObjectLink.current = null;
    window.history.replaceState(
      window.history.state,
      "",
      withoutObjectLink(new URL(window.location.href)),
    );
    if (link === "invalid") {
      // 链接归属错误不是数据读取失败，不能让总览误报已有快照过期。
      setLinkError("incomplete");
      return;
    }
    if (loadedSelection.projectId !== link.projectId) return;
    if (!resolved) {
      setLinkError("not-found");
      return;
    }
    select(resolved, true, "chat");
  }, [view, loadedSelection, select]);
  useEffect(() => {
    if (!historyInitialized.current) {
      // 重连会更换 source；不能再次初始化历史并抹掉当前覆盖层或对象 URL。
      window.history.replaceState(
        {
          ...window.history.state,
          aiReqSelection: selectionRef.current,
          aiReqBackendId: sourceScope(source),
          aiReqNavigationOwner: navigationOwner,
          aiReqNavigationIndex: navigationRef.current.index,
          aiReqNavigationExtent: navigationRef.current.extent,
          aiReqMainView: navigationRef.current.mainView,
          aiReqDiscussionFromOverview: false,
          aiReqOverlay: navigationRef.current.overlay,
        },
        "",
      );
      historyInitialized.current = true;
    }
    const restore = (event: PopStateEvent) => {
      closingOverlay.current = false;
      if (
        event.state?.aiReqBackendId !== sourceScope(source) ||
        event.state?.aiReqNavigationOwner !== navigationOwner
      ) {
        if (typeof event.state?.aiReqBackendId === "string") {
          // 修复：旧身份历史槽仅清 URL 会让当前身份的后退落入无效槽；以当前视图重建基点。
          const savedQuery = proposalQueries.current.get(navigationRef.current.index);
          const current = {
            ...navigationRef.current,
            index: 0,
            extent: 0,
          };
          navigationRef.current = current;
          setNavigation(current);
          proposalQueries.current.clear();
          if (savedQuery) proposalQueries.current.set(0, savedQuery);
          setProposalQuery(savedQuery ?? EMPTY_PROPOSAL_QUERY);
          window.history.replaceState(
            {
              ...event.state,
              aiReqSelection: selectionRef.current,
              aiReqBackendId: sourceScope(source),
              aiReqNavigationOwner: navigationOwner,
              aiReqNavigationIndex: 0,
              aiReqNavigationExtent: 0,
              aiReqMainView: current.mainView,
              aiReqDiscussionFromOverview: current.discussionFromOverview,
              aiReqOverlay: current.overlay,
            },
            "",
            withoutObjectLink(new URL(window.location.href)),
          );
        }
        return;
      }
      if (!event.state?.aiReqSelection) return;
      const index = Number.isSafeInteger(event.state.aiReqNavigationIndex)
        ? event.state.aiReqNavigationIndex
        : 0;
      // 浏览器后退先回到原历史槽，再走设置门禁；取消不能改变当前对象。
      if (historyReturn.current) {
        const { delta } = historyReturn.current;
        // 目录可能在浏览器暂处目标槽时返回；回到原槽再补写纠正后的范围。
        replaceScopeInCurrentSlot(selectionRef.current, navigationRef.current);
        historyReturn.current = null;
        const resume = () => {
          approvedHistory.current = true;
          window.history.go(delta);
        };
        if (guardRef.current) navigate(resume);
        else resume();
        return;
      }
      if (guardRef.current && !approvedHistory.current && index !== navigationRef.current.index) {
        historyReturn.current = { delta: index - navigationRef.current.index };
        window.history.go(navigationRef.current.index - index);
        return;
      }
      approvedHistory.current = false;
      const mainView = restoreMainView(event.state.aiReqMainView);
      const overlay = restoreNavigationOverlay(event.state.aiReqOverlay);
      const previous = navigationRef.current;
      const savedTarget = event.state.aiReqSelection as AIReqSelection;
      const currentTarget = selectionRef.current;
      // 设置返回同一项目时沿用已读选择，保留打开设置入口的焦点。
      const target =
        previous.overlay?.kind === "settings" &&
        !overlay &&
        previous.mainView === mainView &&
        JSON.stringify(currentTarget) === JSON.stringify(savedTarget)
          ? currentTarget
          : savedTarget;
      const next = {
        index,
        extent: previous.extent,
        mainView,
        overlay,
        discussionFromOverview:
          mainView === "chat" && event.state.aiReqDiscussionFromOverview === true,
      };
      navigationRef.current = next;
      setNavigation(next);
      // 即使两个槽共享同一个查询，也要通知仍挂载的列表重置页码。
      setProposalQuery({ ...(proposalQueries.current.get(index) ?? EMPTY_PROPOSAL_QUERY) });
      window.history.replaceState({ ...event.state, aiReqNavigationExtent: next.extent }, "");
      select(target, false, mainView);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [source, select, navigate, navigationOwner, replaceScopeInCurrentSlot]);
  const openSettings = useCallback(() => {
    if (navigationRef.current.overlay?.kind === "settings") return;
    // 设置覆盖层参与同一历史，避免后退时在不可见工作区导航。
    recordNavigation(selectionRef.current, navigationRef.current.mainView, { kind: "settings" });
  }, [recordNavigation]);
  const closeOverlay = useCallback(() => {
    if (!navigationRef.current.overlay || closingOverlay.current) return;
    if (navigationRef.current.index === 0) {
      // 历史跨身份重置后覆盖层可能成为当前基点；关闭只替换该槽，不访问旧身份历史。
      const current = { ...navigationRef.current, overlay: null };
      navigationRef.current = current;
      setNavigation(current);
      window.history.replaceState({ ...window.history.state, aiReqOverlay: null }, "");
      return;
    }
    // 调用方已经通过原有离开门禁，避免关闭时二次提示或成功保存后误报未保存。
    approvedHistory.current = true;
    closingOverlay.current = true;
    window.history.back();
  }, []);
  const retrySession = useCallback(
    async (target: AIReqSelection, sessionId: string, isCurrentPane: () => boolean) => {
      const isCurrent = () =>
        isCurrentPane() &&
        sourceRef.current === source &&
        selectionRef.current === target &&
        Boolean(
          viewRef.current &&
          source.resolveSession(viewRef.current, target)?.sessionId === sessionId,
        );
      if (!isCurrent()) throw new Error("会话已切换，请在当前会话中重试。");
      try {
        // 无模型时首次读取仅预留会话；模型恢复后先按原选择重读并绑定，再恢复已有会话。
        const fresh = await source.readWorkflow(target);
        if (!isCurrent() || source.resolveSession(fresh, target)?.sessionId !== sessionId)
          throw new Error("会话已切换，请在当前会话中重试。");
        await source.retrySession(target, sessionId);
        if (!isCurrent()) throw new Error("会话已切换，请在当前会话中重试。");
        await load(target, true);
        if (!isCurrent()) throw new Error("会话已切换，请在当前会话中重试。");
      } catch (cause) {
        if (isCurrent()) report(cause);
        throw cause;
      }
    },
    [source, load, report],
  );
  const command = useCallback(
    async (value: AIReqAction) => {
      const target = selectionRef.current;
      try {
        const result = await source.command(value, target, viewRef.current?.revision ?? 0);
        if (result.receipt.status === "failed")
          // 业务回执的错误字段由服务边界校验；保留可操作原因，未知异常走统一回退。
          throw Object.assign(new Error(result.receipt.error ?? "操作失败。"), {
            code: "BUSINESS_RULE_VIOLATION",
          });
        // An operation completing in the background must not navigate a different view.
        if (selectionRef.current !== target) return result;
        commandError.current = undefined;
        // 已接纳回执先结算；投影重读按失效路径独立进行，不阻塞提交者。
        void load(target);
        setError(undefined);
        return result;
      } catch (cause) {
        if (selectionRef.current === target) {
          commandError.current = Symbol();
          report(cause);
        }
        return undefined;
      }
    },
    [source, load, report],
  );
  const clearDiscussionHistory = useCallback(
    (sessionId: string, logEpoch: string, seq: number) =>
      source.clearDiscussionHistory(selection, sessionId, logEpoch, seq),
    [source, selection],
  );
  return (
    <AIReqContext.Provider
      value={{
        view,
        selection,
        session: view && source.resolveSession(view, selection),
        pending,
        selectionReady: Boolean(view && loadedSelection === selection),
        mainView: navigation.mainView,
        freeDiscussionKey,
        discussionFromOverview: navigation.discussionFromOverview === true,
        proposalQuery,
        updateProposalQuery,
        getCurrentRequirementScopeKey,
        settingsOpen: navigation.overlay?.kind === "settings",
        openSettings,
        closeSettings: closeOverlay,
        setMainView,
        error,
        linkError: linkError
          ? linkError === "incomplete"
            ? locale === "zh-CN"
              ? "需求链接无效：缺少项目或需求标识。"
              : "Invalid requirement link: the project or requirement identifier is missing."
            : locale === "zh-CN"
              ? "需求链接无效或目标已不存在，请核对项目和需求归属。"
              : "The requirement link is invalid or the target no longer exists. Check the project and requirement."
          : undefined,
        clearLinkError: () => setLinkError(undefined),
        switchProject,
        openProject: (projectId, releaseId, query, onOpened) =>
          navigate(() => {
            // 筛选写入已接纳的目标历史槽，取消离开时不能改动原查询。
            if (openProject(projectId, releaseId)) {
              if (query) updateProposalQuery(() => query);
              onOpened?.();
            }
          }),
        select: (value) =>
          navigate(() => {
            const current = selectionRef.current;
            // 总览选的是预览版本；列表入口则保留当前筛选范围（包括全部版本）。
            const fromOverview = navigationRef.current.mainView === "projectProgress";
            const releaseId = fromOverview
              ? value.releaseId
              : value.projectId === current.projectId
                ? current.releaseId
                : undefined;
            select({ ...value, releaseId }, true, "chat", fromOverview);
          }),
        openRecentDiscussion: (value) => navigate(() => select(value, true, "chat")),
        refresh,
        refreshProjects,
        retrySession,
        clearDiscussionHistory,
        command,
        report,
        setNavigationGuard,
        navigate,
      }}
    >
      <ProposalPageActionsContext.Provider
        value={{ projectRefresh, redSync, syncRequirementList, handoff, refreshHandoff }}
      >
        {children}
      </ProposalPageActionsContext.Provider>
    </AIReqContext.Provider>
  );
}
