import { describe, expect, it, vi } from "bun:test";
import {
  enterNativeDocumentMode,
  prepareDocumentMode,
  type DocumentModeSdk,
  type DocumentModeSession,
} from "../../../packages/server/src/production/omp-document-mode.js";

type Entry = ReturnType<DocumentModeSession["sessionManager"]["getBranchView"]>[number];

function sessionFixture(entries: Entry[], solution = true) {
  let vibe: ReturnType<DocumentModeSession["getVibeModeState"]>;
  const session: DocumentModeSession = {
    instanceKey: "web-parent",
    asyncJobManager: undefined,
    sessionManager: {
      getBranchView: () => entries,
      appendModeChange: (mode, data) => String(entries.push({ type: "mode_change", mode, data })),
      ensureOnDisk: async () => {},
      flush: async () => {},
    },
    getEnabledToolNames: () => ["read"],
    getVibeModeState: () => vibe,
    getPlanModeState: () => undefined,
    getGoalModeState: () => undefined,
    activateVibeTools: vi.fn(async () => {}),
    deactivateVibeTools: async () => {},
    setVibeModeState(state) {
      vibe = state;
    },
    getSdkTeamWorkerReviveContext: () => undefined,
  };
  const rehydrate = vi.fn(async () => 0);
  const sdk: DocumentModeSdk = {
    vibeParentSession: () => ({ getSessionFile: () => "parent.jsonl" }),
    parseWorkModeId: (mode) =>
      mode === "requirements" || (mode === "solution" && solution) ? mode : undefined,
    VibeSessionRegistry: {
      global: () => ({
        ownerScope: () => ({
          ownerId: "owner",
          parentSessionId: "parent",
          parentSessionFile: "parent.jsonl",
        }),
        listIdsByOwner: () => [],
        activateScope: () => {},
        rehydrate,
        suspendScope: async () => 0,
      }),
    },
    createPersistedSubagentReviverFactory: () => undefined,
  };
  return { sdk, session, rehydrate };
}

const legacy = { type: "mode_change", mode: "vibe", data: { workModeId: "requirements" } };

describe("Web 方案会话的原生模式", () => {
  it("沿用旧红区历史并只追加一次 solution 模式记录", async () => {
    const message = { type: "message", data: { text: "已完成需求讨论" } };
    const entries = [legacy, message];
    const { sdk, session, rehydrate } = sessionFixture(entries);
    const signal = new AbortController().signal;

    await (
      await enterNativeDocumentMode(sdk, session, "solution", signal)
    )();
    await (
      await enterNativeDocumentMode(sdk, session, "solution", signal)
    )();

    expect(entries).toMatchObject([
      legacy,
      message,
      { type: "mode_change", mode: "vibe", data: { workModeId: "solution" } },
    ]);
    expect(session.getVibeModeState()).toEqual({ enabled: true, workModeId: "solution" });
    expect(rehydrate).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionKey: "web-parent" }),
      undefined,
    );
  });

  it("复用已有同模式会话时只更新 bridge 而不追加模式记录", async () => {
    const entries: Entry[] = [];
    const { sdk, session } = sessionFixture(entries);
    const setClientBridge = vi.fn();
    session.setClientBridge = setClientBridge;
    const signal = new AbortController().signal;
    let foreground = true;
    await prepareDocumentMode(sdk, session, "solution", signal, () => foreground, false);
    expect(entries).toMatchObject([
      { type: "mode_change", mode: "vibe", data: { workModeId: "solution" } },
    ]);
    foreground = false;
    expect(await prepareDocumentMode(sdk, session, "solution", signal, () => foreground, true)).toBe(
      undefined,
    );
    expect(setClientBridge).toHaveBeenCalledTimes(2);
    expect(setClientBridge.mock.calls[1]![0].deferAgentInitiatedTurns).toBe(true);
    expect(entries).toHaveLength(1);
  });

  it("SDK 没有 solution 时，不启动方案回合也不改写旧模式", async () => {
    const entries = [legacy];
    const { sdk, session } = sessionFixture(entries, false);

    await expect(
      enterNativeDocumentMode(sdk, session, "solution", new AbortController().signal),
    ).rejects.toThrow("不支持原生 solution 工作模式");

    expect(entries).toEqual([legacy]);
    expect(session.activateVibeTools).not.toHaveBeenCalled();
  });
});
