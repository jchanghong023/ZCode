// Shared doubles for the personal-chat UI tests.
//
// The product components under test (ChatPane / ChatComposer / ChatApp …) import
// dozens of heavy surfaces from `@zcode/ui/web-chat-view` (the Lexical editor, the
// timeline renderer, level dialogs). Those surfaces have their own suites; here we
// replace only the leaf renderers with controllable stand-ins that preserve the
// props contract, and keep every other export of the barrel real. The stand-ins
// render the slots ChatPane/ChatComposer actually compose (bottomDock, headerSlot,
// emptyState, submitControl, between-actions…) so tests drive the real chat logic
// through the DOM.

import { act, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { vi } from "vitest";
import type { ModelLevelChoice, ModelLevelRole } from "@zcode/client/agent";
import {
  V4_WIRE_PROTOCOL_VERSION,
  type CommandAck,
  type ConversationDelta,
  type ConversationRow,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type ConversationTopicWireCandidate,
  type QueueItem,
  type WireConversationRow,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { buildConversationSnapshot } from "../../../packages/server/src/native/runtime.js";
import type { ConversationAgentDisplayItem } from "../../../packages/ui/src/v4/ConversationAgentStrip.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";

export interface SendRequestLike {
  workspacePath: string;
  workspaceIdentity?: string;
  envelope: {
    commandId: string;
    clientId: string;
    sessionId: string | null;
    type: string;
    payload: Record<string, unknown>;
    baseRevision?: number;
  };
}

export function ackFor(request: SendRequestLike, patch: Partial<CommandAck> = {}): CommandAck {
  return {
    commandId: request.envelope.commandId,
    status: "accepted",
    revisionAtDecision: 7,
    ...patch,
  };
}

export function deferred<T>() {
  return Promise.withResolvers<T>();
}

export async function flush(times = 4): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

// ---------------------------------------------------------------------------
// Registries the stub components write into (reset between tests).
// ---------------------------------------------------------------------------

export interface EditorStubProps {
  inputApiRef?: MutableRefObject<EditorHandle | null>;
  inputTestId?: string;
  inputLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  topContent?: ReactNode;
  leadingActions?: ReactNode;
  betweenCancelAndSubmitAction?: ReactNode;
  submitControl?: ReactNode;
  composerPredictions?: readonly string[];
  attachmentAction?: {
    label: string;
    onSelect: (kind: string) => void;
    onCameraCapture: (files: File[]) => void;
  };
  submitDisabled?: boolean;
  submitLabel?: string;
  onChange?: (text: string) => void;
  onSubmit?: (text: string) => unknown;
  [key: string]: unknown;
}
export const editorProps = { current: undefined as EditorStubProps | undefined };

export interface TimelineStubProps {
  rows?: readonly ConversationRow[];
  pendingGuides?: readonly QueueItem[];
  sessionKey?: string;
  scrollMemoryKey?: string | null;
  sessionPhase?: string;
  canLoadOlder?: boolean;
  totalCount?: number;
  onLoadOlder?: () => Promise<void>;
  headerSlot?: ReactNode;
  emptyState?: ReactNode;
  bottomDock?: ReactNode;
  [key: string]: unknown;
}
export const timelineProps = { current: undefined as TimelineStubProps | undefined };

export interface LevelPickerStubProps {
  open?: boolean;
  close?: () => void;
  scopeKey?: string;
  load?: () => Promise<unknown>;
  apply?: (role: ModelLevelRole, next: ModelLevelChoice | null) => Promise<void>;
  [key: string]: unknown;
}
export const levelPickerProps = { current: undefined as LevelPickerStubProps | undefined };

export const attachmentPickerCalls: Array<{ input: unknown; kind: unknown }> = [];

export interface AgentViewStub {
  failureMessage?: string;
  agents: readonly ConversationAgentDisplayItem[];
  runningSubagentCount: number | undefined;
  selectedAgentId: string | null;
  selectAgent: (agentId: string | null) => void;
  rows: readonly ConversationRow[];
  totalCount: number;
  loading: boolean;
  hasOlder: boolean;
  loadOlder: () => Promise<void>;
  unavailable: boolean;
  error: Error | null;
  retry: () => void;
  refresh: (agentId?: string) => void;
}

function defaultAgentView(): AgentViewStub {
  return {
    agents: [],
    runningSubagentCount: 0,
    selectedAgentId: null,
    selectAgent: vi.fn(),
    rows: [],
    totalCount: 0,
    loading: false,
    hasOlder: false,
    loadOlder: vi.fn(async () => undefined),
    unavailable: false,
    error: null,
    retry: vi.fn(),
    refresh: vi.fn(),
  };
}

export const agentViewState = { current: defaultAgentView() };

export function resetStubs() {
  editorProps.current = undefined;
  timelineProps.current = undefined;
  levelPickerProps.current = undefined;
  attachmentPickerCalls.length = 0;
  agentViewState.current = defaultAgentView();
}

// ---------------------------------------------------------------------------
// Stub leaf components
// ---------------------------------------------------------------------------

interface EditorHandle {
  setText: (text: string) => void;
  clear: () => void;
  focus: () => void;
}

export function StubChatPromptEditor(props: EditorStubProps) {
  editorProps.current = props;
  const [value, setValue] = useState("");
  const valueRef = useRef("");
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const handleRef = props.inputApiRef;
  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      setText: (text: string) => {
        valueRef.current = text;
        setValue(text);
      },
      clear: () => {
        valueRef.current = "";
        setValue("");
      },
      focus: () => areaRef.current?.focus(),
    };
  }, [handleRef]);
  const predictions = props.composerPredictions ?? [];
  const attachmentAction = props.attachmentAction;
  const emitChange = (text: string) => {
    valueRef.current = text;
    setValue(text);
    props.onChange?.(text);
  };
  return (
    <div data-stub-editor="">
      {props.topContent}
      <textarea
        ref={areaRef}
        data-testid={props.inputTestId}
        aria-label={props.inputLabel}
        placeholder={props.placeholder}
        disabled={props.disabled}
        value={value}
        onChange={(event) => emitChange(event.target.value)}
      />
      {predictions.map((prediction) => (
        <button
          key={prediction}
          type="button"
          data-prediction={prediction}
          onClick={() => emitChange(prediction)}
        >
          {prediction}
        </button>
      ))}
      {props.betweenCancelAndSubmitAction}
      {props.leadingActions}
      <button
        type="button"
        data-stub-submit=""
        disabled={props.submitDisabled}
        onClick={() => {
          const result = props.onSubmit?.(valueRef.current);
          if (result !== false) {
            valueRef.current = "";
            setValue("");
          }
        }}
      >
        {props.submitLabel ?? "发送"}
      </button>
      {props.submitControl}
      {attachmentAction && (
        <>
          <button
            type="button"
            aria-label={attachmentAction.label}
            onClick={() => attachmentAction.onSelect("file")}
          >
            {attachmentAction.label}
          </button>
          <button
            type="button"
            aria-label="拍照附件"
            onClick={() =>
              attachmentAction.onCameraCapture([
                new File(["x"], "photo.jpg", { type: "image/jpeg" }),
              ])
            }
          >
            拍照
          </button>
        </>
      )}
    </div>
  );
}

function rowText(row: ConversationRow): string {
  if ("text" in row && typeof row.text === "string" && row.text) return row.text;
  return row.kind;
}

export function StubConversationTimeline(props: TimelineStubProps) {
  timelineProps.current = props;
  const rows = props.rows ?? [];
  const pendingGuides = props.pendingGuides;
  return (
    <div
      data-testid="timeline"
      data-session-key={props.sessionKey}
      data-scroll-memory-key={props.scrollMemoryKey ?? ""}
      data-phase={props.sessionPhase ?? ""}
      data-can-load-older={String(Boolean(props.canLoadOlder))}
      data-total-count={String(props.totalCount ?? 0)}
    >
      {props.headerSlot}
      {rows.length === 0 ? (
        props.emptyState
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={String(row.rowId)}>{rowText(row)}</li>
          ))}
        </ul>
      )}
      {pendingGuides && pendingGuides.length > 0 && (
        <ul data-pending-guides="">
          {pendingGuides.map((guide) => (
            <li key={guide.queueItemId}>{guide.text}</li>
          ))}
        </ul>
      )}
      {props.canLoadOlder ? (
        <button type="button" onClick={() => void props.onLoadOlder?.()}>
          加载更早消息
        </button>
      ) : null}
      {props.bottomDock}
    </div>
  );
}

interface ChildComposerStubProps {
  selectedAgent?: ConversationAgentDisplayItem | null;
}

export function StubConversationAgentComposer(props: ChildComposerStubProps) {
  const selected = props.selectedAgent;
  return (
    <div data-child-composer="">
      <span>
        {selected ? `子代理输入：${selected.displayLabel ?? selected.label}` : "无子代理"}
      </span>
    </div>
  );
}

interface AgentStripStubProps {
  agents?: readonly ConversationAgentDisplayItem[];
  selectedAgentId?: string | null;
  onSelect?: (agentId: string | null) => void;
  [key: string]: unknown;
}

export function StubConversationAgentStrip(props: AgentStripStubProps) {
  const agents = props.agents ?? [];
  return (
    <div data-agent-strip="">
      {agents.map((agent) => (
        <button
          key={agent.id}
          type="button"
          aria-label={`查看子代理：${agent.displayLabel ?? agent.label}`}
          aria-pressed={props.selectedAgentId === agent.id}
          onClick={() => props.onSelect?.(agent.id)}
        >
          {agent.displayLabel ?? agent.label}
        </button>
      ))}
      {props.selectedAgentId ? (
        <button type="button" aria-label="返回主会话" onClick={() => props.onSelect?.(null)}>
          返回主会话
        </button>
      ) : null}
    </div>
  );
}

interface StatusPanelStubProps {
  summaryPanelVariantOverride?: string;
  onVariantChange?: (variant: "panel" | "mini") => void;
  [key: string]: unknown;
}

export function StubConversationStatusPanel(props: StatusPanelStubProps) {
  return (
    <div data-status-panel="" data-variant={props.summaryPanelVariantOverride}>
      <span>任务摘要</span>
      <button type="button" onClick={() => props.onVariantChange?.("panel")}>
        展开摘要
      </button>
      <button type="button" onClick={() => props.onVariantChange?.("mini")}>
        收起摘要
      </button>
    </div>
  );
}

interface SessionStatusStubProps {
  snapshot?: { config: { model: string } };
  runningSubagents?: number;
  [key: string]: unknown;
}

export function StubOmpSessionStatus(props: SessionStatusStubProps) {
  return (
    <div data-session-status="">
      {`状态 ${props.snapshot?.config.model ?? ""} 子代理运行 ${props.runningSubagents ?? 0}`}
    </div>
  );
}

export function StubConversationDraftEmptyState() {
  return <div data-draft-empty="">草稿空状态</div>;
}

export function StubChatLevelPicker(props: LevelPickerStubProps) {
  levelPickerProps.current = props;
  const [error, setError] = useState("");
  const [loadOutput, setLoadOutput] = useState("");
  if (!props.open) return null;
  const choice: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "high" };
  const apply = async (role: ModelLevelRole, next: ModelLevelChoice | null) => {
    setError("");
    try {
      await props.apply?.(role, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div role="dialog" aria-label="会话模型" data-level-picker="">
      <span>{`scope=${props.scopeKey ?? ""}`}</span>
      <button type="button" onClick={() => void apply("default", choice)}>
        应用默认模型
      </button>
      <button type="button" onClick={() => void apply("default", null)}>
        恢复默认模型
      </button>
      <button type="button" onClick={() => void apply("smol", choice)}>
        应用角色模型
      </button>
      <button type="button" onClick={() => void apply("smol", null)}>
        清除角色模型
      </button>
      <button
        type="button"
        onClick={() => {
          void props
            .load?.()
            .then((view) => setLoadOutput(JSON.stringify(view)))
            .catch((cause: unknown) =>
              setLoadOutput(`load-error:${cause instanceof Error ? cause.message : String(cause)}`),
            );
        }}
      >
        加载模型视图
      </button>
      {error && (
        <p role="alert" data-level-error="">
          {error}
        </p>
      )}
      <output data-level-load="">{loadOutput}</output>
      <button type="button" onClick={() => props.close?.()}>
        关闭模型选择
      </button>
    </div>
  );
}

interface DefaultModelsStubProps {
  connectionSettings?: ReactNode;
  close?: () => void;
  [key: string]: unknown;
}

export function StubDefaultModels(props: DefaultModelsStubProps) {
  return (
    <div data-default-models="">
      <span>默认模型设置</span>
      {props.connectionSettings}
      <button type="button" onClick={() => props.close?.()}>
        关闭默认模型设置
      </button>
    </div>
  );
}

export function stubOpenAttachmentPicker(input: unknown, kind: unknown) {
  attachmentPickerCalls.push({ input, kind });
}

/** Merge a deep module's real exports with stub overrides (used by vi.mock factories). */
export function withOverrides(original: unknown, overrides: Record<string, unknown>) {
  return { ...(original as Record<string, unknown>), ...overrides };
}

// ---------------------------------------------------------------------------
// Fake agent connection + conversation wire harness
// ---------------------------------------------------------------------------

export interface FakeMentions {
  readSessionTree: (request: unknown) => Promise<unknown>;
  searchWorkspaceFiles: (request: unknown) => Promise<unknown>;
  [key: string]: unknown;
}

export interface FakeModels {
  getModelLevels: (request: unknown) => Promise<unknown>;
  getSessionModelLevels: (request: unknown) => Promise<unknown>;
  getProviderUsage: () => Promise<unknown>;
  [key: string]: unknown;
}

export interface FakeConnectionOptions {
  clientId?: string;
  send?: (request: SendRequestLike) => Promise<CommandAck>;
  query?: (params: Record<string, unknown>) => Promise<unknown>;
  models?: FakeModels;
  mentions?: FakeMentions;
  recentSessions?: () => Promise<unknown>;
  attachments?: Partial<
    Pick<
      AgentConnection["agent"],
      "attachmentBeginV4" | "attachmentChunkV4" | "attachmentCommitV4" | "attachmentAbortV4"
    >
  >;
}

export function makeFakeConnection(options: FakeConnectionOptions = {}) {
  const clientId = options.clientId ?? "client-1";
  let frameListener: ((candidate: ConversationTopicWireCandidate) => void) | undefined;
  let ordinal = 0;
  const disposeFrame = vi.fn();
  const subscribe = vi.fn(
    async (params: { workspacePath: string; workspaceIdentity?: string; sessionId: string }) => ({
      ack: {
        subscriptionId: `sub-${params.sessionId}`,
        mode: "snapshot" as const,
        logEpoch: "epoch-1",
      },
    }),
  );
  const unsubscribe = vi.fn(async () => undefined);
  const resync = vi.fn(async () => ({}));
  const rowsRange = vi.fn(async () => ({
    rows: [] as WireConversationRow[],
    atRevision: 5,
    atLogEpoch: "epoch-1",
    hasMore: false,
  }));
  const send = vi.fn(options.send ?? (async (request: SendRequestLike) => ackFor(request)));
  const query = vi.fn(options.query ?? (async () => ({ results: [] })));
  const recentDispose = vi.fn();
  let recentListener: ((change: unknown) => void) | undefined;
  const turnDispose = vi.fn();
  const turnListeners = new Map<string, () => void>();
  const agent: Record<string, unknown> = {
    sendConversationCommandV4: send,
    queryConversationCommandsV4: query,
    subscribeConversationV4: subscribe,
    unsubscribeConversationV4: unsubscribe,
    resyncConversationV4: resync,
    conversationRowsRangeV4: rowsRange,
    onDynamicConversationFrame: vi.fn(
      (_workspace: unknown) => (callback: (candidate: ConversationTopicWireCandidate) => void) => {
        frameListener = callback;
        return { dispose: disposeFrame };
      },
    ),
    onDynamicRecentChatSessionsChanged: vi.fn(() => (callback: (change: unknown) => void) => {
      recentListener = callback;
      return { dispose: recentDispose };
    }),
    onDynamicChatTurnState: vi.fn((sessionId: string) => (callback: () => void) => {
      turnListeners.set(sessionId, callback);
      return { dispose: turnDispose };
    }),
    listRecentChatSessions: vi.fn(options.recentSessions ?? (async () => [])),
    getConversationCommandCatalog: vi.fn(async () => ({ commands: [] })),
    ...options.attachments,
  };
  const models: FakeModels = options.models ?? {
    getModelLevels: vi.fn(async () => {
      throw new Error("no model levels");
    }),
    getSessionModelLevels: vi.fn(async () => {
      throw new Error("no session model levels");
    }),
    getProviderUsage: vi.fn(async () => ({ accounts: [] })),
  };
  const mentions: FakeMentions = options.mentions ?? {
    readSessionTree: vi.fn(async () => []),
    searchWorkspaceFiles: vi.fn(async () => []),
  };
  const connection = { agent, models, mentions, clientId } as unknown as AgentConnection;

  const wire = (
    frame: ConversationTopicFrame,
    deliveryKind: "initial" | "online" | "recovery" = "initial",
  ): ConversationTopicWireCandidate =>
    ({
      wireVersion: V4_WIRE_PROTOCOL_VERSION,
      kind: "complete",
      deliveryKind,
      logicalFrameId: `frame-${++ordinal}`,
      logicalFrameOrdinal: ordinal,
      topic: frame.topic,
      subscriptionId: frame.subscriptionId,
      frame,
    }) as ConversationTopicWireCandidate;

  const snapshotFrame = (
    snapshot: ConversationSnapshot,
    frameOptions: {
      subscriptionId?: string;
      deliveryKind?: "initial" | "online" | "recovery";
    } = {},
  ) =>
    wire(
      {
        topic: `conversation/${snapshot.sessionId}`,
        subscriptionId: frameOptions.subscriptionId ?? `sub-${snapshot.sessionId}`,
        fromSeq: 0,
        toSeq: snapshot.seq,
        sentAt: 1000,
        payload: { kind: "snapshot", snapshot },
      } as ConversationTopicFrame,
      frameOptions.deliveryKind ?? "initial",
    );

  const deltaFrame = (
    fromSeq: number,
    toSeq: number,
    deltas: ConversationDelta[],
    frameOptions: { subscriptionId?: string; sessionId?: string } = {},
  ) =>
    wire({
      topic: `conversation/${frameOptions.sessionId ?? "sess-1"}`,
      subscriptionId: frameOptions.subscriptionId ?? `sub-${frameOptions.sessionId ?? "sess-1"}`,
      fromSeq,
      toSeq,
      sentAt: 1000 + toSeq,
      payload: { kind: "deltas", deltas },
    } as ConversationTopicFrame);

  const emit = (candidate: ConversationTopicWireCandidate) => {
    act(() => frameListener?.(candidate));
  };

  return {
    connection,
    agent,
    clientId,
    send,
    query,
    subscribe,
    unsubscribe,
    resync,
    rowsRange,
    disposeFrame,
    recentDispose,
    turnDispose,
    turnListeners,
    emitRecent: (change: unknown) => recentListener?.(change),
    wire,
    snapshotFrame,
    deltaFrame,
    emit,
  };
}

export type SessionRecordParam = Parameters<typeof buildConversationSnapshot>[0];

export function snapshotFor(
  rows: WireConversationRow[],
  overrides: Partial<SessionRecordParam> = {},
): ConversationSnapshot {
  const record: SessionRecordParam = {
    sessionId: "sess-1",
    workspaceKey: "/project",
    workspaceRef: { workspacePath: "/project" },
    skills: [],
    logEpoch: "epoch-1",
    seq: rows.length,
    revision: 5,
    phase: "completedSuccess",
    createdAt: 1,
    lastActivityAt: rows.length,
    meta: { title: "测试会话", titleSource: "generated" },
    rows,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    plan: null,
    queuedInputs: [],
    nextAdmissionSeq: 0,
    activeTurn: null,
    config: {
      provider: "provider",
      model: "model",
      thought: "medium",
      thoughtLevels: ["medium"],
      followupMode: "queue",
      mode: "build",
    },
    ...overrides,
  };
  return buildConversationSnapshot(record);
}

export function textRow(rowId: number, text = `reply-${rowId}`): WireConversationRow {
  return {
    kind: "assistantText",
    rowId,
    turnId: "turn-1",
    text,
    state: "complete",
    createdAt: rowId,
    createdAtSeq: rowId,
  } as WireConversationRow;
}

export function headerRow(rowId = 1): WireConversationRow {
  return {
    kind: "turnHeader",
    rowId,
    turnId: "turn-1",
    origin: "userInput",
    state: "completedSuccess",
    startedAt: 1,
    createdAt: 1,
    createdAtSeq: 1,
  } as WireConversationRow;
}
