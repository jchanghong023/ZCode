// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import {
  DRAFT_CONNECTION_REBUILD_GATE_IDLE,
  DRAFT_CONNECTION_REBUILD_TIMEOUT_MS,
  reduceDraftConnectionRebuildGate,
  useDraftConnectionRebuildGate,
} from "../../../packages/ui/src/v4/composer/useDraftConnectionRebuildGate.js";
import {
  resolveModelSelectionReadinessStatus,
  useDraftModelReadinessGate,
} from "../../../packages/ui/src/v4/composer/useDraftModelReadinessGate.js";
import { MODEL_CONFIG_MISSING_UI_ERROR_CODE } from "../../../packages/ui/src/lib/chatPrepareError.js";
import { flush, renderHook } from "./harness.js";

const hoisted = vi.hoisted(() => ({ invalidateDraftRuntime: vi.fn() }));

vi.mock("@/store/zcodeSessionStore.js", () => ({
  useZCodeSessionStore: {
    getState: () => ({ invalidateDraftRuntime: hoisted.invalidateDraftRuntime }),
  },
}));

type ConnectionProps = Parameters<typeof useDraftConnectionRebuildGate>[0];
type ReadinessProps = Parameters<typeof useDraftModelReadinessGate>[0];
type ModelService = IServiceAccessor["modelSelectionService"];

function connectionProps(overrides: Partial<ConnectionProps> = {}): ConnectionProps {
  return {
    enabled: true,
    workspacePath: "/ws-gate",
    prewarmSessionId: "prewarm-1",
    ...overrides,
  };
}

function makeView(modelCount: number): WebModelSelectionView {
  return {
    revision: 7,
    providers: [
      {
        providerId: "glm",
        config: {},
        models:
          modelCount === 0
            ? []
            : Array.from({ length: modelCount }, (_, index) => ({
                modelId: `model-${index}`,
                config: {
                  properties: { inputFormat: { supportsImage: true } },
                  optionSpecs: { reasoningLevel: { values: ["high"] } },
                },
              })),
      },
    ],
  } as unknown as WebModelSelectionView;
}

function makeModelService(getView: ModelService["getView"]): ModelService {
  return { getView } as unknown as ModelService;
}

describe("reduceDraftConnectionRebuildGate", () => {
  it("starts rebuilding on connection replacement and remembers the replaced session", () => {
    const next = reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
      type: "connectionReplaced",
      prewarmSessionId: "prewarm-1",
    });
    expect(next).toEqual({ epoch: 1, pendingFrom: "prewarm-1", rebuilding: true });
  });

  it("re-entering replacement during rebuild bumps epoch so the timer restarts", () => {
    const first = reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
      type: "connectionReplaced",
      prewarmSessionId: "prewarm-1",
    });
    const second = reduceDraftConnectionRebuildGate(first, {
      type: "connectionReplaced",
      prewarmSessionId: null,
    });
    expect(second).toEqual({ epoch: 2, pendingFrom: null, rebuilding: true });
  });

  it("keeps the gate closed while binding is null or still the replaced session", () => {
    const rebuilding = reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
      type: "connectionReplaced",
      prewarmSessionId: "prewarm-1",
    });
    expect(
      reduceDraftConnectionRebuildGate(rebuilding, {
        type: "prewarmSessionChanged",
        prewarmSessionId: null,
      }),
    ).toBe(rebuilding);
    expect(
      reduceDraftConnectionRebuildGate(rebuilding, {
        type: "prewarmSessionChanged",
        prewarmSessionId: "prewarm-1",
      }),
    ).toBe(rebuilding);
  });

  it("opens the gate when a different non-empty prewarm session appears", () => {
    const rebuilding = reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
      type: "connectionReplaced",
      prewarmSessionId: "prewarm-1",
    });
    expect(
      reduceDraftConnectionRebuildGate(rebuilding, {
        type: "prewarmSessionChanged",
        prewarmSessionId: "prewarm-2",
      }),
    ).toEqual({ epoch: 1, pendingFrom: null, rebuilding: false });
  });

  it("ignores session changes and timeouts while idle (same state reference)", () => {
    expect(
      reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
        type: "prewarmSessionChanged",
        prewarmSessionId: "anything",
      }),
    ).toBe(DRAFT_CONNECTION_REBUILD_GATE_IDLE);
    expect(
      reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
        type: "rebuildTimeout",
      }),
    ).toBe(DRAFT_CONNECTION_REBUILD_GATE_IDLE);
  });

  it("timeout only reopens the send gate; epoch and pendingFrom survive for a late binding", () => {
    const rebuilding = reduceDraftConnectionRebuildGate(DRAFT_CONNECTION_REBUILD_GATE_IDLE, {
      type: "connectionReplaced",
      prewarmSessionId: "prewarm-1",
    });
    expect(reduceDraftConnectionRebuildGate(rebuilding, { type: "rebuildTimeout" })).toEqual({
      epoch: 1,
      pendingFrom: "prewarm-1",
      rebuilding: false,
    });
  });
});

describe("useDraftConnectionRebuildGate", () => {
  beforeEach(() => {
    hoisted.invalidateDraftRuntime.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setupConnection(overrides: Partial<ConnectionProps> = {}) {
    let listener: (() => void) | null = null;
    const subscribe = vi.fn((next: () => void) => {
      listener = next;
      return () => {
        listener = null;
      };
    });
    const hooked = renderHook(
      (props: ConnectionProps) => useDraftConnectionRebuildGate(props),
      connectionProps({ onConnectionReplaced: subscribe, ...overrides }),
    );
    return {
      ...hooked,
      fireReplacement: () => {
        if (!listener) throw new Error("gate did not subscribe");
        act(() => listener?.());
      },
      subscribed: () => listener !== null,
      subscribe,
    };
  }

  it("blocks sending after replacement until a new prewarm session appears, and invalidates the draft runtime", async () => {
    const gate = setupConnection();
    expect(gate.current().rebuilding).toBe(false);
    gate.fireReplacement();
    expect(gate.current().rebuilding).toBe(true);
    expect(hoisted.invalidateDraftRuntime).toHaveBeenCalledWith("/ws-gate", undefined);

    // The retire window reports null binding: gate must stay closed.
    gate.rerenderProps(
      connectionProps({ onConnectionReplaced: gate.subscribe, prewarmSessionId: null }),
    );
    expect(gate.current().rebuilding).toBe(true);
    // Same (replaced) id reappearing must not open it either.
    gate.rerenderProps(
      connectionProps({ onConnectionReplaced: gate.subscribe, prewarmSessionId: "prewarm-1" }),
    );
    expect(gate.current().rebuilding).toBe(true);

    gate.rerenderProps(
      connectionProps({ onConnectionReplaced: gate.subscribe, prewarmSessionId: "prewarm-2" }),
    );
    expect(gate.current().rebuilding).toBe(false);
    await flush();
  });

  it("ignores replacement events while disabled (formal session keeps its id)", () => {
    const gate = setupConnection({ enabled: false });
    gate.fireReplacement();
    expect(gate.current().rebuilding).toBe(false);
    expect(hoisted.invalidateDraftRuntime).not.toHaveBeenCalled();
  });

  it("reads the latest enabled/prewarm values at event time, not subscription time", () => {
    const gate = setupConnection({ workspaceIdentity: "remote-1" });
    gate.rerenderProps(
      connectionProps({
        onConnectionReplaced: gate.subscribe,
        workspaceIdentity: "remote-1",
        enabled: false,
        prewarmSessionId: "prewarm-9",
      }),
    );
    gate.fireReplacement();
    expect(gate.current().rebuilding).toBe(false);
    expect(hoisted.invalidateDraftRuntime).not.toHaveBeenCalled();

    gate.rerenderProps(
      connectionProps({
        onConnectionReplaced: gate.subscribe,
        workspaceIdentity: "remote-1",
        enabled: true,
        prewarmSessionId: "prewarm-9",
      }),
    );
    gate.fireReplacement();
    expect(gate.current().rebuilding).toBe(true);
    expect(hoisted.invalidateDraftRuntime).toHaveBeenLastCalledWith("/ws-gate", "remote-1");
  });

  it("reopens after the timeout window even if no new session ever arrives", async () => {
    vi.useFakeTimers();
    const gate = setupConnection({ timeoutMs: 1000 });
    gate.fireReplacement();
    expect(gate.current().rebuilding).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(gate.current().rebuilding).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(gate.current().rebuilding).toBe(false);
  });

  it("restarts the timeout when a second replacement lands mid-rebuild", async () => {
    vi.useFakeTimers();
    const gate = setupConnection({ timeoutMs: 1000 });
    gate.fireReplacement();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    gate.fireReplacement();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    // 1200ms after the first replacement, but only 600ms after the second.
    expect(gate.current().rebuilding).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(gate.current().rebuilding).toBe(false);
  });

  it("defaults to the documented 5s window and unsubscribes on unmount", async () => {
    vi.useFakeTimers();
    const gate = setupConnection();
    gate.fireReplacement();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_CONNECTION_REBUILD_TIMEOUT_MS - 1);
    });
    expect(gate.current().rebuilding).toBe(true);
    gate.unmount();
    expect(gate.subscribed()).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
  });

  it("works without an onConnectionReplaced source (never rebuilds)", () => {
    const hooked = renderHook(
      (props: ConnectionProps) => useDraftConnectionRebuildGate(props),
      connectionProps(),
    );
    expect(hooked.current().rebuilding).toBe(false);
    hooked.rerenderProps(connectionProps({ prewarmSessionId: "prewarm-2" }));
    expect(hooked.current().rebuilding).toBe(false);
  });
});

describe("resolveModelSelectionReadinessStatus", () => {
  it("is ready when any provider carries a model, missing when the catalog is empty", () => {
    expect(resolveModelSelectionReadinessStatus(makeView(1))).toBe("ready");
    expect(resolveModelSelectionReadinessStatus(makeView(0))).toBe("missing");
    expect(
      resolveModelSelectionReadinessStatus({
        revision: 1,
        providers: [],
      } as unknown as WebModelSelectionView),
    ).toBe("missing");
  });
});

describe("useDraftModelReadinessGate", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(getView: ModelService["getView"], overrides: Partial<ReadinessProps> = {}) {
    const service = makeModelService(getView);
    const props: ReadinessProps = {
      workspacePath: "/ws-ready",
      sessionId: null,
      modelSelectionService: service,
      ...overrides,
    };
    return renderHook((p: ReadinessProps) => useDraftModelReadinessGate(p), props);
  }

  it("blocks agent startup while checking, then allows it once models exist", async () => {
    const view = Promise.withResolvers<WebModelSelectionView>();
    const gate = setup(() => view.promise);
    // First frame of a fresh draft must not inherit a ready state.
    expect(gate.current().agentStartupAllowed).toBe(false);
    expect(gate.current().error).toBeNull();
    await act(async () => {
      view.resolve(makeView(2));
    });
    await flush();
    expect(gate.current().agentStartupAllowed).toBe(true);
    expect(gate.current().error).toBeNull();
  });

  it("surfaces the config-missing banner when the catalog has no models at all", async () => {
    const gate = setup(async () => makeView(0));
    await flush();
    expect(gate.current().agentStartupAllowed).toBe(false);
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
  });

  it("dismiss hides the banner; a fresh missing verdict reveals it again via markProviderNotReady", async () => {
    const gate = setup(async () => makeView(0));
    await flush();
    expect(gate.current().error).not.toBeNull();
    act(() => gate.current().dismissError());
    expect(gate.current().error).toBeNull();
    expect(gate.current().agentStartupAllowed).toBe(false);
    act(() => gate.current().markProviderNotReady());
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
  });

  it("registry read failure falls back to the host gate (startup allowed, no banner)", async () => {
    const gate = setup(async () => {
      throw new Error("registry down");
    });
    await flush();
    expect(gate.current().agentStartupAllowed).toBe(true);
    expect(gate.current().error).toBeNull();
  });

  it("does not consult the registry for a bound formal session", async () => {
    const getView = vi.fn(async () => makeView(0));
    const gate = setup(getView, { sessionId: "sess-1" });
    await flush();
    expect(getView).not.toHaveBeenCalled();
    expect(gate.current().agentStartupAllowed).toBe(true);
    expect(gate.current().error).toBeNull();
    await expect(gate.current().ensureReadyForSend()).resolves.toBe(true);
    expect(getView).not.toHaveBeenCalled();
  });

  it("does not consult the registry for a non-zcode provider", async () => {
    const getView = vi.fn(async () => makeView(0));
    const gate = setup(getView, { provider: "anthropic" as ReadinessProps["provider"] });
    await flush();
    expect(getView).not.toHaveBeenCalled();
    expect(gate.current().agentStartupAllowed).toBe(true);
  });

  it("ensureReadyForSend re-reads authoritatively: missing blocks, ready and failure pass", async () => {
    const getView = vi.fn(async () => makeView(1));
    const gate = setup(getView);
    await flush();
    expect(gate.current().agentStartupAllowed).toBe(true);
    const callsAfterMount = getView.mock.calls.length;

    getView.mockResolvedValue(makeView(0));
    await expect(act(async () => gate.current().ensureReadyForSend())).resolves.toBe(false);
    expect(getView.mock.calls.length).toBe(callsAfterMount + 1);
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
    expect(gate.current().agentStartupAllowed).toBe(false);

    getView.mockResolvedValue(makeView(1));
    await expect(act(async () => gate.current().ensureReadyForSend())).resolves.toBe(true);
    expect(gate.current().error).toBeNull();
    expect(gate.current().agentStartupAllowed).toBe(true);

    getView.mockRejectedValue(new Error("boom"));
    await expect(act(async () => gate.current().ensureReadyForSend())).resolves.toBe(true);
    expect(gate.current().error).toBeNull();
  });

  it("switching workspace starts a fresh check instead of inheriting the previous verdict", async () => {
    const getView = vi.fn(async () => makeView(1));
    const gate = setup(getView);
    await flush();
    expect(gate.current().agentStartupAllowed).toBe(true);

    // New workspace: first frame must be checking again, and its (empty) catalog verdict wins.
    getView.mockResolvedValue(makeView(0));
    const service = gate.current() && undefined;
    void service;
    gate.rerenderProps({
      workspacePath: "/ws-other",
      sessionId: null,
      modelSelectionService: makeModelService(getView),
    });
    expect(gate.current().agentStartupAllowed).toBe(false);
    await flush();
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
  });

  it("a late result from the previous workspace does not overwrite the new draft", async () => {
    const firstView = Promise.withResolvers<WebModelSelectionView>();
    const getViewFirst = vi.fn(() => firstView.promise);
    const gate = setup(getViewFirst);
    expect(gate.current().agentStartupAllowed).toBe(false);

    const getViewSecond = vi.fn(async () => makeView(0));
    gate.rerenderProps({
      workspacePath: "/ws-switched",
      sessionId: null,
      modelSelectionService: makeModelService(getViewSecond),
    });
    await flush();
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);

    // The abandoned first read resolves ready afterwards; the new draft stays missing.
    await act(async () => {
      firstView.resolve(makeView(3));
    });
    await flush();
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
    expect(gate.current().agentStartupAllowed).toBe(false);
  });

  it("unmounting during the check discards the late result without throwing", async () => {
    const view = Promise.withResolvers<WebModelSelectionView>();
    const gate = setup(() => view.promise);
    expect(gate.current().agentStartupAllowed).toBe(false);
    gate.unmount();
    view.resolve(makeView(1));
    await flush();
    expect(gate.container.isConnected).toBe(false);
  });

  it("a re-check at send time re-reveals a dismissed missing banner", async () => {
    const getView = vi.fn(async () => makeView(0));
    const gate = setup(getView);
    await flush();
    act(() => gate.current().dismissError());
    expect(gate.current().error).toBeNull();
    await expect(act(async () => gate.current().ensureReadyForSend())).resolves.toBe(false);
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
  });

  it("markProviderNotReady before any check completes still blocks startup", async () => {
    const pending = new Promise<WebModelSelectionView>(() => {});
    const gate = setup(() => pending);
    act(() => gate.current().markProviderNotReady());
    expect(gate.current().agentStartupAllowed).toBe(false);
    expect(gate.current().error?.code).toBe(MODEL_CONFIG_MISSING_UI_ERROR_CODE);
  });
});
