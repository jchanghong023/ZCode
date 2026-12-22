import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actualChildModel,
  getOwnedOmpChild,
  hasOmpBackgroundWork,
  hasOmpChildRun,
  matchesParentJournal,
  modelFromChildEvent,
  ompAssistantFailure,
  OmpParentStream,
  operatorText,
  projectOmpChildStatus,
  readOmpChildTranscriptState,
  scoutJournalStatus,
  watchDiscussionWork,
  watchOmpChildStatus,
  type OmpAgentRef,
} from "../../../packages/server/src/production/omp-native-events.js";
import type { OmpParentOwner } from "../../../packages/server/src/production/omp-turn.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), "omp-native-events-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("matchesParentJournal", () => {
  it("引用与父 id 相同直接匹配，不同的真实文件按身份比较", async () => {
    expect(await matchesParentJournal("parent-1", "parent-1", "C:\\不存在\\parent.jsonl")).toBe(
      true,
    );
    const dir = await tempDir();
    const parent = join(dir, "parent.jsonl");
    const other = join(dir, "other.jsonl");
    await writeFile(parent, "");
    await writeFile(other, "");
    expect(await matchesParentJournal(parent, "parent-1", parent)).toBe(true);
    expect(await matchesParentJournal(other, "parent-1", parent)).toBe(false);
  });

  it("相对路径、UNC 与 Windows 设备名不能冒充父会话日志", async () => {
    const dir = await tempDir();
    const parent = join(dir, "parent.jsonl");
    await writeFile(parent, "");
    expect(await matchesParentJournal("relative\\parent.jsonl", "p", parent)).toBe(false);
    expect(await matchesParentJournal("//server/share/parent.jsonl", "p", parent)).toBe(false);
    expect(await matchesParentJournal("C:\\con\\parent.jsonl", "p", parent)).toBe(false);
    expect(await matchesParentJournal("C:\\dir\\parent.jsonl:evil", "p", parent)).toBe(false);
  });
});

function agentRef(overrides: Partial<OmpAgentRef> = {}): OmpAgentRef {
  return {
    id: "child-1",
    kind: "sub",
    parentSessionKey: "inst-1",
    sessionFile: "C:\\sessions\\child-1.jsonl",
    session: null,
    status: "idle",
    history: { rootSessionId: "parent-1" },
    ...overrides,
  };
}

describe("getOwnedOmpChild / hasOmpChildRun", () => {
  const owner = { nativeId: "parent-1", session: { instanceKey: "inst-1" } };
  const registryOf = (ref: OmpAgentRef | undefined) => ({
    get: () => ref,
    list: () => [],
    onChange: () => () => {},
  });

  it("四重身份（kind、父键、根会话、实例键）全符才认领", () => {
    expect(getOwnedOmpChild(registryOf(agentRef()), owner, "child-1")?.id).toBe("child-1");
    expect(
      getOwnedOmpChild(registryOf(agentRef({ kind: "root" })), owner, "child-1"),
    ).toBeUndefined();
    expect(
      getOwnedOmpChild(registryOf(agentRef({ parentSessionKey: "inst-2" })), owner, "child-1"),
    ).toBeUndefined();
    expect(
      getOwnedOmpChild(
        registryOf(agentRef({ history: { rootSessionId: "other" } })),
        owner,
        "child-1",
      ),
    ).toBeUndefined();
    expect(getOwnedOmpChild(undefined, owner, "child-1")).toBeUndefined();
    expect(
      getOwnedOmpChild(registryOf(undefined), { nativeId: "p", session: {} }, "child-1"),
    ).toBeUndefined();
  });

  it("runStartedAt=0 或 isStreaming 均算运行中，无会话不算", () => {
    expect(hasOmpChildRun(undefined)).toBe(false);
    expect(hasOmpChildRun(agentRef())).toBe(false);
    expect(hasOmpChildRun(agentRef({ session: { runStartedAt: 0, messages: [] } }))).toBe(true);
    expect(hasOmpChildRun(agentRef({ session: { isStreaming: true, messages: [] } }))).toBe(true);
    expect(hasOmpChildRun(agentRef({ session: { messages: [] } }))).toBe(false);
  });
});

describe("watchDiscussionWork", () => {
  function chatOwner(overrides: Record<string, unknown> = {}) {
    const listeners: Array<() => void> = [];
    const session = {
      subscribeWakeState: (fn: () => void) => {
        listeners.push(fn);
        return () => {
          listeners.splice(listeners.indexOf(fn), 1);
        };
      },
      subscribeRunState: (fn: (s: "running" | "idle") => void) => {
        listeners.push(fn as () => void);
        return () => {};
      },
      ...(overrides.session as object),
    };
    const owner = {
      scope: "chat",
      active: false,
      inUse: () => false,
      file: "f",
      nativeId: "n",
      ...overrides,
      session,
    } as unknown as OmpParentOwner;
    return { owner, listeners };
  }

  it("文档会话不订阅自由讨论的工作通知", () => {
    const { owner, listeners } = chatOwner({ scope: "aireq" });
    expect(
      watchDiscussionWork(
        owner,
        () => {},
        async () => {},
      ),
    ).toBeUndefined();
    expect(listeners).toHaveLength(0);
  });

  it("空闲且无挂起时通知变化并释放，任一占用条件都阻止释放", async () => {
    const changed = vi.fn();
    const release = vi.fn(async () => {});
    const { owner, listeners } = chatOwner();
    const off = watchDiscussionWork(owner, changed, release);
    listeners.forEach((fn) => fn());
    await vi.waitFor(() => expect(release).toHaveBeenCalled());
    expect(changed).toHaveBeenCalled();
    off?.();

    for (const patch of [
      { active: true },
      { inUse: () => true },
      { session: { hasPendingWake: true } },
      { session: { hasUnsettledAsyncJobTree: () => true } },
    ]) {
      const release2 = vi.fn(async () => {});
      const ctx = chatOwner(patch);
      const off2 = watchDiscussionWork(ctx.owner, undefined, release2);
      ctx.listeners.forEach((fn) => fn());
      expect(release2).not.toHaveBeenCalled();
      off2?.();
    }
  });

  it("release 抛错被吞掉不产生未处理拒绝", async () => {
    const release = vi.fn(async () => {
      throw new Error("释放失败");
    });
    const { owner, listeners } = chatOwner();
    const off = watchDiscussionWork(owner, undefined, release);
    listeners.forEach((fn) => fn());
    await vi.waitFor(() => expect(release).toHaveBeenCalled());
    off?.();
  });
});

describe("hasOmpBackgroundWork", () => {
  const session = (over: Record<string, unknown> = {}) => ({
    isDisposed: false,
    sessionManager: {
      getSessionFile: () => "C:\\s\\p.jsonl",
      getHeader: () => ({ id: "parent-1" }),
    },
    ...over,
  });
  const chat = (over: Record<string, unknown> = {}) =>
    ({
      scope: "chat",
      file: "C:\\s\\p.jsonl",
      nativeId: "parent-1",
      pendingChildren: new Map(),
      children: new Map(),
      session: session(),
      ...over,
    }) as unknown as OmpParentOwner;

  it("chat 作用域：会话身份不符直接无后台工作", () => {
    expect(hasOmpBackgroundWork(chat({ session: session({ isDisposed: true }) }), undefined)).toBe(
      false,
    );
    expect(
      hasOmpBackgroundWork(
        chat({
          session: session({
            sessionManager: { getSessionFile: () => "其他", getHeader: () => ({ id: "parent-1" }) },
          }),
        }),
        undefined,
      ),
    ).toBe(false);
    expect(
      hasOmpBackgroundWork(
        chat({
          session: session({
            sessionManager: {
              getSessionFile: () => "C:\\s\\p.jsonl",
              getHeader: () => ({ id: "别人" }),
            },
          }),
        }),
        undefined,
      ),
    ).toBe(false);
  });

  it("自由讨论仍有运行、待唤醒、未结算作业或待登记子任务时保有后台工作", () => {
    expect(hasOmpBackgroundWork(chat(), undefined)).toBe(false);
    expect(hasOmpBackgroundWork(chat({ session: session({ runStartedAt: 1 }) }), undefined)).toBe(
      true,
    );
    expect(
      hasOmpBackgroundWork(chat({ session: session({ hasPendingWake: true }) }), undefined),
    ).toBe(true);
    expect(
      hasOmpBackgroundWork(
        chat({ session: session({ hasUnsettledAsyncJobTree: () => true }) }),
        undefined,
      ),
    ).toBe(true);
    expect(
      hasOmpBackgroundWork(chat({ pendingChildren: new Map([["c", () => {}]]) }), undefined),
    ).toBe(true);
  });

  it("chat 作用域：已登记子任务在注册表运行中时有后台工作", () => {
    const ref = agentRef({ session: { runStartedAt: 5, messages: [] } });
    const registry = { get: () => ref, list: () => [], onChange: () => () => {} };
    const children = new Map([["child-1", { status: "running" as const }]]);
    const owner = chat({ children, session: session() });
    (owner.session as unknown as { instanceKey?: string }).instanceKey = "inst-1";
    expect(hasOmpBackgroundWork(owner, registry)).toBe(true);
  });

  it("非 chat 作用域只认 scout 作业运行或子会话实际运行，关闭/释放/身份不符时为假", () => {
    const scoutOwner = (over: Record<string, unknown> = {}) =>
      ({
        scope: "document",
        file: "C:\\s\\p.jsonl",
        nativeId: "parent-1",
        scouts: new Map([["s1", {}]]),
        scoutJobs: new Map([["s1", { status: "running" }]]),
        closing: undefined,
        session: session(),
        ...over,
      }) as unknown as OmpParentOwner;
    expect(hasOmpBackgroundWork(scoutOwner(), undefined)).toBe(true);
    expect(
      hasOmpBackgroundWork(
        scoutOwner({ scoutJobs: new Map([["s1", { status: "completed" }]]) }),
        undefined,
      ),
    ).toBe(false);
    expect(hasOmpBackgroundWork(scoutOwner({ closing: Promise.resolve() }), undefined)).toBe(false);
    expect(hasOmpBackgroundWork(scoutOwner({ scouts: undefined }), undefined)).toBe(false);
    expect(hasOmpBackgroundWork(undefined, undefined)).toBe(false);
  });
});

describe("actualChildModel / modelFromChildEvent", () => {
  it("取最后一条非空 assistant 模型，空白模型继续向前找", () => {
    expect(actualChildModel([])).toBeUndefined();
    expect(actualChildModel([{ role: "user", model: "u" }])).toBeUndefined();
    expect(
      actualChildModel([
        { role: "assistant", model: "first" },
        { role: "assistant", model: "  " },
      ]),
    ).toBe("first");
    expect(actualChildModel([{ role: "assistant", model: "  padded  " }])).toBe("padded");
  });

  it("非法模型名立即返回 undefined 不回退更早模型，长度与字符集有界", () => {
    expect(
      actualChildModel([
        { role: "assistant", model: "good" },
        { role: "assistant", model: "https://x/y" },
      ]),
    ).toBeUndefined();
    expect(actualChildModel([{ role: "assistant", model: "-leading-dash" }])).toBeUndefined();
    expect(actualChildModel([{ role: "assistant", model: "a".repeat(200) }])).toBe("a".repeat(200));
    expect(actualChildModel([{ role: "assistant", model: "a".repeat(201) }])).toBeUndefined();
    expect(actualChildModel([{ role: "assistant", model: "model:v2.1+beta_x" }])).toBe(
      "model:v2.1+beta_x",
    );
    // 斜杠不在允许字符集内，含 provider 前缀的模型名同样被拒绝
    expect(actualChildModel([{ role: "assistant", model: "prov/model" }])).toBeUndefined();
  });

  it("只认 message_start/message_end 的 assistant 消息", () => {
    expect(
      modelFromChildEvent({ type: "message_start", message: { role: "assistant", model: "m1" } }),
    ).toBe("m1");
    expect(
      modelFromChildEvent({ type: "message_end", message: { role: "assistant", model: "m2" } }),
    ).toBe("m2");
    expect(
      modelFromChildEvent({ type: "message_start", message: { role: "user", model: "m" } }),
    ).toBeUndefined();
    expect(
      modelFromChildEvent({ type: "message_update", message: { role: "assistant", model: "m" } }),
    ).toBeUndefined();
    expect(
      modelFromChildEvent({ type: "message_start", message: { role: "assistant", model: 42 } }),
    ).toBeUndefined();
    expect(modelFromChildEvent(null)).toBeUndefined();
    expect(modelFromChildEvent("x")).toBeUndefined();
  });
});

describe("readOmpChildTranscriptState / projectOmpChildStatus", () => {
  it("未运行不读转录；运行中以 keepInFlightToolCalls 读取并透传流消息与待办调用", () => {
    expect(readOmpChildTranscriptState(agentRef())).toBeUndefined();
    expect(readOmpChildTranscriptState(undefined)).toBeUndefined();
    const pending = new Set(["t1"]);
    const streamMessage = { role: "assistant", content: [] } as never;
    const build = vi.fn(() => ({ messages: [{ role: "user" }] }));
    const ref = agentRef({
      session: {
        runStartedAt: 3,
        messages: [],
        buildTranscriptSessionContext: build,
        agent: { state: { streamMessage, pendingToolCalls: pending } },
      },
    });
    const state = readOmpChildTranscriptState(ref)!;
    expect(build).toHaveBeenCalledWith({ keepInFlightToolCalls: true });
    expect(state.messages).toEqual([{ role: "user" }]);
    expect(state.message).toBe(streamMessage);
    expect(state.pendingToolCalls).toBe(pending);
  });

  it("状态投影矩阵：实际运行优先，终态记录次之，其余按登记状态与 scout 规则", () => {
    const running = agentRef({ session: { isStreaming: true, messages: [] }, status: "idle" });
    expect(projectOmpChildStatus(running, "success", false)).toBe("running");
    const idle = agentRef();
    expect(projectOmpChildStatus(idle, "success", true)).toBe("success");
    expect(projectOmpChildStatus(idle, "failed", false)).toBe("failed");
    expect(projectOmpChildStatus(agentRef({ status: "aborted" }), undefined, false)).toBe(
      "cancelled",
    );
    expect(projectOmpChildStatus(agentRef({ status: "aborted" }), "running", true)).toBe(
      "cancelled",
    );
    expect(projectOmpChildStatus(agentRef({ status: "running" }), undefined, false)).toBe(
      "running",
    );
    expect(projectOmpChildStatus(idle, "running", true)).toBe("unknown");
    expect(projectOmpChildStatus(idle, "running", false)).toBe("running");
    expect(projectOmpChildStatus(idle, undefined, true)).toBeUndefined();
    expect(projectOmpChildStatus(idle, "unknown", false)).toBe("unknown");
  });
});

describe("watchOmpChildStatus", () => {
  function setup(options?: { scoutMatches?: boolean; runState?: boolean }) {
    const listeners: Array<(e: { type: string; ref: OmpAgentRef }) => void> = [];
    let runListener: ((s: "running" | "idle") => void) | undefined;
    let runUnsub = 0;
    const ref = agentRef({
      status: "running",
      sessionFile: "C:\\s\\parent\\child-1.jsonl",
      session: {
        messages: [],
        subscribeRunState: (fn: (s: "running" | "idle") => void) => {
          if (options?.runState === false) return undefined as unknown as () => void;
          runListener = fn;
          return () => {
            runUnsub++;
            runListener = undefined;
          };
        },
      },
    });
    const registry = {
      get: (id: string) => (id === ref.id ? ref : undefined),
      list: () => [ref],
      onChange: (fn: (e: { type: string; ref: OmpAgentRef }) => void) => {
        listeners.push(fn);
        return () => {
          listeners.splice(listeners.indexOf(fn), 1);
        };
      },
    };
    const scout = { status: "running" as const };
    const owner = {
      nativeId: "parent-1",
      session: {},
      file: options?.scoutMatches === false ? "D:\\elsewhere\\other.jsonl" : "C:\\s\\parent.jsonl",
      children: new Set(["child-1"]),
      scouts: new Map([["child-1", scout]]),
      onScout: vi.fn(),
      closing: undefined,
    };
    // sessionFile 需与 scoutFile(owner.file, id) 一致才被认作 scout：
    // scoutFile("C:\s\parent.jsonl","child-1") = C:\s\parent\child-1.jsonl，与默认 ref 一致
    (owner.session as { instanceKey?: string }).instanceKey = "inst-1";
    const changed = vi.fn();
    const off = watchOmpChildStatus(registry, owner as never, changed, () => true);
    return {
      ref,
      owner,
      changed,
      off,
      emit: (type: string) => listeners.slice().forEach((fn) => fn({ type, ref })),
      runState: (s: "running" | "idle") => runListener?.(s),
      hasRunListener: () => runListener !== undefined,
      unsubs: () => runUnsub,
      listenerCount: () => listeners.length,
    };
  }

  it("无注册表或无回调时不订阅", () => {
    expect(
      watchOmpChildStatus(
        undefined,
        { nativeId: "p", session: {}, file: "f", children: new Set() } as never,
        () => {},
        () => true,
      ),
    ).toBeUndefined();
    const ctx = setup();
    expect(ctx.off).toBeTypeOf("function");
    ctx.off!();
  });

  it("status_changed 通知任务拥有者与 scout，无关事件与 removed 不通知", () => {
    const ctx = setup();
    ctx.emit("something_else");
    ctx.emit("removed");
    expect(ctx.changed).not.toHaveBeenCalled();
    ctx.emit("status_changed");
    expect(ctx.changed).toHaveBeenCalledTimes(1);
    expect(ctx.owner.onScout).toHaveBeenCalledWith(
      expect.objectContaining({ status: "running" }),
      true,
    );
    ctx.off!();
    expect(ctx.listenerCount()).toBe(0);
  });

  it("登记 running 但无实际运行时等待 runState 到达后再次通知并自动退订", () => {
    const ctx = setup();
    ctx.emit("status_changed");
    const first = ctx.changed.mock.calls.length;
    expect(ctx.hasRunListener()).toBe(true);
    ctx.runState("running");
    expect(ctx.changed).toHaveBeenCalledTimes(first + 1);
    expect(ctx.hasRunListener()).toBe(false);
    ctx.off!();
  });

  it("scout 文件不匹配时不通知 scout，但任务拥有者仍被通知", () => {
    const ctx = setup({ scoutMatches: false });
    ctx.emit("status_changed");
    expect(ctx.changed).toHaveBeenCalledTimes(1);
    expect(ctx.owner.onScout).not.toHaveBeenCalled();
    ctx.off!();
  });

  it("ownsJournal 为假时整体忽略", () => {
    const listeners: Array<(e: { type: string; ref: OmpAgentRef }) => void> = [];
    const ref = agentRef();
    const registry = {
      get: () => ref,
      list: () => [ref],
      onChange: (fn: (e: { type: string; ref: OmpAgentRef }) => void) => {
        listeners.push(fn);
        return () => {};
      },
    };
    const owner = {
      nativeId: "parent-1",
      session: { instanceKey: "inst-1" },
      file: "C:\\s\\parent.jsonl",
      children: new Set(["child-1"]),
    };
    const changed = vi.fn();
    const off = watchOmpChildStatus(registry, owner as never, changed, () => false);
    listeners.forEach((fn) => fn({ type: "status_changed", ref }));
    expect(changed).not.toHaveBeenCalled();
    off!();
  });
});

describe("ompAssistantFailure", () => {
  it("只认 assistant 的 error/aborted，并把 status 投影为诊断原因", () => {
    expect(
      ompAssistantFailure({
        role: "assistant",
        stopReason: "error",
        errorStatus: 401,
        errorMessage: "unauthorized",
      }),
    ).toMatchObject({
      stopReason: "error",
      error: { reason: "authentication-failed" },
    });
    expect(ompAssistantFailure({ role: "assistant", stopReason: "aborted" })).toMatchObject({
      stopReason: "aborted",
    });
    expect(ompAssistantFailure({ role: "assistant", stopReason: "stop" })).toBeUndefined();
    expect(ompAssistantFailure({ role: "user", stopReason: "error" })).toBeUndefined();
    expect(ompAssistantFailure(null)).toBeUndefined();
    expect(ompAssistantFailure("x")).toBeUndefined();
  });
});

describe("OmpParentStream", () => {
  function stream(rate: number | null = 12) {
    const calc = vi.fn(() => rate);
    const delivered = new WeakMap<object, (m: never) => void>();
    return {
      calc,
      delivered,
      parent: new OmpParentStream({ calculateTokensPerSecond: calc }, delivered as never),
    };
  }

  it("assistant 开始清空回复与速率，text_delta 累加，message_end 用完整正文覆盖并记速率", () => {
    const { parent, calc } = stream();
    parent.observe({ type: "message_start", message: { role: "assistant" } });
    parent.observe({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "你" },
    });
    parent.observe({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", delta: "勿" },
    });
    parent.observe({ type: "message_update", assistantMessageEvent: { type: "text_delta" } });
    expect(parent.reply).toBe("你");
    const endMsg = {
      role: "assistant",
      content: [
        { type: "text", text: "完整" },
        { type: "thinking", thinking: "略" },
        { type: "text", text: "正文" },
      ],
    };
    parent.observe({ type: "message_end", message: endMsg as never });
    expect(parent.reply).toBe("完整正文");
    expect(parent.rate).toBe(12);
    expect(calc).toHaveBeenCalledWith([endMsg], false);
    expect(parent.failure).toBeUndefined();
    parent.observe({ type: "message_start", message: { role: "assistant" } });
    expect(parent.reply).toBe("");
    expect(parent.rate).toBeUndefined();
  });

  it("message_end 无数组正文时保留增量回复，计算器返回 null 时速率清空", () => {
    const { parent } = stream(null);
    parent.observe({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "增量" },
    });
    parent.observe({
      type: "message_end",
      message: {
        role: "assistant",
        content: "字符串正文",
        stopReason: "error",
        errorMessage: "boom",
      },
    });
    expect(parent.reply).toBe("增量");
    expect(parent.rate).toBeUndefined();
    expect(parent.failure?.stopReason).toBe("error");
    parent.resetRate();
    expect(parent.rate).toBeUndefined();
  });

  it("user 与 skill 消息开始时按对象身份投递一次并移除，重复开始不再投递", () => {
    const { parent, delivered } = stream();
    const onDelivered = vi.fn();
    const userMsg = { role: "user" } as never;
    delivered.set(userMsg, onDelivered as never);
    parent.observe({ type: "message_start", message: userMsg });
    parent.observe({ type: "message_start", message: userMsg });
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onDelivered).toHaveBeenCalledWith(userMsg);
    const skillMsg = { role: "custom", customType: "skill-prompt", attribution: "user" } as never;
    delivered.set(skillMsg, onDelivered as never);
    parent.observe({ type: "message_start", message: skillMsg });
    expect(onDelivered).toHaveBeenCalledTimes(2);
  });
});

describe("operatorText", () => {
  it("operatorText 字符串直通，数组需全为文本块否则 undefined", () => {
    expect(operatorText("原文")).toBe("原文");
    expect(operatorText("")).toBe("");
    expect(
      operatorText([
        { type: "text", text: "一" },
        { type: "text", text: "二" },
      ]),
    ).toBe("一二");
    expect(operatorText([])).toBe("");
    expect(operatorText([{ type: "image", data: "x" }])).toBeUndefined();
    expect(operatorText([{ type: "text", text: "一" }, { type: "text" }])).toBeUndefined();
    expect(operatorText(42)).toBeUndefined();
  });
});

describe("scoutJournalStatus", () => {
  const spawn = (over: Record<string, unknown> = {}) => ({
    type: "custom",
    customType: "vibe-session-lifecycle",
    data: {
      version: 1,
      id: "w1",
      parentSessionId: "parent-1",
      ownerId: "owner-1",
      action: "spawn",
      cli: "scout",
      agent: "scout",
      childSessionFile: "w1.jsonl",
      ...over,
    },
  });
  const tombstone = (over: Record<string, unknown> = {}) => ({
    type: "custom",
    customType: "vibe-session-lifecycle",
    data: {
      version: 1,
      id: "w1",
      parentSessionId: "parent-1",
      ownerId: "owner-1",
      action: "tombstone",
      reason: "explicit-kill",
      ...over,
    },
  });

  it("合法 spawn 记为 unknown，显式 kill 后为 cancelled，重新 spawn 复位", () => {
    expect(scoutJournalStatus([spawn()], "w1", "parent-1")).toBe("unknown");
    expect(scoutJournalStatus([spawn(), tombstone()], "w1", "parent-1")).toBe("cancelled");
    expect(scoutJournalStatus([spawn(), tombstone(), spawn()], "w1", "parent-1")).toBe("unknown");
    expect(scoutJournalStatus([], "w1", "parent-1")).toBeUndefined();
  });

  it("身份、版本、研究代理与文件约定不符的 spawn 不认", () => {
    expect(scoutJournalStatus([spawn({ id: "w2" })], "w1", "parent-1")).toBeUndefined();
    expect(
      scoutJournalStatus([spawn({ parentSessionId: "别人" })], "w1", "parent-1"),
    ).toBeUndefined();
    expect(scoutJournalStatus([spawn({ version: 2 })], "w1", "parent-1")).toBeUndefined();
    expect(scoutJournalStatus([spawn({ cli: "task" })], "w1", "parent-1")).toBeUndefined();
    expect(scoutJournalStatus([spawn({ agent: "scan" })], "w1", "parent-1")).toBeUndefined();
    expect(
      scoutJournalStatus([spawn({ childSessionFile: "别的.jsonl" })], "w1", "parent-1"),
    ).toBeUndefined();
    expect(scoutJournalStatus([spawn({ cli: "scan", agent: "scan" })], "w1", "parent-1")).toBe(
      "unknown",
    );
  });

  it("owner 过滤与非显式 kill 的 tombstone 不改变状态", () => {
    expect(scoutJournalStatus([spawn(), tombstone()], "w1", "parent-1", "owner-2")).toBeUndefined();
    expect(
      scoutJournalStatus([spawn(), tombstone({ reason: "mode-exit" })], "w1", "parent-1"),
    ).toBe("unknown");
    expect(scoutJournalStatus([spawn(), tombstone({ ownerId: "别人" })], "w1", "parent-1")).toBe(
      "unknown",
    );
    expect(scoutJournalStatus([{ type: "message" }, null, spawn()], "w1", "parent-1")).toBe(
      "unknown",
    );
  });
});
