import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createUuid } from "@zcode/shared";
import {
  activatePaneTab,
  closePaneTab,
  reorderPaneTab,
  selectPaneTab,
} from "@/lib/workspaceSidePane.js";
import { useAIReq } from "../AIReqContext.js";
import { requirementReleaseScope, requirementScopeKey } from "../navigationState.js";
import type { AIReqSelection } from "../contract.js";
import type {
  AIReqSidePaneController,
  AIReqSidePaneRequest,
  AIReqSidePaneTab,
} from "./contract.js";

interface PaneScope {
  tabs: AIReqSidePaneTab[];
  activeTabId: string;
  collapsed: boolean;
  fullView: boolean;
  recentClosed: AIReqSidePaneTab[];
}
const EMPTY_SCOPE: PaneScope = {
  tabs: [],
  activeTabId: "",
  collapsed: true,
  fullView: false,
  recentClosed: [],
};
const Context = createContext<AIReqSidePaneController | null>(null);
export function useAIReqSidePane(): AIReqSidePaneController {
  const value = useContext(Context);
  if (!value) throw new Error("Side Pane provider is required");
  return value;
}
function sidePaneTargetKey(target: AIReqSidePaneRequest): string {
  const s = target.selection;
  // SR 只是标签内的阅读定位；同一项目、Release、IR 与文档类型应复用原标签。
  return JSON.stringify([s.projectId, target.releaseId, s.irId, target.kind]);
}
function mergeTabSelection(existing: AIReqSelection, incoming: AIReqSelection): AIReqSelection {
  return {
    ...existing,
    ...(incoming.projectId !== undefined ? { projectId: incoming.projectId } : {}),
    ...(incoming.irId !== undefined ? { irId: incoming.irId } : {}),
    ...(incoming.releaseId !== undefined ? { releaseId: incoming.releaseId } : {}),
    ...(incoming.srId !== undefined ? { srId: incoming.srId } : {}),
    ...(incoming.discussionPhase !== undefined
      ? { discussionPhase: incoming.discussionPhase }
      : {}),
  };
}
export function AIReqSidePaneProvider({ children }: { children: ReactNode }) {
  const { selection, proposalQuery, getCurrentRequirementScopeKey } = useAIReq()!;
  const releaseScope = requirementReleaseScope(selection, proposalQuery);
  const scopeKey = requirementScopeKey(selection.projectId, releaseScope);
  const [scopes, setScopes] = useState<Record<string, PaneScope>>({});
  const scopesRef = useRef(scopes);
  const edit = useCallback((key: string, change: (current: PaneScope) => PaneScope) => {
    const current = scopesRef.current[key] ?? EMPTY_SCOPE;
    const next = change(current);
    if (next === current) return;
    const updated = { ...scopesRef.current, [key]: next };
    scopesRef.current = updated;
    setScopes(updated);
  }, []);
  const open = useCallback(
    (request: AIReqSidePaneRequest, destinationRelease = releaseScope) => {
      const key = requirementScopeKey(request.selection.projectId, destinationRelease);
      // 标签的实际 Release 不是列表范围：全部需求可以收录多个 Release。
      // 打开意图沿用发起时的范围，避免迟到的回调把标签写进已切换的工作区。
      if (
        key !== getCurrentRequirementScopeKey() ||
        (destinationRelease !== undefined && destinationRelease !== request.releaseId)
      )
        return;
      const identity = sidePaneTargetKey(request);
      edit(key, (state) => {
        const existing = state.tabs.find((tab) => sidePaneTargetKey(tab) === identity);
        const tab = existing
          ? {
              ...existing,
              ...request,
              selection: mergeTabSelection(existing.selection, request.selection),
              initialPath: request.initialPath,
              initialVersion: request.initialVersion,
              openSequence: existing.openSequence + 1,
            }
          : { ...request, id: createUuid(), openSequence: 0 };
        return {
          ...state,
          ...activatePaneTab(state, tab),
          collapsed: false,
          recentClosed: state.recentClosed.filter((entry) => sidePaneTargetKey(entry) !== identity),
        };
      });
    },
    [edit, getCurrentRequirementScopeKey, releaseScope],
  );
  const activate = useCallback(
    (id: string) => {
      const state = scopesRef.current[scopeKey];
      if (!state || state.activeTabId === id || !state.tabs.some((tab) => tab.id === id)) return;
      edit(scopeKey, (current) => ({ ...current, ...selectPaneTab(current, id), collapsed: false }));
    },
    [edit, scopeKey],
  );
  const remember = (state: PaneScope, closing: AIReqSidePaneTab[]) =>
    [
      ...[...closing].reverse(),
      ...state.recentClosed.filter((tab) => !closing.some((closed) => closed.id === tab.id)),
    ].slice(0, 20);
  const close = useCallback(
    (id: string, options?: { others?: boolean }) => {
      const state = scopesRef.current[scopeKey];
      if (!state) return;
      const closing = state.tabs.filter((tab) => (options?.others ? tab.id !== id : tab.id === id));
      edit(scopeKey, (current) => {
        let next = current;
        for (const tab of closing)
          next = { ...next, ...(closePaneTab(next, tab.id) ?? { tabs: [], activeTabId: "" }) };
        return { ...next, recentClosed: remember(current, closing) };
      });
    },
    [edit, scopeKey],
  );
  const closeAll = useCallback(() => {
    edit(scopeKey, (current) => ({
      ...current,
      tabs: [],
      activeTabId: "",
      recentClosed: remember(current, current.tabs),
    }));
  }, [edit, scopeKey]);
  const restore = useCallback(
    (id: string) => {
      const tab = scopesRef.current[scopeKey]?.recentClosed.find((entry) => entry.id === id);
      if (!tab) return;
      edit(scopeKey, (current) => {
        const found = current.tabs.find(
          (entry) => sidePaneTargetKey(entry) === sidePaneTargetKey(tab),
        );
        return {
          ...current,
          ...activatePaneTab(current, found ?? tab),
          collapsed: false,
          recentClosed: current.recentClosed.filter((entry) => entry.id !== id),
        };
      });
    },
    [edit, scopeKey],
  );
  const reorder = useCallback(
    (from: string, to: string) =>
      edit(scopeKey, (state) => ({ ...state, ...reorderPaneTab(state, from, to) })),
    [edit, scopeKey],
  );
  const collapse = useCallback(() => {
    edit(scopeKey, (current) =>
      current.collapsed ? current : { ...current, collapsed: true, fullView: false },
    );
  }, [edit, scopeKey]);
  const expand = useCallback(() => {
    edit(scopeKey, (current) => ({ ...current, collapsed: false }));
  }, [edit, scopeKey]);
  const toggleFullView = useCallback(
    () =>
      edit(scopeKey, (state) => ({
        ...state,
        fullView: !state.fullView,
        collapsed: false,
      })),
    [edit, scopeKey],
  );
  const state = scopes[scopeKey] ?? EMPTY_SCOPE;
  const value = useMemo<AIReqSidePaneController>(
    () => ({
      scopeKey,
      tabs: state.tabs,
      activeTab: state.tabs.find((tab) => tab.id === state.activeTabId),
      isOpen: !state.collapsed,
      fullView: state.fullView && !state.collapsed,
      recentClosed: state.recentClosed,
      open,
      activate,
      close,
      closeAll,
      restore,
      reorder,
      expand,
      collapse,
      toggleFullView,
    }),
    [
      scopeKey,
      state,
      open,
      activate,
      close,
      closeAll,
      restore,
      reorder,
      expand,
      collapse,
      toggleFullView,
    ],
  );
  // 所有已打开scope保存在宿主组件内；host通过此同一集合维持非活动Tab的组件状态。
  return (
    <Context.Provider value={value}>
      <AIReqSidePaneMemoryContext.Provider value={scopes}>
        {children}
      </AIReqSidePaneMemoryContext.Provider>
    </Context.Provider>
  );
}
export const AIReqSidePaneMemoryContext = createContext<Record<string, PaneScope>>({});
