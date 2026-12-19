// 修改配置（模型/思考档位/恢复默认/角色模型/实时切换门禁）：引擎端口以 mock 替代，不执行模型。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelLevelsView } from "@zcode/services";
import type {
  ConversationTopicWireCandidate,
  SessionUsageState,
} from "@zcode/shared/zcode-protocol-v4";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  type Harness,
} from "../server-native/helpers.js";
import type { SessionRecord } from "../../../packages/server/src/native/runtime.js";

interface ServiceInternal {
  production: {
    engine: Pick<OmpEngine, "models" | "switchLiveSessionModel" | "switchLiveSessionRoles">;
  };
  business: Pick<AIReqNativeBridge, "isPublishedNativeSession" | "getDiscussionWorkspace">;
}

let harness: Harness;

beforeEach(() => {
  harness = createHarness("chat");
});

afterEach(() => {
  harness.cleanup();
});

function sessionOf(sessionId: string): SessionRecord {
  const session = harness.runtime.sessions.get(sessionId);
  if (!session) throw new Error(`missing session ${sessionId}`);
  return session;
}

function internalOf(target: Harness): ServiceInternal {
  const internal: ServiceInternal = target.service as unknown as ServiceInternal;
  return internal;
}

function switchModel(
  target: Harness,
  sessionId: string,
  commandId: string,
  payload: Record<string, unknown>,
  baseRevision: number,
) {
  return target.send(
    target.envelope({
      type: "switchModelConfig",
      sessionId,
      commandId,
      payload,
      baseRevision,
    }),
  );
}

function markers(session: SessionRecord) {
  return session.rows.flatMap((row) =>
    row.kind === "timelineMarker" && row.marker.type === "modelChange" ? [row] : [],
  );
}

function usageFixture(cache: SessionUsageState["contextWindow"]): SessionUsageState {
  return {
    contextWindow: cache,
    cumulative: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 2 },
    activeModel: { providerId: "test-provider", modelId: "test-model", name: "Test" },
    effectiveThinkingLevel: "high",
  };
}

const cachedWindow: NonNullable<SessionUsageState["contextWindow"]> = {
  usedTokens: 40,
  maxTokens: 200,
  autoCompactThresholdTokens: 160,
  cache: {
    inputTokens: 10,
    cacheReadTokens: 3,
    cacheWriteTokens: 1,
    hitRate: null,
  },
};

describe("switchModelConfig commit effects", () => {
  it("thought-only change clears effective level but preserves usage window and active model; no-change switch adds no marker", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-thought", "cmd-cfg-thought-1");
    const session = sessionOf(sessionId);
    session.usage = usageFixture(cachedWindow);

    const thoughtOnly = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-thought",
      { provider: "test-provider", model: "test-model", thought: "high" },
      session.revision,
    );
    expect(thoughtOnly.status).toBe("accepted");
    expect(session.config.thought).toBe("high");
    expect(session.explicitModelSelection).toBe(true);
    expect(session.usage.contextWindow).toEqual(cachedWindow);
    expect(session.usage.activeModel).toMatchObject({ modelId: "test-model" });
    expect(session.usage.effectiveThinkingLevel).toBeUndefined();
    expect(markers(session)).toHaveLength(1);
    expect(markers(session)[0]?.marker).toMatchObject({
      type: "modelChange",
      fromProvider: "test-provider",
      fromModel: "test-model",
      fromThought: "default",
      toProvider: "test-provider",
      toModel: "test-model",
      toThought: "high",
    });

    session.usage.effectiveThinkingLevel = "high";
    const noChange = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-nochange",
      { provider: "test-provider", model: "test-model", thought: "high" },
      session.revision,
    );
    expect(noChange.status).toBe("accepted");
    expect(markers(session)).toHaveLength(1);
    expect(session.usage.effectiveThinkingLevel).toBe("high");
    expect(session.usage.contextWindow).toEqual(cachedWindow);
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("model change nulls window counters but keeps the cache when present, and drops the window when absent", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-model", "cmd-cfg-model-1");
    const session = sessionOf(sessionId);
    session.usage = usageFixture(cachedWindow);

    const first = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-model-a",
      { provider: "prov-b", model: "model-b", thought: "default" },
      session.revision,
    );
    expect(first.status).toBe("accepted");
    expect(session.usage.activeModel).toBeUndefined();
    expect(session.usage.contextWindow).toEqual({
      usedTokens: null,
      maxTokens: null,
      autoCompactThresholdTokens: null,
      cache: cachedWindow.cache,
    });
    // thought 未变：标记里不带 fromThought。
    expect(markers(session)[0]?.marker).not.toHaveProperty("fromThought");

    session.usage = usageFixture({
      usedTokens: 9,
      maxTokens: 99,
      autoCompactThresholdTokens: null,
    });
    const second = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-model-b",
      { provider: "prov-c", model: "model-c", thought: "default" },
      session.revision,
    );
    expect(second.status).toBe("accepted");
    expect(session.usage.contextWindow).toBeNull();
    expect(session.config).toMatchObject({ provider: "prov-c", model: "model-c" });
    expect(markers(session)).toHaveLength(2);
  });

  it("restoreDefault clears the explicit selection, and a missing default config is unavailable without side effects", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-restore", "cmd-cfg-restore-1");
    const session = sessionOf(sessionId);

    const explicit = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-restore-explicit",
      { provider: "prov-x", model: "model-x", thought: "low" },
      session.revision,
    );
    expect(explicit.status).toBe("accepted");
    expect(session.explicitModelSelection).toBe(true);

    const restored = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-restore-default",
      { provider: "ignored", model: "ignored", thought: "ignored", restoreDefault: true },
      session.revision,
    );
    expect(restored.status).toBe("accepted");
    expect(session.useChatDefaultModel).toBe(true);
    expect(session.explicitModelSelection).toBeUndefined();
    expect(session.config).toMatchObject({
      provider: "test-provider",
      model: "test-model",
      thought: "default",
    });

    const engine = internalOf(harness).production.engine;
    const originalDefault = engine.models.chatDefaultConfig;
    engine.models.chatDefaultConfig = vi.fn(() => null);
    const markerCount = markers(session).length;
    const unavailable = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-restore-missing",
      { provider: "ignored", model: "ignored", thought: "ignored", restoreDefault: true },
      session.revision,
    );
    expect(unavailable).toMatchObject({
      status: "rejected",
      reasonCode: "fault.omp.modelUnavailable",
    });
    expect(session.config).toMatchObject({ provider: "test-provider", model: "test-model" });
    expect(session.useChatDefaultModel).toBe(true);
    expect(markers(session)).toHaveLength(markerCount);
    engine.models.chatDefaultConfig = originalDefault;
  });

  it("catalogue refresh failure is unavailable; an unresolvable explicit selection is capability-unsupported", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-gates", "cmd-cfg-gates-1");
    const session = sessionOf(sessionId);
    const engine = internalOf(harness).production.engine;
    const originalRefresh = engine.models.refreshSessionModelCatalogue;
    const originalConfig = engine.models.config;

    engine.models.refreshSessionModelCatalogue = vi.fn(async () => false);
    const refreshFailed = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-refresh-fail",
      { provider: "prov-y", model: "model-y", thought: "high" },
      session.revision,
    );
    expect(refreshFailed).toMatchObject({
      status: "rejected",
      reasonCode: "fault.omp.modelUnavailable",
    });
    expect(session.config.model).toBe("test-model");
    expect(markers(session)).toHaveLength(0);

    engine.models.refreshSessionModelCatalogue = originalRefresh;
    engine.models.config = vi.fn(() => null);
    const unresolvable = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-unresolvable",
      { provider: "prov-y", model: "model-y", thought: "high" },
      session.revision,
    );
    expect(unresolvable).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });
    expect(session.config.model).toBe("test-model");
    expect(session.explicitModelSelection).toBe(false);
    engine.models.config = originalConfig;
  });
});

describe("switchModelConfig against a live turn", () => {
  it("applies the model to the live session and preserves usage; a live-switch failure leaves config untouched", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-live", "cmd-cfg-live-1");
    const session = sessionOf(sessionId);
    session.usage = usageFixture(cachedWindow);
    session.activeTurn = makeActiveTurn("turn-live-model");

    const liveSwitch = vi.fn(async () => true);
    internalOf(harness).production.engine.switchLiveSessionModel = liveSwitch;

    const applied = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-live-ok",
      { provider: "prov-live", model: "model-live", thought: "default" },
      session.revision,
    );
    expect(applied.status).toBe("accepted");
    expect(liveSwitch).toHaveBeenCalledExactlyOnceWith(
      "chat",
      sessionId,
      expect.objectContaining({ provider: "prov-live", model: "model-live" }),
      false,
    );
    expect(session.config).toMatchObject({ provider: "prov-live", model: "model-live" });
    // appliedLive：不重置 usage 窗口/活跃模型（与空闲切换不同）。
    expect(session.usage.contextWindow).toEqual(cachedWindow);
    expect(session.usage.activeModel).toMatchObject({ modelId: "test-model" });
    expect(markers(session)).toHaveLength(1);

    liveSwitch.mockRejectedValueOnce(new Error("live switch down"));
    const failed = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-live-fail",
      { provider: "prov-z", model: "model-z", thought: "default" },
      session.revision,
    );
    expect(failed).toMatchObject({
      status: "rejected",
      reasonCode: "fault.omp.modelUnavailable",
    });
    expect(session.config).toMatchObject({ provider: "prov-live", model: "model-live" });
    expect(markers(session)).toHaveLength(1);
  });

  it("an aborted (stopping) turn is not switched live; the commit still lands without calling the live port", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-aborted", "cmd-cfg-aborted-1");
    const session = sessionOf(sessionId);
    const active = makeActiveTurn("turn-aborted-model");
    active.controller.abort();
    session.activeTurn = active;

    const liveSwitch = vi.fn(async () => true);
    internalOf(harness).production.engine.switchLiveSessionModel = liveSwitch;

    const ack = await switchModel(
      harness,
      sessionId,
      "cmd-cfg-aborted-ok",
      { provider: "prov-s", model: "model-s", thought: "default" },
      session.revision,
    );
    expect(ack.status).toBe("accepted");
    expect(liveSwitch).not.toHaveBeenCalled();
    expect(session.config).toMatchObject({ provider: "prov-s", model: "model-s" });
    expect(markers(session)).toHaveLength(1);
  });

  it("serializes concurrent switches: the second waits for the first write, then fails stale", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-race", "cmd-cfg-race-1");
    const session = sessionOf(sessionId);
    const baseRevision = session.revision;
    const engine = internalOf(harness).production.engine;
    const originalRefresh = engine.models.refreshSessionModelCatalogue;

    const refreshGate = Promise.withResolvers<boolean>();
    const refresh = vi.fn(() => refreshGate.promise);
    engine.models.refreshSessionModelCatalogue = refresh;

    const firstPromise = switchModel(
      harness,
      sessionId,
      "cmd-cfg-race-first",
      { provider: "prov-first", model: "model-first", thought: "default" },
      baseRevision,
    );
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), {
      timeout: 5000,
      interval: 5,
    });
    const secondPromise = switchModel(
      harness,
      sessionId,
      "cmd-cfg-race-second",
      { provider: "prov-second", model: "model-second", thought: "default" },
      baseRevision,
    );
    refreshGate.resolve(true);

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    engine.models.refreshSessionModelCatalogue = originalRefresh;
    expect(first.status).toBe("accepted");
    expect(second).toMatchObject({ status: "rejected", reasonCode: "proto.staleRevision" });
    expect(session.config).toMatchObject({ provider: "prov-first", model: "model-first" });
    expect(markers(session)).toHaveLength(1);
  });
});

describe("switchRoleModels", () => {
  function switchRoles(
    sessionId: string,
    commandId: string,
    roleModels: Record<string, string>,
    revision: number,
  ) {
    return harness.send(
      harness.envelope({
        type: "switchRoleModels",
        sessionId,
        commandId,
        payload: { roleModels },
        baseRevision: revision,
      }),
    );
  }

  it("commits supported changes, noops support checks for identical selections, and rejects unsupported or failing probes", async () => {
    const currentSessionId = await createDraftSession(harness, "sess-roles", "cmd-roles-1");
    const session = sessionOf(currentSessionId);
    const engine = internalOf(harness).production.engine;
    const supports = vi.fn(async () => true);
    engine.models.supportsRoleModels = supports;

    const first = await switchRoles(
      currentSessionId,
      "cmd-roles-first",
      { slow: "prov-slow:model-slow" },
      session.revision,
    );
    expect(first.status).toBe("accepted");
    expect(supports).toHaveBeenCalledTimes(1);
    expect(session.config.roleModels).toEqual({ slow: "prov-slow:model-slow" });
    expect(markers(session)).toHaveLength(0);

    const identical = await switchRoles(
      currentSessionId,
      "cmd-roles-identical",
      { slow: "prov-slow:model-slow" },
      session.revision,
    );
    expect(identical.status).toBe("accepted");
    expect(supports).toHaveBeenCalledTimes(1);

    supports.mockResolvedValueOnce(false);
    const unsupported = await switchRoles(
      currentSessionId,
      "cmd-roles-unsupported",
      { slow: "prov-other:model-other" },
      session.revision,
    );
    expect(unsupported).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });
    expect(session.config.roleModels).toEqual({ slow: "prov-slow:model-slow" });

    supports.mockRejectedValueOnce(new Error("probe down"));
    const probeFailed = await switchRoles(
      currentSessionId,
      "cmd-roles-probe-fail",
      { fast: "prov-fast:model-fast", slow: "prov-slow:model-slow" },
      session.revision,
    );
    expect(probeFailed).toMatchObject({
      status: "rejected",
      reasonCode: "fault.omp.modelUnavailable",
    });
    expect(session.config.roleModels).toEqual({ slow: "prov-slow:model-slow" });
  });

  it("applies role changes to a live turn through the live port and leaves config untouched when it fails", async () => {
    const currentSessionId = await createDraftSession(
      harness,
      "sess-roles-live",
      "cmd-roles-live-1",
    );
    const session = sessionOf(currentSessionId);
    session.activeTurn = makeActiveTurn("turn-live-roles");
    const engine = internalOf(harness).production.engine;
    engine.models.supportsRoleModels = vi.fn(async () => true);
    const liveRoles = vi.fn(async () => true);
    engine.switchLiveSessionRoles = liveRoles;

    const applied = await switchRoles(
      currentSessionId,
      "cmd-roles-live-ok",
      { slow: "prov-slow:model-slow" },
      session.revision,
    );
    expect(applied.status).toBe("accepted");
    expect(liveRoles).toHaveBeenCalledExactlyOnceWith("chat", currentSessionId, {
      slow: "prov-slow:model-slow",
    });
    expect(session.config.roleModels).toEqual({ slow: "prov-slow:model-slow" });

    liveRoles.mockRejectedValueOnce(new Error("roles live down"));
    const failed = await switchRoles(
      currentSessionId,
      "cmd-roles-live-fail",
      { slow: "prov-new:model-new" },
      session.revision,
    );
    expect(failed).toMatchObject({
      status: "rejected",
      reasonCode: "fault.omp.modelUnavailable",
    });
    expect(session.config.roleModels).toEqual({ slow: "prov-slow:model-slow" });
  });
});

describe("model configuration reads", () => {
  it("refreshes inherited defaults for idle subscribers without adding a model-change entry", async () => {
    const sessionId = await createDraftSession(harness);
    const session = sessionOf(sessionId);
    const target = { ...harness.workspace, sessionId };
    await expect(
      switchModel(
        harness,
        sessionId,
        "inherit",
        {
          provider: "unused",
          model: "unused",
          thought: "default",
          restoreDefault: true,
        },
        session.revision,
      ),
    ).resolves.toMatchObject({ status: "accepted" });

    const catalogue = internalOf(harness).production.engine.models;
    const current = catalogue.chatDefaultConfig(harness.root);
    if (!current) throw new Error("expected catalogue default");
    catalogue.chatDefaultConfig = vi.fn(() => ({
      ...current,
      thoughtLevels: ["default", "medium"],
    }));
    const frames: ConversationTopicWireCandidate[] = [];
    const listener = harness.service.onDynamicConversationFrame(harness.workspace)((frame) =>
      frames.push(frame),
    );
    try {
      const before = session.revision;
      const { ack } = await harness.service.subscribeConversationV4(target);
      const snapshot = logicalFrames(frames).find(
        (frame) => frame.subscriptionId === ack.subscriptionId,
      )?.payload;
      expect(snapshot).toMatchObject({
        kind: "snapshot",
        snapshot: {
          config: {
            model: "test-model",
            thoughtLevels: ["default", "medium"],
            modelOverridden: false,
          },
        },
      });
      expect(session.revision).toBeGreaterThan(before);
      expect(markers(session)).toEqual([]);
      const after = session.revision;
      await harness.service.subscribeConversationV4(target);
      expect(session.revision).toBe(after);
    } finally {
      listener.dispose();
    }
  });

  it("re-reads model levels if the configured model changes during the catalogue query", async () => {
    const sessionId = await createDraftSession(harness);
    const session = sessionOf(sessionId);
    const stale = Promise.withResolvers<ModelLevelsView>();
    const entered = Promise.withResolvers<void>();
    const selected = { providerId: "new-provider", modelId: "new-model", thought: "high" };
    const current: ModelLevelsView = {
      revision: "current",
      roles: ["default"],
      levels: { default: selected },
      models: [],
    };
    const query = vi
      .fn<OmpEngine["models"]["getSessionModelLevels"]>()
      .mockImplementationOnce(() => {
        entered.resolve();
        return stale.promise;
      })
      .mockResolvedValue(current);
    internalOf(harness).production.engine.models.getSessionModelLevels = query;
    const view = harness.service.getSessionModelLevels({ ...harness.workspace, sessionId });
    await entered.promise;

    await expect(
      switchModel(
        harness,
        sessionId,
        "change-selection",
        {
          provider: selected.providerId,
          model: selected.modelId,
          thought: selected.thought,
        },
        session.revision,
      ),
    ).resolves.toMatchObject({ status: "accepted" });
    stale.resolve({ revision: "stale", roles: ["default"], levels: { default: null }, models: [] });
    await expect(view).resolves.toEqual(current);
    expect(query).toHaveBeenNthCalledWith(1, harness.root, undefined, undefined);
    expect(query).toHaveBeenNthCalledWith(
      2,
      harness.root,
      {
        providerId: selected.providerId,
        modelId: selected.modelId,
        options: { reasoningLevel: selected.thought },
      },
      undefined,
    );
    expect(harness.engine.run).not.toHaveBeenCalled();
  });
});

describe("unsupported config commands and aireq publication gate", () => {
  it("setFollowupMode and switchCollaborationMode are capability-unsupported and leave config untouched", async () => {
    const sessionId = await createDraftSession(harness, "sess-cfg-unsupported", "cmd-cfg-unsup-1");
    const session = sessionOf(sessionId);

    const followup = await harness.send(
      harness.envelope({
        type: "setFollowupMode",
        sessionId,
        commandId: "cmd-cfg-followup",
        payload: { mode: "guide" },
        baseRevision: session.revision,
      }),
    );
    expect(followup).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });
    expect(session.config.followupMode).toBe("queue");

    const collaboration = await harness.send(
      harness.envelope({
        type: "switchCollaborationMode",
        sessionId,
        commandId: "cmd-cfg-collab",
        payload: { mode: "plan" },
        baseRevision: session.revision,
      }),
    );
    expect(collaboration).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });
    expect(session.config.mode).toBe("build");
  });

  it("aireq unpublished sessions cannot switch models; published sessions switch in aireq scope", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, { sessionId: "sess-aireq-model" });
      aireq.runtime.sessions.set(session.sessionId, session);
      const internal = internalOf(aireq);
      const refresh = vi.fn(async () => true);
      internal.production.engine.models.refreshSessionModelCatalogue = refresh;
      internal.business.getDiscussionWorkspace = () => ({
        path: aireq.workspace.workspacePath,
        identity: aireq.workspace.workspaceIdentity,
        directory: aireq.root,
      });

      internal.business.isPublishedNativeSession = () => false;
      const unpublished = await switchModel(
        aireq,
        session.sessionId,
        "cmd-aireq-model-unpub",
        { provider: "prov-a", model: "model-a", thought: "high" },
        session.revision,
      );
      expect(unpublished).toMatchObject({
        status: "rejected",
        reasonCode: "fault.command.capabilityUnsupported",
      });
      expect(refresh).not.toHaveBeenCalled();
      expect(session.config.model).toBe("test-model");

      internal.business.isPublishedNativeSession = () => true;
      const published = await switchModel(
        aireq,
        session.sessionId,
        "cmd-aireq-model-pub",
        { provider: "prov-a", model: "model-a", thought: "high" },
        session.revision,
      );
      expect(published.status).toBe("accepted");
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(session.config).toMatchObject({
        provider: "prov-a",
        model: "model-a",
        thought: "high",
      });
      expect(session.explicitModelSelection).toBe(true);
      expect(aireq.engine.run).not.toHaveBeenCalled();
    } finally {
      aireq.cleanup();
    }
  });
});
