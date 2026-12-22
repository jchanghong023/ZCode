import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  createServiceLogger,
  diagnosticError,
  setServiceLogVersion,
  setServiceLogWriter,
} from "../../../packages/services/src/logger/serviceLogger.js";

afterEach(() => {
  setServiceLogWriter(undefined);
  vi.restoreAllMocks();
});

function sinkRecorder() {
  const calls: { level: string; args: unknown[] }[] = [];
  const record =
    (level: string) =>
    (...args: unknown[]) => {
      calls.push({ level, args });
    };
  return {
    calls,
    sink: {
      log: record("log"),
      warn: record("warn"),
      error: record("error"),
      debug: record("debug"),
    },
  };
}

describe("createServiceLogger 路由与前缀", () => {
  it("info/warn/error/debug 分别进入 log/warn/error/debug，透传全部实参", () => {
    const { calls, sink } = sinkRecorder();
    const logger = createServiceLogger("svc", { pid: 4242, sink, isDebugEnabled: true });
    logger.info("trace-1", "a", 1);
    logger.warn(undefined, "b");
    logger.error("t2", "c");
    logger.debug(undefined, "d");
    expect(calls.map((c) => c.level)).toEqual(["log", "warn", "error", "debug"]);
    expect(calls[0]!.args.slice(1)).toEqual(["a", 1]);
    expect(calls[0]!.args[0]).toContain("[pid:4242] [svc][trace:trace-1]");
    expect(calls[1]!.args[0]).toContain("[svc]");
    expect(calls[1]!.args[0]).not.toContain("[trace:");
    expect(calls[2]!.args[0]).toContain("][trace:t2]");
  });

  it("sink 无 debug 时 debug 回落到 log", () => {
    const seen: string[] = [];
    const logger = createServiceLogger("svc", {
      sink: {
        log: (...args: unknown[]) => seen.push(String(args[1])),
        warn: () => {},
        error: () => {},
      },
      isDebugEnabled: true,
    });
    logger.debug(undefined, "dbg");
    expect(seen).toEqual(["dbg"]);
  });

  it("版本字段在写入时读取：预建 logger 在 setServiceLogVersion 后带新版本，改版再变", () => {
    const { calls, sink } = sinkRecorder();
    const logger = createServiceLogger("svc", { sink, isDebugEnabled: false });
    setServiceLogVersion("v1");
    logger.info(undefined, "one");
    setServiceLogVersion("v2");
    logger.info(undefined, "two");
    expect(String(calls[0]!.args[0])).toContain("[svc][version:v1]");
    expect(String(calls[1]!.args[0])).toContain("[svc][version:v2]");
  });

  it("debug 门控：布尔 false 抑制、布尔 true 放行、函数每次重算", () => {
    const off = sinkRecorder();
    createServiceLogger("s", { sink: off.sink, isDebugEnabled: false }).debug(undefined, "x");
    expect(off.calls).toHaveLength(0);

    const on = sinkRecorder();
    createServiceLogger("s", { sink: on.sink, isDebugEnabled: true }).debug(undefined, "x");
    expect(on.calls).toHaveLength(1);

    let enabled = false;
    const dyn = sinkRecorder();
    const logger = createServiceLogger("s", { sink: dyn.sink, isDebugEnabled: () => enabled });
    logger.debug(undefined, "x");
    enabled = true;
    logger.debug(undefined, "y");
    expect(dyn.calls.map((c) => c.args[1])).toEqual(["y"]);
  });

  it("默认 debug 门控只认 ZCODE_RUNTIME_ENV=development，NODE_ENV=development 不打开", () => {
    const saved = process.env.ZCODE_RUNTIME_ENV;
    const savedNode = process.env.NODE_ENV;
    try {
      const { calls, sink } = sinkRecorder();
      const logger = createServiceLogger("s", { sink });
      delete process.env.ZCODE_RUNTIME_ENV;
      process.env.NODE_ENV = "development";
      logger.debug(undefined, "node-env-only");
      process.env.ZCODE_RUNTIME_ENV = " Development ";
      logger.debug(undefined, "dev-env");
      process.env.ZCODE_RUNTIME_ENV = "test";
      logger.debug(undefined, "test-env");
      expect(calls.map((c) => c.args[1])).toEqual(["dev-env"]);
    } finally {
      if (saved === undefined) delete process.env.ZCODE_RUNTIME_ENV;
      else process.env.ZCODE_RUNTIME_ENV = saved;
      if (savedNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNode;
    }
  });

  it("无自定义 sink 时写 fileWriter，有自定义 sink 时不写；writer 可被清除", () => {
    const written: unknown[][] = [];
    setServiceLogVersion("vx");
    setServiceLogWriter((level, prefix, args) => written.push([level, prefix, args]));
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const logger = createServiceLogger("svc", { pid: 7, isDebugEnabled: false });
    logger.info("tr", "hello", { a: 1 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(1);
    expect(written[0]![0]).toBe("info");
    expect(String(written[0]![1])).toContain("[svc][version:vx][trace:tr]");
    expect(written[0]![2]).toEqual(["hello", { a: 1 }]);

    const { sink } = sinkRecorder();
    createServiceLogger("svc2", { sink, isDebugEnabled: false }).info(undefined, "custom");
    expect(written).toHaveLength(1);

    setServiceLogWriter(undefined);
    logger.warn(undefined, "after-clear");
    expect(written).toHaveLength(1);
  });
});

describe("diagnosticError 已知错误码", () => {
  it("常见 errno/SQLite/业务码映射为稳定 reason 且保留 code", () => {
    const cases: [string, string][] = [
      ["ECONNRESET", "connection-reset"],
      ["ENOENT", "not-found"],
      ["EACCES", "permission-denied"],
      ["ENOTDIR", "not-a-directory"],
      ["SQLITE_BUSY", "database-busy"],
      ["SQLITE_CONSTRAINT_TRIGGER", "database-constraint"],
      ["INVALID_ARGUMENT", "invalid-argument"],
      ["fault.omp.modelUnavailable", "model-unavailable"],
    ];
    for (const [code, reason] of cases) {
      const err = Object.assign(new Error("boom"), { code });
      expect(diagnosticError(err)).toMatchObject({ code, reason });
    }
  });

  it("未登记的 SQLite 扩展码回落到规范主码，未知自定义码不进入结果", () => {
    expect(
      diagnosticError(Object.assign(new Error("x"), { code: "SQLITE_BUSY_SNAPSHOT" })),
    ).toMatchObject({ code: "SQLITE_BUSY", reason: "database-busy" });
    expect(
      diagnosticError(Object.assign(new Error("plain failure"), { code: "MY_SECRET_CODE_123" })),
    ).toEqual({ kind: "Error", reason: "unclassified" });
  });

  it("消息文本中的已知码可被识别，但原始消息与路径不进入结果", () => {
    const result = diagnosticError(new Error("open F:/private/dir/file failed: EACCES"));
    expect(result).toMatchObject({ code: "EACCES", reason: "permission-denied" });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(JSON.stringify(result)).not.toContain("failed");
  });

  it("已知 code 优先于 HTTP status", () => {
    const err = Object.assign(new Error("HTTP 500"), { code: "ECONNREFUSED", status: 409 });
    expect(diagnosticError(err)).toMatchObject({
      code: "ECONNREFUSED",
      reason: "connection-refused",
    });
  });
});

describe("diagnosticError HTTP 状态", () => {
  it("status/statusCode/字符串码/消息文本四路来源", () => {
    expect(diagnosticError({ status: 503 })).toMatchObject({
      code: "503",
      reason: "dependency-unavailable",
    });
    expect(diagnosticError({ statusCode: "404" })).toMatchObject({
      code: "404",
      reason: "not-found",
    });
    expect(diagnosticError(Object.assign(new Error("x"), { code: 429 }))).toMatchObject({
      code: "429",
      reason: "rate-limited",
    });
    expect(diagnosticError(new Error("HTTP error 500 from upstream"))).toMatchObject({
      code: "500",
      reason: "dependency-failed",
    });
    expect(diagnosticError(new Error("401 unauthorized"))).toMatchObject({
      code: "401",
      reason: "authentication-failed",
    });
    expect(diagnosticError(new Error("status code: 408"))).toMatchObject({ reason: "timed-out" });
    expect(diagnosticError({ status: 403 })).toMatchObject({ reason: "permission-denied" });
    expect(diagnosticError({ status: 409 })).toMatchObject({ reason: "conflict" });
    expect(diagnosticError({ status: 413 })).toMatchObject({ reason: "input-limit" });
    expect(diagnosticError({ status: 418 })).toMatchObject({ reason: "dependency-rejected" });
    expect(diagnosticError({ status: 502 })).toMatchObject({ reason: "dependency-failed" });
  });

  it("越界状态码被忽略并落到 unclassified", () => {
    expect(diagnosticError({ status: 399 })).toEqual({
      kind: "UnknownError",
      reason: "unclassified",
    });
    expect(diagnosticError({ status: 600 })).toEqual({
      kind: "UnknownError",
      reason: "unclassified",
    });
    expect(diagnosticError({ status: 404.5 })).toEqual({
      kind: "UnknownError",
      reason: "unclassified",
    });
  });
});

describe("diagnosticError 分类与文本规则", () => {
  it("具名错误保留 kind 并给出按类 reason；自定义类名归一为 UnknownError", () => {
    const named = (name: string, message = "m") => {
      const e = new Error(message);
      e.name = name;
      return diagnosticError(e);
    };
    expect(named("TimeoutError")).toEqual({ kind: "TimeoutError", reason: "timed-out" });
    expect(named("ZodError")).toEqual({ kind: "ZodError", reason: "invalid-format" });
    expect(named("AbortError")).toEqual({ kind: "AbortError", reason: "cancelled" });
    expect(named("RateLimitError")).toEqual({ kind: "RateLimitError", reason: "rate-limited" });
    expect(named("AuthenticationError")).toEqual({
      kind: "AuthenticationError",
      reason: "authentication-failed",
    });
    expect(named("MyCustomError")).toEqual({ kind: "UnknownError", reason: "unclassified" });
    expect(named("TypeError")).toEqual({ kind: "TypeError", reason: "unclassified" });
    expect(named("MyCustomError", "request timed out")).toEqual({
      kind: "UnknownError",
      reason: "timed-out",
    });
  });

  it("文本规则按声明顺序优先（限流先于超时），中文短语同样识别", () => {
    expect(diagnosticError(new Error("rate limit exceeded after timeout"))).toMatchObject({
      reason: "rate-limited",
    });
    expect(diagnosticError(new Error("请求超时"))).toMatchObject({ reason: "timed-out" });
    expect(diagnosticError(new Error("鉴权失败"))).toMatchObject({
      reason: "authentication-failed",
    });
    expect(diagnosticError(new Error("端口 8080 已被占用"))).toMatchObject({
      reason: "address-in-use",
    });
    expect(diagnosticError(new Error("上下文超限，prompt is too long"))).toMatchObject({
      reason: "context-limit",
    });
    expect(diagnosticError(new Error("session is busy"))).toMatchObject({
      reason: "native-session-unavailable",
    });
    expect(diagnosticError(new Error("prompt was dropped"))).toMatchObject({
      reason: "input-not-delivered",
    });
    expect(
      diagnosticError(new Error('POST /items/query returned non-JSON data: {"result":')),
    ).toMatchObject({ reason: "incomplete-response" });
    expect(diagnosticError(new Error("Unterminated string starting at line 1"))).toMatchObject({
      reason: "incomplete-response",
    });
  });

  it("非对象输入不抛错：字符串按文本分类，null/数字/undefined 为 unclassified", () => {
    expect(diagnosticError("connection refused")).toEqual({
      kind: "UnknownError",
      reason: "connection-failed",
    });
    expect(diagnosticError(null)).toEqual({ kind: "UnknownError", reason: "unclassified" });
    expect(diagnosticError(undefined)).toEqual({ kind: "UnknownError", reason: "unclassified" });
    expect(diagnosticError(42)).toEqual({ kind: "UnknownError", reason: "unclassified" });
  });

  it("只扫描消息前 2048 字符：后面的超时关键词不生效", () => {
    const padded = "x".repeat(2100) + " timeout";
    expect(diagnosticError(new Error(padded))).toEqual({ kind: "Error", reason: "unclassified" });
  });
});

describe("diagnosticError cause 链", () => {
  it("透过未分类的包装层找到根因 code，且结果不含任何原始文本", () => {
    const err = new Error("outer secret path /home/user", {
      cause: new Error("middle", {
        cause: Object.assign(new Error("inner"), { code: "ETIMEDOUT" }),
      }),
    });
    const result = diagnosticError(err);
    expect(result.causeCode).toBe("ETIMEDOUT");
    expect(result.causeReason).toBe("timed-out");
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(JSON.stringify(result)).not.toContain("/home/user");
  });

  it("cause 只有文本 reason 时只填 causeReason；顶层已分类时 cause 仍独立判定", () => {
    const err = Object.assign(new Error("HTTP 500"), {
      cause: new Error("the request timed out"),
    });
    const result = diagnosticError(err);
    expect(result).toMatchObject({ code: "500", reason: "dependency-failed" });
    expect(result.causeReason).toBe("timed-out");
    expect(result.causeCode).toBeUndefined();
  });

  it("cause 深度上限检查 3 层：第 4 跳根因不可见，完全无根因时无 cause 字段", () => {
    const deep = Object.assign(new Error("root"), { code: "ENOENT" });
    const lvl3 = new Error("l3", { cause: deep });
    const lvl2 = new Error("l2", { cause: lvl3 });
    const lvl1 = new Error("l1", { cause: lvl2 });
    // lvl1 -> lvl2 -> lvl3 -> deep：三层 cause 检查恰好触及 deep
    expect(diagnosticError(lvl1).causeCode).toBe("ENOENT");
    const top = new Error("top", { cause: lvl1 });
    // top -> lvl1 -> lvl2 -> lvl3：已用满三层，deep 不可见
    expect(diagnosticError(top).causeCode).toBeUndefined();
    expect(diagnosticError(new Error("alone")).causeReason).toBeUndefined();
  });

  it("循环 cause 引用不会无限循环", () => {
    const a: Error & { cause?: unknown } = new Error("a");
    const b: Error & { cause?: unknown } = new Error("b");
    a.cause = b;
    b.cause = a;
    expect(diagnosticError(a)).toEqual({ kind: "Error", reason: "unclassified" });
  });
});
