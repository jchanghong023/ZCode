import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "bun:test";
import type { CommandAck } from "@zcode/shared/zcode-protocol-v4";
import type { ZCodeAgentConversationCommandParams } from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import {
  SessionRuntime,
  workspaceKeyOf,
  type WorkspaceRef,
} from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type { EngineSpies } from "../server-native/helpers.js";

export type CommandParams = ZCodeAgentConversationCommandParams;
export type Envelope = CommandParams["envelope"];

type BusinessArg = NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[1]>;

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
    run: vi.fn<OmpEngine["run"]>(async () => {
      throw new Error("engine.run must not be called in server-history tests");
    }),
    skills: vi.fn(async () => []),
    releaseUnusedParent: vi.fn(async () => {}),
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

export function createFreeDiscussionHarness() {
  const root = mkdtempSync(join(tmpdir(), "zcode-server-free-discussion-"));
  const exchange = join(root, "exchange");
  const workspaceIdentity = workspaceKeyOf({ workspacePath: root });
  const workspace: Required<WorkspaceRef> = { workspacePath: root, workspaceIdentity };
  const { engine, spies } = makeEngineParts();
  let actor = "actor-1";
  const actorKey = () => actor;
  const standalone = { actorKey, discussionDirectory: () => root };
  let store = new ProductionStore("yellow", root, exchange);
  let runtime = new SessionRuntime();
  let service = new NativeZCodeAgentService(runtime, undefined, standalone, { engine, store });

  return {
    root,
    get runtime() {
      return runtime;
    },
    get service() {
      return service;
    },
    engine: spies,
    setActor(nextActor: string) {
      actor = nextActor;
    },
    openDiscussion(directory: string) {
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
    envelope(input: Parameters<typeof buildEnvelope>[1]) {
      return buildEnvelope(workspace, input);
    },
    send(envelope: Envelope) {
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
