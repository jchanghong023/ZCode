import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "bun:test";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  deliverChildInput,
  OmpSubagentUnavailable,
  type OmpSubagentInput,
} from "../../../packages/server/src/production/omp-child-input.js";
import type { OmpLocalCommandResult } from "../../../packages/server/src/production/omp-child-command.js";
import type { OmpEvent } from "../../../packages/server/src/production/omp-native-events.js";

type LogEntry = {
  level: string;
  prefix: string;
  message: unknown;
  details: Record<string, unknown>;
};
const logs: LogEntry[] = [];
const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

beforeEach(() => {
  logs.length = 0;
  warnSpy.mockClear();
  setServiceLogWriter((level, prefix, args) => {
    logs.push({
      level,
      prefix,
      message: args[0],
      details: (args[1] ?? {}) as Record<string, unknown>,
    });
  });
});
afterEach(() => {
  setServiceLogWriter(undefined);
  vi.restoreAllMocks();
});
// restoreAllMocks 会清掉 warnSpy 实现引用，下一用例重新挂。
function silenceWarn() {
  vi.spyOn(console, "warn").mockImplementation(() => {});
}

const idHash = (v: string) => `id-${createHash("sha256").update(v).digest("hex").slice(0, 24)}`;

interface FakeTask {
  subscribeEnd(listener: (cancelled: boolean) => void): () => void;
  readAdmission(matches: (m: unknown) => boolean): Promise<boolean | undefined>;
  endListener?: ((cancelled: boolean) => void) | undefined;
  endOff: Mock<() => void>;
  readAdmissionFn: Mock<(matches: (m: unknown) => boolean) => Promise<boolean | undefined>>;
}

function makeHarness(
  over: {
    promptResult?: boolean | Error;
    promptImpl?: (text: string) => Promise<boolean>;
    streaming?: boolean;
    withTask?: boolean;
    taskAdmission?: boolean | undefined | Error;
    withLocal?: boolean;
    readLocalOutput?: (() => Promise<string | undefined>) | undefined;
  } = {},
) {
  const listeners = new Set<(e: OmpEvent) => void>();
  const localListeners = new Set<(e: OmpEvent) => void>();
  let streaming = over.streaming ?? true;
  const off = vi.fn(() => listeners.clear());
  const localOff = vi.fn(() => localListeners.clear());
  let task: FakeTask | undefined;
  if (over.withTask) {
    const endOff = vi.fn();
    const readAdmissionFn = vi.fn(async (_matches: (m: unknown) => boolean) => {
      if (over.taskAdmission instanceof Error) throw over.taskAdmission;
      return Object.hasOwn(over, "taskAdmission") ? over.taskAdmission : true;
    });
    task = {
      subscribeEnd(listener) {
        task!.endListener = listener;
        return endOff;
      },
      readAdmission: readAdmissionFn as FakeTask["readAdmission"],
      endListener: undefined,
      endOff,
      readAdmissionFn,
    };
  }
  const prompt = vi.fn(async (text: string): Promise<boolean> => {
    if (over.promptImpl) return over.promptImpl(text);
    if (over.promptResult instanceof Error) throw over.promptResult;
    return over.promptResult ?? true;
  });
  const readLocalOutput = vi.fn(
    async (): Promise<string | undefined> =>
      over.readLocalOutput ? over.readLocalOutput() : undefined,
  );
  const onLocalOutput = vi.fn();
  const transport = {
    prompt,
    subscribe(listener: (e: OmpEvent) => void) {
      listeners.add(listener);
      return off;
    },
    subscribeLocal: over.withLocal
      ? (listener: (e: OmpEvent) => void) => {
          localListeners.add(listener);
          return localOff;
        }
      : undefined,
    ...(task ? { task } : {}),
    readLocalOutput,
    isStreaming: () => streaming,
    onLocalOutput,
  };
  const admitted: Array<OmpLocalCommandResult | undefined> = [];
  const input: OmpSubagentInput & {
    onAdmitted: Mock<(result?: OmpLocalCommandResult) => void>;
    onUndelivered: Mock<() => void>;
    onChanged: Mock<() => void>;
  } = {
    commandId: "cmd-1",
    onAdmitted: vi.fn((r?: OmpLocalCommandResult) => {
      admitted.push(r);
    }),
    onUndelivered: vi.fn(),
    onChanged: vi.fn(),
  };
  const pending = new Map<string, () => void>();
  const emit = (e: OmpEvent) => {
    for (const l of listeners) l(e);
  };
  const emitLocal = (e: OmpEvent) => {
    for (const l of localListeners) l(e);
  };
  const setStreaming = (v: boolean) => {
    streaming = v;
  };
  return {
    transport,
    input,
    admitted,
    pending,
    emit,
    emitLocal,
    setStreaming,
    task,
    prompt,
    readLocalOutput,
    onLocalOutput,
    off,
    localOff,
  };
}

const submitted = (text: string, over: Record<string, unknown> = {}): OmpEvent => ({
  type: "message_end",
  message: {
    role: "user",
    attribution: "user",
    timestamp: Date.now(),
    content: text,
    ...over,
  } as OmpEvent["message"],
});
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("deliverChildInput 普通文本", () => {
  it("仅在匹配的已提交用户消息出现时确认接纳，清理 pending 与订阅", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: true });
    const p = deliverChildInput(
      "child-1",
      { sessionId: "sess-1", turnId: "t-1", parentToolCallId: "call-1" },
      h.pending,
      h.transport as never,
      "继续工作",
      h.input,
    );
    expect(h.pending.has("child-1")).toBe(true);
    await flush();
    // 不匹配：旧时间戳 / 非 user attribution / 文本不一
    h.emit(submitted("继续工作", { timestamp: 1 }));
    h.emit(submitted("继续工作", { attribution: "operator" }));
    h.emit(submitted("别的内容"));
    h.emit({ type: "message_start", message: { role: "user" } });
    expect(h.input.onAdmitted).not.toHaveBeenCalled();
    h.emit(submitted("继续工作"));
    await expect(p).resolves.toBeUndefined();
    expect(h.input.onAdmitted).toHaveBeenCalledTimes(1);
    expect(h.admitted).toEqual([undefined]);
    expect(h.pending.has("child-1")).toBe(false);
    expect(h.off).toHaveBeenCalledTimes(1);
    // message_end 均触发 onChanged，finally 再一次
    expect(h.input.onChanged.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(h.input.onUndelivered).not.toHaveBeenCalled();
  });

  it("文本块数组内容同样可匹配；重复匹配只确认一次", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: true });
    const p = deliverChildInput(
      "c2",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "你好世界",
      h.input,
    );
    await flush();
    h.emit({
      type: "message_end",
      message: {
        role: "user",
        attribution: "user",
        timestamp: Date.now(),
        content: [
          { type: "text", text: "你好" },
          { type: "text", text: "世界" },
        ],
      },
    });
    h.emit(submitted("你好世界"));
    await expect(p).resolves.toBeUndefined();
    expect(h.input.onAdmitted).toHaveBeenCalledTimes(1);
  });

  it("prompt 返回 false（非命令）→ 未确认错误且记录脱敏日志", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: false, streaming: true });
    const p = deliverChildInput(
      "child-9",
      { sessionId: "sess-xyz", turnId: "turn-1" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await expect(p).rejects.toThrow("无法确认 OMP 是否已接纳此子代理消息。");
    expect(h.input.onAdmitted).not.toHaveBeenCalled();
    const failed = logs.find((l) => l.details.operation === "send-child-input");
    expect(failed?.message).toBe("OMP child input delivery failed");
    expect(failed?.details.stage).toBe("confirm-native-delivery");
    expect(failed?.details.reason).toBe("delivery-unconfirmed");
    expect(failed?.details.sessionId).toBe(idHash("sess-xyz"));
    expect(failed?.details.agentId).toBe(idHash("child-9"));
    expect(failed?.details.turnId).toBe(idHash("turn-1"));
    expect(JSON.stringify(failed?.details)).not.toContain("sess-xyz");
    expect(h.pending.size).toBe(0);
  });

  it("prompt 返回 true 但未在 streaming 且无 task → 未确认", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: false });
    await expect(
      deliverChildInput("c", { sessionId: "s" }, h.pending, h.transport as never, "hi", h.input),
    ).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "confirm-native-delivery")).toBe(true);
  });

  it.each([
    ["PromptDroppedError", Object.assign(new Error("dropped"), { name: "PromptDroppedError" })],
    ["Subagent not available", new Error("Subagent not available in this session: x")],
    ["requires active", new Error("Subagent chat requires an active top-level session.")],
    ["session changed", new Error("Session changed before the subagent message could be sent.")],
  ])("%s → onUndelivered + OmpSubagentUnavailable", async (_label, err) => {
    silenceWarn();
    const h = makeHarness({ promptResult: err as Error });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await expect(p).rejects.toBeInstanceOf(OmpSubagentUnavailable);
    await expect(
      deliverChildInput("c", { sessionId: "s" }, new Map(), h.transport as never, "hi", h.input),
    ).rejects.toMatchObject({
      code: "fault.conversation.subagentUnavailable",
      publicMessage: true,
    });
    expect(h.input.onUndelivered).toHaveBeenCalled();
  });

  it("通用 prompt 错误 → 未确认（不走 undelivered），日志含 prompt-child", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: new Error("socket blew up") });
    await expect(
      deliverChildInput("c", { sessionId: "s" }, h.pending, h.transport as never, "hi", h.input),
    ).rejects.toThrow("无法确认");
    expect(h.input.onUndelivered).not.toHaveBeenCalled();
    expect(logs.some((l) => l.details.stage === "prompt-child")).toBe(true);
  });

  it("onAdmitted 抛错 → 转为未确认并记录 publish-admission", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: true });
    h.input.onAdmitted.mockImplementation(() => {
      throw new Error("store down");
    });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await flush();
    h.emit(submitted("hi"));
    await expect(p).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "publish-admission")).toBe(true);
  });

  it("pending 回调可取消等待并以未确认结算", async () => {
    silenceWarn();
    const h = makeHarness({
      promptImpl: () => new Promise<boolean>(() => {}),
    });
    const p = deliverChildInput(
      "c-cancel",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    const cancel = h.pending.get("c-cancel");
    expect(cancel).toBeTypeOf("function");
    cancel!();
    await expect(p).rejects.toThrow("无法确认");
    expect(h.pending.has("c-cancel")).toBe(false);
    expect(h.off).toHaveBeenCalled();
  });

  it("nativeReturned 后收到 agent_end 且无本地/任务确认 → 未确认", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: true });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await flush();
    h.emit({ type: "agent_end" });
    await expect(p).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "confirm-native-delivery")).toBe(true);
  });
});

describe("deliverChildInput task 通道", () => {
  it("prompt true + task 时不因未 streaming 立即失败；匹配消息确认", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: false, withTask: true });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await flush();
    expect(h.input.onAdmitted).not.toHaveBeenCalled();
    h.emit(submitted("hi"));
    await expect(p).resolves.toBeUndefined();
    expect(h.task?.endOff).toHaveBeenCalled();
  });

  it("task 非取消结束 → 未确认 confirm-task-delivery", async () => {
    silenceWarn();
    const h = makeHarness({ promptResult: true, streaming: false, withTask: true });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await flush();
    h.task!.endListener!(false);
    await expect(p).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "confirm-task-delivery")).toBe(true);
  });

  it("task 取消结束 + 日志 admission 为 true → 接纳", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: true,
      streaming: false,
      withTask: true,
      taskAdmission: true,
    });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "目标文字",
      h.input,
    );
    await flush();
    h.task!.endListener!(true);
    await expect(p).resolves.toBeUndefined();
    expect(h.input.onAdmitted).toHaveBeenCalledTimes(1);
    // readAdmission 的匹配器只认同文、user attribution、提交后时间戳
    const matcher = h.task!.readAdmissionFn.mock.calls[0]![0] as (m: unknown) => boolean;
    const now = Date.now();
    expect(
      matcher({ role: "user", attribution: "user", timestamp: now, content: "目标文字" }),
    ).toBe(true);
    expect(matcher({ role: "user", attribution: "user", timestamp: 1, content: "目标文字" })).toBe(
      false,
    );
    expect(
      matcher({ role: "assistant", attribution: "user", timestamp: now, content: "目标文字" }),
    ).toBe(false);
    expect(matcher(null)).toBe(false);
    expect(matcher({ role: "user", attribution: "user", timestamp: now, content: "别的" })).toBe(
      false,
    );
  });

  it("task 取消 + admission 非 true（false/undefined）→ 未确认", async () => {
    silenceWarn();
    for (const adm of [false, undefined] as const) {
      logs.length = 0;
      const h = makeHarness({
        promptResult: true,
        streaming: false,
        withTask: true,
        taskAdmission: adm,
      });
      const p = deliverChildInput(
        "c",
        { sessionId: "s" },
        h.pending,
        h.transport as never,
        "hi",
        h.input,
      );
      await flush();
      h.task!.endListener!(true);
      await expect(p).rejects.toThrow("无法确认");
      expect(h.input.onAdmitted).not.toHaveBeenCalled();
    }
  });

  it("task 取消 + admission 读取抛错 → read-admission-journal 未确认；pending 取消在此阶段不结算", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: true,
      streaming: false,
      withTask: true,
      taskAdmission: new Error("journal io"),
    });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "hi",
      h.input,
    );
    await flush();
    h.task!.endListener!(true);
    // readingAdmission=true 时 pending 回调不再 settle
    h.pending.get("c")!();
    await expect(p).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "read-admission-journal")).toBe(true);
  });
});

describe("deliverChildInput 本地命令", () => {
  const sessionOutput = [
    "Session: /private/x.jsonl",
    "Title: 私有标题",
    "CWD: /private/proj",
    "Fast tier: off",
    "内部其他行",
  ].join("\n");

  it("命令 prompt 返回 false 且可读到输出 → 以 localCommand 接纳并公开过滤输出", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: false,
      streaming: false,
      withLocal: true,
      readLocalOutput: async () => sessionOutput,
    });
    await expect(
      deliverChildInput(
        "c",
        { sessionId: "s" },
        h.pending,
        h.transport as never,
        "/session",
        h.input,
      ),
    ).resolves.toBeUndefined();
    expect(h.admitted).toEqual([
      { type: "localCommand", name: "session", output: "Fast tier: off" },
    ]);
    expect(h.onLocalOutput).toHaveBeenCalledTimes(1);
    expect(h.localOff).toHaveBeenCalled();
  });

  it("命令在 streaming 期间暂无输出，经 subscribeLocal 的 display 输出确认（不再读盘）", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: false,
      streaming: true,
      withLocal: true,
      readLocalOutput: async () => undefined,
    });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "/status extra",
      h.input,
    );
    await flush();
    await flush();
    expect(h.input.onAdmitted).not.toHaveBeenCalled();
    const readsAfterPrompt = h.readLocalOutput.mock.calls.length;
    h.emitLocal({
      type: "message_end",
      message: {
        role: "custom",
        customType: "slash-command-output",
        display: true,
        excludeFromContext: true,
        timestamp: Date.now(),
        content: sessionOutput,
      } as OmpEvent["message"],
    });
    await expect(p).resolves.toBeUndefined();
    expect(h.admitted).toEqual([
      { type: "localCommand", name: "status", output: "Fast tier: off" },
    ]);
    expect(h.readLocalOutput.mock.calls.length).toBe(readsAfterPrompt);
  });

  it("普通 subscribe 的 agent_end 触发本地确认；无输出且已结束 → 未确认", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: false,
      streaming: true,
      withLocal: true,
      readLocalOutput: async () => undefined,
    });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "/status",
      h.input,
    );
    await flush();
    await flush();
    h.emit({ type: "agent_end" });
    await expect(p).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "confirm-local-result")).toBe(true);
  });

  it("readLocalOutput 抛错且已停止 streaming → 记录 read-local-result 后未确认", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: false,
      streaming: false,
      withLocal: true,
      readLocalOutput: async () => {
        throw new Error("read fail");
      },
    });
    await expect(
      deliverChildInput(
        "c",
        { sessionId: "s" },
        h.pending,
        h.transport as never,
        "/status",
        h.input,
      ),
    ).rejects.toThrow("无法确认");
    expect(logs.some((l) => l.details.stage === "read-local-result")).toBe(true);
  });

  it("命令文本但无 subscribeLocal 时经普通订阅的本地输出仍可确认", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: false,
      streaming: false,
      withLocal: false,
      readLocalOutput: async () => "plain output",
    });
    await expect(
      deliverChildInput(
        "c",
        { sessionId: "s" },
        h.pending,
        h.transport as never,
        "/models",
        h.input,
      ),
    ).resolves.toBeUndefined();
    // 非 /session 形态的公开输出为空字符串，但命令本身仍接纳
    expect(h.admitted).toEqual([{ type: "localCommand", name: "models", output: "" }]);
    expect(h.localOff).not.toHaveBeenCalled();
  });

  it("旧时间戳的本地输出不被采纳，随后 agent_end 结束确认", async () => {
    silenceWarn();
    const h = makeHarness({
      promptResult: false,
      streaming: true,
      withLocal: true,
      readLocalOutput: async () => undefined,
    });
    const p = deliverChildInput(
      "c",
      { sessionId: "s" },
      h.pending,
      h.transport as never,
      "/status",
      h.input,
    );
    await flush();
    await flush();
    h.emitLocal({
      type: "message_end",
      message: {
        role: "custom",
        customType: "slash-command-output",
        display: true,
        excludeFromContext: true,
        timestamp: 1,
        content: "过期输出",
      } as OmpEvent["message"],
    });
    await flush();
    expect(h.input.onAdmitted).not.toHaveBeenCalled();
    h.emitLocal({ type: "agent_end" });
    await expect(p).rejects.toThrow("无法确认");
  });
});

describe("OmpSubagentUnavailable", () => {
  it("携带稳定 code 与公开消息标记", () => {
    const e = new OmpSubagentUnavailable();
    expect(e.code).toBe("fault.conversation.subagentUnavailable");
    expect(e.publicMessage).toBe(true);
    expect(e.message).toBe("当前原生会话不能接收此子代理消息。");
    expect(e).toBeInstanceOf(Error);
  });
});
