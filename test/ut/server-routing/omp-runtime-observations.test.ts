import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  bindOmpStoredInputs,
  cleanupOmpTurn,
  closeOmpChildJournal,
  logOmpChildJournalFailure,
  logOmpOperation,
  logOmpParentCleanupFailure,
  logOmpScoutControlFailure,
  logOmpScoutFailure,
  logTeamCommandIssue,
  observeOmpChildFailures,
  observeOmpTurnUsage,
  projectOmpChildModel,
  projectOmpChildTranscript,
  turnFailure,
  type TurnDiagnostic,
} from "../../../packages/server/src/production/omp-runtime-observations.js";
import type {
  OmpSessionManager,
  SdkModules,
  Session,
} from "../../../packages/server/src/production/omp-sdk.js";
import type {
  OmpParentOwner,
  OmpTurn,
  ScoutAssignment,
} from "../../../packages/server/src/production/omp-turn.js";
import type { OmpSubagentTarget } from "../../../packages/server/src/production/omp-subagents.js";

type LogEntry = { message: unknown; details: Record<string, unknown> };
const logs: LogEntry[] = [];
beforeEach(() => {
  logs.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setServiceLogWriter((_level, _prefix, args) => {
    logs.push({ message: args[0], details: (args[1] ?? {}) as Record<string, unknown> });
  });
});
afterEach(() => {
  setServiceLogWriter(undefined);
  vi.restoreAllMocks();
});
const byStage = (stage: string) => logs.filter((l) => l.details.stage === stage);
const idHash = (v: string) => `id-${createHash("sha256").update(v).digest("hex").slice(0, 24)}`;
const turnCtx = {
  scope: "chat" as const,
  transcriptParent: { sessionId: "sess-秘密", turnId: "turn-1" },
};

function fakeOwner(over: Record<string, unknown> = {}): OmpParentOwner {
  return {
    key: "k1",
    scope: "chat",
    sessionId: "sess-1",
    nativeId: "native-1",
    file: "/f.jsonl",
    cwd: "/work",
    session: {},
    children: new Map(),
    pendingChildren: new Map(),
    detach: () => {},
    inUse: () => false,
    active: true,
    ...over,
  } as unknown as OmpParentOwner;
}
const scoutTarget = (over: Partial<OmpSubagentTarget> = {}): OmpSubagentTarget =>
  ({
    agentId: "w1",
    parentToolCallId: "call-1",
    ambiguous: false,
    scope: "chat",
    sessionId: "sess-1",
    journal: { file: "/f.jsonl" },
    tui: false,
    ...over,
  }) as OmpSubagentTarget;

describe("日志脱敏与回合失败", () => {
  it("logOmpOperation 记录 operation/stage/scope 并哈希 session/turn", () => {
    logOmpOperation(turnCtx, "send", "prompt", { reason: "x" });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.message).toBe("OMP operation failed");
    expect(logs[0]!.details).toMatchObject({
      operation: "send",
      stage: "prompt",
      scope: "chat",
      sessionId: idHash("sess-秘密"),
      turnId: idHash("turn-1"),
      reason: "x",
    });
    expect(JSON.stringify(logs)).not.toContain("sess-秘密");
  });

  it("无 transcriptParent 时 sessionId/turnId 为 undefined", () => {
    logOmpOperation({ scope: "aireq" }, "op", "stage-1", {});
    expect(logs[0]!.details.scope).toBe("aireq");
    expect(logs[0]!.details.sessionId).toBeUndefined();
    expect(logs[0]!.details.turnId).toBeUndefined();
  });

  it("turnFailure 将错误转为诊断对象（不把原始 Error 对象写入日志）", () => {
    turnFailure(turnCtx, "op", "open-journal", new Error("boom at /secret/path"));
    const d = logs[0]!.details;
    expect(d.stage).toBe("open-journal");
    expect(d.error).toMatchObject({ kind: "Error" });
    expect(JSON.stringify(d)).not.toContain("/secret/path");
  });

  it("logTeamCommandIssue 失败与未改变两种 reason，且失败时带诊断错误", () => {
    logTeamCommandIssue({} as OmpTurn, "team", "switch-team", true, "team exploded");
    logTeamCommandIssue({} as OmpTurn, "team", "switch-team", false, "no change");
    logTeamCommandIssue({} as OmpTurn, "team", "switch-team", undefined, "unknown");
    expect(logs[0]!.details.reason).toBe("team-command-failed");
    expect(logs[0]!.details.error).toBeDefined();
    expect(logs[1]!.details.reason).toBe("team-state-unchanged");
    expect(logs[1]!.details.error).toBeUndefined();
    expect(logs[2]!.details.reason).toBe("team-state-unchanged");
  });
});

describe("cleanupOmpTurn", () => {
  it("成功路径不记录失败、不修改 logged，可多次 setStage", async () => {
    const state: TurnDiagnostic = { stage: "prompt", logged: false };
    const cleanup = vi.fn(async (setStage: (s: never) => void) => {
      setStage("dispose-a" as never);
      setStage("dispose-b" as never);
    });
    await cleanupOmpTurn({ scope: "chat" } as OmpTurn, "op", state, cleanup as never);
    expect(state.logged).toBe(false);
    expect(logs).toEqual([]);
  });

  it("失败时以最后 setStage 记录并置 logged=true 后原样抛出", async () => {
    const state: TurnDiagnostic = { stage: "prompt", logged: false };
    const err = new Error("cleanup broke");
    await expect(
      cleanupOmpTurn({ scope: "chat" } as OmpTurn, "op", state, async (setStage) => {
        setStage("dispose-session");
        throw err;
      }),
    ).rejects.toBe(err);
    expect(state.logged).toBe(true);
    expect(byStage("dispose-session")).toHaveLength(1);
    expect(logs[0]!.details.error).toMatchObject({ kind: "Error" });
  });

  it("未调用 setStage 时以 cleanup 阶段记录", async () => {
    const state: TurnDiagnostic = { stage: "prompt", logged: false };
    await expect(
      cleanupOmpTurn({ scope: "chat" } as OmpTurn, "op", state, async () => {
        throw new Error("immediate");
      }),
    ).rejects.toThrow("immediate");
    expect(byStage("cleanup")).toHaveLength(1);
  });
});

describe("observeOmpChildFailures", () => {
  const owner = fakeOwner();

  it("error 终态被暂存，report 输出脱敏字段并清除；再次 report 无 error", () => {
    const obs = observeOmpChildFailures();
    obs.start("w1");
    obs.message("w1", {
      role: "assistant",
      stopReason: "error",
      errorMessage: "child blew up",
      errorStatus: 503,
    });
    obs.report(owner, "w1", "task", "call-1", "turn-1");
    const first = logs.find((l) => l.details.operation === "task");
    expect(first?.message).toBe("OMP child run failed");
    expect(first?.details).toMatchObject({
      stage: "child-terminal",
      reason: "child-failed",
      sessionId: idHash("sess-1"),
      nativeId: idHash("native-1"),
      agentId: idHash("w1"),
      parentToolCallId: idHash("call-1"),
      turnId: idHash("turn-1"),
      stopReason: "error",
    });
    expect(first?.details.error).toBeDefined();
    obs.report(owner, "w1", "task", "call-1", "turn-1");
    const second = logs.filter((l) => l.details.operation === "task")[1];
    expect(second?.details.stopReason).toBeUndefined();
    expect(second?.details.error).toBeUndefined();
  });

  it("非 error 的 assistant 消息与 aborted 清除已暂存失败；start 同样清除；非 assistant 不影响", () => {
    const obs = observeOmpChildFailures();
    const failMsg = { role: "assistant", stopReason: "error", errorMessage: "x" };
    // aborted assistant 消息清除
    obs.message("a", failMsg);
    obs.message("a", { role: "assistant", stopReason: "aborted" });
    obs.report(owner, "a", "scout");
    expect(logs.at(-1)?.details.stopReason).toBeUndefined();
    // 普通完成 assistant 消息清除
    obs.message("b", failMsg);
    obs.message("b", { role: "assistant", stopReason: "stop" });
    obs.report(owner, "b", "team-worker");
    expect(logs.at(-1)?.details.stopReason).toBeUndefined();
    // user 消息不清除也不暂存
    obs.message("c", failMsg);
    obs.message("c", { role: "user", stopReason: "error", errorMessage: "fake" });
    obs.report(owner, "c", "task");
    expect(logs.at(-1)?.details.stopReason).toBe("error");
    // start 清除
    obs.message("d", failMsg);
    obs.start("d");
    obs.report(owner, "d", "task");
    expect(logs.at(-1)?.details.stopReason).toBeUndefined();
    // null / 非对象消息安全
    obs.message("e", null);
    obs.message("e", "noise");
    obs.report(owner, "e", "task");
    expect(logs.at(-1)?.details.stopReason).toBeUndefined();
  });
});

describe("scout / 子日志 / 父清理日志", () => {
  it("logOmpScoutControlFailure 拼接文本块内容并脱敏 id", () => {
    logOmpScoutControlFailure(fakeOwner(), "vibe_spawn", "turn-9", "call-9", [
      { type: "text", text: "坏" },
      { type: "text", text: "了" },
    ]);
    const d = logs[0]!.details;
    expect(logs[0]!.message).toBe("OMP scout control failed");
    expect(d).toMatchObject({
      operation: "scout",
      stage: "vibe_spawn",
      sessionId: idHash("sess-1"),
      turnId: idHash("turn-9"),
      parentToolCallId: idHash("call-9"),
    });
    expect(d.error).toBeDefined();
  });

  it("logOmpScoutFailure 无 cause 时无 error 键，有 cause 时带诊断", () => {
    const scout = {
      turnId: "t1",
      parentToolCallId: "c1",
      agentId: "w2",
      status: "failed",
    } as ScoutAssignment;
    logOmpScoutFailure(fakeOwner(), scout, "wait-terminal");
    logOmpScoutFailure(fakeOwner(), scout, "job-terminal", new Error("job died"));
    expect(logs[0]!.message).toBe("OMP child run failed");
    expect(logs[0]!.details).toMatchObject({
      operation: "scout",
      stage: "wait-terminal",
      reason: "child-failed",
      agentId: idHash("w2"),
    });
    expect(logs[0]!.details.error).toBeUndefined();
    expect(logs[1]!.details.error).toBeDefined();
  });

  it("logOmpChildJournalFailure 与 logOmpParentCleanupFailure 字段正确", () => {
    logOmpChildJournalFailure(scoutTarget(), "project-transcript", new Error("bad journal"));
    logOmpParentCleanupFailure(fakeOwner(), new Error("dispose broke"));
    expect(logs[0]!.message).toBe("OMP child journal failed");
    expect(logs[0]!.details).toMatchObject({
      operation: "subagent-journal",
      stage: "project-transcript",
      agentId: idHash("w1"),
    });
    expect(logs[1]!.message).toBe("OMP parent cleanup failed");
    expect(logs[1]!.details).toMatchObject({
      operation: "release-parent",
      stage: "dispose",
      nativeId: idHash("native-1"),
    });
  });

  it("closeOmpChildJournal 成功不记日志；失败记日志且不抛出", async () => {
    const ok = { close: vi.fn(async () => {}) } as unknown as OmpSessionManager;
    await expect(
      closeOmpChildJournal(ok, scoutTarget(), "close-transcript"),
    ).resolves.toBeUndefined();
    expect(logs).toEqual([]);
    const bad = {
      close: vi.fn(async () => {
        throw new Error("close fail");
      }),
    } as unknown as OmpSessionManager;
    await expect(
      closeOmpChildJournal(bad, scoutTarget(), "close-capability-journal"),
    ).resolves.toBeUndefined();
    expect(byStage("close-capability-journal")).toHaveLength(1);
  });
});

// ---------- observeOmpTurnUsage ----------

function usageHarness(
  over: {
    vibeEnabled?: boolean;
    chatRate?: number | undefined;
    withChatRates?: boolean;
    streamRate?: number;
    model?: { provider: string; id: string; name: string } | undefined;
    aborted?: boolean;
    usageFile?: string;
  } = {},
) {
  const onUsage = vi.fn();
  const onBackgroundUsage = vi.fn();
  const onSharedStatus = vi.fn<NonNullable<OmpTurn["onSharedStatus"]>>();
  const sessionListeners: Array<(e: { type: string }) => void> = [];
  const session = {
    isDisposed: false,
    model:
      over.model === undefined && !("model" in over)
        ? { provider: "p1", id: "m1", name: "Model 1" }
        : over.model,
    thinkingLevel: "high",
    messages: [{ role: "assistant" }] as never[],
    getContextUsage: () => ({ tokens: 123, contextWindow: 1000 }),
    getPlanModeState: () => undefined,
    getPrewalkState: () => undefined,
    getGoalModeState: () => undefined,
    getVibeModeState: () => ({ enabled: over.vibeEnabled ?? false }),
    subscribe: (fn: (e: { type: string }) => void) => {
      sessionListeners.push(fn);
      return () => {};
    },
  } as unknown as Session;
  const managerState = {
    file: (over.usageFile ?? "/sess.jsonl") as string | undefined,
    headerId: "native-1" as string | null,
  };
  const manager = {
    getSessionFile: () => managerState.file,
    getHeader: () => (managerState.headerId === null ? null : { id: managerState.headerId }),
    getUsageStatistics: () => ({ input: 10, output: 5, cacheRead: 30, cacheWrite: 0 }),
    flush: async () => {},
    getLeafId: () => "leaf-now",
    getLeafEntry: () => undefined,
    close: async () => {},
  } as unknown as OmpSessionManager;
  const sdk = {
    calculateTokensPerSecond: vi.fn(() => 7.5),
    VibeSessionRegistry: { global: () => ({ ownerScope: () => ({ ownerId: "owner-1" }) }) },
    vibeParentSession: () => ({}),
    AgentRegistry: undefined,
    isSessionTreeRef: () => false,
  } as unknown as SdkModules;
  const turn = {
    scope: "chat",
    signal: { aborted: over.aborted ?? false },
    onUsage,
    onBackgroundUsage,
    onSharedStatus,
    transcriptParent: { sessionId: "sess-1", turnId: "turn-1" },
  } as unknown as OmpTurn;
  const stream = { rate: over.streamRate ?? 2.5 } as never;
  const chatRates = over.withChatRates
    ? {
        read: () => over.chatRate,
        onChange: undefined as (() => void) | undefined,
        dispose: () => {},
      }
    : undefined;
  const owner = fakeOwner({ nativeId: "native-1", active: true });
  const observed = observeOmpTurnUsage(
    turn,
    sdk,
    session,
    manager,
    stream,
    owner as never,
    chatRates as never,
    over.usageFile ?? "/sess.jsonl",
    "native-1",
  );
  return {
    onUsage,
    onBackgroundUsage,
    onSharedStatus,
    session,
    manager,
    managerState,
    sdk,
    turn,
    chatRates,
    owner,
    observed,
    sessionListeners,
  };
}

describe("observeOmpTurnUsage.publish", () => {
  it("前台：以 manager 统计 + 模型/思考/上下文/流速率发布 usage", () => {
    const h = usageHarness();
    h.observed.publish();
    expect(h.onUsage).toHaveBeenCalledTimes(1);
    const usage = h.onUsage.mock.calls[0]![0] as Record<string, unknown>;
    expect(usage.activeModel).toEqual({ providerId: "p1", modelId: "m1", name: "Model 1" });
    expect(usage.effectiveThinkingLevel).toBe("high");
    expect(usage.tokensPerSecond).toBe(2.5);
    expect(usage.cumulative).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 30,
      cacheWriteTokens: 0,
    });
    expect(usage.contextWindow).toMatchObject({ usedTokens: 123, maxTokens: 1000 });
    expect(h.onBackgroundUsage).not.toHaveBeenCalled();
  });

  it("无模型时 usage 不含 activeModel；vibe 启用但无注册表回退流速率", () => {
    const h = usageHarness({ model: undefined, vibeEnabled: true });
    h.observed.publish();
    const usage = h.onUsage.mock.calls[0]![0] as Record<string, unknown>;
    expect(usage.activeModel).toBeUndefined();
    expect(usage.tokensPerSecond).toBe(2.5);
  });

  it("已释放 / 文件切换 / header 切换时不发布", () => {
    const h = usageHarness();
    (h.session as unknown as { isDisposed: boolean }).isDisposed = true;
    h.observed.publish();
    expect(h.onUsage).not.toHaveBeenCalled();
    const h2 = usageHarness();
    h2.managerState.file = "/别的.jsonl";
    h2.observed.publish();
    expect(h2.onUsage).not.toHaveBeenCalled();
    const h3 = usageHarness();
    h3.managerState.headerId = "别的";
    h3.observed.publish();
    expect(h3.onUsage).not.toHaveBeenCalled();
    const h4 = usageHarness();
    h4.managerState.headerId = null;
    h4.observed.publish();
    expect(h4.onUsage).not.toHaveBeenCalled();
  });

  it("后台 owner（active=false）走 onBackgroundUsage 并传 nativeId；closing 时抑制", () => {
    const h = usageHarness();
    (h.owner as unknown as { active: boolean }).active = false;
    h.observed.publish();
    expect(h.onBackgroundUsage).toHaveBeenCalledTimes(1);
    expect(h.onBackgroundUsage.mock.calls[0]![1]).toBe("native-1");
    expect(h.onUsage).not.toHaveBeenCalled();
    (h.owner as unknown as { closing?: Promise<void> }).closing = Promise.resolve();
    h.observed.publish();
    expect(h.onBackgroundUsage).toHaveBeenCalledTimes(1);
  });

  it("后台但无 onBackgroundUsage 回调时静默；前台无 onUsage 时静默", () => {
    const h = usageHarness();
    (h.turn as unknown as { onBackgroundUsage?: unknown }).onBackgroundUsage = undefined;
    (h.owner as unknown as { active: boolean }).active = false;
    expect(() => h.observed.publish()).not.toThrow();
    expect(h.onUsage).not.toHaveBeenCalled();
    const h2 = usageHarness();
    (h2.turn as unknown as { onUsage?: unknown }).onUsage = undefined;
    h2.observed.publish();
    expect(h2.onBackgroundUsage).not.toHaveBeenCalled();
  });

  it("rateOnly：相同速率去重、变化才发布，signal 中止时不发布", () => {
    let rate: number | undefined = 3;
    const h = usageHarness({ withChatRates: true, chatRate: 3 });
    h.chatRates!.read = () => rate;
    h.observed.publish(true);
    expect(h.onUsage).toHaveBeenCalledTimes(1);
    h.observed.publish(true);
    expect(h.onUsage).toHaveBeenCalledTimes(1);
    expect(h.chatRates!.onChange).toBeTypeOf("function");
    rate = 4;
    h.chatRates!.onChange!();
    expect(h.onUsage).toHaveBeenCalledTimes(2);
    expect((h.onUsage.mock.calls[1]![0] as { tokensPerSecond?: number }).tokensPerSecond).toBe(4);
    // chatRates.read 返回 undefined 时回退（仍发布，因为与已发布速率不同）
    rate = undefined;
    h.chatRates!.onChange!();
    expect(h.onUsage).toHaveBeenCalledTimes(3);
    expect(
      (h.onUsage.mock.calls[2]![0] as { tokensPerSecond?: number }).tokensPerSecond,
    ).toBeUndefined();

    const aborted = usageHarness({ withChatRates: true, chatRate: 9, aborted: true });
    aborted.observed.publish(true);
    expect(aborted.onUsage).not.toHaveBeenCalled();
    aborted.observed.publish();
    expect(aborted.onUsage).toHaveBeenCalledTimes(1);
  });

  it("chatRates 存在时优先于 vibe/流速率", () => {
    const h = usageHarness({ withChatRates: true, chatRate: 42, vibeEnabled: true, streamRate: 1 });
    h.observed.publish();
    expect((h.onUsage.mock.calls[0]![0] as { tokensPerSecond?: number }).tokensPerSecond).toBe(42);
  });
});

describe("observeOmpTurnUsage.trackProjection 与后台检查点", () => {
  async function tempJournal() {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "obs-proj-")));
    const file = join(dir, "sess.jsonl");
    await writeFile(file, "{}\n");
    return { dir, file, cleanup: () => rm(dir, { recursive: true, force: true }) };
  }

  it("writer 缺失或 leaf 为 undefined 时返回 undefined 且不包装 close", async () => {
    const h = usageHarness();
    const origClose = h.manager.close;
    expect(h.observed.trackProjection(undefined, "leaf-1")).toBeUndefined();
    expect(
      h.observed.trackProjection(
        { root: "/r", file: "/sess.jsonl", nativeId: "native-1", publish: () => {} },
        undefined,
      ),
    ).toBeUndefined();
    expect(h.manager.close).toBe(origClose);
    void origClose;
  });

  it("trackProjection 委托共享投影发布；agent_end（后台）触发 status 检查点", async () => {
    const { file, cleanup } = await tempJournal();
    try {
      const h = usageHarness({ usageFile: file });
      const published: unknown[] = [];
      const writer = {
        root: "/root",
        file,
        nativeId: "native-1",
        publish: (source: unknown) => published.push(source),
      };
      const proj = h.observed.trackProjection(writer, "leaf-now");
      expect(proj).toBeDefined();
      await proj!.publish();
      expect(published).toHaveLength(1);
      // 后台 owner + agent_end → watchStatus 捕获并经 onSharedStatus 发布
      h.owner.active = false;
      const checkpoint = Promise.withResolvers<SessionUsageState>();
      h.onSharedStatus.mockImplementation((_source, usage) => checkpoint.resolve(usage));
      h.manager.getLeafId = () => "leaf-new";
      for (const fn of h.sessionListeners) fn({ type: "agent_end" });
      await expect(checkpoint.promise).resolves.toMatchObject({ tokensPerSecond: 7.5 });
      expect(h.onSharedStatus).toHaveBeenCalledWith(
        expect.objectContaining({ file, nativeId: "native-1" }),
        expect.objectContaining({ tokensPerSecond: 7.5 }),
      );
    } finally {
      await cleanup();
    }
  });

  it("agent_end 在 owner 活跃、非 agent_end 事件、叶未切换时不触发 status", async () => {
    const { file, cleanup } = await tempJournal();
    try {
      const h = usageHarness({ usageFile: file });
      const proj = h.observed.trackProjection(
        { root: "/root", file, nativeId: "native-1", publish: () => {} },
        "leaf-now",
      );
      expect(proj).toBeDefined();
      // owner 仍 active → 忽略
      (h.manager as unknown as { getLeafId: () => string }).getLeafId = () => "leaf-other";
      for (const fn of h.sessionListeners) fn({ type: "agent_end" });
      await Promise.resolve();
      expect(h.onSharedStatus).not.toHaveBeenCalled();
      // owner 后台但事件类型不符 → 忽略
      (h.owner as unknown as { active: boolean }).active = false;
      for (const fn of h.sessionListeners) fn({ type: "message_end" });
      await Promise.resolve();
      expect(h.onSharedStatus).not.toHaveBeenCalled();
    } finally {
      await cleanup();
    }
  });

  it("无 owner 或无 onSharedStatus 时不注册 watchStatus（投影仍可发布）", async () => {
    const { file, cleanup } = await tempJournal();
    try {
      const h = usageHarness({ usageFile: file });
      (h.turn as unknown as { onSharedStatus?: unknown }).onSharedStatus = undefined;
      const proj = h.observed.trackProjection(
        { root: "/root", file, nativeId: "native-1", publish: () => {} },
        "leaf-now",
      );
      expect(proj).toBeDefined();
      expect(h.sessionListeners).toEqual([]);
    } finally {
      await cleanup();
    }
  });
});

describe("bindOmpStoredInputs", () => {
  function mgrWith(entries: unknown[], flushImpl?: () => Promise<void>) {
    return {
      flush: vi.fn(async () => flushImpl?.()),
      getBranchView: () => entries,
    } as unknown as OmpSessionManager;
  }

  it("按消息对象身份绑定用户输入并从待绑集合删除；空后停止扫描", async () => {
    const msg1 = { role: "user", content: "一" };
    const msg2 = { role: "user", content: "二" };
    const bind1 = vi.fn();
    const bind2 = vi.fn();
    const inputs = new Map<object | string, (n: string, e: string) => void>([
      [msg1, bind1],
      [msg2, bind2],
    ]);
    const manager = mgrWith([
      { id: "e0", type: "message", message: { role: "assistant" } },
      { id: "e1", type: "message", message: msg1 },
      { id: "e2", type: "message", message: msg2 },
    ]);
    await bindOmpStoredInputs({ scope: "chat" } as OmpTurn, "op", manager, "native-9", inputs);
    expect(bind1).toHaveBeenCalledWith("native-9", "e1");
    expect(bind2).toHaveBeenCalledWith("native-9", "e2");
    expect(inputs.size).toBe(0);
  });

  it("提前耗尽待绑集合后不再绑定后续条目；未命中的身份跳过", async () => {
    const msg1 = { role: "user" };
    const other = { role: "user" };
    const bind1 = vi.fn();
    const bindOther = vi.fn();
    const inputs = new Map<object | string, (n: string, e: string) => void>([[msg1, bind1]]);
    const manager = mgrWith([
      { id: "e1", type: "message", message: other },
      { id: "e2", type: "message", message: msg1 },
      { id: "e3", type: "message", message: other },
    ]);
    await bindOmpStoredInputs({ scope: "chat" } as OmpTurn, "op", manager, "n1", inputs);
    expect(bind1).toHaveBeenCalledTimes(1);
    expect(bindOther).not.toHaveBeenCalled();
    // 只剩 msg1 绑定后集合为空，循环停止（e3 的 other 也不在集合）
    expect(inputs.size).toBe(0);
  });

  it("skill-prompt 自定义消息以 webSkillInputId 字符串绑定；无 user attribution 时忽略", async () => {
    const bind = vi.fn();
    const inputs = new Map<object | string, (n: string, e: string) => void>([["skill-42", bind]]);
    const manager = mgrWith([
      {
        id: "e1",
        type: "custom_message",
        customType: "skill-prompt",
        attribution: "user",
        details: { webSkillInputId: "skill-42" },
      },
      {
        id: "e2",
        type: "custom_message",
        customType: "skill-prompt",
        attribution: "model",
        details: { webSkillInputId: "skill-42" },
      },
    ]);
    await bindOmpStoredInputs({ scope: "chat" } as OmpTurn, "op", manager, "n1", inputs);
    expect(bind).toHaveBeenCalledTimes(1);
    expect(bind).toHaveBeenCalledWith("n1", "e1");
  });

  it("flush 或读分支失败时记 bind-persisted-input 且不抛出、不绑定", async () => {
    const msg = { role: "user" };
    const bind = vi.fn();
    const inputs = new Map<object | string, (n: string, e: string) => void>([[msg, bind]]);
    const badFlush = mgrWith([{ id: "e1", type: "message", message: msg }], async () => {
      throw new Error("flush no");
    });
    await expect(
      bindOmpStoredInputs({ scope: "chat" } as OmpTurn, "op-x", badFlush, "n1", inputs),
    ).resolves.toBeUndefined();
    expect(bind).not.toHaveBeenCalled();
    expect(byStage("bind-persisted-input")).toHaveLength(1);
    expect(logs[0]!.details.operation).toBe("op-x");

    const badView = {
      flush: async () => {},
      getBranchView: () => {
        throw new Error("view no");
      },
    } as unknown as OmpSessionManager;
    const bind2 = vi.fn();
    await expect(
      bindOmpStoredInputs(
        { scope: "chat" } as OmpTurn,
        "op-y",
        badView,
        "n1",
        new Map([[msg, bind2]]),
      ),
    ).resolves.toBeUndefined();
    expect(bind2).not.toHaveBeenCalled();
    expect(byStage("bind-persisted-input")).toHaveLength(2);
  });
});

describe("projectOmpChildTranscript / Model", () => {
  const assistantMsg = (text: string, model?: string, ts = 1_700_000_000_000) => ({
    role: "assistant",
    content: [{ type: "text", text }],
    ...(model ? { model } : {}),
    timestamp: ts,
  });

  function transcriptManager(messages: unknown[], buildImpl?: () => { messages: never[] }) {
    const buildSessionContext = vi.fn(buildImpl ?? (() => ({ messages: messages as never[] })));
    const manager = {
      buildSessionContext,
      getHeader: () => ({ id: "native-1", cwd: "/work" }),
      getBranchView: () => [],
    } as unknown as OmpSessionManager;
    return { manager, buildSessionContext };
  }

  it("无 live 状态时读 manager 的 transcript 上下文，revision/nativeId/live 正确", () => {
    const messages = [
      { role: "user", content: "请回答", timestamp: 1_700_000_000_000 },
      assistantMsg("子代理回答"),
      assistantMsg("第二句", "m2", 1_700_000_001_000),
    ];
    const { manager, buildSessionContext } = transcriptManager(messages);
    const out = projectOmpChildTranscript(
      {
        manager,
        identity: { sessionId: "child-1" },
        childInfo: { birthtimeMs: 1_699_999_999_999.7, mtimeMs: 1234.9 },
      },
      undefined,
      true,
    );
    expect(buildSessionContext).toHaveBeenCalledWith({ transcript: true });
    expect(out.nativeId).toBe("child-1");
    expect(out.live).toBe(false);
    expect(out.revision).toBe(1234);
    expect(out.rows.some((r) => r.kind === "assistantText")).toBe(true);
  });

  it("有 live 状态时使用 live.messages 不读 manager 上下文，live=true；负时间戳截断为 0", () => {
    const { manager, buildSessionContext } = transcriptManager([]);
    const out = projectOmpChildTranscript(
      {
        manager,
        identity: { sessionId: "child-2" },
        childInfo: { birthtimeMs: -5, mtimeMs: -1.2 },
      },
      {
        messages: [
          { role: "user", content: "实时问题", timestamp: 1_700_000_000_000 },
          assistantMsg("实时内容"),
        ] as never,
      },
      false,
    );
    expect(buildSessionContext).not.toHaveBeenCalled();
    expect(out.live).toBe(true);
    expect(out.revision).toBe(0);
    expect(out.rows.some((r) => r.kind === "assistantText")).toBe(true);
  });

  it("projectOmpChildModel：优先 live.message，非法模型回退到消息列", () => {
    const branchMgr = {
      getBranchView: () => [
        { type: "message", message: { role: "assistant", model: "branch-model" } },
      ],
    } as unknown as OmpSessionManager;
    expect(
      projectOmpChildModel({ message: assistantMsg("x", " live-model ") as never }, branchMgr),
    ).toBe("live-model");
    // live.message 模型不合法（actualChildModel 返回 undefined）→ 回退 messages
    expect(
      projectOmpChildModel(
        {
          message: assistantMsg("x", "bad/model with space") as never,
          messages: [assistantMsg("y", "msg-model")] as never,
        },
        branchMgr,
      ),
    ).toBe("msg-model");
  });

  it("projectOmpChildModel：无 live 时取当前分支最后一条助手模型，忽略非消息条目", () => {
    const manager = {
      getBranchView: () => [
        { type: "custom", message: { role: "assistant", model: "ignored-custom" } },
        { type: "message", message: { role: "assistant", model: "first-model" } },
        { type: "message", message: { role: "user", model: "user-model" } },
        { type: "message" },
        { type: "message", message: { role: "assistant", model: "last-model" } },
      ],
    } as unknown as OmpSessionManager;
    expect(projectOmpChildModel(undefined, manager)).toBe("last-model");
    expect(projectOmpChildModel({ messages: [] as never }, manager)).toBeUndefined();
    expect(
      projectOmpChildModel({ messages: [{ role: "user", model: "um" }] as never }, manager),
    ).toBeUndefined();
    const empty = { getBranchView: () => [] } as unknown as OmpSessionManager;
    expect(projectOmpChildModel(undefined, empty)).toBeUndefined();
    expect(projectOmpChildModel({ message: null }, empty)).toBeUndefined();
  });

  it("projectOmpChildModel：末条助手模型非法时不回退更早的合法模型", () => {
    const manager = {
      getBranchView: () => [
        { type: "message", message: { role: "assistant", model: "good" } },
        { type: "message", message: { role: "assistant", model: "bad model!" } },
      ],
    } as unknown as OmpSessionManager;
    expect(projectOmpChildModel(undefined, manager)).toBeUndefined();
  });
});
