import { describe, expect, it, vi } from "bun:test";
import {
  Emitter,
  Event as RpcEvent,
  ProxyChannel as ProxyChannelNs,
  type Event,
  type IChannel,
} from "../../../packages/rpc/src/index.js";
import { createMemoryRpc, type MemoryRpc } from "./memory-rpc.js";

type AnyRecord = Record<string, unknown>;

function echoChannelServer(rpc: MemoryRpc, channelName: string, service: AnyRecord): void {
  rpc.server.registerChannel(channelName, ProxyChannelNs.fromService(service));
}

describe("ProxyChannel.fromService 直接映射", () => {
  it("同步与异步方法均被提升为 Promise，参数按位置展开", async () => {
    const channel = ProxyChannelNs.fromService({
      add: (a: number, b: number) => a + b,
      fetch: async (id: string) => ({ id }),
      zero: () => "z",
    });
    await expect(channel.call("ctx", "add", [2, 3])).resolves.toBe(5);
    await expect(channel.call("ctx", "fetch", ["u1"])).resolves.toEqual({ id: "u1" });
    await expect(channel.call("ctx", "zero")).resolves.toBe("z");
  });

  it("监听到事件名、命名事件当作方法、缺失/非函数成员统一拒绝", async () => {
    const frames = new Emitter<string>();
    const channel = ProxyChannelNs.fromService({
      onFrames: frames.event,
      value: 42,
      method: () => 1,
    });
    expect(() => channel.call("ctx", "onFrames", [])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(() => channel.call("ctx", "missing", [])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(() => channel.call("ctx", "value", [])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(() => channel.listen("ctx", "method")).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    frames.dispose();
  });

  it("原型成员与非字符串成员名被拒绝，防原型链绕过", () => {
    const channel = ProxyChannelNs.fromService({ method: () => 1 });
    for (const name of ["__proto__", "prototype", "constructor", "toString", "hasOwnProperty"]) {
      expect(() => channel.call("ctx", name, [])).toThrow(
        expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
      );
      expect(() => channel.listen("ctx", name)).toThrow(
        expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
      );
    }
    expect(() => channel.call("ctx", 7 as unknown as string, [])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(() => channel.listen("ctx", null as unknown as string)).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
  });

  it("事件名必须是 on+大写字母形态，小写开头或过短被拒绝", () => {
    const channel = ProxyChannelNs.fromService({
      onx: RpcEvent.None,
      on: RpcEvent.None,
      onOK: RpcEvent.None,
    });
    expect(() => channel.listen("ctx", "onx")).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(() => channel.listen("ctx", "on")).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(() => channel.listen("ctx", "onOK")).not.toThrow();
  });

  it("普通事件经 listen 转发，退订后不再投递", () => {
    const frames = new Emitter<number>();
    const channel = ProxyChannelNs.fromService({ onTick: frames.event });
    const seen: number[] = [];
    const subscription = channel.listen<number>("ctx", "onTick")((v) => seen.push(v));
    frames.fire(1);
    subscription.dispose();
    frames.fire(2);
    expect(seen).toEqual([1]);
    frames.dispose();
  });

  it("订阅瞬间源同步迸发的事件不丢失（bufferEvent 先缓冲再 flush）", () => {
    const source: Event<string> = (listener) => {
      listener("immediate");
      const inner = new Emitter<string>();
      const d = inner.event(listener);
      queueMicrotask(() => inner.fire("later"));
      return {
        dispose() {
          d.dispose();
          inner.dispose();
        },
      };
    };
    const channel = ProxyChannelNs.fromService({ onReady: source });
    const seen: string[] = [];
    const subscription = channel.listen<string>("ctx", "onReady")((v) => seen.push(v));
    expect(seen).toEqual(["immediate"]);
    subscription.dispose();
  });

  it("非枚举事件在首次 listen 时延迟发现并转发", () => {
    const frames = new Emitter<string>();
    const service: AnyRecord = {};
    Object.defineProperty(service, "onHidden", {
      enumerable: false,
      value: frames.event,
    });
    const channel = ProxyChannelNs.fromService(service);
    const seen: string[] = [];
    const subscription = channel.listen<string>("ctx", "onHidden")((v) => seen.push(v));
    frames.fire("found");
    subscription.dispose();
    expect(seen).toEqual(["found"]);
    frames.dispose();
  });

  it("flush 期间源再次迸发事件时直通当前订阅者（重入不缓冲）", () => {
    let sourceListener: ((v: string) => void) | undefined;
    const source: Event<string> = (listener) => {
      sourceListener = listener;
      listener("first");
      return { dispose() {} };
    };
    const channel = ProxyChannelNs.fromService({ onReady: source });
    const seen: string[] = [];
    const subscription = channel.listen<string>(
      "ctx",
      "onReady",
    )((v) => {
      seen.push(v);
      if (v === "first") sourceListener?.("second");
    });
    subscription.dispose();
    expect(seen).toEqual(["first", "second"]);
  });

  it("动态事件 onDynamicXxx 接收 listen 参数并调用源方法返回事件", () => {
    const rooms = new Map<string, Emitter<string>>();
    const channel = ProxyChannelNs.fromService({
      onDynamicRoom: (roomId: string) => {
        let emitter = rooms.get(roomId);
        if (!emitter) {
          emitter = new Emitter<string>();
          rooms.set(roomId, emitter);
        }
        return emitter.event;
      },
    });
    const seenA: string[] = [];
    const seenB: string[] = [];
    channel.listen<string>("ctx", "onDynamicRoom", "room-a")((v) => seenA.push(v));
    channel.listen<string>("ctx", "onDynamicRoom", "room-b")((v) => seenB.push(v));
    rooms.get("room-a")?.fire("hello-a");
    rooms.get("room-b")?.fire("hello-b");
    expect(seenA).toEqual(["hello-a"]);
    expect(seenB).toEqual(["hello-b"]);
    for (const emitter of rooms.values()) emitter.dispose();
  });

  it("非数组参数抛 INVALID_ARGUMENT 且不调用服务方法", () => {
    const method = vi.fn(() => "should not run");
    const channel = ProxyChannelNs.fromService({ method });
    expect(() => channel.call("ctx", "method", "not-array" as unknown as unknown[])).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT", publicMessage: true }),
    );
    expect(method).not.toHaveBeenCalled();
  });

  it("服务方法抛出的同步错误原样上抛，拒绝的 Promise 原样拒绝", async () => {
    const boom = new Error("sync boom");
    const channel = ProxyChannelNs.fromService({
      failSync: () => {
        throw boom;
      },
      failAsync: async () => {
        throw boom;
      },
    });
    expect(() => channel.call("ctx", "failSync", [])).toThrow(boom);
    await expect(channel.call("ctx", "failAsync", [])).rejects.toBe(boom);
  });
});

describe("ProxyChannel.fromService 暴露策略", () => {
  it("仅白名单方法可调用，仅白名单事件可监听", async () => {
    const frames = new Emitter<string>();
    const secret = vi.fn(() => "secret");
    const channel = ProxyChannelNs.fromService(
      { open: () => "ok", secret, onOpen: frames.event, onSecret: frames.event },
      undefined,
      { methods: new Set(["open"]), events: new Set(["onOpen"]) },
    );
    await expect(channel.call("ctx", "open", [])).resolves.toBe("ok");
    expect(() => channel.call("ctx", "secret", [])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(secret).not.toHaveBeenCalled();
    expect(() => channel.listen("ctx", "onSecret")).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    const seen: string[] = [];
    channel.listen<string>("ctx", "onOpen")((v) => seen.push(v));
    frames.fire("x");
    expect(seen).toEqual(["x"]);
    frames.dispose();
  });

  it("策略拒绝先于属性读取：白名单外成员的 getter 不被触发", () => {
    const getter = vi.fn(() => () => "leaked");
    const service: AnyRecord = {};
    Object.defineProperty(service, "hidden", { enumerable: true, get: getter });
    const channel = ProxyChannelNs.fromService(service, undefined, {
      methods: new Set<string>(),
      events: new Set<string>(),
    });
    getter.mockClear();
    expect(() => channel.call("ctx", "hidden", [])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED_OPERATION" }),
    );
    expect(getter).not.toHaveBeenCalled();
  });
});

describe("ProxyChannel.toService 本地代理", () => {
  function fakeChannel(): IChannel & { calls: unknown[][]; listens: unknown[][] } {
    const calls: unknown[][] = [];
    const listens: unknown[][] = [];
    return {
      calls,
      listens,
      call: async (command: string, arg?: unknown) => {
        calls.push([command, arg]);
        return { command, arg };
      },
      listen: (event: string, arg?: unknown) => {
        listens.push([event, arg]);
        return RpcEvent.None;
      },
    } as IChannel & { calls: unknown[][]; listens: unknown[][] };
  }

  it("方法调用转发为 channel.call（参数数组），上下文选项前置注入", async () => {
    const channel = fakeChannel();
    const plain = ProxyChannelNs.toService<AnyRecord & { double(n: number): Promise<number> }>(
      channel,
    );
    await (plain as { double(n: number): Promise<number> }).double(21);
    expect(channel.calls).toEqual([["double", [21]]]);

    const withContext = ProxyChannelNs.toService<AnyRecord>(channel, { context: "ctx-1" });
    await (withContext["method"] as (...args: unknown[]) => Promise<unknown>)("a", "b");
    expect(channel.calls[1]).toEqual(["method", ["ctx-1", "a", "b"]]);
  });

  it("事件属性直接返回 channel.listen 的事件，动态事件把参数传给 listen", () => {
    const channel = fakeChannel();
    const service = ProxyChannelNs.toService<AnyRecord>(channel);
    expect(service["onDidChange"]).toBe(RpcEvent.None);
    (service["onDynamicRoom"] as (arg: unknown) => unknown)("room-9");
    expect(channel.listens).toEqual([
      ["onDidChange", undefined],
      ["onDynamicRoom", "room-9"],
    ]);
  });

  it("Symbol 属性与 then 返回普通对象语义，不误判为 RPC 成员或 thenable", async () => {
    const channel = fakeChannel();
    const service = ProxyChannelNs.toService<AnyRecord>(channel);
    expect((service as unknown as Record<symbol, unknown>)[Symbol.toStringTag]).toBeUndefined();
    expect((service as AnyRecord)["then"]).toBeUndefined();
    // 可被 await 而不挂起
    await expect(Promise.resolve(service)).resolves.toBe(service);
    expect(channel.calls).toEqual([]);
    expect(channel.listens).toEqual([]);
  });

  it("members 白名单外的属性返回 undefined，白名单内正常分派", async () => {
    const channel = fakeChannel();
    const service = ProxyChannelNs.toService<AnyRecord>(channel, {
      members: new Set(["allowed", "onAllowed"]),
    });
    expect((service as AnyRecord)["denied"]).toBeUndefined();
    expect((service as AnyRecord)["onDenied"]).toBeUndefined();
    await (service["allowed"] as () => Promise<unknown>)();
    expect(service["onAllowed"]).toBe(RpcEvent.None);
    expect(channel.calls).toEqual([["allowed", []]]);
    expect(channel.listens).toEqual([["onAllowed", undefined]]);
  });
});

describe("ProxyChannel 端到端（内存 ChannelClient/Server）", () => {
  it("客户端代理调用直达服务端方法（含多参数、二进制载荷），错误跨通道传播", async () => {
    const rpc = createMemoryRpc();
    try {
      echoChannelServer(rpc, "files", {
        stat: async (path: string, opts: { bytes: Uint8Array }) => ({
          path,
          size: opts.bytes.byteLength,
          first: opts.bytes[0],
        }),
        fail: async () => {
          throw Object.assign(new Error("权限不足，无法打开该文件。"), {
            publicMessage: true,
            code: "ACCESS_DENIED",
            status: 403,
          });
        },
      });
      const files = ProxyChannelNs.toService<AnyRecord>(rpc.client.getChannel("files"));
      await expect(
        (files["stat"] as (...a: unknown[]) => Promise<unknown>)("/tmp/a.txt", {
          bytes: new Uint8Array([7, 8, 9]),
        }),
      ).resolves.toEqual({ path: "/tmp/a.txt", size: 3, first: 7 });

      const error: unknown = await (files["fail"] as () => Promise<unknown>)().catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({
        message: "权限不足，无法打开该文件。",
        code: "ACCESS_DENIED",
        status: 403,
      });
    } finally {
      rpc.dispose();
    }
  });

  it("服务端白名单未放行的方法经端到端代理得到 UNSUPPORTED_OPERATION", async () => {
    const rpc = createMemoryRpc();
    try {
      rpc.server.registerChannel(
        "admin",
        ProxyChannelNs.fromService(
          { publicPing: () => "pong", dangerousWipe: () => "wiped" },
          undefined,
          { methods: new Set(["publicPing"]), events: new Set<string>() },
        ),
      );
      const admin = ProxyChannelNs.toService<AnyRecord>(rpc.client.getChannel("admin"));
      await expect((admin["publicPing"] as () => Promise<unknown>)()).resolves.toBe("pong");
      await expect((admin["dangerousWipe"] as () => Promise<unknown>)()).rejects.toMatchObject({
        code: "UNSUPPORTED_OPERATION",
      });
    } finally {
      rpc.dispose();
    }
  });

  it("事件从服务端 emitter 流向客户端代理订阅，退订后服务端监听释放", async () => {
    const rpc = createMemoryRpc();
    const frames = new Emitter<string>();
    let mounted = 0;
    let unmounted = 0;
    try {
      rpc.server.registerChannel("feed", {
        call: async <T>(): Promise<T> => undefined as unknown as T,
        listen:
          <T>(_ctx: string, event: string) =>
          (listener: (v: T) => void) => {
            expect(event).toBe("onFrame");
            mounted += 1;
            const sub = frames.event((v) => listener(v as unknown as T));
            return {
              dispose() {
                unmounted += 1;
                sub.dispose();
              },
            };
          },
      });
      const feed = ProxyChannelNs.toService<{ onFrame: Event<string> }>(
        rpc.client.getChannel("feed"),
      );
      const seen: string[] = [];
      const subscription = feed.onFrame((v) => seen.push(v));
      frames.fire("one");
      subscription.dispose();
      frames.fire("two");
      expect(seen).toEqual(["one"]);
      expect(mounted).toBe(1);
      expect(unmounted).toBe(1);
    } finally {
      rpc.dispose();
      frames.dispose();
    }
  });

  it("动态事件经端到端代理按参数订阅到正确房间", async () => {
    const rpc = createMemoryRpc();
    const rooms = new Map<string, Emitter<string>>();
    try {
      rpc.server.registerChannel(
        "rooms",
        ProxyChannelNs.fromService({
          onDynamicRoom: (roomId: string) => {
            let emitter = rooms.get(roomId);
            if (!emitter) {
              emitter = new Emitter<string>();
              rooms.set(roomId, emitter);
            }
            return emitter.event;
          },
        }),
      );
      const roomsService = ProxyChannelNs.toService<AnyRecord>(rpc.client.getChannel("rooms"));
      const seen: string[] = [];
      const subscription = (roomsService["onDynamicRoom"] as (arg: string) => Event<string>)(
        "room-1",
      )((v) => seen.push(v));
      rooms.get("room-1")?.fire("hello");
      rooms.get("room-2")?.fire("other");
      subscription.dispose();
      rooms.get("room-1")?.fire("after");
      expect(seen).toEqual(["hello"]);
    } finally {
      rpc.dispose();
      for (const emitter of rooms.values()) emitter.dispose();
    }
  });
});
