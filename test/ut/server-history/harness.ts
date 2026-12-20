import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, type Mock } from "vitest";
import type { CommandAck, WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import type { ZCodeAgentConversationCommandParams } from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import {
  SessionRuntime,
  workspaceKeyOf,
  type SessionRecord,
  type WorkspaceRef,
} from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type {
  TuiChatHistory,
  TuiChatSource,
  TuiChatSummary,
} from "../../../packages/server/src/production/tui-chat-history.js";
import { userRow, type EngineSpies } from "../server-native/helpers.js";

export type CommandParams = ZCodeAgentConversationCommandParams;
export type Envelope = CommandParams["envelope"];

type BusinessArg = NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[1]>;

export interface FakeTuiSnapshot {
  rows: WireConversationRow[];
  phase: string;
  usage: SessionRecord["usage"];
  plan: SessionRecord["plan"];
  title: string;
  customTitle: boolean;
  selection?: { providerId: string; modelId: string; options?: { reasoningLevel?: string } };
  teamEnabled?: boolean;
  teamEntryId?: string;
  source: TuiChatSource;
  lastActivityAt: number;
  userEntryRows?: Map<string, number>;
}

function modelConfig() {
  return {
    provider: "test-provider",
    model: "test-model",
    thought: "default",
    thoughtLevels: ["default", "high"],
    followupMode: "queue" as const,
    mode: "build",
  };
}

function makeEngineParts() {
  const spies: EngineSpies = {
    run: vi.fn(async (): Promise<string> => {
      throw new Error("engine.run must not be called in server-history tests");
    }),
    skills: vi.fn(async () => []),
    releaseUnusedParent: vi.fn(async () => {}),
    deleteChat: vi.fn(async () => {}),
    rename: vi.fn(async () => undefined),
  };
  const engine = {
    ...spies,
    models: {
      config: vi.fn(
        (selection?: {
          providerId: string;
          modelId: string;
          options?: { reasoningLevel?: string };
        }) =>
          selection
            ? {
                ...modelConfig(),
                provider: selection.providerId,
                model: selection.modelId,
                thought: selection.options?.reasoningLevel ?? "default",
                modelSelection: selection,
              }
            : modelConfig(),
      ),
      chatDefaultConfig: vi.fn(() => modelConfig()),
      supportsRoleModels: vi.fn(async () => true),
      refreshSessionModelCatalogue: vi.fn(async () => true),
    },
    hasBackgroundWork: vi.fn(() => false),
    ownsParentWriter: vi.fn(() => false),
  } as unknown as OmpEngine;
  return { engine, spies };
}

function buildEnvelope(
  workspace: Required<WorkspaceRef>,
  input: {
    type: string;
    sessionId: string | null;
    commandId: string;
    payload: unknown;
    baseRevision?: number;
  },
): Envelope {
  return {
    workspace: {
      workspacePath: workspace.workspacePath,
      workspaceIdentity: workspace.workspaceIdentity,
      workspaceKey: workspace.workspaceIdentity,
    },
    commandId: input.commandId,
    clientId: "client-1",
    sessionId: input.sessionId,
    ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
    type: input.type,
    payload: input.payload,
    issuedAt: 1_700_000_000_000,
  } as unknown as Envelope;
}

// ── Fake TUI history (chat mode with an external native journal) ──

export interface TuiHarness {
  root: string;
  tuiRoot: string;
  runtime: SessionRuntime;
  service: NativeZCodeAgentService;
  engine: EngineSpies;
  summaries: TuiChatSummary[];
  snapshots: Map<string, FakeTuiSnapshot>;
  listSpy: Mock<(...args: never[]) => Promise<TuiChatSummary[]>>;
  openSpy: Mock<(...args: never[]) => Promise<{ snapshot: FakeTuiSnapshot } | undefined>>;
  setOpenError(error: Error | undefined): void;
  setActor(actor: string): void;
  openDiscussion(directory: string): { service: NativeZCodeAgentService; runtime: SessionRuntime };
  reopen(): void;
  cleanup(): void;
  envelope(input: {
    type: string;
    sessionId: string | null;
    commandId: string;
    payload: unknown;
    baseRevision?: number;
  }): Envelope;
  send(envelope: Envelope): Promise<CommandAck>;
}

export function tuiSummary(
  partial: Partial<TuiChatSummary> & Pick<TuiChatSummary, "sessionId" | "nativeId" | "directory">,
): TuiChatSummary {
  return {
    file: join(partial.directory, `${partial.nativeId}.jsonl`),
    title: `摘要-${partial.nativeId}`,
    customTitle: false,
    createdAt: 1_000,
    lastActivityAt: 2_000,
    ...partial,
  };
}

export function fakeSnapshot(input: {
  tuiRoot: string;
  nativeId: string;
  version?: string;
  rows?: WireConversationRow[];
  title?: string;
  customTitle?: boolean;
  lastActivityAt?: number;
  selection?: FakeTuiSnapshot["selection"];
}): FakeTuiSnapshot {
  return {
    rows: input.rows ?? [userRow(1, "历史问题")],
    phase: "completedSuccess",
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    plan: null,
    title: input.title ?? "历史标题",
    customTitle: input.customTitle ?? true,
    selection: input.selection,
    teamEnabled: false,
    teamEntryId: undefined,
    source: {
      root: input.tuiRoot,
      file: join(input.tuiRoot, `${input.nativeId}.jsonl`),
      nativeId: input.nativeId,
      version: input.version ?? "v1:journal-1",
    },
    lastActivityAt: input.lastActivityAt ?? 2_000,
  };
}

export function createTuiHarness({ discussion = false } = {}): TuiHarness {
  const root = mkdtempSync(join(tmpdir(), "zcode-server-history-tui-"));
  const exchange = join(root, "exchange");
  const tuiRoot = join(root, "tui-sessions");
  const workspaceIdentity = workspaceKeyOf({ workspacePath: root });
  const workspace: Required<WorkspaceRef> = { workspacePath: root, workspaceIdentity };
  const { engine, spies } = makeEngineParts();

  const summaries: TuiChatSummary[] = [];
  const snapshots = new Map<string, FakeTuiSnapshot>();
  let openError: Error | undefined;

  const listSpy = vi.fn(async (): Promise<TuiChatSummary[]> => [...summaries]);
  const openSpy = vi.fn(
    async (
      target: { file: string; nativeId?: string; version?: string },
      _directory: string,
      webId: string,
    ): Promise<{ snapshot: FakeTuiSnapshot } | undefined> => {
      if (openError) throw openError;
      const snapshot = snapshots.get(webId);
      if (!snapshot) return undefined;
      // Mirror the real journal reader: an unchanged version is not re-projected.
      if (target.version !== undefined && target.version === snapshot.source.version)
        return undefined;
      return { snapshot };
    },
  );

  const history = {
    root: tuiRoot,
    owns: (source: TuiChatSource) => source.root === tuiRoot,
    list: listSpy,
    open: openSpy,
  } as unknown as TuiChatHistory;

  let actor = "actor-1";
  const actorKey = () => actor;
  const standalone = discussion
    ? { actorKey, discussionDirectory: () => root }
    : { actorKey, resolveDirectory: async (path: string) => path, tuiHistory: history };

  let store = new ProductionStore("yellow", root, exchange);
  let runtime = new SessionRuntime();
  let service = new NativeZCodeAgentService(runtime, undefined, standalone, { engine, store });

  return {
    root,
    tuiRoot,
    get runtime() {
      return runtime;
    },
    get service() {
      return service;
    },
    engine: spies,
    summaries,
    snapshots,
    listSpy: listSpy as unknown as TuiHarness["listSpy"],
    openSpy: openSpy as unknown as TuiHarness["openSpy"],
    setOpenError(error) {
      openError = error;
    },
    setActor(nextActor) {
      actor = nextActor;
    },
    openDiscussion(directory) {
      const runtime = new SessionRuntime();
      const service = new NativeZCodeAgentService(
        runtime, undefined, { actorKey, discussionDirectory: () => directory }, { engine, store },
      );
      return { service, runtime };
    },
    reopen() {
      store.db.close();
      store = new ProductionStore("yellow", root, exchange);
      runtime = new SessionRuntime();
      service = new NativeZCodeAgentService(runtime, undefined, standalone, { engine, store });
    },
    cleanup() {
      try {
        store.db.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    envelope(input) {
      return buildEnvelope(workspace, input);
    },
    send(envelope) {
      return service.sendConversationCommandV4({
        workspacePath: workspace.workspacePath,
        workspaceIdentity: workspace.workspaceIdentity,
        envelope,
      } as CommandParams);
    },
  };
}

// ── AIReq discussions (business bridge with a controllable recent target) ──

export interface DiscussionHarness {
  root: string;
  workspace: Required<WorkspaceRef>;
  runtime: SessionRuntime;
  service: NativeZCodeAgentService;
  engine: EngineSpies;
  setTarget(sessionId: string, target: Record<string, unknown>): void;
  cleanup(): void;
  envelope(input: {
    type: string;
    sessionId: string | null;
    commandId: string;
    payload: unknown;
    baseRevision?: number;
  }): Envelope;
  send(envelope: Envelope): Promise<CommandAck>;
}

export function createDiscussionHarness(): DiscussionHarness {
  const root = mkdtempSync(join(tmpdir(), "zcode-server-history-discussion-"));
  const exchange = join(root, "exchange");
  const workspaceIdentity = workspaceKeyOf({ workspacePath: root });
  const workspace: Required<WorkspaceRef> = { workspacePath: root, workspaceIdentity };
  const { engine, spies } = makeEngineParts();
  const targets = new Map<string, Record<string, unknown>>();

  const business = {
    assertNativeWritable: () => {},
    prepareNativeInput: () => {},
    prepareOmpTurn: () => undefined,
    getNativeBinding: () => undefined,
    getDiscussionSkillDirectory: () => undefined,
    getDiscussionWorkspace: () => undefined,
    captureNativeReadPermission: () => () => true,
    recentDiscussionTarget: (sessionId: string) => targets.get(sessionId),
    isPublishedNativeSession: () => true,
    actorKey: () => "emp1:client1",
    registerNativeDraft: () => {},
  } as unknown as BusinessArg;

  const store = new ProductionStore("yellow", root, exchange);
  const runtime = new SessionRuntime();
  const service = new NativeZCodeAgentService(runtime, business, undefined, { engine, store });

  return {
    root,
    workspace,
    runtime,
    service,
    engine: spies,
    setTarget(sessionId, target) {
      targets.set(sessionId, target);
    },
    cleanup() {
      try {
        store.db.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    envelope(input) {
      return buildEnvelope(workspace, input);
    },
    send(envelope) {
      return service.sendConversationCommandV4({
        workspacePath: workspace.workspacePath,
        workspaceIdentity: workspace.workspaceIdentity,
        envelope,
      } as CommandParams);
    },
  };
}

export function discussionTarget(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    sessionId,
    projectId: `proj-${sessionId}`,
    irId: `ir-${sessionId}`,
    releaseId: "rel-1",
    phase: "requirements",
    projectName: "项目一",
    title: `讨论-${sessionId}`,
    ...overrides,
  };
}
