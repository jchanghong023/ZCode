import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  IZCodeAgentService,
  ZCodeAgentSubagentRowsRangeResult,
  ZCodeAgentSessionTarget,
} from "@zcode/services/zcode-agent";
import { PROTOCOL_V4_LIMITS, type ConversationRow } from "@zcode/shared/zcode-protocol-v4";
import type {
  ConversationAgentDisplayItem,
  ConversationAgentItem,
} from "./ConversationAgentStrip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { mergeOlderRows } from "./conversationProjectionStore.js";

type ConversationAgentReader = Pick<
  IZCodeAgentService,
  "listConversationSubagentsV4" | "conversationSubagentRowsRangeV4"
>;

type AgentStatus = ConversationAgentItem["status"];

function describeConversationAgents(
  agents: readonly ConversationAgentItem[],
): ConversationAgentDisplayItem[] {
  const totals = new Map<string, number>();
  const ordinals = new Map<string, number>();
  for (const { label } of agents) totals.set(label, (totals.get(label) ?? 0) + 1);
  // 在状态排序前按原分配顺序编号，选择栏和输入框共用接收方名称。
  return agents.map((agent) => {
    if (totals.get(agent.label) === 1) return { ...agent, displayLabel: agent.label };
    const ordinal = (ordinals.get(agent.label) ?? 0) + 1;
    ordinals.set(agent.label, ordinal);
    return { ...agent, ordinal, displayLabel: `${agent.label} ${ordinal}` };
  });
}

function failureMessage(reason: ConversationAgentItem["failureReason"], zh: boolean) {
  switch (reason) {
    case "nameConflict":
      return zh
        ? "子代理名称已被占用，任务未启动。请让主代理换个名称重新分配。"
        : "This agent name is in use. The task did not start. Ask the main agent to retry with another name.";
    case "invalidResult":
      return zh
        ? "子代理返回的结果不符合任务要求。请核对输出格式后重新分配。"
        : "The agent returned an invalid result. Check the required output format before retrying.";
    case "modelUnavailable":
      return zh
        ? "子代理模型不可用。请检查模型配置后重新分配。"
        : "The agent model is unavailable. Check its configuration before retrying.";
    default:
      return zh
        ? "子代理执行失败，未记录可确认的具体原因。"
        : "The agent failed. No verified reason is available.";
  }
}

export interface ConversationAgentView {
  failureMessage?: string;
  agents: readonly ConversationAgentDisplayItem[];
  runningSubagentCount: number | undefined;
  selectedAgentId: string | null;
  selectAgent: (agentId: string | null) => void;
  rows: readonly ConversationRow[];
  /** The range protocol exposes no exact total; this counts loaded rows only. */
  totalCount: number;
  loading: boolean;
  hasOlder: boolean;
  loadOlder: () => Promise<void>;
  /** True only for a successful null response for the selected assignment. */
  unavailable: boolean;
  /** Render localized, safe copy rather than displaying the raw RPC error. */
  error: Error | null;
  retry: () => void;
  /** Re-read the selected assignment after confirmed acceptance, without refreshing its roster. */
  refresh: (agentId: string) => void;
}

const EMPTY_ROWS: readonly ConversationRow[] = [];
const EMPTY_AGENTS: readonly ConversationAgentDisplayItem[] = [];
const PAGE_SIZE = PROTOCOL_V4_LIMITS.snapshotTailWindowRows;
const LIVE_READ_INTERVAL = 2_000;

function getSubagentSignal(parentRows: readonly ConversationRow[]): string {
  let signal = "";
  for (const row of parentRows) {
    if (row.kind === "subagent") {
      signal += `${JSON.stringify([row.rowId, row.childSessionId, row.status, row.actualModel, row.failureReason])}\n`;
    }
  }
  return signal;
}

function keepOlderRows(
  previous: ZCodeAgentSubagentRowsRangeResult | null,
  latest: ZCodeAgentSubagentRowsRangeResult,
): ZCodeAgentSubagentRowsRangeResult {
  if (!latest.hasMore || !previous || previous.atLogEpoch !== latest.atLogEpoch) return latest;
  const head = latest.rows[0]?.rowId;
  const boundary = previous.rows.findIndex((row) => row.rowId === head);
  // 两次读取之间可能新增整页内容。没有重叠时保留旧窗口会漏掉新正文和终态，
  // 而直接拼接会让中间的缺页无法再读取。以最新尾页为准，旧内容仍可向上分页。
  if (boundary <= 0) return latest;
  const earlierRows = previous.rows.slice(0, boundary);
  // 已结算的尾页可能截掉更新后的轮头，不能把之前分页读到的运行态轮头拼回去。
  if (
    (latest.status === "success" || latest.status === "failed" || latest.status === "cancelled") &&
    earlierRows.some((row) => row.kind === "turnHeader" && row.state === "running")
  )
    return latest;
  return {
    ...latest,
    hasMore: previous.hasMore,
    rows: [...earlierRows, ...latest.rows],
  };
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

/** Null target disables the view; null agent disconnects it without changing this parent's selection. */
export function useConversationAgentView<Agent extends ConversationAgentReader>(
  agent: Agent | null,
  target: ZCodeAgentSessionTarget | null,
  parentUpdates: readonly ConversationRow[] | number,
  paneActive = true,
  beforeRead?: (agent: Agent) => Promise<unknown>,
  historyEpoch?: string,
): ConversationAgentView {
  const sessionId = target?.sessionId;
  const workspacePath = target?.workspacePath;
  const workspaceIdentity = target?.workspaceIdentity;
  const remoteSessionId = target?.remoteSessionId;
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const parent = useMemo(
    () => (sessionId === undefined ? null : { sessionId, workspaceKey, historyEpoch }),
    [sessionId, workspaceKey, historyEpoch],
  );
  const requestTarget = useMemo(
    () =>
      !parent || workspacePath === undefined
        ? null
        : { sessionId: parent.sessionId, workspacePath, workspaceIdentity, remoteSessionId },
    [parent, workspacePath, workspaceIdentity, remoteSessionId],
  );
  const scope = useMemo(
    () =>
      agent && parent && requestTarget
        ? { agent, parent, target: requestTarget, beforeRead }
        : null,
    [agent, parent, requestTarget, beforeRead],
  );
  const [selection, setSelection] = useState<{ parent: typeof parent; id: string } | null>(null);
  const selectedAgentId = selection && selection.parent === parent ? selection.id : null;
  const selectAgent = useCallback(
    (id: string | null) => {
      if (!parent) return;
      setSelection((previous) => {
        if (id === null) return null;
        return previous?.parent === parent && previous.id === id ? previous : { parent, id };
      });
    },
    [parent],
  );

  // The v4 store sees authoritative deltas even for rows outside the loaded window.
  // Readers without that store use the visible allocation rows as their change signal.
  const directoryRevision = typeof parentUpdates === "number" ? parentUpdates : 0;
  const signalRows = scope && typeof parentUpdates !== "number" ? parentUpdates : EMPTY_ROWS;
  const signal = useMemo(() => getSubagentSignal(signalRows), [signalRows]);
  const [readVersion, setReadVersion] = useState(0);
  const retry = useCallback(() => setReadVersion((version) => version + 1), []);
  const [roster, setRoster] = useState<{
    scope: NonNullable<typeof scope>;
    agents: readonly ConversationAgentDisplayItem[];
    error: Error | null;
  } | null>(null);

  useLayoutEffect(() => {
    if (!scope) return;
    let active = true;
    void (async () => {
      try {
        if (scope.beforeRead) {
          await scope.beforeRead(scope.agent);
          if (!active) return;
        }
        const list = await scope.agent.listConversationSubagentsV4(scope.target);
        if (!active) return;
        const agents = list.map(
          ({
            id,
            name,
            status,
            canSend,
            sendDisabledReason,
            actualModel,
            taskName,
            failureReason,
          }) => ({
            failureReason,
            actualModel,
            taskName,
            id,
            label: name,
            status,
            canSend,
            sendDisabledReason,
          }),
        );
        setRoster({ scope, agents: describeConversationAgents(agents), error: null });
        setSelection((previous) =>
          previous?.parent === scope.parent && !list.some(({ id }) => id === previous.id)
            ? null
            : previous,
        );
      } catch (reason) {
        if (!active) return;
        const error = asError(reason);
        setRoster((previous) => ({
          scope,
          agents: previous?.scope === scope ? previous.agents : EMPTY_AGENTS,
          error,
        }));
      }
    })();
    return () => {
      active = false;
    };
  }, [scope, signal, readVersion, directoryRevision]);

  const currentRoster = roster?.scope === scope ? roster : null;
  // Keep the switcher usable during transport loss, never the old child transcript.
  const visibleRoster = roster?.scope.target === requestTarget ? roster : null;
  const rosterError = currentRoster?.error ?? null;

  const child = useMemo(
    () =>
      scope && !rosterError && selectedAgentId !== null
        ? { scope, agentId: selectedAgentId }
        : null,
    [scope, rosterError, selectedAgentId],
  );
  const selectedIndex = currentRoster?.agents.findIndex(({ id }) => id === selectedAgentId) ?? -1;
  const { locale } = useZCodeIntl();
  const selected = currentRoster?.agents[selectedIndex];
  const selectedStatus = selected?.status;
  const [view, setView] = useState<{
    child: NonNullable<typeof child>;
    result: ZCodeAgentSubagentRowsRangeResult | null;
    error: Error | null;
  } | null>(null);
  const [paging, setPaging] = useState<typeof child>(null);
  const reader = useRef<{
    child: NonNullable<typeof child>;
    update: (
      active: boolean,
      status: AgentStatus | undefined,
      retry: number,
      directoryRevision: number,
    ) => void;
    refresh: () => void;
    loadOlder: () => Promise<void>;
  } | null>(null);

  useLayoutEffect(() => {
    if (!child) return;
    const selectedChild = child;
    const { scope, agentId } = child;
    let activePane = false;
    let rosterStatus: AgentStatus | undefined;
    let tailStatus: AgentStatus | undefined;
    let observedRetry: number | undefined;
    let observedDirectory: number | undefined;
    let disposed = false;
    let inFlight = false;
    let failed = false;
    let tailPending = true;
    let previous: ZCodeAgentSubagentRowsRangeResult | null = null;
    let finishOlder: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function publish(result: ZCodeAgentSubagentRowsRangeResult | null, error: Error | null) {
      previous = result;
      setView((current) =>
        current?.child === selectedChild && current.result === result && current.error === error
          ? current
          : { child: selectedChild, result, error },
      );
    }

    function pump() {
      clearTimeout(timer);
      if (disposed || inFlight || failed || !activePane || document.visibilityState !== "visible")
        return;
      if (finishOlder || tailPending) {
        void read();
      } else if (tailStatus === "running" || rosterStatus === "running") {
        timer = setTimeout(() => {
          tailPending = true;
          pump();
        }, LIVE_READ_INTERVAL);
      }
    }

    async function read() {
      const pageJob = finishOlder;
      const base = previous;
      const beforeRowId = pageJob && base?.hasMore ? base.rows[0]?.rowId : undefined;
      if (pageJob && beforeRowId === undefined) {
        finishOlder = null;
        pageJob();
        setPaging(null);
        pump();
        return;
      }
      if (!pageJob) tailPending = false;
      inFlight = true;
      try {
        if (scope.beforeRead) {
          await scope.beforeRead(scope.agent);
          if (disposed) return;
        }
        const result = await scope.agent.conversationSubagentRowsRangeV4({
          ...scope.target,
          agentId,
          ...(beforeRowId === undefined ? {} : { beforeRowId }),
          limit: PAGE_SIZE,
        });
        if (disposed) return;
        if (!result) {
          publish(null, null);
        } else if (!pageJob) {
          tailStatus = result.status;
          publish(keepOlderRows(base, result), null);
        } else if (base && result.atLogEpoch !== base.atLogEpoch) {
          previous = null;
          setView(null);
          tailPending = true;
        } else if (base) {
          const rows = mergeOlderRows(base.rows, result.rows);
          publish(
            { ...base, rows: rows ?? base.rows, hasMore: rows !== null && result.hasMore },
            null,
          );
        }
      } catch (reason) {
        if (disposed) return;
        failed = true;
        tailStatus = undefined;
        publish(null, asError(reason));
      } finally {
        if (!disposed) {
          inFlight = false;
          if (finishOlder && (pageJob || failed)) {
            finishOlder();
            finishOlder = null;
            setPaging(null);
          }
          pump();
        }
      }
    }

    reader.current = {
      child,
      update(active, nextStatus, nextRetry, nextDirectory) {
        activePane = active;
        if (
          (nextStatus !== undefined && rosterStatus !== nextStatus) ||
          (observedRetry !== undefined && observedRetry !== nextRetry) ||
          (observedDirectory !== undefined && observedDirectory !== nextDirectory)
        ) {
          failed = false;
          tailPending = true;
        }
        rosterStatus = nextStatus;
        observedRetry = nextRetry;
        observedDirectory = nextDirectory;
        pump();
      },
      refresh() {
        failed = false;
        tailPending = true;
        pump();
      },
      loadOlder() {
        if (finishOlder || !previous?.hasMore || previous.rows[0] === undefined)
          return Promise.resolve();
        return new Promise<void>((finish) => {
          finishOlder = finish;
          setPaging(selectedChild);
          pump();
        });
      },
    };
    document.addEventListener("visibilitychange", pump);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", pump);
      finishOlder?.();
      reader.current = null;
    };
  }, [child]);

  useLayoutEffect(() => {
    reader.current?.update(paneActive, selectedStatus, readVersion, directoryRevision);
  }, [child, paneActive, selectedStatus, readVersion, directoryRevision]);

  const currentView = view?.child === child ? view : null;
  const result = currentView?.result;
  const rows = result?.rows ?? EMPTY_ROWS;
  const hasOlder = Boolean(result?.hasMore && rows[0] !== undefined);
  const loadOlder = useCallback(() => {
    const active = reader.current;
    return active && active.child === child ? active.loadOlder() : Promise.resolve();
  }, [child]);
  const refresh = useCallback(
    (agentId: string) => {
      const active = reader.current;
      if (active && active.child.scope === scope && active.child.agentId === agentId)
        active.refresh();
    },
    [scope],
  );

  // 切换栏和运行计数使用同一名册，避免较早的历史响应覆盖状态通知。
  const agents = visibleRoster?.agents ?? EMPTY_AGENTS;
  const runningSubagentCount = useMemo(
    () =>
      currentRoster && !currentRoster.error
        ? currentRoster.agents.reduce(
            (count, { status }) => count + Number(status === "running"),
            0,
          )
        : undefined,
    [currentRoster],
  );

  return {
    agents,
    failureMessage:
      selected?.status === "failed"
        ? failureMessage(selected.failureReason, locale === "zh-CN")
        : undefined,
    runningSubagentCount,
    selectedAgentId,
    selectAgent,
    rows,
    totalCount: rows.length,
    loading: child ? !currentView || paging === child : Boolean(scope && !currentRoster),
    hasOlder,
    loadOlder,
    unavailable: currentView?.result === null && currentView.error === null,
    error: currentView?.error ?? rosterError,
    retry,
    refresh,
  };
}
