import { expect, it } from "bun:test";
import {
  enterNativeDocumentMode,
  type DocumentModeSdk,
  type DocumentModeSession,
  type VibeScope,
} from "../../../packages/server/src/production/omp-document-mode.js";

type JournalEntry = ReturnType<DocumentModeSession["sessionManager"]["getBranchView"]>[number];
type VibeState = ReturnType<DocumentModeSession["getVibeModeState"]>;

// Only the SDK's journal, tool configuration, and scope state are represented; no turns run.
function documentHistory(entries: JournalEntry[] = []) {
  const scope: VibeScope = {
    ownerId: "scope-owner",
    parentSessionId: "native-parent",
    parentSessionFile: "planning.jsonl",
  };
  const activeScopes = new Set<string>();
  let enabledTools = ["read", "todo"];
  let vibe: VibeState;
  let disposed = false;
  let onRehydrate: (() => void) | undefined;
  let onActivate: (() => void) | undefined;
  const sdk: DocumentModeSdk = {
    parseWorkModeId: (mode) => (typeof mode === "string" ? mode : undefined),
    vibeParentSession: () => ({ getSessionFile: () => scope.parentSessionFile }),
    VibeSessionRegistry: {
      global: () => ({
        ownerScope: () => scope,
        listIdsByOwner: () => [],
        async rehydrate() {
          onRehydrate?.();
          return 0;
        },
        activateScope(next) {
          activeScopes.add(next.ownerId);
        },
        async suspendScope(next) {
          activeScopes.delete(next.ownerId);
          return 0;
        },
      }),
    },
    createPersistedSubagentReviverFactory: () => undefined,
  };
  const session: DocumentModeSession = {
    instanceKey: "web-parent",
    asyncJobManager: undefined,
    get isDisposed() {
      return disposed;
    },
    sessionManager: {
      getBranchView: () => entries,
      appendModeChange: (mode, data) => String(entries.push({ type: "mode_change", mode, data })),
      ensureOnDisk: async () => {},
      flush: async () => {},
    },
    getEnabledToolNames: () => enabledTools,
    getVibeModeState: () => vibe,
    getPlanModeState: () => undefined,
    getGoalModeState: () => undefined,
    async activateVibeTools(previousTools) {
      enabledTools = [...previousTools, "vibe_wait"];
      onActivate?.();
    },
    async deactivateVibeTools(previousTools) {
      enabledTools = previousTools;
    },
    setVibeModeState(state) {
      vibe = state;
    },
    getSdkTeamWorkerReviveContext: () => undefined,
  };
  return {
    sdk,
    session,
    entries,
    activeScopes,
    disposeDuringRestore() {
      onRehydrate = () => {
        disposed = true;
      };
    },
    duringToolActivation(fn: () => void) {
      onActivate = fn;
    },
  };
}

it.each(["plan", "goal", "goal_paused", "vibe"])(
  "refuses to replace a persisted %s mode after restart",
  async (mode) => {
    const previous = {
      type: "mode_change",
      mode,
      ...(mode === "vibe" && { data: { workModeId: "team" } }),
    };
    const f = documentHistory([previous, { type: "message" }]);
    await expect(
      enterNativeDocumentMode(f.sdk, f.session, "requirements", new AbortController().signal),
    ).rejects.toMatchObject({
      publicMessage: true,
      message: expect.stringContaining("已处于其他工作模式"),
    });
    expect(f.entries).toEqual([previous, { type: "message" }]);
    expect(f.session.getEnabledToolNames()).toEqual(["read", "todo"]);
    expect([...f.activeScopes]).toEqual([]);
  },
);

it("does not activate a restored scope when its session was closed while loading the saved mode", async () => {
  const saved = { type: "mode_change", mode: "vibe", data: { workModeId: "solution" } };
  const f = documentHistory([saved]);
  f.disposeDuringRestore();
  await expect(
    enterNativeDocumentMode(f.sdk, f.session, "solution", new AbortController().signal),
  ).rejects.toThrow("OMP 会话已关闭");
  expect(f.entries).toEqual([saved]);
  expect(f.session.getEnabledToolNames()).toEqual(["read", "todo"]);
  expect([...f.activeScopes]).toEqual([]);
});

it("restores ordinary tools and removes the temporary scope when cancelled during tool activation", async () => {
  const f = documentHistory([{ type: "message" }]);
  const controller = new AbortController();
  const cancelled = new Error("discussion closed");
  f.duringToolActivation(() => controller.abort(cancelled));
  await expect(
    enterNativeDocumentMode(f.sdk, f.session, "requirements", controller.signal),
  ).rejects.toBe(cancelled);
  expect(f.session.getEnabledToolNames()).toEqual(["read", "todo"]);
  expect(f.session.getVibeModeState()).toBeUndefined();
  expect(f.entries).toEqual([{ type: "message" }]);
  expect([...f.activeScopes]).toEqual([]);
});
