import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, type Mock } from "vitest";
import {
  conversationTopicFrameSchema,
  type CommandAck,
  type ConversationTopicFrame,
  type ConversationTopicWireCandidate,
  type WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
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

export type CommandParams = ZCodeAgentConversationCommandParams;
export type Envelope = CommandParams["envelope"];

export function logicalFrames(frames: ConversationTopicWireCandidate[]): ConversationTopicFrame[] {
  return frames
    .filter((wire) => wire.kind === "complete")
    .map((wire) => conversationTopicFrameSchema.parse(wire.frame));
}

export interface EngineSpies {
  run: Mock<() => Promise<string>>;
  skills: Mock<() => Promise<never[]>>;
  releaseUnusedParent: Mock<() => Promise<void>>;
  deleteChat: Mock<() => Promise<void>>;
  rename: Mock<() => Promise<undefined>>;
}

export function sha256Ref(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function userRow(
  rowId: number,
  text: string,
  extra: Partial<Extract<WireConversationRow, { kind: "userInput" }>> = {},
): WireConversationRow {
  return {
    kind: "userInput",
    rowId,
    turnId: `turn-${rowId}`,
    entityId: `entity-${rowId}`,
    createdAt: 1_700_000_000_000 + rowId,
    createdAtSeq: rowId,
    text,
    origin: "realUser",
    sourceCommandId: `cmd-row-${rowId}`,
    clientId: "client-1",
    ...extra,
  };
}

export function makeSession(
  workspace: WorkspaceRef,
  overrides: Partial<SessionRecord> = {},
): SessionRecord {
  const workspaceIdentity = workspaceKeyOf(workspace);
  return {
    sessionId: "sess-test",
    workspaceKey: workspaceIdentity,
    workspaceRef: { workspacePath: workspace.workspacePath, workspaceIdentity },
    skills: [],
    logEpoch: "epoch-test",
    seq: 0,
    revision: 0,
    phase: "draft",
    createdAt: 1_700_000_000_000,
    lastActivityAt: 1_700_000_000_000,
    meta: { title: "测试会话", titleSource: "generated" },
    rows: [],
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    plan: null,
    queuedInputs: [],
    nextAdmissionSeq: 1,
    activeTurn: null,
    config: {
      provider: "test-provider",
      model: "test-model",
      thought: "default",
      thoughtLevels: ["default", "high"],
      followupMode: "queue",
      mode: "build",
    },
    ...overrides,
  };
}

export function makeActiveTurn(foregroundExecutionId = "turn-active-1") {
  return {
    controller: new AbortController(),
    work: {
      kind: "primaryTurn" as const,
      foregroundExecutionId,
      sourceCommandId: "cmd-active",
      startedAt: 1_700_000_000_000,
    },
  };
}

type BusinessArg = NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[1]>;

export interface Harness {
  root: string;
  workspace: Required<WorkspaceRef>;
  store: ProductionStore;
  runtime: SessionRuntime;
  service: NativeZCodeAgentService;
  engine: EngineSpies;
  setActor(actor: string): void;
  actor(): string;
  reopen(): void;
  cleanup(): void;
  envelope(input: {
    type: Envelope["type"];
    sessionId: string | null;
    commandId: string;
    payload: unknown;
    baseRevision?: number;
  }): Envelope;
  send(envelope: Envelope): Promise<CommandAck>;
}

export function createHarness(mode: "chat" | "aireq" = "chat", existingRoot?: string): Harness {
  const root = existingRoot ?? mkdtempSync(join(tmpdir(), "zcode-server-native-"));
  const exchange = join(root, "exchange");
  let actor = "actor-1";
  const workspaceIdentity = workspaceKeyOf({ workspacePath: root });
  const workspace: Required<WorkspaceRef> = { workspacePath: root, workspaceIdentity };

  const modelConfig = () => ({
    provider: "test-provider",
    model: "test-model",
    thought: "default",
    thoughtLevels: ["default", "high"],
    followupMode: "queue" as const,
    mode: "build",
  });
  const engineSpy = {
    run: vi.fn(async (): Promise<string> => {
      throw new Error("engine.run must not be called in server-native tests");
    }),
    skills: vi.fn(async () => []),
    releaseUnusedParent: vi.fn(async () => {}),
    deleteChat: vi.fn(async () => {}),
    rename: vi.fn(async () => undefined),
  };
  const engine = {
    ...engineSpy,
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

  const standalone =
    mode === "chat"
      ? { actorKey: () => actor, resolveDirectory: async (path: string) => path }
      : undefined;
  const business =
    mode === "aireq"
      ? ({
          assertNativeWritable: () => {},
          prepareNativeInput: () => {},
          prepareOmpTurn: () => undefined,
          getNativeBinding: () => undefined,
          getDiscussionSkillDirectory: () => undefined,
          getDiscussionWorkspace: () => undefined,
          captureNativeReadPermission: () => () => true,
          recentDiscussionTarget: () => undefined,
          isPublishedNativeSession: () => true,
          actorKey: () => actor,
          registerNativeDraft: () => {},
        } as unknown as BusinessArg)
      : undefined;

  let store = new ProductionStore("yellow", root, exchange);
  let runtime = new SessionRuntime();
  let service = new NativeZCodeAgentService(runtime, business, standalone, { engine, store });

  const harness: Harness = {
    root,
    workspace,
    get store() {
      return store;
    },
    get runtime() {
      return runtime;
    },
    get service() {
      return service;
    },
    engine: engineSpy,
    setActor(next) {
      actor = next;
    },
    actor: () => actor,
    reopen() {
      store.db.close();
      store = new ProductionStore("yellow", root, exchange);
      runtime = new SessionRuntime();
      service = new NativeZCodeAgentService(runtime, business, standalone, { engine, store });
    },
    cleanup() {
      try {
        store.db.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    envelope({ type, sessionId, commandId, payload, baseRevision }) {
      return {
        workspace: {
          workspacePath: workspace.workspacePath,
          workspaceIdentity: workspace.workspaceIdentity,
          workspaceKey: workspace.workspaceIdentity,
        },
        commandId,
        clientId: "client-1",
        sessionId,
        ...(baseRevision !== undefined ? { baseRevision } : {}),
        type,
        payload,
        issuedAt: 1_700_000_000_000,
      };
    },
    send(envelope) {
      return service.sendConversationCommandV4({
        workspacePath: workspace.workspacePath,
        workspaceIdentity: workspace.workspaceIdentity,
        envelope,
      });
    },
  };
  return harness;
}

export async function createDraftSession(
  harness: Harness,
  sessionId = "sess-1",
  commandId = "cmd-create-1",
): Promise<string> {
  const ack = await harness.send(
    harness.envelope({
      type: "createSession",
      sessionId: null,
      commandId,
      payload: { sessionId },
    }),
  );
  if (ack.status !== "accepted" || ack.result?.type !== "createSession") {
    throw new Error(`draft creation failed: ${JSON.stringify(ack)}`);
  }
  return ack.result.sessionId;
}
