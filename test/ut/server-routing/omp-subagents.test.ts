import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  OmpSubagents,
  OmpSubagentUnavailable,
  type OmpSubagentTarget,
} from "../../../packages/server/src/production/omp-subagents.js";
import { sameJournal } from "../../../packages/server/src/production/omp-child-journal.js";
import type {
  OmpAgentRef,
  OmpEvent,
  OmpSubagentEventBus,
} from "../../../packages/server/src/production/omp-native-events.js";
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

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  setServiceLogWriter(undefined);
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});
const logs: Array<{ message: unknown; details: Record<string, unknown> }> = [];
beforeEach(() => {
  logs.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setServiceLogWriter((_l, _p, args) => {
    logs.push({ message: args[0], details: (args[1] ?? {}) as Record<string, unknown> });
  });
});
async function tempDir(prefix = "omp-subagents-") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const flushMicro = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

// ---------- 替身 ----------

interface FakeManagerState {
  file: string | undefined;
  header: { id: string; cwd?: string; parentSession?: string } | null;
  entries: unknown[];
  branch: unknown[];
  leafId: string | null;
  leafEntry: { type: string; customType?: string; parentId: string | null } | undefined;
  closeImpl?: (() => Promise<void>) | undefined;
  buildMessages?: unknown[] | undefined;
  buildImpl?: (() => { messages: never[] }) | undefined;
  flushImpl?: (() => Promise<void>) | undefined;
}
interface FakeManager extends FakeManagerState {
  closed: number;
  flushCalls: number;
  buildCalls: Array<unknown>;
  manager: OmpSessionManager;
}
function makeManager(state: FakeManagerState): FakeManager {
  const fm = { ...state, closed: 0, flushCalls: 0, buildCalls: [] as unknown[] };
  const manager = {
    getSessionFile: () => fm.file,
    getHeader: () => fm.header,
    getEntries: () => fm.entries,
    getBranchView: () => fm.branch,
    getLeafId: () => fm.leafId,
    getLeafEntry: () => fm.leafEntry,
    flush: async () => {
      fm.flushCalls++;
      await fm.flushImpl?.();
    },
    close: async () => {
      fm.closed++;
      await fm.closeImpl?.();
    },
    buildSessionContext: (opts: unknown) => {
      fm.buildCalls.push(opts);
      if (fm.buildImpl) return fm.buildImpl();
      return { messages: fm.buildMessages ?? [] };
    },
    getUsageStatistics: () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
    setSessionName: async () => {},
    isOwnedElsewhere: () => false,
    dropSession: async () => {},
  } as unknown as OmpSessionManager;
  return Object.assign(fm, { manager });
}

function fakeBus() {
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  const offs: Mock[] = [];
  const bus: OmpSubagentEventBus = {
    on(channel, listener) {
      let set = handlers.get(channel);
      if (!set) handlers.set(channel, (set = new Set()));
      set.add(listener);
      const off: Mock = vi.fn(() => set!.delete(listener));
      offs.push(off);
      return off;
    },
  };
  const emit = (channel: string, data: unknown) => {
    for (const fn of handlers.get(channel) ?? []) fn(data);
  };
  return { bus, emit, handlers, offs };
}

function fakeRegistry() {
  const refs = new Map<string, OmpAgentRef>();
  const changeListeners = new Set<(e: { type: string; ref: OmpAgentRef }) => void>();
  const off = vi.fn(() => changeListeners.clear());
  const registry = {
    get: (id: string) => refs.get(id),
    list: () => [...refs.values()],
    onChange: (fn: (e: { type: string; ref: OmpAgentRef }) => void) => {
      changeListeners.add(fn);
      return off;
    },
  };
  return { registry: registry as never, refs, off, changeListeners };
}

function makeRef(over: Partial<OmpAgentRef> & { id: string }): OmpAgentRef {
  const base: OmpAgentRef = {
    id: over.id,
    kind: "sub",
    parentSessionKey: "inst-1",
    sessionFile: `/virtual/${over.id}.jsonl`,
    session: {
      messages: [],
      isStreaming: false,
    } as OmpAgentRef["session"],
    status: "parked",
    history: { rootSessionId: "native-1" },
  };
  return { ...base, ...over };
}

interface FakeSessionState {
  session: Session;
  manager: FakeManager;
  dispose: Mock;
  promptSubagent: Mock;
  wakeListeners: Array<() => void>;
  jobs: Map<string, unknown>;
  setClientBridge: Mock;
}
function makeSession(manager: FakeManager, over: { prompt?: boolean } = {}): FakeSessionState {
  const dispose: Mock = vi.fn(async () => {});
  const promptSubagent: Mock = vi.fn(async (_id: string, _text: string) => true);
  const setClientBridge: Mock = vi.fn();
  const wakeListeners: Array<() => void> = [];
  const jobs = new Map<string, unknown>();
  const session = {
    instanceKey: "inst-1",
    isDisposed: false,
    sessionManager: manager.manager,
    promptSubagent: over.prompt === false ? undefined : promptSubagent,
    setClientBridge,
    dispose,
    hasPendingWake: false,
    hasUnsettledAsyncJobTree: () => false,
    asyncJobManager: { getJob: (id: string) => jobs.get(id) },
    subscribeWakeState: (fn: () => void) => {
      wakeListeners.push(fn);
      return () => {};
    },
    subscribeRunState: (_fn: (s: "running" | "idle") => void) => () => {},
    getVibeModeState: () => ({ enabled: false }),
    ephemeralMaxTokensPreservesRequest: undefined,
    runEphemeralTurn: undefined,
    settings: {},
    model: undefined,
    thinkingLevel: undefined,
    messages: [],
    isStreaming: false,
  } as unknown as Session & Record<string, unknown>;
  return {
    session: session as Session,
    manager,
    dispose,
    promptSubagent,
    wakeListeners,
    jobs,
    setClientBridge,
  };
}

function fakeStore(root: string) {
  const map = new Map<string, unknown>();
  const store = {
    root,
    get: (name: string) => map.get(name),
    set: (name: string, value: unknown) => void map.set(name, value),
    entries: (prefix: string) =>
      [...map.entries()].filter(([k]) => k.startsWith(prefix)) as Array<[string, unknown]>,
  };
  return { store: store as never, map };
}

function makeTurn(over: Record<string, unknown> = {}): OmpTurn {
  const turn = {
    key: "key-1",
    scope: "chat",
    cwd: "/work",
    signal: { aborted: false },
    transcriptParent: { sessionId: "sess-1", turnId: "turn-1" },
    onChatWorkChanged: vi.fn(),
    onWorker: vi.fn(),
    onChildModel: vi.fn(),
    onScout: vi.fn(),
    onSubagentDirectoryChanged: vi.fn(),
    ...over,
  };
  return turn as unknown as OmpTurn;
}

const scoutKeyOf = (sessionId: string, turnId: string, callId: string) =>
  "omp-scout:" + JSON.stringify([sessionId, turnId, callId]);

function spawnEntry(id: string, over: Record<string, unknown> = {}) {
  return {
    type: "custom",
    customType: "vibe-session-lifecycle",
    data: {
      version: 1,
      id,
      parentSessionId: "native-1",
      ownerId: "owner-1",
      action: "spawn",
      cli: "scout",
      agent: "scout",
      childSessionFile: `${id}.jsonl`,
      createdAt: 100,
      ...over,
    },
  };
}

describe("sameJournal", () => {
  it("相同路径同步返回 true", async () => {
    const dir = await tempDir();
    const file = join(dir, "a.jsonl");
    await writeFile(file, "");
    expect(await sameJournal(file, file)).toBe(true);
  });

  it("不同文件与不存在文件返回 false（异步）", async () => {
    const dir = await tempDir();
    const a = join(dir, "a.jsonl");
    const b = join(dir, "b.jsonl");
    await writeFile(a, "");
    await writeFile(b, "");
    await expect(sameJournal(a, b)).resolves.toBe(false);
    await expect(sameJournal(a, join(dir, "missing.jsonl"))).resolves.toBe(false);
    await expect(sameJournal(join(dir, "missing.jsonl"), a)).resolves.toBe(false);
  });

  it("经目录联接的别名路径解析到同一真实文件时返回 true", async () => {
    const dir = await tempDir("same-real-");
    const sub = join(dir, "real");
    await mkdir(sub);
    const file = join(sub, "a.jsonl");
    await writeFile(file, "");
    const linkDir = join(dir, "link");
    await symlink(sub, linkDir, "junction");
    const alias = join(linkDir, "a.jsonl");
    await expect(sameJournal(alias, file)).resolves.toBe(true);
  });
});

// ---------- trackOwner ----------

function trackHarness(over: { withRegistry?: boolean; hasTeamWork?: () => boolean } = {}) {
  const rootPromise = tempDir("track-");
  return rootPromise.then(async (root) => {
    const file = join(root, "parent.jsonl");
    await writeFile(file, "");
    const manager = makeManager({
      file,
      header: { id: "native-1", cwd: "/work" },
      entries: [],
      branch: [],
      leafId: "leaf-1",
      leafEntry: undefined,
    });
    const sess = makeSession(manager);
    const busH = fakeBus();
    const reg = fakeRegistry();
    const { store, map: storeMap } = fakeStore(root);
    const sdk = {
      AgentRegistry: over.withRegistry === false ? undefined : { global: () => reg.registry },
      VibeSessionRegistry: {
        global: () => ({
          ownerScope: (_s: unknown) => ({ ownerId: "owner-1" }),
          hasActiveWork: over.hasTeamWork ?? (() => false),
        }),
      },
      vibeParentSession: (s: unknown) => s,
      getSessionsDir: () => root,
      SessionManager: { open: vi.fn(async () => manager.manager) },
    } as unknown as SdkModules;
    const subs = new OmpSubagents(sdk, store);
    return { root, file, manager, sess, busH, reg, storeMap, sdk, subs };
  });
}

describe("OmpSubagents.trackOwner 门禁与注册", () => {
  it("缺少 bus/file/nativeId/transcriptParent 或聊天无 promptSubagent 时不注册", async () => {
    const h = await trackHarness();
    const turn = makeTurn();
    expect(h.subs.trackOwner(turn, h.sess.session, undefined, h.file, "native-1")).toBeUndefined();
    expect(
      h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, undefined, "native-1"),
    ).toBeUndefined();
    expect(
      h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, undefined),
    ).toBeUndefined();
    expect(
      h.subs.trackOwner(
        makeTurn({ transcriptParent: undefined }),
        h.sess.session,
        h.busH.bus as never,
        h.file,
        "native-1",
      ),
    ).toBeUndefined();
    const noPrompt = makeSession(h.manager, { prompt: false });
    expect(
      h.subs.trackOwner(turn, noPrompt.session, h.busH.bus as never, h.file, "native-1"),
    ).toBeUndefined();
    expect(h.subs.getOwner("key-1")).toBeUndefined();
  });

  it("aireq 文档模式（workMode 已定）免 promptSubagent 且建立 scouts 映射；detach 退订全部", async () => {
    const h = await trackHarness();
    const sessNoPrompt = makeSession(h.manager, { prompt: false });
    const turn = makeTurn({ scope: "aireq", workMode: "requirements" });
    const owner = h.subs.trackOwner(
      turn,
      sessNoPrompt.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    );
    expect(owner).toBeDefined();
    expect(owner!.scouts).toBeInstanceOf(Map);
    expect(owner!.scoutFrames).toBeInstanceOf(Map);
    expect(owner!.active).toBe(true);
    expect(owner!.sessionId).toBe("sess-1");
    expect(owner!.turnId).toBe("turn-1");
    expect(owner!.pendingChildren).toBeInstanceOf(Map);
    expect(h.subs.getOwner("key-1")).toBe(owner);
    const offCount = h.busH.offs.length;
    owner!.detach();
    for (const off of h.busH.offs.slice(0, offCount)) expect(off).toHaveBeenCalled();
    expect(h.reg.off).toHaveBeenCalled();
  });

  it("普通 chat 注册：children 为空 Map、scouts 缺省、已订阅 lifecycle 与消息通道", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    expect(owner.children).toBeInstanceOf(Map);
    expect(owner.children.size).toBe(0);
    expect(owner.scouts).toBeUndefined();
    expect(h.busH.handlers.has("task:subagent:lifecycle")).toBe(true);
    expect(h.busH.handlers.has("task:subagent:event")).toBe(true);
    expect(owner.onWorker).toBeTypeOf("function");
    expect(owner.inUse()).toBe(false);
  });

  it("wake 状态回调在 owner 不活跃时触发 onChatWorkChanged 并释放（chat）", async () => {
    const h = await trackHarness();
    const turn = makeTurn();
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    owner.active = false;
    for (const fn of h.sess.wakeListeners) fn();
    expect(turn.onChatWorkChanged).toHaveBeenCalled();
    await flushMicro();
    await flushMicro();
    expect(h.sess.dispose).toHaveBeenCalled();
    expect(h.subs.getOwner("key-1")).toBeUndefined();
  });
});

describe("trackOwner lifecycle 路由", () => {
  it("task 分配：started 绑定当前 turnId，同分配后续事件保留 turnId，completed 置 success", async () => {
    const h = await trackHarness();
    const turn = makeTurn();
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    h.busH.emit("task:subagent:lifecycle", {
      id: "w1",
      parentToolCallId: "call-1",
      status: "started",
    });
    expect(owner.children.get("w1")).toEqual({
      parentToolCallId: "call-1",
      status: undefined,
      turnId: "turn-1",
    });
    // 同分配再次 started（无终态）不改写条目
    h.busH.emit("task:subagent:lifecycle", {
      id: "w1",
      parentToolCallId: "call-1",
      status: "started",
    });
    expect(owner.children.get("w1")!.turnId).toBe("turn-1");
    h.busH.emit("task:subagent:lifecycle", {
      id: "w1",
      parentToolCallId: "call-1",
      status: "completed",
    });
    expect(owner.children.get("w1")).toEqual({
      parentToolCallId: "call-1",
      status: "success",
      turnId: "turn-1",
    });
    // 非字符串 id / 非字符串 parentToolCallId 被忽略
    const calls = (turn.onChatWorkChanged as Mock).mock.calls.length;
    h.busH.emit("task:subagent:lifecycle", {
      id: 42,
      parentToolCallId: "call-1",
      status: "completed",
    });
    h.busH.emit("task:subagent:lifecycle", { id: "w2", parentToolCallId: 42, status: "completed" });
    h.busH.emit("task:subagent:lifecycle", null);
    expect((turn.onChatWorkChanged as Mock).mock.calls.length).toBe(calls);
    expect(owner.children.has("w2")).toBe(false);
  });

  it("新分配的 completed 事件不绑定 turnId；failed 首次上报失败日志、重复终态不上报", async () => {
    const h = await trackHarness();
    const turn = makeTurn();
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    h.busH.emit("task:subagent:lifecycle", {
      id: "w1",
      parentToolCallId: "call-9",
      status: "failed",
    });
    expect(owner.children.get("w1")).toEqual({
      parentToolCallId: "call-9",
      status: "failed",
      turnId: undefined,
    });
    const failures = logs.filter((l) => l.details.operation === "task");
    expect(failures).toHaveLength(1);
    h.busH.emit("task:subagent:lifecycle", {
      id: "w1",
      parentToolCallId: "call-9",
      status: "failed",
    });
    expect(logs.filter((l) => l.details.operation === "task")).toHaveLength(1);
  });

  it("eval 工作者（无 parentToolCallId 的 chat scout 形态）：归属通过才回调 onWorker", async () => {
    const h = await trackHarness();
    const turn = makeTurn();
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    const childFile = join(h.file.slice(0, -".jsonl".length), "w7.jsonl");
    const ref = makeRef({ id: "w7", sessionFile: childFile });
    h.reg.refs.set("w7", ref);
    h.busH.emit("task:subagent:lifecycle", {
      id: "w7",
      agent: "eval",
      status: "started",
      sessionFile: childFile,
    });
    expect(turn.onWorker).toHaveBeenCalledWith("w7", "eval", "running", "native-1");
    expect(owner.children.get("w7")).toEqual({ status: undefined });
    // sessionFile 不属于父日志目录 → 忽略
    (turn.onWorker as Mock).mockClear();
    h.busH.emit("task:subagent:lifecycle", {
      id: "w8",
      agent: "eval",
      status: "started",
      sessionFile: "/elsewhere/w8.jsonl",
    });
    expect(turn.onWorker).not.toHaveBeenCalled();
    // 非法 scout id（含点）→ 忽略
    h.busH.emit("task:subagent:lifecycle", {
      id: "w.8",
      agent: "eval",
      status: "started",
      sessionFile: join(h.file.slice(0, -".jsonl".length), "w.8.jsonl"),
    });
    expect(turn.onWorker).not.toHaveBeenCalled();
    // 注册表无拥有引用 → 忽略
    h.busH.emit("task:subagent:lifecycle", {
      id: "w9",
      agent: "eval",
      status: "started",
      sessionFile: join(h.file.slice(0, -".jsonl".length), "w9.jsonl"),
    });
    expect(turn.onWorker).not.toHaveBeenCalled();

    h.busH.emit("task:subagent:event", {
      id: "w7",
      event: {
        type: "message_end",
        message: { role: "assistant", stopReason: "error", errorStatus: 429 },
      },
    });
    const failed = { id: "w7", agent: "eval", status: "failed", sessionFile: childFile };
    h.busH.emit("task:subagent:lifecycle", failed);
    h.busH.emit("task:subagent:lifecycle", failed);
    expect(turn.onWorker).toHaveBeenLastCalledWith("w7", "eval", "failed", "native-1");
    expect(logs.filter((l) => l.details.operation === "team-worker")).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ stopReason: "error" }) }),
    ]);
  });

  it("scout 生命周期：已分配 scout 的 completed 更新状态并落 store，started 先记 scoutFrames", async () => {
    const h = await trackHarness();
    h.manager.entries = [spawnEntry("s1")];
    const turn = makeTurn({ scope: "aireq", workMode: "requirements" });
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    const scoutFilePath = join(h.file.slice(0, -".jsonl".length), "s1.jsonl");
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-s",
      status: "running",
      agentId: "s1",
      nativeId: "native-1",
      agent: "scout",
    };
    owner.scouts!.set("s1", scout);
    h.busH.emit("task:subagent:lifecycle", {
      id: "s1",
      agent: "scout",
      status: "completed",
      sessionFile: scoutFilePath,
    });
    expect(scout.status).toBe("success");
    expect(h.storeMap.get(scoutKeyOf("sess-1", "turn-1", "call-s"))).toMatchObject({
      status: "success",
    });
    expect(turn.onScout).toHaveBeenCalledWith(scout);
    // 未分配 scout 的 started 只记录 scoutFrames
    h.manager.entries = [spawnEntry("s2")];
    const file2 = join(h.file.slice(0, -".jsonl".length), "s2.jsonl");
    h.busH.emit("task:subagent:lifecycle", {
      id: "s2",
      agent: "scout",
      status: "started",
      sessionFile: file2,
    });
    expect(owner.scoutFrames!.get("s2")).toBe("running");
  });

  it("子消息通道：模型去重上报 onChildModel；scout 的 message_end 触发 onScout(true)", async () => {
    const h = await trackHarness();
    const turn = makeTurn();
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    owner.children.set("w1", { parentToolCallId: "call-1" });
    const childFile = join(h.file.slice(0, -".jsonl".length), "w1.jsonl");
    h.reg.refs.set("w1", makeRef({ id: "w1", sessionFile: childFile }));
    const frame = (type: string, model: string) => ({
      id: "w1",
      event: { type, message: { role: "assistant", model } },
    });
    h.busH.emit("task:subagent:event", frame("message_start", "model-a"));
    h.busH.emit("task:subagent:event", frame("message_start", "model-a"));
    expect(turn.onChildModel).toHaveBeenCalledTimes(1);
    expect(turn.onChildModel).toHaveBeenCalledWith("call-1", "w1", "model-a", false, "native-1");
    h.busH.emit("task:subagent:event", frame("message_end", "model-b"));
    expect(turn.onChildModel).toHaveBeenCalledTimes(2);
    // 未分配子代理 / 父日志已切换 时忽略
    h.busH.emit("task:subagent:event", {
      id: "nope",
      event: { type: "message_start", message: { role: "assistant", model: "x" } },
    });
    expect(turn.onChildModel).toHaveBeenCalledTimes(2);
    h.busH.emit("task:subagent:event", {
      id: "w1",
      event: { type: "message_update", message: { role: "assistant", model: "x" } },
    });
    expect(turn.onChildModel).toHaveBeenCalledTimes(2);
  });

  it("scout 消息结束触发 onScout(scout, true)", async () => {
    const h = await trackHarness();
    const turn = makeTurn({ scope: "aireq", workMode: "requirements" });
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-s",
      status: "running",
      agentId: "s1",
      nativeId: "native-1",
      agent: "scout",
    };
    owner.scouts!.set("s1", scout);
    const file = join(h.file.slice(0, -".jsonl".length), "s1.jsonl");
    h.reg.refs.set("s1", makeRef({ id: "s1", sessionFile: file }));
    h.busH.emit("task:subagent:event", {
      id: "s1",
      event: { type: "message_end", message: { role: "assistant", model: "sm" } },
    });
    expect(turn.onScout).toHaveBeenCalledWith(scout, true);
    expect(turn.onChildModel).toHaveBeenCalledWith("call-s", "s1", "sm", true, "native-1");
  });
});

describe("resumeTurn 与 predictAfterTurn", () => {
  it("resumeTurn 覆盖回调、取消预测、置活跃与新 turnId；无回调时保留旧回调", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    const cancel = vi.fn();
    owner.prediction = { cancel };
    owner.active = false;
    const newWorker = vi.fn();
    h.subs.resumeTurn(
      owner,
      makeTurn({
        onWorker: newWorker,
        onChildModel: undefined,
        transcriptParent: { sessionId: "sess-1", turnId: "turn-2" },
      }),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(owner.prediction).toBeUndefined();
    expect(owner.active).toBe(true);
    expect(owner.turnId).toBe("turn-2");
    expect(owner.onWorker).toBe(newWorker);
    expect(owner.onChildModel).toBeTypeOf("function");
    h.subs.resumeTurn(owner, makeTurn({ onWorker: undefined, transcriptParent: undefined }));
    expect(owner.turnId).toBeUndefined();
    expect(owner.onWorker).toBe(newWorker);
  });

  it("predictAfterTurn 无控制器或会话不支持副作用回合时不发布预测", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    const publish = vi.fn();
    h.subs.predictAfterTurn(owner, publish as never, undefined);
    expect(owner.prediction).toBeUndefined();
    expect(publish).not.toHaveBeenCalled();
  });

  it("有原生后台工作时预测不占用父会话，也不发布候选", async () => {
    const h = await trackHarness();
    const controllerRequested = vi.fn();
    h.sdk.ComposerPredictionController = class {
      choices = undefined;
      request = controllerRequested;
      cancel() {}
    };
    const session = Object.assign(h.sess.session, { hasPendingWake: true });
    const owner = h.subs.trackOwner(makeTurn(), session, h.busH.bus, h.file, "native-1")!;
    const publish = vi.fn();
    h.subs.predictAfterTurn(owner, publish, undefined);
    await h.subs.finishTurn("key-1", owner, true);
    expect(controllerRequested).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(h.subs.getOwner("key-1")).toBe(owner);
    expect(h.sess.dispose).not.toHaveBeenCalled();
  });
});

describe("disposeOwner / finishTurn / releaseUnusedParent", () => {
  it("disposeOwner 对不匹配的 owner 实例是空操作", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    const other = { ...owner } as OmpParentOwner;
    await h.subs.disposeOwner("key-1", other);
    expect(h.sess.dispose).not.toHaveBeenCalled();
    expect(h.subs.getOwner("key-1")).toBe(owner);
  });

  it("unusedOnly 保留正在核对回执的子代理，会话确实空闲后并发释放只执行一次", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    await h.subs.disposeOwner("key-1", owner, true); // active=true
    expect(h.sess.dispose).not.toHaveBeenCalled();
    expect(owner.closing).toBeUndefined();
    expect(h.subs.getOwner("key-1")).toBe(owner);

    const gone = vi.fn();
    owner.pendingChildren.set("w1", gone);
    owner.active = false;
    await h.subs.disposeOwner("key-1", owner, true);
    expect(owner.closing).toBeUndefined();
    expect(h.sess.dispose).not.toHaveBeenCalled();
    expect(gone).not.toHaveBeenCalled();

    owner.pendingChildren.delete("w1");
    const p1 = h.subs.disposeOwner("key-1", owner, true);
    const p2 = h.subs.disposeOwner("key-1", owner, true);
    await Promise.all([p1, p2]);
    expect(h.sess.dispose).toHaveBeenCalledTimes(1);
    expect(h.subs.getOwner("key-1")).toBeUndefined();
  });

  it("停止父回合并失去最后一个订阅时，直到真正运行的子代理全部结束才释放", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(makeTurn(), h.sess.session, h.busH.bus, h.file, "native-1")!;
    const liveChild = (id: string) => {
      const ref = makeRef({
        id,
        status: "idle",
        sessionFile: join(h.file.slice(0, -".jsonl".length), `${id}.jsonl`),
        session: { messages: [], isStreaming: true },
      });
      owner.children.set(id, { status: "cancelled" });
      h.reg.refs.set(id, ref);
    };
    liveChild("child-a");
    liveChild("child-b");

    await h.subs.finishTurn(owner.key, owner, false, true);
    await h.subs.releaseUnusedParent("chat", owner.sessionId);
    expect(h.sess.dispose).not.toHaveBeenCalled();

    h.reg.refs.delete("child-a");
    await h.subs.releaseUnusedParent("chat", owner.sessionId);
    expect(h.sess.dispose).not.toHaveBeenCalled();

    h.reg.refs.delete("child-b");
    await h.subs.releaseUnusedParent("chat", owner.sessionId);
    expect(h.sess.dispose).toHaveBeenCalledTimes(1);
  });

  it("释放时按序关闭 documentMode、结算 scout、dispose 会话；documentMode 关闭失败仍完成清理并抛错记日志", async () => {
    const h = await trackHarness();
    const turn = makeTurn({ scope: "aireq", workMode: "requirements" });
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-s",
      status: "running",
      agentId: "s1",
      nativeId: "native-1",
      agent: "scout",
    };
    owner.scouts!.set("s1", scout);
    owner.scoutJobs = new Map([["s1", { id: "j1", type: "task", status: "cancelled" } as never]]);
    const close = vi.fn(async () => {
      throw new Error("doc close fail");
    });
    owner.documentMode = { keepWarm: vi.fn(), close } as never;
    await expect(h.subs.disposeOwner("key-1", owner)).rejects.toThrow("doc close fail");
    expect(close).toHaveBeenCalled();
    expect(scout.status).toBe("cancelled");
    expect(h.sess.dispose).toHaveBeenCalled();
    expect(h.subs.getOwner("key-1")).toBeUndefined();
    expect(logs.some((l) => l.details.operation === "release-parent")).toBe(true);
    expect(h.storeMap.get(scoutKeyOf("sess-1", "turn-1", "call-s"))).toMatchObject({
      status: "cancelled",
    });
  });

  it("scout job 失败在释放结算时记日志并置 failed", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn({ scope: "aireq", workMode: "requirements" }),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-s",
      status: "unknown",
      agentId: "s1",
      nativeId: "native-1",
      agent: "scout",
    };
    owner.scouts!.set("s1", scout);
    owner.scoutJobs = new Map([
      ["s1", { id: "j1", type: "task", status: "failed", errorText: "job died" } as never],
    ]);
    await h.subs.disposeOwner("key-1", owner);
    expect(scout.status).toBe("failed");
    expect(logs.some((l) => l.details.stage === "job-terminal")).toBe(true);
  });

  it("finishTurn：有 prediction 时直接返回；已完成且有待处理工作时保活", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    owner.prediction = { cancel: vi.fn() };
    await h.subs.finishTurn("key-1", owner, true);
    expect(owner.active).toBe(false);
    expect(h.sess.dispose).not.toHaveBeenCalled();

    const h2 = await trackHarness();
    const owner2 = h2.subs.trackOwner(
      makeTurn(),
      h2.sess.session,
      h2.busH.bus as never,
      h2.file,
      "native-1",
    )!;
    (h2.sess.session as unknown as { hasPendingWake: boolean }).hasPendingWake = true;
    await h2.subs.finishTurn("key-1", owner2, true);
    expect(owner2.active).toBe(false);
    expect(h2.sess.dispose).not.toHaveBeenCalled();
    expect(h2.subs.getOwner("key-1")).toBe(owner2);
  });

  it("finishTurn：文档模式 scout 子会话仍在时 keepWarm；回调按工作状态判定", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn({ scope: "aireq", workMode: "requirements" }),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-s",
      status: "running",
      agentId: "s1",
      nativeId: "native-1",
      agent: "scout",
    };
    owner.scouts!.set("s1", scout);
    h.reg.refs.set(
      "s1",
      makeRef({
        id: "s1",
        sessionFile: join(h.file.slice(0, -".jsonl".length), "s1.jsonl"),
        session: { messages: [], isStreaming: false } as never,
      }),
    );
    const keepWarm = vi.fn((_release: () => Promise<void>, _hasWork: () => boolean) => {});
    owner.documentMode = { keepWarm, close: vi.fn(async () => {}) } as never;
    await h.subs.finishTurn("key-1", owner, true);
    expect(keepWarm).toHaveBeenCalled();
    expect(h.sess.dispose).not.toHaveBeenCalled();
    const hasWork = keepWarm.mock.calls[0]![1] as () => boolean;
    expect(hasWork()).toBe(false);
    (h.sess.session as unknown as { hasPendingWake: boolean }).hasPendingWake = true;
    expect(hasWork()).toBe(true);
  });

  it("停止前台回复不会取消个人聊天仍在运行的工作池", async () => {
    const hasTeamWork = vi.fn(() => true);
    const h = await trackHarness({ hasTeamWork });
    const turn = makeTurn({ personalChat: true });
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus, h.file, "native-1")!;
    expect(owner.hasTeamWork?.()).toBe(false);
    expect(hasTeamWork).not.toHaveBeenCalled();
    h.sess.session.getVibeModeState = () => ({ enabled: true, workModeId: "team" });

    await h.subs.finishTurn(owner.key, owner, false, true);
    expect(
      h.subs.ownsParentWriter("chat", "sess-1", {
        root: h.root,
        file: h.file,
        nativeId: "native-1",
      }),
    ).toBe(true);
    expect(h.sess.dispose).not.toHaveBeenCalled();

    hasTeamWork.mockReturnValue(false);
    await h.subs.releaseUnusedParent("chat", "sess-1");
    expect(h.subs.getOwner(owner.key)).toBeUndefined();
    expect(h.sess.dispose).toHaveBeenCalledTimes(1);
  });

  it("finishTurn：chat 中父会话在用且子会话可恢复时保活；否则释放", async () => {
    const h = await trackHarness();
    const turn = makeTurn({ isParentInUse: () => true });
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    owner.children.set("w1", {});
    const childSession = makeRef({
      id: "w1",
      sessionFile: join(h.file.slice(0, -".jsonl".length), "w1.jsonl"),
      status: "parked",
    });
    h.reg.refs.set("w1", childSession);
    await h.subs.finishTurn("key-1", owner, false);
    expect(h.sess.dispose).not.toHaveBeenCalled();
    // 子引用消失后再次 finish 则释放
    h.reg.refs.delete("w1");
    await h.subs.finishTurn("key-1", owner, false);
    expect(h.sess.dispose).toHaveBeenCalledTimes(1);
  });

  it("releaseUnusedParent 只释放同 scope/session、非文档、未活跃未在用的 owner", async () => {
    const root = await tempDir("release-");
    const file = join(root, "p.jsonl");
    await writeFile(file, "");
    const manager = makeManager({
      file,
      header: { id: "native-1" },
      entries: [],
      branch: [],
      leafId: null,
      leafEntry: undefined,
    });
    const sess = makeSession(manager);
    const busH = fakeBus();
    const reg = fakeRegistry();
    const { store } = fakeStore(root);
    const sdk = {
      AgentRegistry: { global: () => reg.registry },
      VibeSessionRegistry: {
        global: () => ({ ownerScope: () => ({ ownerId: "o" }), hasActiveWork: () => false }),
      },
      vibeParentSession: (s: unknown) => s,
      getSessionsDir: () => root,
      SessionManager: { open: async () => manager.manager },
    } as unknown as SdkModules;
    const subs = new OmpSubagents(sdk, store);
    const mk = (key: string, over: Record<string, unknown>) => {
      const o = subs.trackOwner(
        makeTurn({ key, ...over }),
        sess.session,
        busH.bus as never,
        file,
        "native-1",
      )!;
      return o;
    };
    const idle = mk("k-idle", {});
    const busy = mk("k-busy", {});
    const doc = mk("k-doc", { scope: "aireq", workMode: "requirements" });
    const otherSess = mk("k-other", { transcriptParent: { sessionId: "sess-2", turnId: "t" } });
    idle.active = false;
    busy.active = true;
    doc.active = false;
    doc.documentMode = { keepWarm: vi.fn(), close: vi.fn(async () => {}) } as never;
    otherSess.active = false;
    await subs.releaseUnusedParent("chat", "sess-1");
    expect(subs.getOwner("k-idle")).toBeUndefined();
    expect(subs.getOwner("k-busy")).toBe(busy);
    expect(subs.getOwner("k-doc")).toBe(doc);
    expect(subs.getOwner("k-other")).toBe(otherSess);
    expect(sess.dispose).toHaveBeenCalledTimes(1);
  });

  it("ownsParentWriter 仅同 scope/session/nativeId 且 source.file 存在时为 true", async () => {
    const h = await trackHarness();
    h.subs.trackOwner(makeTurn(), h.sess.session, h.busH.bus as never, h.file, "native-1");
    expect(
      h.subs.ownsParentWriter("chat", "sess-1", { root: "/r", file: h.file, nativeId: "native-1" }),
    ).toBe(true);
    expect(
      h.subs.ownsParentWriter("aireq", "sess-1", {
        root: "/r",
        file: h.file,
        nativeId: "native-1",
      }),
    ).toBe(false);
    expect(
      h.subs.ownsParentWriter("chat", "sess-2", { root: "/r", file: h.file, nativeId: "native-1" }),
    ).toBe(false);
    expect(
      h.subs.ownsParentWriter("chat", "sess-1", { root: "/r", file: h.file, nativeId: "x" }),
    ).toBe(false);
    expect(h.subs.ownsParentWriter("chat", "sess-1", { root: "/r", nativeId: "native-1" })).toBe(
      false,
    );
  });
});

describe("observeScoutTool", () => {
  async function scoutSetup() {
    const h = await trackHarness();
    const turn = makeTurn({ scope: "aireq", workMode: "requirements" });
    const owner = h.subs.trackOwner(turn, h.sess.session, h.busH.bus as never, h.file, "native-1")!;
    return { h, owner, toolTurn: turn };
  }
  const ev = (over: Record<string, unknown>) => ({
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "vibe_spawn",
    ...over,
  });

  it("门禁：缺少 scouts/turnId/工具类型不符/已取消 时忽略", async () => {
    const s = await scoutSetup();
    const base = { result: { details: { spawned: { cli: "scout", id: "w1", jobId: "j1" } } } };
    s.h.manager.entries = [spawnEntry("w1")];
    s.h.subs.observeScoutTool(
      s.owner,
      makeTurn({ transcriptParent: undefined }),
      ev(base) as never,
    );
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, ev({ ...base, type: "message_end" }) as never);
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, ev({ ...base, cancelled: true }) as never);
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, ev({ ...base, toolName: "bash" }) as never);
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, ev({ ...base, toolCallId: undefined }) as never);
    expect(s.owner.scouts!.size).toBe(0);
    expect(s.toolTurn.onScout).not.toHaveBeenCalled();
  });

  it("isError 时记录 scout 控制失败且不创建分配", async () => {
    const s = await scoutSetup();
    s.h.subs.observeScoutTool(
      s.owner,
      s.toolTurn,
      ev({
        toolName: "vibe_spawn",
        isError: true,
        result: { content: "spawn exploded" },
      }) as never,
    );
    expect(s.owner.scouts!.size).toBe(0);
    expect(
      logs.some((l) => l.details.stage === "vibe_spawn" && l.details.operation === "scout"),
    ).toBe(true);
  });

  it("vibe_spawn 成功：落 store、登记 scout 与 job 引用、回调 onScout；重复/已有 store 键时跳过", async () => {
    const s = await scoutSetup();
    s.h.manager.entries = [spawnEntry("w1")];
    const job = { id: "j1", type: "task", status: "running", ownerId: "owner-1", agentId: "w1" };
    s.h.sess.jobs.set("j1", job);
    const childFile = join(s.h.file.slice(0, -".jsonl".length), "w1.jsonl");
    s.h.reg.refs.set("w1", makeRef({ id: "w1", sessionFile: childFile, status: "running" }));
    const event = ev({ result: { details: { spawned: { cli: "scout", id: "w1", jobId: "j1" } } } });
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, event as never);
    const scout = s.owner.scouts!.get("w1")!;
    expect(scout).toMatchObject({
      turnId: "turn-1",
      parentToolCallId: "call-1",
      status: "running",
      agentId: "w1",
      nativeId: "native-1",
      agent: "scout",
    });
    expect(s.h.storeMap.get(scoutKeyOf("sess-1", "turn-1", "call-1"))).toEqual(scout);
    expect(s.owner.scoutJobs!.get("w1")).toBe(job);
    expect(s.toolTurn.onScout).toHaveBeenCalledWith(scout);
    // 再次同事件：scouts.has → 跳过
    (s.toolTurn.onScout as Mock).mockClear();
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, event as never);
    expect(s.toolTurn.onScout).not.toHaveBeenCalled();
  });

  it("vibe_spawn：无 journal spawn 记录、非 research agent、store 已有键时拒绝", async () => {
    const s = await scoutSetup();
    const event = ev({ result: { details: { spawned: { cli: "scout", id: "w2", jobId: "j2" } } } });
    s.h.manager.entries = [];
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, event as never);
    expect(s.owner.scouts!.size).toBe(0);
    s.h.manager.entries = [spawnEntry("w2")];
    s.h.subs.observeScoutTool(
      s.owner,
      s.toolTurn,
      ev({ result: { details: { spawned: { cli: "eval", id: "w2", jobId: "j2" } } } }) as never,
    );
    expect(s.owner.scouts!.size).toBe(0);
    s.h.storeMap.set(scoutKeyOf("sess-1", "turn-1", "call-1"), { status: "running" });
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, event as never);
    expect(s.owner.scouts!.size).toBe(0);
  });

  it("spawn 回执晚于终态时保留失败，不能被后到的 started 覆盖", async () => {
    const { h, owner, toolTurn } = await scoutSetup();
    h.manager.entries = [spawnEntry("w3", { cli: "scan", agent: "scan" })];
    const frame = {
      id: "w3",
      agent: "scan",
      sessionFile: join(h.file.slice(0, -".jsonl".length), "w3.jsonl"),
    };
    h.busH.emit("task:subagent:lifecycle", { ...frame, status: "unrecognized" });
    expect(owner.scoutFrames?.has("w3")).toBe(false);
    h.busH.emit("task:subagent:lifecycle", { ...frame, status: "failed" });
    h.busH.emit("task:subagent:lifecycle", { ...frame, status: "started" });
    h.subs.observeScoutTool(
      owner,
      toolTurn,
      ev({ result: { details: { spawned: { cli: "scan", id: "w3", jobId: "j3" } } } }),
    );
    expect(h.subs.scoutAssignment("sess-1", "turn-1", "call-1")?.status).toBe("failed");
    expect(toolTurn.onScout).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "w3", status: "failed" }),
    );
    expect(logs.some((l) => l.details.stage === "assign-terminal")).toBe(true);
  });

  it("恢复中的 Scout 仅匹配本原生日志的唯一分配；已确认的取消不接受迟到成功", async () => {
    const { h, owner, toolTurn } = await scoutSetup();
    const frame = {
      id: "w1",
      agent: "scout",
      sessionFile: join(h.file.slice(0, -".jsonl".length), "w1.jsonl"),
    };
    const restored: ScoutAssignment = {
      turnId: "old-turn",
      parentToolCallId: "original",
      status: "running",
      agentId: "w1",
      nativeId: "native-1",
    };
    const key = scoutKeyOf("sess-1", restored.turnId, restored.parentToolCallId);
    const duplicateKey = scoutKeyOf("sess-1", "old-turn", "duplicate");
    h.storeMap.set(key, restored);
    h.storeMap.set(duplicateKey, { ...restored, parentToolCallId: "duplicate" });
    h.storeMap.set(scoutKeyOf("sess-1", "old-turn", "foreign"), {
      ...restored,
      nativeId: "foreign",
    });
    h.manager.entries = [spawnEntry("w1")];
    h.busH.emit("task:subagent:lifecycle", { ...frame, status: "failed" });
    expect(toolTurn.onScout).not.toHaveBeenCalled();
    expect(h.subs.scoutAssignment("sess-1", "old-turn", "original")?.status).toBe("unknown");

    h.storeMap.delete(duplicateKey);
    owner.scoutJobs = new Map([["w1", { id: "job", type: "task", status: "running" }]]);
    h.busH.emit("task:subagent:lifecycle", { ...frame, status: "failed" });
    expect(owner.scoutJobs.has("w1")).toBe(false);
    expect(h.subs.scoutAssignment("sess-1", "old-turn", "original")?.status).toBe("failed");
    expect(logs).toContainEqual(
      expect.objectContaining({
        details: expect.objectContaining({ operation: "scout", stage: "child-terminal" }),
      }),
    );

    h.manager.entries.push(spawnEntry("w1", { action: "tombstone", reason: "explicit-kill" }));
    h.subs.observeScoutTool(
      owner,
      toolTurn,
      ev({ toolName: "vibe_kill", result: { details: { killed: { id: "w1" } } } }),
    );
    h.busH.emit("task:subagent:lifecycle", { ...frame, status: "completed" });
    expect(h.subs.scoutAssignment("sess-1", "old-turn", "original")?.status).toBe("cancelled");
    expect(toolTurn.onScout).toHaveBeenCalledTimes(2);
  });

  it("spawn 回执不把外部 job 当作本次工作，也不能复活已被取消的 Scout", async () => {
    const { h, owner, toolTurn } = await scoutSetup();
    h.manager.entries = [
      spawnEntry("w1"),
      spawnEntry("w1", { action: "tombstone", reason: "explicit-kill" }),
    ];
    h.sess.jobs.set("job", {
      id: "job",
      type: "task",
      status: "running",
      ownerId: "foreign",
      agentId: "w1",
    });
    h.subs.observeScoutTool(
      owner,
      toolTurn,
      ev({
        result: { details: { spawned: { cli: "scout", id: "w1", jobId: "job" } } },
      }),
    );
    expect(h.subs.scoutAssignment("sess-1", "turn-1", "call-1")?.status).toBe("cancelled");
    expect(owner.scoutJobs?.has("w1") ?? false).toBe(false);
    await h.subs.finishTurn(owner.key, owner, false);
    expect(h.subs.scoutAssignment("sess-1", "turn-1", "call-1")?.status).toBe("cancelled");
  });

  it("vibe_wait：completed/cancelled 更新状态，failed 记日志，stillRunning 与已终态跳过", async () => {
    const s = await scoutSetup();
    s.h.manager.entries = [spawnEntry("w1"), spawnEntry("w2"), spawnEntry("w3")];
    const mkScout = (id: string): ScoutAssignment => ({
      turnId: "turn-1",
      parentToolCallId: "call-x",
      status: "running",
      agentId: id,
      nativeId: "native-1",
      agent: "scout",
    });
    s.owner.scouts!.set("w1", mkScout("w1"));
    s.owner.scouts!.set("w2", mkScout("w2"));
    s.owner.scouts!.set("w3", mkScout("w3"));
    const waitEv = (settled: unknown[], still: string[] = []) =>
      ev({
        toolName: "vibe_wait",
        result: { details: { wait: { settled, stillRunning: still } } },
      });
    s.h.subs.observeScoutTool(
      s.owner,
      s.toolTurn,
      waitEv([{ id: "w1", status: "completed" }], ["w1"]) as never,
    );
    expect(s.owner.scouts!.get("w1")!.status).toBe("running");
    s.h.subs.observeScoutTool(
      s.owner,
      s.toolTurn,
      waitEv([
        { id: "w1", status: "completed" },
        { id: "w2", status: "cancelled" },
        { id: "w3", status: "failed", error: "wait blew" },
      ]) as never,
    );
    expect(s.owner.scouts!.get("w1")!.status).toBe("success");
    expect(s.owner.scouts!.get("w2")!.status).toBe("cancelled");
    expect(s.owner.scouts!.get("w3")!.status).toBe("failed");
    expect(logs.some((l) => l.details.stage === "wait-terminal")).toBe(true);
    // 已终态再次 wait 不重复更新（onScout 不再以该 scout 调用）
    (s.toolTurn.onScout as Mock).mockClear();
    s.h.subs.observeScoutTool(
      s.owner,
      s.toolTurn,
      waitEv([{ id: "w1", status: "failed" }]) as never,
    );
    expect(s.owner.scouts!.get("w1")!.status).toBe("success");
    expect(s.toolTurn.onScout).not.toHaveBeenCalled();
  });

  it("vibe_kill：仅在 journal 确认为 cancelled 时置 cancelled", async () => {
    const s = await scoutSetup();
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-x",
      status: "running",
      agentId: "w1",
      nativeId: "native-1",
      agent: "scout",
    };
    s.owner.scouts!.set("w1", scout);
    const killEv = ev({ toolName: "vibe_kill", result: { details: { killed: { id: "w1" } } } });
    s.h.manager.entries = [spawnEntry("w1")];
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, killEv as never);
    expect(scout.status).toBe("running");
    s.h.manager.entries = [
      spawnEntry("w1"),
      spawnEntry("w1", {
        action: "tombstone",
        reason: "explicit-kill",
        cli: undefined,
        agent: undefined,
        childSessionFile: undefined,
      }),
    ];
    s.h.subs.observeScoutTool(s.owner, s.toolTurn, killEv as never);
    expect(scout.status).toBe("cancelled");
  });
});

describe("scoutAssignment 与 rebindTeamWorkers", () => {
  it("scoutAssignment：无记录 undefined；非 running 原样返回；running 无存活 owner 时降为 unknown", async () => {
    const h = await trackHarness();
    expect(h.subs.scoutAssignment("sess-1", "turn-1", "call-1")).toBeUndefined();
    const done: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-1",
      status: "success",
      agentId: "s1",
      nativeId: "native-1",
      agent: "scout",
    };
    h.storeMap.set(scoutKeyOf("sess-1", "turn-1", "call-1"), done);
    expect(h.subs.scoutAssignment("sess-1", "turn-1", "call-1")).toBe(done);
    const running: ScoutAssignment = { ...done, status: "running" };
    h.storeMap.set(scoutKeyOf("sess-1", "turn-1", "call-1"), running);
    const downgraded = h.subs.scoutAssignment("sess-1", "turn-1", "call-1");
    expect(downgraded).toEqual({ ...running, status: "unknown" });
    expect(h.storeMap.get(scoutKeyOf("sess-1", "turn-1", "call-1"))).toBe(running);
    // 存活 owner 出现后保持 running
    const owner = h.subs.trackOwner(
      makeTurn({ scope: "aireq", workMode: "requirements" }),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    owner.scouts!.set("s1", running);
    expect(h.subs.scoutAssignment("sess-1", "turn-1", "call-1")).toBe(running);
  });

  it("rebindTeamWorkers：team 启用且日志归属通过时补齐缺失工作者，已有条目不覆盖", async () => {
    const h = await trackHarness();
    const owner = h.subs.trackOwner(
      makeTurn(),
      h.sess.session,
      h.busH.bus as never,
      h.file,
      "native-1",
    )!;
    const teamEntries = () => [
      { type: "mode_change", mode: "vibe", data: { workModeId: "team" } },
      spawnEntry("w7", { cli: "eval", agent: "eval" }),
      spawnEntry("w8", { cli: "eval", agent: "eval" }),
    ];
    h.manager.branch = teamEntries();
    // vibe 未启用 team 时不补
    h.subs.rebindTeamWorkers(owner);
    expect(owner.children.size).toBe(0);
    (h.sess.session as unknown as { getVibeModeState: () => unknown }).getVibeModeState = () => ({
      enabled: true,
      workModeId: "team",
    });
    const stem = h.file.slice(0, -".jsonl".length);
    h.reg.refs.set("w7", makeRef({ id: "w7", sessionFile: join(stem, "w7.jsonl") }));
    h.reg.refs.set("w8", makeRef({ id: "w8", sessionFile: join(stem, "w8.jsonl") }));
    owner.children.set("w8", { parentToolCallId: "keep" });
    h.subs.rebindTeamWorkers(owner);
    expect(owner.children.get("w7")).toEqual({});
    expect(owner.children.get("w8")).toEqual({ parentToolCallId: "keep" });
    // 父日志被切换后不再补
    owner.children.delete("w7");
    h.manager.header = { id: "别人" };
    h.subs.rebindTeamWorkers(owner);
    expect(owner.children.has("w7")).toBe(false);
  });
});

// ---------- 子日志夹具（capability / transcript / send） ----------

async function journalFixture() {
  const root = await tempDir("sub-journal-");
  const parentFile = join(root, "parent.jsonl");
  const childDir = join(root, "parent");
  const childFile = join(childDir, "w1.jsonl");
  await writeFile(parentFile, "");
  await mkdir(childDir, { recursive: true });
  await writeFile(childFile, "");
  const parentMgr = makeManager({
    file: parentFile,
    header: { id: "parent-1" },
    entries: [],
    branch: [],
    leafId: "pleaf",
    leafEntry: undefined,
  });
  const childMgr = makeManager({
    file: childFile,
    header: { id: "child-session-1", parentSession: "parent-1" },
    entries: [{ type: "session_init", parentToolCallId: "call-1" }],
    branch: [{ id: "leaf-1", type: "message", message: { role: "assistant", model: "cap-model" } }],
    leafId: "leaf-1",
    leafEntry: undefined,
    buildMessages: [
      { role: "user", content: "问题", timestamp: 1_700_000_000_000 },
      {
        role: "assistant",
        content: [{ type: "text", text: "回答" }],
        timestamp: 1_700_000_001_000,
      },
    ],
  });
  const managers = new Map<string, FakeManager>([
    [parentFile, parentMgr],
    [await realpath(parentFile), parentMgr],
    [childFile, childMgr],
    [await realpath(childFile), childMgr],
  ]);
  const open = vi.fn(async (path: string) => {
    const m = managers.get(path);
    if (!m) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
    return m.manager;
  });
  const sessManager = makeManager({
    file: parentFile,
    header: { id: "parent-1", cwd: "/work" },
    entries: [],
    branch: [],
    leafId: "pleaf",
    leafEntry: undefined,
  });
  const sess = makeSession(sessManager);
  const busH = fakeBus();
  const reg = fakeRegistry();
  const { store, map: storeMap } = fakeStore(root);
  const sdk = {
    AgentRegistry: { global: () => reg.registry },
    VibeSessionRegistry: {
      global: () => ({ ownerScope: () => ({ ownerId: "owner-1" }), hasActiveWork: () => false }),
    },
    vibeParentSession: (s: unknown) => s,
    getSessionsDir: () => root,
    SessionManager: { open },
  } as unknown as SdkModules;
  const subs = new OmpSubagents(sdk, store);
  return {
    root,
    parentFile,
    childFile,
    parentMgr,
    childMgr,
    sessManager,
    sess,
    busH,
    reg,
    storeMap,
    sdk,
    subs,
    open,
  };
}

const targetOf = (over: Partial<OmpSubagentTarget> = {}): OmpSubagentTarget =>
  ({
    agentId: "w1",
    parentToolCallId: "call-1",
    ambiguous: false,
    scout: false,
    scope: "chat",
    sessionId: "sess-1",
    journal: { file: "/unset/parent.jsonl", nativeId: "parent-1" },
    tui: true,
    ...over,
  }) as OmpSubagentTarget;

async function trackedJournalOwner(
  fx: Awaited<ReturnType<typeof journalFixture>>,
  turnOver: Record<string, unknown> = {},
) {
  const turn = makeTurn(turnOver);
  const owner = fx.subs.trackOwner(
    turn,
    fx.sess.session,
    fx.busH.bus as never,
    fx.parentFile,
    "parent-1",
  )!;
  return { owner, turn };
}
function journalRef(
  fx: Awaited<ReturnType<typeof journalFixture>>,
  over: Partial<OmpAgentRef> = {},
) {
  const ref = makeRef({
    id: "w1",
    sessionFile: fx.childFile,
    history: { rootSessionId: "parent-1" },
    session: { messages: [], isStreaming: false, sessionFile: fx.childFile } as never,
    status: "parked",
    ...over,
  });
  fx.reg.refs.set("w1", ref);
  return ref;
}

describe("subagentCapability", () => {
  it("worker 分支（无 parentToolCallId）：可发送、状态与实际模型齐备", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { status: "success" });
    journalRef(fx, {
      session: {
        messages: [{ role: "assistant", model: "worker-model" }],
        isStreaming: false,
        agent: { state: {} },
      } as never,
    });
    const target = targetOf({
      parentToolCallId: undefined,
      journal: { file: fx.parentFile, nativeId: "parent-1" },
    });
    await expect(fx.subs.subagentCapability(target)).resolves.toEqual({
      canSend: true,
      status: "success",
      actualModel: "worker-model",
    });
  });

  it("worker 分支：streaming 消息模型优先于已存消息", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { status: "running" });
    journalRef(fx, {
      session: {
        messages: [{ role: "assistant", model: "old-model" }],
        isStreaming: true,
        agent: { state: { streamMessage: { role: "assistant", model: "stream-model" } } },
      } as never,
    });
    const target = targetOf({ parentToolCallId: undefined, journal: { file: fx.parentFile } });
    const out = await fx.subs.subagentCapability(target);
    expect(out.actualModel).toBe("stream-model");
    expect(out.status).toBe("running");
    expect(out.canSend).toBe(true);
  });

  it.each([
    ["歧义", { ambiguous: true }],
    ["无 owner 子条目", {}],
    ["journal nativeId 不匹配", { journal: { file: "/x", nativeId: "parent-1" } }],
  ])("worker 分支拒绝情形：%s", async (_label, patch) => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    if ((_label as string) !== "无 owner 子条目") owner.children.set("w1", { status: "success" });
    journalRef(fx);
    const target = targetOf({
      parentToolCallId: undefined,
      journal: { file: fx.parentFile, nativeId: "parent-1" },
      ...(patch as Partial<OmpSubagentTarget>),
    });
    await expect(fx.subs.subagentCapability(target)).resolves.toEqual({ canSend: false });
  });

  it("worker 分支：journal 文件路径不一致或 ref 文件不属父目录时拒绝（不打开日志）", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { status: "success" });
    journalRef(fx);
    const wrongFile = targetOf({
      parentToolCallId: undefined,
      journal: { file: join(fx.root, "别的.jsonl") },
    });
    await expect(fx.subs.subagentCapability(wrongFile)).resolves.toEqual({ canSend: false });
    journalRef(fx, { sessionFile: join(fx.root, "elsewhere.jsonl") });
    const rightFile = targetOf({ parentToolCallId: undefined, journal: { file: fx.parentFile } });
    await expect(fx.subs.subagentCapability(rightFile)).resolves.toEqual({ canSend: false });
    expect(fx.open).not.toHaveBeenCalled();
  });

  it("worker 分支：父日志身份变更时拒绝；终止/只读子仍报告状态与模型但 canSend=false", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { status: "success" });
    journalRef(fx, { status: "aborted" });
    const target = targetOf({ parentToolCallId: undefined, journal: { file: fx.parentFile } });
    const abortedOut = await fx.subs.subagentCapability(target);
    expect(abortedOut.canSend).toBe(false);
    expect(abortedOut.status).toBe("success");
    // 父 header 变更
    fx.sessManager.header = { id: "别人" };
    await expect(fx.subs.subagentCapability(target)).resolves.toEqual({ canSend: false });
    fx.sessManager.header = { id: "parent-1" };
    // 只读历史
    journalRef(fx, { history: { rootSessionId: "parent-1", readOnly: true } });
    const roOut = await fx.subs.subagentCapability(target);
    expect(roOut.canSend).toBe(false);
  });

  it("日志分支（有 parentToolCallId）：核实身份后返回能力、状态、模型并关闭子日志", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    journalRef(fx);
    const before = fx.childMgr.closed;
    const target = targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } });
    await expect(fx.subs.subagentCapability(target)).resolves.toEqual({
      actualModel: "cap-model",
      canSend: true,
      status: "success",
    });
    expect(fx.childMgr.closed).toBe(before + 1);
  });

  it("日志分支：可恢复的闲置 task 不虚构运行状态，失去 live 实例时不再可发", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" });
    const target = targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } });
    journalRef(fx, { status: "idle" });
    expect(await fx.subs.subagentCapability(target)).toEqual({
      canSend: true,
      actualModel: "cap-model",
    });
    journalRef(fx, { status: "idle", session: null });
    expect(await fx.subs.subagentCapability(target)).toEqual({
      canSend: false,
      actualModel: "cap-model",
    });
  });

  it("日志分支：无已分配 owner 时仅返回模型；子日志缺失时纯 canSend=false", async () => {
    const fx = await journalFixture();
    journalRef(fx);
    const target = targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } });
    await expect(fx.subs.subagentCapability(target)).resolves.toEqual({
      canSend: false,
      actualModel: "cap-model",
    });
    const missing = targetOf({
      agentId: "missing1",
      journal: { file: fx.parentFile, nativeId: "parent-1" },
    });
    await expect(fx.subs.subagentCapability(missing)).resolves.toEqual({ canSend: false });
  });

  it("日志分支：ref 文件与日志身份不符时视为未解析（仍带模型）", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    const otherFile = join(fx.root, "other.jsonl");
    await writeFile(otherFile, "");
    journalRef(fx, { sessionFile: otherFile });
    const target = targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } });
    await expect(fx.subs.subagentCapability(target)).resolves.toEqual({
      canSend: false,
      actualModel: "cap-model",
    });
  });

  it("日志分支 scout：父日志需 spawn 记录，运行中记录投影为 unknown 且只读不挡发送", async () => {
    const fx = await journalFixture();
    fx.parentMgr.entries = [spawnEntry("w1", { parentSessionId: "parent-1" })];
    const { owner } = await trackedJournalOwner(fx, { scope: "aireq", workMode: "requirements" });
    owner.scouts!.set("w1", {
      turnId: "turn-1",
      parentToolCallId: "call-1",
      status: "running",
      agentId: "w1",
      nativeId: "parent-1",
      agent: "scout",
    });
    journalRef(fx, { history: { rootSessionId: "parent-1", readOnly: true } });
    const target = targetOf({
      scope: "aireq",
      scout: true,
      journal: { file: fx.parentFile, nativeId: "parent-1" },
    });
    const out = await fx.subs.subagentCapability(target);
    expect(out.status).toBe("unknown");
    expect(out.canSend).toBe(true);
    expect(out.actualModel).toBe("cap-model");
  });
});

describe("readSubagentTranscript", () => {
  it("成功：投影转录行并关闭子日志，revision 取文件 mtime 截断", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    journalRef(fx);
    const target = targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } });
    const out = await fx.subs.readSubagentTranscript(target);
    expect(out).not.toBeNull();
    expect(out!.nativeId).toBe("child-session-1");
    expect(out!.live).toBe(false);
    const info = await stat(fx.childFile);
    expect(out!.revision).toBe(Math.trunc(info.mtimeMs));
    expect(out!.rows.some((r) => r.kind === "assistantText")).toBe(true);
    expect(fx.childMgr.closed).toBeGreaterThanOrEqual(1);
  });

  it("子日志缺失返回 null；投影失败记 project-transcript 并返回 null、仍关闭", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    journalRef(fx);
    await expect(
      fx.subs.readSubagentTranscript(
        targetOf({ agentId: "ghost", journal: { file: fx.parentFile } }),
      ),
    ).resolves.toBeNull();
    fx.childMgr.buildImpl = () => {
      throw new Error("build boom");
    };
    const before = fx.childMgr.closed;
    await expect(
      fx.subs.readSubagentTranscript(targetOf({ journal: { file: fx.parentFile } })),
    ).resolves.toBeNull();
    expect(logs.some((l) => l.details.stage === "project-transcript")).toBe(true);
    expect(fx.childMgr.closed).toBeGreaterThan(before);
  });

  it("运行时（streaming）使用 live 转录状态：不读 manager.buildSessionContext，live=true", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" });
    journalRef(fx, {
      session: {
        messages: [],
        isStreaming: true,
        sessionFile: fx.childFile,
        agent: { state: { streamMessage: null, pendingToolCalls: new Set() } },
        buildTranscriptSessionContext: () => ({
          messages: [
            { role: "user", content: "实时问题", timestamp: 1_700_000_000_000 },
            {
              role: "assistant",
              content: [{ type: "text", text: "实时回答" }],
              timestamp: 1_700_000_001_000,
            },
          ],
        }),
      } as never,
    });
    const callsBefore = fx.childMgr.buildCalls.length;
    const out = await fx.subs.readSubagentTranscript(
      targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
    );
    expect(out!.live).toBe(true);
    expect(fx.childMgr.buildCalls.length).toBe(callsBefore);
    expect(out!.rows.some((r) => (r as { text?: string }).text === "实时回答")).toBe(true);
  });
});

describe("sendSubagentText", () => {
  const inputFake = () => ({
    onAdmitted: vi.fn(),
    onUndelivered: vi.fn(),
    onChanged: vi.fn(),
    assertWritable: vi.fn(),
  });
  const submittedFrame = (id: string, text: string) => ({
    id,
    event: {
      type: "message_end",
      message: { role: "user", attribution: "user", timestamp: Date.now(), content: text },
    },
  });

  it("assertWritable 首检抛错时原样传播且不打开日志", async () => {
    const fx = await journalFixture();
    const inp = inputFake();
    inp.assertWritable.mockImplementationOnce(() => {
      throw new Error("read only");
    });
    await expect(
      fx.subs.sendSubagentText(targetOf({ journal: { file: fx.parentFile } }), "hi", inp as never),
    ).rejects.toThrow("read only");
    expect(fx.open).not.toHaveBeenCalled();
  });

  it("无已分配 owner / 无 bus / pending 中 / 已终止时均以不可用拒绝", async () => {
    const fx = await journalFixture();
    const target = targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } });
    await expect(
      fx.subs.sendSubagentText(target, "hi", inputFake() as never),
    ).rejects.toBeInstanceOf(OmpSubagentUnavailable);

    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    journalRef(fx);
    owner.bus = undefined;
    await expect(
      fx.subs.sendSubagentText(target, "hi", inputFake() as never),
    ).rejects.toBeInstanceOf(OmpSubagentUnavailable);
    owner.bus = fx.busH.bus as never;
    owner.pendingChildren.set("w1", () => {});
    await expect(
      fx.subs.sendSubagentText(target, "hi", inputFake() as never),
    ).rejects.toBeInstanceOf(OmpSubagentUnavailable);
    owner.pendingChildren.delete("w1");
    journalRef(fx, { status: "aborted" });
    await expect(
      fx.subs.sendSubagentText(target, "hi", inputFake() as never),
    ).rejects.toBeInstanceOf(OmpSubagentUnavailable);
  });

  it("二次 assertWritable 抛错时传播且不调用 promptSubagent", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" });
    journalRef(fx);
    const inp = inputFake();
    inp.assertWritable
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("became readonly");
      });
    await expect(
      fx.subs.sendSubagentText(
        targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
        "hi",
        inp as never,
      ),
    ).rejects.toThrow("became readonly");
    expect(fx.sess.promptSubagent).not.toHaveBeenCalled();
  });

  it("普通文本经事件通道确认接纳并调用 promptSubagent(agentId, text)", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" }); // status undefined → liveTask
    journalRef(fx, { status: "running" });
    const inp = inputFake();
    fx.sess.promptSubagent.mockImplementationOnce(() => {
      fx.busH.emit("task:subagent:event", submittedFrame("other", "继续"));
      expect(inp.onAdmitted).not.toHaveBeenCalled();
      fx.busH.emit("task:subagent:event", submittedFrame("w1", "继续"));
      return Promise.resolve(true);
    });
    await expect(
      fx.subs.sendSubagentText(
        targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
        "继续",
        inp,
      ),
    ).resolves.toBeUndefined();
    expect(fx.sess.promptSubagent).toHaveBeenCalledWith("w1", "继续");
    expect(inp.onAdmitted).toHaveBeenCalledTimes(1);
    expect(inp.onAdmitted).toHaveBeenCalledWith(undefined);
    expect(owner.pendingChildren.has("w1")).toBe(false);
  });

  it("liveTask 取消后以 journal admission 证明投递：不匹配帧忽略、匹配后接纳", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" });
    journalRef(fx, { status: "running" });
    const message = { role: "user", attribution: "user", timestamp: 0, content: "目标" };
    fx.childMgr.branch = [
      { id: "leaf-1", type: "message", message: { role: "assistant", content: "旧" } },
      { id: "m2", type: "message", message },
    ];
    const inp = inputFake();
    fx.sess.promptSubagent.mockImplementationOnce(() => {
      message.timestamp = Date.now();
      fx.busH.emit("task:subagent:lifecycle", {
        id: "w1",
        parentToolCallId: "错",
        status: "completed",
        sessionFile: fx.childFile,
      });
      fx.busH.emit("task:subagent:lifecycle", {
        id: "w1",
        parentToolCallId: "call-1",
        status: "completed",
        sessionFile: "/elsewhere.jsonl",
      });
      fx.busH.emit("task:subagent:lifecycle", {
        id: "w1",
        parentToolCallId: "call-1",
        status: "aborted",
        sessionFile: fx.childFile,
      });
      return Promise.resolve(true);
    });
    await expect(
      fx.subs.sendSubagentText(
        targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
        "目标",
        inp,
      ),
    ).resolves.toBeUndefined();
    expect(inp.onAdmitted).toHaveBeenCalledTimes(1);
  });

  it("liveTask 取消且 journal 无 admission 记录时以未确认拒绝", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" });
    journalRef(fx, { status: "running" });
    fx.childMgr.branch = [{ id: "leaf-1", type: "message", message: { role: "assistant" } }];
    const inp = inputFake();
    fx.sess.promptSubagent.mockImplementationOnce(() => {
      fx.busH.emit("task:subagent:lifecycle", {
        id: "w1",
        parentToolCallId: "call-1",
        status: "aborted",
        sessionFile: fx.childFile,
      });
      return Promise.resolve(true);
    });
    await expect(
      fx.subs.sendSubagentText(
        targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
        "目标",
        inp,
      ),
    ).rejects.toThrow("无法确认");
    expect(inp.onAdmitted).not.toHaveBeenCalled();
  });

  it.each(["截断原分支", "替换子日志"])(
    "取消期间%s，拒绝用其他分支中的同文消息冒充回执",
    async (change) => {
      const fx = await journalFixture();
      const { owner } = await trackedJournalOwner(fx);
      owner.children.set("w1", { parentToolCallId: "call-1" });
      journalRef(fx, { status: "running" });
      const input = inputFake();
      fx.sess.promptSubagent.mockImplementationOnce(() => {
        if (change === "替换子日志") fx.childMgr.header = { id: "foreign" };
        const before = change === "截断原分支" ? [] : fx.childMgr.branch;
        fx.childMgr.branch = [
          ...before,
          {
            id: "receipt",
            type: "message",
            message: { role: "user", attribution: "user", timestamp: Date.now(), content: "目标" },
          },
        ];
        fx.busH.emit("task:subagent:lifecycle", {
          id: "w1",
          parentToolCallId: "call-1",
          status: "aborted",
          sessionFile: fx.childFile,
        });
        return Promise.resolve(true);
      });
      await expect(
        fx.subs.sendSubagentText(targetOf({ journal: { file: fx.parentFile } }), "目标", input),
      ).rejects.toThrow("无法确认");
      expect(input.onAdmitted).not.toHaveBeenCalled();
      expect(owner.pendingChildren.has("w1")).toBe(false);
    },
  );

  it("本地输出从归属正确的本地订阅返回，异步完成后解除订阅", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    let receive: ((event: OmpEvent) => void) | undefined;
    const unsubscribe = vi.fn();
    journalRef(fx, {
      session: {
        messages: [],
        sessionFile: fx.childFile,
        subscribe(listener) {
          receive = listener;
          return unsubscribe;
        },
      },
    });
    fx.sess.promptSubagent.mockImplementationOnce(() => {
      receive?.({
        type: "message_end",
        message: {
          role: "custom",
          customType: "slash-command-output",
          display: true,
          excludeFromContext: true,
          timestamp: Date.now(),
          content: "Session: /x\nTitle: t\nCWD: /w\nFast tier: off",
        },
      });
      return Promise.resolve(false);
    });
    const input = inputFake();
    await expect(
      fx.subs.sendSubagentText(targetOf({ journal: { file: fx.parentFile } }), "/session", input),
    ).resolves.toBeUndefined();
    expect(input.onAdmitted).toHaveBeenCalledWith({
      type: "localCommand",
      name: "session",
      output: "Fast tier: off",
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("投递前无法关闭只读日志时，不发送且记录诊断", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1" });
    journalRef(fx);
    fx.childMgr.closeImpl = async () => {
      throw Object.assign(new Error("file locked"), { code: "EBUSY" });
    };
    const input = inputFake();
    await expect(
      fx.subs.sendSubagentText(targetOf({ journal: { file: fx.parentFile } }), "目标", input),
    ).rejects.toBeInstanceOf(OmpSubagentUnavailable);
    expect(fx.sess.promptSubagent).not.toHaveBeenCalled();
    expect(input.onAdmitted).not.toHaveBeenCalled();
    expect(logs).toContainEqual(
      expect.objectContaining({
        details: expect.objectContaining({
          stage: "close-delivery-journal",
          error: expect.objectContaining({ code: "EBUSY" }),
        }),
      }),
    );
  });

  it("本地命令经 journal 追加输出接纳（公开过滤），且仅在身份匹配时读盘", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    journalRef(fx);
    fx.sess.promptSubagent.mockResolvedValue(false);
    fx.childMgr.branch = [
      { id: "leaf-1", type: "message", message: { role: "assistant" } },
      {
        id: "m2",
        type: "custom_message",
        customType: "slash-command-output",
        display: true,
        excludeFromContext: true,
        content: "Session: /x\nTitle: t\nCWD: /w\nFast tier: off\nComputer use: enabled",
      },
    ];
    const inp = inputFake();
    await expect(
      fx.subs.sendSubagentText(
        targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
        "/session",
        inp as never,
      ),
    ).resolves.toBeUndefined();
    expect(inp.onAdmitted).toHaveBeenCalledWith({
      type: "localCommand",
      name: "session",
      output: "Fast tier: off\nComputer use: enabled",
    });
  });

  it("本地命令身份漂移（ref 会话文件被替换）时不读输出并以未确认拒绝", async () => {
    const fx = await journalFixture();
    const { owner } = await trackedJournalOwner(fx);
    owner.children.set("w1", { parentToolCallId: "call-1", status: "success" });
    const ref = journalRef(fx);
    (ref.session as unknown as { sessionFile?: string }).sessionFile = join(fx.root, "漂移.jsonl");
    fx.sess.promptSubagent.mockResolvedValue(false);
    const inp = inputFake();
    await expect(
      fx.subs.sendSubagentText(
        targetOf({ journal: { file: fx.parentFile, nativeId: "parent-1" } }),
        "/status",
        inp as never,
      ),
    ).rejects.toThrow("无法确认");
    expect(inp.onAdmitted).not.toHaveBeenCalled();
  });

  it("scout 发送：不活跃时 keepWarm，本地输出触发 onScout(scout, true)，只读 ref 亦可发", async () => {
    const fx = await journalFixture();
    fx.parentMgr.entries = [spawnEntry("w1", { parentSessionId: "parent-1" })];
    const { owner } = await trackedJournalOwner(fx, { scope: "aireq", workMode: "requirements" });
    const scout: ScoutAssignment = {
      turnId: "turn-1",
      parentToolCallId: "call-1",
      status: "running",
      agentId: "w1",
      nativeId: "parent-1",
      agent: "scout",
    };
    owner.scouts!.set("w1", scout);
    owner.active = false;
    const keepWarm = vi.fn();
    owner.documentMode = { keepWarm, close: vi.fn(async () => {}) } as never;
    journalRef(fx, { history: { rootSessionId: "parent-1", readOnly: true } });
    fx.sess.promptSubagent.mockResolvedValue(false);
    fx.childMgr.branch = [
      { id: "leaf-1", type: "message", message: { role: "assistant" } },
      {
        id: "m2",
        type: "custom_message",
        customType: "slash-command-output",
        display: true,
        excludeFromContext: true,
        content: "任意本地输出",
      },
    ];
    const inp = inputFake();
    await expect(
      fx.subs.sendSubagentText(
        targetOf({
          scope: "aireq",
          scout: true,
          journal: { file: fx.parentFile, nativeId: "parent-1" },
        }),
        "/status",
        inp as never,
      ),
    ).resolves.toBeUndefined();
    expect(keepWarm).toHaveBeenCalledTimes(1);
    expect(inp.onAdmitted).toHaveBeenCalledTimes(1);
    // onLocalOutput 对 scout 发出 transcriptChanged
    expect(owner.onScout).toHaveBeenCalledWith(scout, true);
  });
});
