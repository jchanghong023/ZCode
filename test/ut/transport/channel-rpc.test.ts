import { describe, expect, it, vi } from "bun:test";
import {
  BufferWriter,
  CancellationTokenSource,
  ChannelClient,
  ChannelServer,
  Emitter,
  Event as RpcEvent,
  LoggingChannelClient,
  LoggingChannelServer,
  serialize,
  VSBuffer,
  type CancellationToken,
  type RpcServerFailure,
} from "../../../packages/rpc/src/index.js";
import type { Event as RpcChannelEvent, IServerChannel } from "../../../packages/rpc/src/index.js";
import { createMemoryRpc, linkedProtocolPair } from "./memory-rpc.js";

type AnyRecord = Record<string, unknown>;

async function rejectionOf(promise: Promise<unknown>): Promise<AnyRecord> {
  return (await promise.catch((error: unknown) => error)) as AnyRecord;
}

describe("ChannelClient/Server 并发与载荷", () => {
  it("并发调用乱序完成时按请求号各自回填，服务端上下文一致透传", async () => {
    const rpc = createMemoryRpc();
    const contexts: string[] = [];
    const gates = new Map<string, (v: string) => void>();
    try {
      rpc.server.registerChannel("work", {
        call: <T>(_ctx: string, command: string, arg: unknown): Promise<T> => {
          contexts.push(_ctx);
          if (command === "wait") {
            return new Promise<string>((resolve) =>
              gates.set(arg as string, resolve),
            ) as unknown as Promise<T>;
          }
          return Promise.resolve(arg as T);
        },
        listen: () => RpcEvent.None,
      });
      const channel = rpc.client.getChannel("work");
      const first = channel.call<string>("wait", "first");
      const second = channel.call<string>("wait", "second");
      const third = channel.call<string>("wait", "third");
      gates.get("third")?.("3rd");
      gates.get("first")?.("1st");
      gates.get("second")?.("2nd");
      await expect(first).resolves.toBe("1st");
      await expect(second).resolves.toBe("2nd");
      await expect(third).resolves.toBe("3rd");
      expect(contexts).toEqual(["server-context", "server-context", "server-context"]);
    } finally {
      rpc.dispose();
    }
  });

  it("请求参数与结果保留嵌套二进制、undefined 与大字符串", async () => {
    const rpc = createMemoryRpc();
    try {
      rpc.server.registerChannel("echo", {
        call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> => arg as T,
        listen: () => RpcEvent.None,
      });
      const channel = rpc.client.getChannel("echo");
      const payload = {
        bytes: new Uint8Array([1, 2, 3]),
        nested: { list: [new Uint8Array([9])] },
        text: "x".repeat(50_000),
        nil: null,
      };
      const result = (await channel.call("echo", payload)) as typeof payload;
      expect(result.bytes).toBeInstanceOf(Uint8Array);
      expect([...result.bytes]).toEqual([1, 2, 3]);
      const nestedBytes = result.nested.list[0];
      expect(nestedBytes).toBeInstanceOf(Uint8Array);
      expect([...(nestedBytes as Uint8Array)]).toEqual([9]);
      expect(result.text).toBe(payload.text);
      expect(result.nil).toBeNull();
      await expect(channel.call("echo", undefined)).resolves.toBeUndefined();
    } finally {
      rpc.dispose();
    }
  });

  it("两个频道同名方法互不串扰，事件按订阅号隔离", async () => {
    const rpc = createMemoryRpc();
    const framesA = new Emitter<string>();
    const framesB = new Emitter<string>();
    try {
      for (const [name, frames] of [
        ["a", framesA],
        ["b", framesB],
      ] as const) {
        rpc.server.registerChannel(name, {
          call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> =>
            `${name}:${arg as string}` as unknown as T,
          listen: <T>(_ctx: string, _event: string, arg: unknown) =>
            (arg === "only-a" && name !== "a"
              ? RpcEvent.None
              : frames.event) as unknown as RpcChannelEvent<T>,
        });
      }
      const a = rpc.client.getChannel("a");
      const b = rpc.client.getChannel("b");
      await expect(a.call("m", "x")).resolves.toBe("a:x");
      await expect(b.call("m", "x")).resolves.toBe("b:x");

      const seenA: string[] = [];
      const seenB: string[] = [];
      a.listen<string>("frames")((v) => seenA.push(v));
      b.listen<string>("frames")((v) => seenB.push(v));
      framesA.fire("for-a");
      framesB.fire("for-b");
      expect(seenA).toEqual(["for-a"]);
      expect(seenB).toEqual(["for-b"]);
    } finally {
      rpc.dispose();
      framesA.dispose();
      framesB.dispose();
    }
  });
});

describe("服务端错误公开化", () => {
  function failingRpc(
    impl: (command: string, arg: unknown) => Promise<unknown>,
    failures: RpcServerFailure[],
  ) {
    const rpc = createMemoryRpc({
      onServerFailure: (failure) => failures.push(failure),
    });
    rpc.server.registerChannel("svc", {
      call: <T>(_ctx: string, command: string, arg: unknown): Promise<T> =>
        impl(command, arg) as unknown as Promise<T>,
      listen: () => RpcEvent.None,
    });
    return rpc;
  }

  it("未公开的内部错误被泛化，细节与堆栈不外泄，并向宿主上报 call 失败", async () => {
    const failures: RpcServerFailure[] = [];
    const rpc = failingRpc(async () => {
      throw new Error("failed at /Users/alice/secret/path.db token=abc123");
    }, failures);
    try {
      const channel = rpc.client.getChannel("svc");
      const error = await rejectionOf(channel.call("boom"));
      expect(error["message"]).toBe("请求未能完成，请稍后重试。");
      expect(error["code"]).toBe("INTERNAL_ERROR");
      expect(error["name"]).toBe("Error");
      expect(String(error["stack"])).not.toContain("secret");
      expect(failures).toEqual([
        expect.objectContaining({ stage: "call", channel: "svc", member: "boom" }),
      ]);
      expect(failures[0]?.error).toMatchObject({ message: expect.stringContaining("secret") });
    } finally {
      rpc.dispose();
    }
  });

  it("publicMessage 错误保留消息与合格的 code/status/retryable/retryAfterMs/traceId，丢弃 data/detail 等敏感字段", async () => {
    const failures: RpcServerFailure[] = [];
    const rpc = failingRpc(async () => {
      throw Object.assign(new Error("名额已满，请稍后重试。"), {
        publicMessage: true,
        code: "ROOM_FULL",
        status: 409,
        retryable: true,
        retryAfterMs: 5000,
        traceId: "trace-01abc",
        data: { localPath: "/secret" },
        detail: "/secret/path",
        details: ["internal"],
      });
    }, failures);
    try {
      const channel = rpc.client.getChannel("svc");
      const error = await rejectionOf(channel.call("join"));
      expect(error["message"]).toBe("名额已满，请稍后重试。");
      expect(error["code"]).toBe("ROOM_FULL");
      expect(error["status"]).toBe(409);
      expect(error["retryable"]).toBe(true);
      expect(error["retryAfterMs"]).toBe(5000);
      expect(error["traceId"]).toBe("trace-01abc");
      expect(error["data"]).toBeUndefined();
      expect(error["detail"]).toBeUndefined();
      expect(error["details"]).toBeUndefined();
      // 已公开的业务拒绝（非 5xx）不向宿主上报失败
      expect(failures).toEqual([]);
    } finally {
      rpc.dispose();
    }
  });

  it("不合格的 code/status/retry 字段被剔除，fault.* 形式的消息成为 code", async () => {
    const cases: { thrown: unknown; expectCode: string; expectStatus?: number }[] = [
      {
        thrown: Object.assign(new Error("公开一"), {
          publicMessage: true,
          code: "1bad code!",
          status: 999,
          retryable: "yes",
          retryAfterMs: -5,
          traceId: "bad trace!",
        }),
        expectCode: "INTERNAL_ERROR",
      },
      {
        thrown: Object.assign(new Error("公开二"), {
          publicMessage: true,
          code: "VALID_CODE",
          status: 500,
          retryAfterMs: 86_400_001,
        }),
        expectCode: "VALID_CODE",
        expectStatus: 500,
      },
      { thrown: new Error("fault.quota-exceeded"), expectCode: "fault.quota-exceeded" },
      { thrown: "plain string failure", expectCode: "INTERNAL_ERROR" },
      { thrown: null, expectCode: "INTERNAL_ERROR" },
    ];
    for (const { thrown, expectCode, expectStatus } of cases) {
      const failures: RpcServerFailure[] = [];
      const rpc = failingRpc(async () => {
        throw thrown;
      }, failures);
      try {
        const error = await rejectionOf(rpc.client.getChannel("svc").call("x"));
        expect(error["code"]).toBe(expectCode);
        if (expectStatus === undefined) {
          expect(error["status"]).toBeUndefined();
          expect(error["retryable"]).toBeUndefined();
          expect(error["retryAfterMs"]).toBeUndefined();
          expect(error["traceId"]).toBeUndefined();
        } else {
          expect(error["status"]).toBe(expectStatus);
          expect(error["retryAfterMs"]).toBeUndefined();
        }
      } finally {
        rpc.dispose();
      }
    }
  });

  it("publicMessage 超长或空消息被泛化", async () => {
    const rpc = failingRpc(async (_command: string, arg: unknown) => {
      throw Object.assign(new Error(arg as string), {
        publicMessage: true,
        code: "LONG_MESSAGE",
      });
    }, []);
    try {
      const channel = rpc.client.getChannel("svc");
      const long = await rejectionOf(channel.call("x", "y".repeat(1001)));
      expect(long["message"]).toBe("请求未能完成，请稍后重试。");
      const empty = await rejectionOf(channel.call("x", ""));
      expect(empty["message"]).toBe("请求未能完成，请稍后重试。");
      const ok = await rejectionOf(channel.call("x", "短消息"));
      expect(ok["message"]).toBe("短消息");
    } finally {
      rpc.dispose();
    }
  });

  it("被客户端取消的服务端调用不向宿主上报 call 失败", async () => {
    const failures: RpcServerFailure[] = [];
    let serverSawCancel = false;
    let serverFinished!: () => void;
    const finished = new Promise<void>((resolve) => {
      serverFinished = resolve;
    });
    const rpc = createMemoryRpc({ onServerFailure: (f) => failures.push(f) });
    try {
      rpc.server.registerChannel("svc", {
        call: async (_ctx: string, _command: string, _arg: unknown, token) => {
          await new Promise<void>((resolve) => {
            token?.onCancellationRequested(() => {
              serverSawCancel = token.isCancellationRequested;
              resolve();
            });
          });
          serverFinished();
          throw new Error("aborted work secret");
        },
        listen: () => RpcEvent.None,
      });
      const channel = rpc.client.getChannel("svc");
      const cts = new CancellationTokenSource();
      const pending = channel.call("slow", undefined, cts.token);
      const expectation = expect(pending).rejects.toThrow("Cancelled");
      cts.cancel();
      await expectation;
      await finished;
      // 给服务端回包与失败上报留出微任务窗口（确定性地排空微任务队列）
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(serverSawCancel).toBe(true);
      expect(failures).toEqual([]);
      cts.dispose();
    } finally {
      rpc.dispose();
    }
  });
});

describe("事件订阅语义", () => {
  it("同一次 listen 的多名监听者共享一次远程订阅，最后退订才释放服务端", async () => {
    const rpc = createMemoryRpc();
    const frames = new Emitter<number>();
    let mounted = 0;
    let unmounted = 0;
    try {
      rpc.server.registerChannel("feed", {
        call: async <T>(): Promise<T> => undefined as unknown as T,
        listen:
          <T>(_ctx: string, _event: string, arg: unknown) =>
          (listener: (v: T) => void) => {
            mounted += 1;
            const sub = frames.event((v) => {
              if (arg === "even" && v % 2 !== 0) return;
              listener(v as unknown as T);
            });
            return {
              dispose() {
                unmounted += 1;
                sub.dispose();
              },
            };
          },
      });
      const channel = rpc.client.getChannel("feed");
      const oddSeen: number[] = [];
      const evenSeen: number[] = [];
      const event = channel.listen<number>("numbers", "even");
      const first = event((v) => oddSeen.push(v));
      const second = event((v) => evenSeen.push(v));
      frames.fire(1);
      frames.fire(2);
      first.dispose();
      expect(unmounted).toBe(0);
      frames.fire(4);
      second.dispose();
      frames.fire(6);
      expect(oddSeen).toEqual([2]);
      expect(evenSeen).toEqual([2, 4]);
      expect(mounted).toBe(1);
      expect(unmounted).toBe(1);
    } finally {
      rpc.dispose();
      frames.dispose();
    }
  });

  it("服务端 listen 抛错时客户端收到 EventError 并终结该订阅（不再建立新订阅）", async () => {
    const rpc = createMemoryRpc();
    let listenAttempts = 0;
    try {
      rpc.server.registerChannel("feed", {
        call: async <T>(): Promise<T> => undefined as unknown as T,
        listen: () => {
          listenAttempts += 1;
          throw Object.assign(new Error("会话已结束。"), {
            publicMessage: true,
            code: "SESSION_ENDED",
          });
        },
      });
      const channel = rpc.client.getChannel("feed");
      const seen: string[] = [];
      const event = channel.listen<string>("gone");
      const subscription = event((v) => seen.push(v));
      // 内存链路同步投递：EventError 已在订阅调用返回前被客户端处理并终结 emitter
      expect(listenAttempts).toBe(1);
      const lateSubscription = event((v) => seen.push(v));
      expect(listenAttempts).toBe(1);
      subscription.dispose();
      lateSubscription.dispose();
      expect(seen).toEqual([]);
    } finally {
      rpc.dispose();
    }
  });

  it("未注册频道上的事件订阅超时后被终结，迟到注册也不复活该订阅", async () => {
    vi.useFakeTimers();
    const rpc = createMemoryRpc({ timeoutDelay: 25 });
    const effects: string[] = [];
    try {
      const channel = rpc.client.getChannel("late");
      const seen: string[] = [];
      channel.listen<string>("frames")((v) => seen.push(v));
      await vi.advanceTimersByTimeAsync(25);
      await vi.advanceTimersByTimeAsync(0);
      rpc.server.registerChannel("late", {
        call: async <T>(): Promise<T> => "ok" as unknown as T,
        listen: (_ctx: string, event: string) => {
          effects.push(event);
          return RpcEvent.None;
        },
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(effects).toEqual([]);
      expect(seen).toEqual([]);
      await expect(channel.call("ping")).resolves.toBe("ok");
    } finally {
      rpc.dispose();
      vi.useRealTimers();
    }
  });
});

describe("手工协议帧下的客户端行为", () => {
  function manualClient() {
    const incoming = new Emitter<VSBuffer>();
    const closeEmitter = new Emitter<void>();
    const sent: VSBuffer[] = [];
    const protocol = {
      onMessage: incoming.event,
      onClose: closeEmitter.event,
      send: (frame: VSBuffer) => {
        sent.push(frame);
      },
      disconnect: vi.fn(() => closeEmitter.fire()),
    };
    const client = new ChannelClient(protocol);
    return { client, incoming, closeEmitter, sent, protocol };
  }

  function frame(header: unknown, body: unknown): VSBuffer {
    const writer = new BufferWriter();
    serialize(writer, header);
    serialize(writer, body);
    return writer.buffer;
  }

  function initialize(m: ReturnType<typeof manualClient>): void {
    m.incoming.fire(frame([200], undefined));
  }

  it("Initialize 无效负载会以 ProtocolError 终结客户端并断开传输", async () => {
    const m = manualClient();
    const closedErrors: AnyRecord[] = [];
    m.client.onDidClose((e) => closedErrors.push(e as unknown as AnyRecord));
    try {
      const pending = m.client.getChannel("svc").call("m");
      const expectation = expect(pending).rejects.toMatchObject({ name: "ProtocolError" });
      m.incoming.fire(frame([200], "unexpected"));
      await expectation;
      expect(m.protocol.disconnect).toHaveBeenCalledTimes(1);
      expect(closedErrors[0]?.["name"]).toBe("ProtocolError");
      await expect(m.client.getChannel("svc").call("later")).rejects.toThrow(/disposed/);
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("PromiseError 帧的公开透传字段全部落到客户端 Error 上，stack 拼接", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const pending = m.client.getChannel("svc").call("m");
      m.incoming.fire(
        frame([202, 0], {
          message: "msg",
          name: "CustomError",
          stack: ["line1", "line2"],
          code: "X_CODE",
          kind: "k",
          status: 429,
          retryAfterMs: 3000,
          data: { a: 1 },
          detail: "d",
          taskId: "task-1",
          traceId: "trace-1",
          retryable: true,
          profileId: "prof-1",
        }),
      );
      const error = await rejectionOf(pending);
      expect(error["message"]).toBe("msg");
      expect(error["name"]).toBe("CustomError");
      expect(error["stack"]).toContain("line1\nline2");
      for (const key of [
        "code",
        "kind",
        "status",
        "retryAfterMs",
        "data",
        "detail",
        "taskId",
        "traceId",
        "retryable",
        "profileId",
      ]) {
        expect(error[key]).toBeDefined();
      }
      expect(error["code"]).toBe("X_CODE");
      expect(error["data"]).toEqual({ a: 1 });
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("PromiseErrorObj 帧以对象内容拒绝，畸形错误帧以 ProtocolError 拒绝", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const channel = m.client.getChannel("svc");
      const first = channel.call("m1");
      const weird = { custom: "object" };
      m.incoming.fire(frame([203, 0], weird));
      await expect(first).rejects.toEqual(weird);

      const second = channel.call("m2");
      const expectation = expect(second).rejects.toMatchObject({ name: "ProtocolError" });
      m.incoming.fire(frame([202, 1], { message: 42, name: "E" }));
      await expectation;
      expect(m.protocol.disconnect).toHaveBeenCalled();
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("未知请求号的迟到成功帧被忽略，不影响在途请求与后续调用", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const channel = m.client.getChannel("svc");
      const pending = channel.call<string>("m");
      m.incoming.fire(frame([201, 99], "stray"));
      m.incoming.fire(frame([201, 0], "real"));
      await expect(pending).resolves.toBe("real");
      // 已完成请求的重复回包同样被忽略
      m.incoming.fire(frame([201, 0], "duplicate"));
      const next = channel.call<string>("m2");
      m.incoming.fire(frame([201, 1], "second"));
      await expect(next).resolves.toBe("second");
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("入站的请求型帧（双向共用传输）被忽略且不终结连接", async () => {
    const m = manualClient();
    try {
      m.incoming.fire(frame([100, 0, "peer", "call"], { x: 1 }));
      m.incoming.fire(frame([102, 1, "peer", "evt"], undefined));
      initialize(m);
      const pending = m.client.getChannel("svc").call<string>("m");
      m.incoming.fire(frame([201, 0], "ok"));
      await expect(pending).resolves.toBe("ok");
      expect(m.protocol.disconnect).not.toHaveBeenCalled();
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("成功帧带尾随字节被判 ProtocolError 并断开", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const pending = m.client.getChannel("svc").call("m");
      const expectation = expect(pending).rejects.toMatchObject({ name: "ProtocolError" });
      const writer = new BufferWriter();
      serialize(writer, [201, 0]);
      serialize(writer, "v");
      serialize(writer, "extra");
      m.incoming.fire(writer.buffer);
      await expectation;
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("畸形帧表：非数组头、非法 id、坏请求/取消/回包头、未知类型、坏错误堆栈均触发 ProtocolError", async () => {
    const trailing = new BufferWriter();
    serialize(trailing, [201, 0, "extra"]);
    serialize(trailing, "v");
    const cases: { name: string; bytes: VSBuffer }[] = [
      { name: "non-array header", bytes: frame("not-a-header", undefined) },
      { name: "negative id", bytes: frame([201, -1], "v") },
      { name: "fractional id", bytes: frame([201, 0.5], "v") },
      { name: "bad request header", bytes: frame([100, 0, "only-three"], undefined) },
      { name: "bad cancel header", bytes: frame([101, 0, "extra"], undefined) },
      { name: "bad response header", bytes: trailing.buffer },
      { name: "unknown type", bytes: frame([999, 0], undefined) },
      {
        name: "bad error stack",
        bytes: frame([202, 0], { message: "m", name: "E", stack: "nope" }),
      },
      {
        name: "bad error stack entry",
        bytes: frame([202, 0], { message: "m", name: "E", stack: [1] }),
      },
    ];
    for (const { name, bytes } of cases) {
      const m = manualClient();
      const closed = vi.fn();
      m.client.onDidClose(closed);
      try {
        m.incoming.fire(bytes);
        expect(closed, name).toHaveBeenCalledTimes(1);
        expect(closed.mock.calls[0]?.[0], name).toMatchObject({ name: "ProtocolError" });
        expect(m.protocol.disconnect, name).toHaveBeenCalled();
        await expect(m.client.getChannel("svc").call("after"), name).rejects.toThrow(/disposed/);
      } finally {
        m.client.dispose();
        m.incoming.dispose();
        m.closeEmitter.dispose();
      }
    }
  });

  it("预初始化取消的请求在初始化后也不发送；已完成请求同步取消不补发 PromiseCancel", async () => {
    const m = manualClient();
    const cts = new CancellationTokenSource();
    try {
      const channel = m.client.getChannel("svc");
      const queued = channel.call("early", undefined, cts.token);
      const queuedExpectation = expect(queued).rejects.toThrow("Cancelled");
      cts.cancel();
      await queuedExpectation;
      initialize(m);
      await Promise.resolve();
      await Promise.resolve();
      expect(m.sent).toHaveLength(0);

      const lateCts = new CancellationTokenSource();
      const pending = channel.call<string>("m", undefined, lateCts.token);
      const sentAfterCall = m.sent.length;
      m.incoming.fire(frame([201, 1], "done"));
      lateCts.cancel();
      await expect(pending).resolves.toBe("done");
      await Promise.resolve();
      expect(m.sent).toHaveLength(sentAfterCall);
      lateCts.dispose();
    } finally {
      cts.dispose();
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("初始化与退订/销毁竞态：微任务窗口内退订或销毁后不建立远程订阅", async () => {
    // 退订在 Initialize 派发后的微任务窗口内发生
    const first = manualClient();
    try {
      const subscription = first.client.getChannel("svc").listen("evt")(() => {});
      initialize(first);
      subscription.dispose();
      await Promise.resolve();
      await Promise.resolve();
      expect(first.sent).toHaveLength(0);
    } finally {
      first.client.dispose();
      first.incoming.dispose();
      first.closeEmitter.dispose();
    }

    // 客户端在同一窗口内销毁
    const second = manualClient();
    try {
      second.client.getChannel("svc").listen("evt")(() => {});
      initialize(second);
      second.client.dispose();
      await Promise.resolve();
      await Promise.resolve();
      expect(second.sent).toHaveLength(0);
    } finally {
      second.incoming.dispose();
      second.closeEmitter.dispose();
    }

    // 已销毁客户端上首次订阅不发送订阅请求
    const third = manualClient();
    try {
      initialize(third);
      const event = third.client.getChannel("svc").listen("evt");
      third.client.dispose();
      const before = third.sent.length;
      const seen: unknown[] = [];
      event((v) => seen.push(v));
      expect(third.sent).toHaveLength(before);
      expect(seen).toEqual([]);
    } finally {
      third.incoming.dispose();
      third.closeEmitter.dispose();
    }
  });

  it("入站取消型帧与重复 Initialize 被容忍，事件订阅忽略成功帧只接收事件帧", async () => {
    const m = manualClient();
    try {
      m.incoming.fire(frame([101, 0], undefined));
      m.incoming.fire(frame([103, 0], undefined));
      initialize(m);
      initialize(m);
      const channel = m.client.getChannel("svc");
      const seen: unknown[] = [];
      channel.listen("evt")((v) => seen.push(v));
      // 事件 id 为 0；投递给该 id 的成功帧不是事件数据
      m.incoming.fire(frame([201, 0], "not-an-event"));
      m.incoming.fire(frame([204, 0], "real-event"));
      expect(seen).toEqual(["real-event"]);
      const pending = channel.call<string>("ping", "value");
      m.incoming.fire(frame([201, 1], "pong"));
      await expect(pending).resolves.toBe("pong");
      expect(m.protocol.disconnect).not.toHaveBeenCalled();
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("无 onClose/disconnect 的极简协议遇畸形帧仅本地终结不抛错", async () => {
    const incoming = new Emitter<VSBuffer>();
    const client = new ChannelClient({
      onMessage: incoming.event,
      send: () => {},
    });
    const closed = vi.fn();
    client.onDidClose(closed);
    try {
      const pending = client.getChannel("svc").call("m");
      const expectation = expect(pending).rejects.toMatchObject({ name: "ProtocolError" });
      incoming.fire(frame([999, 0], undefined));
      await expectation;
      expect(closed).toHaveBeenCalledTimes(1);
      expect(closed.mock.calls[0]?.[0]).toMatchObject({ name: "ProtocolError" });
      await expect(client.getChannel("svc").call("after")).rejects.toThrow(/disposed/);
    } finally {
      client.dispose();
      incoming.dispose();
    }
  });

  it("退订已销毁客户端的订阅是安全空操作（不尝试发送 EventDispose）", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const subscription = m.client.getChannel("svc").listen("evt")(() => {});
      const sentAfterSubscribe = m.sent.length;
      m.client.dispose();
      expect(() => subscription.dispose()).not.toThrow();
      expect(m.sent).toHaveLength(sentAfterSubscribe);
    } finally {
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("发送失败抛非 Error 值时以其文本包装为 Error 拒绝", async () => {
    const m = manualClient();
    try {
      initialize(m);
      m.protocol.send = () => {
        // eslint-disable-next-line no-throw-literal -- 故意模拟非 Error 抛错的传输
        throw "transport-went-wrong";
      };
      const error = await rejectionOf(m.client.getChannel("svc").call("m"));
      expect(error).toBeInstanceOf(Error);
      expect(error["message"]).toBe("transport-went-wrong");
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("发送失败立即以原始错误拒绝请求；事件订阅发送失败则终结不投递", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const failure = new Error("transport gone");
      m.protocol.send = () => {
        throw failure;
      };
      await expect(m.client.getChannel("svc").call("m")).rejects.toBe(failure);

      const seen: unknown[] = [];
      m.client.getChannel("svc").listen("evt")((v) => seen.push(v));
      m.incoming.fire(frame([204, 1], "late"));
      expect(seen).toEqual([]);
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });

  it("Initialize 15 秒未达终结等待中的请求与订阅，本地调用转入 disposed", async () => {
    vi.useFakeTimers();
    const m = manualClient();
    try {
      const closed = vi.fn();
      m.client.onDidClose(closed);
      const pending = m.client.getChannel("svc").call("m");
      const expectation = expect(pending).rejects.toMatchObject({ name: "ConnectionClosed" });
      const seen: unknown[] = [];
      m.client.getChannel("svc").listen("evt")((v) => seen.push(v));
      await vi.advanceTimersByTimeAsync(15_000);
      await expectation;
      expect(closed).toHaveBeenCalledTimes(1);
      expect(closed.mock.calls[0]?.[0]).toMatchObject({ name: "ConnectionClosed" });
      expect(seen).toEqual([]);
      await expect(m.client.getChannel("svc").call("after")).rejects.toThrow(/disposed/);
      expect(m.client.getChannel("svc").listen("evt")).toBe(RpcEvent.None);
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
      vi.useRealTimers();
    }
  });

  it("传输 onClose 到达时在途请求以 ConnectionClosed 拒绝并通知 onDidClose", async () => {
    const m = manualClient();
    try {
      initialize(m);
      const closed = vi.fn();
      m.client.onDidClose(closed);
      const pending = m.client.getChannel("svc").call("hang");
      const expectation = expect(pending).rejects.toMatchObject({ name: "ConnectionClosed" });
      m.closeEmitter.fire();
      await expectation;
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      m.client.dispose();
      m.incoming.dispose();
      m.closeEmitter.dispose();
    }
  });
});

describe("服务端编码与解码失败", () => {
  it("结果不可序列化（BigInt）触发 encode 失败上报并断开，客户端不挂起", async () => {
    const failures: RpcServerFailure[] = [];
    const rpc = createMemoryRpc({ onServerFailure: (f) => failures.push(f) });
    try {
      rpc.server.registerChannel("svc", {
        call: async <T>(): Promise<T> => 10n as unknown as T,
        listen: () => RpcEvent.None,
      });
      const pending = rpc.client.getChannel("svc").call("big");
      await expect(pending).rejects.toMatchObject({ name: "ConnectionClosed" });
      expect(failures).toContainEqual(
        expect.objectContaining({ stage: "encode", requestId: 0, responseType: 201 }),
      );
    } finally {
      rpc.dispose();
    }
  });

  it("收到不可解码的帧时上报 decode 失败、断开传输，在途请求被拒绝", async () => {
    const failures: RpcServerFailure[] = [];
    const [clientProtocol, serverProtocol] = linkedProtocolPair();
    const client = new ChannelClient(clientProtocol);
    const server = new ChannelServer(serverProtocol, "ctx", 1000, false, (f) => failures.push(f));
    try {
      server.registerChannel("svc", {
        call: () => new Promise<never>(() => {}),
        listen: () => RpcEvent.None,
      });
      const pending = client.getChannel("svc").call("hang");
      const expectation = expect(pending).rejects.toMatchObject({ name: "ConnectionClosed" });
      serverProtocol.onMessageEmitter.fire(VSBuffer.wrap(new Uint8Array([0xff, 0xff])));
      await expectation;
      expect(failures).toContainEqual(expect.objectContaining({ stage: "decode" }));
      expect(serverProtocol.disconnectCalls).toBe(1);
    } finally {
      client.dispose();
      server.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    }
  });

  it("服务端 dispose 释放事件订阅与在途调用的取消令牌", async () => {
    const rpc = createMemoryRpc();
    const frames = new Emitter<string>();
    let unmounted = 0;
    let sawCancel = false;
    try {
      rpc.server.registerChannel("svc", {
        call: <T>(
          _ctx: string,
          _command: string,
          _arg: unknown,
          token: CancellationToken,
        ): Promise<T> =>
          new Promise<string>((resolve) => {
            token?.onCancellationRequested(() => {
              sawCancel = true;
              resolve("cancelled");
            });
          }) as unknown as Promise<T>,
        listen:
          <T>(_ctx: string, _event: string) =>
          (listener: (v: T) => void) => {
            const sub = frames.event((v) => listener(v as unknown as T));
            return {
              dispose() {
                unmounted += 1;
                sub.dispose();
              },
            };
          },
      });
      const channel = rpc.client.getChannel("svc");
      const subscription = channel.listen<string>("evt")(() => {});
      const pending = channel.call<string>("slow");
      frames.fire("ping");
      rpc.server.dispose();
      expect(unmounted).toBe(1);
      expect(sawCancel).toBe(true);
      await expect(pending).resolves.toBe("cancelled");
      subscription.dispose();
    } finally {
      rpc.dispose();
      frames.dispose();
    }
  });

  it("重复注册同名频道以后注册者为准", async () => {
    const rpc = createMemoryRpc();
    try {
      rpc.server.registerChannel("svc", {
        call: async <T>(): Promise<T> => "first" as unknown as T,
        listen: () => RpcEvent.None,
      });
      rpc.server.registerChannel("svc", {
        call: async <T>(): Promise<T> => "second" as unknown as T,
        listen: () => RpcEvent.None,
      });
      await expect(rpc.client.getChannel("svc").call("m")).resolves.toBe("second");
    } finally {
      rpc.dispose();
    }
  });
});

describe("服务端帧校验与迟到补发", () => {
  function rawFrame(header: unknown, body: unknown, extra?: unknown): VSBuffer {
    const writer = new BufferWriter();
    serialize(writer, header);
    serialize(writer, body);
    if (extra !== undefined) serialize(writer, extra);
    return writer.buffer;
  }

  it("响应型帧发往服务端被忽略，连接保持可用", async () => {
    const rpc = createMemoryRpc();
    try {
      rpc.server.registerChannel("svc", {
        call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> => arg as T,
        listen: () => RpcEvent.None,
      });
      rpc.serverProtocol.onMessageEmitter.fire(rawFrame([200], undefined));
      rpc.serverProtocol.onMessageEmitter.fire(rawFrame([201, 5], "x"));
      rpc.serverProtocol.onMessageEmitter.fire(rawFrame([204, 5], "x"));
      await expect(rpc.client.getChannel("svc").call("m", "alive")).resolves.toBe("alive");
      expect(rpc.serverProtocol.disconnectCalls).toBe(0);
    } finally {
      rpc.dispose();
    }
  });

  it("非法请求帧（坏头、尾随字节、带负载的取消、未知类型）以 decode 失败断开", () => {
    const cases: { name: string; bytes: VSBuffer }[] = [
      { name: "negative id", bytes: rawFrame([100, -2, "svc", "m"], undefined) },
      { name: "short header", bytes: rawFrame([100, 0, "svc"], undefined) },
      { name: "non-string channel", bytes: rawFrame([100, 0, 42, "m"], undefined) },
      { name: "trailing bytes", bytes: rawFrame([100, 0, "svc", "m"], "a", "extra") },
      { name: "cancel with body", bytes: rawFrame([101, 0], "payload") },
      { name: "unknown type", bytes: rawFrame([999, 0], undefined) },
    ];
    for (const { name, bytes } of cases) {
      const failures: RpcServerFailure[] = [];
      const rpc = createMemoryRpc({ onServerFailure: (f) => failures.push(f) });
      const closed = vi.fn();
      rpc.client.onDidClose(closed);
      try {
        rpc.serverProtocol.onMessageEmitter.fire(bytes);
        expect(failures, name).toContainEqual(expect.objectContaining({ stage: "decode" }));
        expect(rpc.serverProtocol.disconnectCalls, name).toBeGreaterThanOrEqual(1);
        expect(closed, name).toHaveBeenCalledTimes(1);
        expect(closed.mock.calls[0]?.[0], name).toMatchObject({ name: "ConnectionClosed" });
      } finally {
        rpc.dispose();
      }
    }
  });

  it("取消未知请求号被忽略，释放回调抛错时上报 release 失败", async () => {
    const failures: RpcServerFailure[] = [];
    const rpc = createMemoryRpc({ onServerFailure: (f) => failures.push(f) });
    try {
      rpc.server.registerChannel("feed", {
        call: async <T>(): Promise<T> => "ok" as unknown as T,
        listen: () => () => ({
          dispose() {
            throw new Error("release boom");
          },
        }),
      });
      rpc.serverProtocol.onMessageEmitter.fire(rawFrame([101, 999], undefined));
      rpc.serverProtocol.onMessageEmitter.fire(rawFrame([103, 999], undefined));
      expect(failures).toEqual([]);
      const subscription = rpc.client.getChannel("feed").listen("evt")(() => {});
      subscription.dispose();
      expect(failures).toContainEqual(expect.objectContaining({ stage: "release" }));
      await expect(rpc.client.getChannel("feed").call("ping")).resolves.toBe("ok");
    } finally {
      rpc.dispose();
    }
  });

  it("同步抛错的服务端调用被泛化并上报，订阅抛错以 subscribe 阶段上报", async () => {
    const failures: RpcServerFailure[] = [];
    const rpc = createMemoryRpc({ onServerFailure: (f) => failures.push(f) });
    try {
      rpc.server.registerChannel("svc", {
        call: () => {
          throw new Error("sync secret");
        },
        listen: () => {
          throw new Error("subscribe secret");
        },
      });
      const channel = rpc.client.getChannel("svc");
      const error = await rejectionOf(channel.call("m"));
      expect(error["message"]).toBe("请求未能完成，请稍后重试。");
      const seen: unknown[] = [];
      channel.listen("evt")((v) => seen.push(v));
      expect(seen).toEqual([]);
      expect(failures).toContainEqual(
        expect.objectContaining({ stage: "call", channel: "svc", member: "m" }),
      );
      expect(failures).toContainEqual(
        expect.objectContaining({ stage: "subscribe", channel: "svc", member: "evt" }),
      );
    } finally {
      rpc.dispose();
    }
  });

  it("未注册频道的事件订阅在注册时补发（重复注册的第二次 flush 为空操作）", async () => {
    vi.useFakeTimers();
    const rpc = createMemoryRpc({ timeoutDelay: 10_000 });
    const frames = new Emitter<string>();
    let mounts = 0;
    try {
      const channel = rpc.client.getChannel("latefeed");
      const seen: string[] = [];
      channel.listen<string>("evt")((v) => seen.push(v));
      const mounting = (label: string): IServerChannel<string> => ({
        call: async <T>(): Promise<T> => label as unknown as T,
        listen:
          <T>(_ctx: string, _event: string) =>
          (listener: (v: T) => void) => {
            mounts += 1;
            return frames.event((v) => listener(`${label}:${v}` as unknown as T));
          },
      });
      rpc.server.registerChannel("latefeed", mounting("first"));
      rpc.server.registerChannel("latefeed", mounting("second"));
      await vi.advanceTimersByTimeAsync(1);
      frames.fire("hello");
      expect(mounts).toBe(1);
      expect(seen).toEqual(["second:hello"]);
    } finally {
      rpc.dispose();
      frames.dispose();
      vi.useRealTimers();
    }
  });
});

describe("LoggingChannelServer / LoggingChannelClient", () => {
  it("注册、成功调用、失败调用与订阅均按约定文案记录，ready 委托内层", async () => {
    const serverLogs: string[] = [];
    const clientLogs: string[] = [];
    const [clientProtocol, serverProtocol] = linkedProtocolPair();
    const server = new ChannelServer(serverProtocol, "ctx", 1000, true);
    const loggedServer = new LoggingChannelServer(server, (message) => serverLogs.push(message));
    const client = new ChannelClient(clientProtocol);
    const loggedClient = new LoggingChannelClient(client, (message) => clientLogs.push(message));
    const frames = new Emitter<string>();
    try {
      loggedServer.registerChannel("echo", {
        call: async <T>(_ctx: string, command: string, arg: unknown): Promise<T> => {
          if (command === "fail") throw new Error("inner secret");
          return arg as T;
        },
        listen: <T>(_ctx: string, _event: string) => frames.event as unknown as RpcChannelEvent<T>,
      });
      expect(serverLogs).toContain('[rpc:register] channel "echo"');
      loggedServer.ready();
      const channel = loggedClient.getChannel("echo");
      await expect(channel.call("ping", "v")).resolves.toBe("v");
      await expect(channel.call("fail")).rejects.toThrow();
      const seen: string[] = [];
      const subscription = channel.listen<string>("frames")((v) => seen.push(v));
      frames.fire("hello");
      subscription.dispose();
      expect(seen).toEqual(["hello"]);
      expect(clientLogs.some((l) => l.startsWith("[rpc:call] echo.ping → OK"))).toBe(true);
      expect(clientLogs.some((l) => l.startsWith("[rpc:call] echo.fail → FAIL"))).toBe(true);
      expect(clientLogs).toContain("[rpc:listen] echo.frames → subscribed");
      expect(serverLogs.some((l) => l.startsWith("[rpc:call] echo.ping OK"))).toBe(true);
      expect(serverLogs.some((l) => l.includes("echo.fail OK"))).toBe(false);
      expect(serverLogs).toContain("[rpc:listen] echo.frames subscribed");
    } finally {
      client.dispose();
      server.dispose();
      frames.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    }
  });

  it("日志装饰透传公开错误并记录失败", async () => {
    const logs: string[] = [];
    const [clientProtocol, serverProtocol] = linkedProtocolPair();
    const rawClient = new ChannelClient(clientProtocol);
    const server = new ChannelServer(serverProtocol, "ctx");
    const loggedServer = new LoggingChannelServer(server, (m) => logs.push(m));
    loggedServer.registerChannel("echo", {
      call: async () => {
        throw Object.assign(new Error("公开错误"), { publicMessage: true, code: "PUB" });
      },
      listen: () => RpcEvent.None,
    });
    const client = new LoggingChannelClient(rawClient, (m) => logs.push(m));
    try {
      const error = await rejectionOf(client.getChannel("echo").call("x"));
      expect(error["message"]).toBe("公开错误");
      expect(error["code"]).toBe("PUB");
      expect(logs.some((l) => l.includes("→ FAIL"))).toBe(true);
    } finally {
      rawClient.dispose();
      server.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    }
  });
});
