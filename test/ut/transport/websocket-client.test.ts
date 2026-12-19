import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChannelServer,
  Emitter,
  Event as RpcEvent,
  SocketProtocol,
  VSBuffer,
  type IChannel,
  type ISocket,
} from "../../../packages/rpc/src/index.js";
import {
  connectWebSocketChannel,
  type WebSocketConnectionCloseEvent,
} from "../../../packages/client/src/channelWebSocket.js";
import { connectViaProtocol, connectViaWebSocket } from "../../../packages/client/src/websocket.js";
import { RemoteServiceAccess } from "../../../packages/client/src/remoteServiceAccess.js";
import {
  createWebChatAgent,
  connectFreeDiscussion,
  connectWebChatAgent,
} from "../../../packages/client/src/agent.js";
import { linkedProtocolPair } from "./memory-rpc.js";
import {
  ProtocolMessage,
  ProtocolMessageType,
  type IChannelClient,
} from "../../../packages/rpc/src/index.js";
import { writeProtocolMessage } from "../../../packages/rpc/src/protocol.js";

type AnyRecord = Record<string, unknown>;

/** 内存服务端 socket：write 把 SocketProtocol 帧作为浏览器 message 事件派发给 FakeWebSocket。 */
class ServerSocket implements ISocket {
  private readonly dataEmitter = new Emitter<VSBuffer>();
  private readonly closeEmitter = new Emitter<void>();
  private readonly endEmitter = new Emitter<void>();
  readonly onData = this.dataEmitter.event;
  readonly onClose = this.closeEmitter.event;
  readonly onEnd = this.endEmitter.event;
  ws: FakeWebSocket | undefined;

  write(buffer: VSBuffer): void {
    const data = buffer.buffer.slice(
      buffer.buffer.byteOffset,
      buffer.buffer.byteOffset + buffer.byteLength,
    );
    this.ws?.dispatchMessage(data as unknown as ArrayBuffer);
  }

  end(): void {}
  drain(): Promise<void> {
    return Promise.resolve();
  }
  dispose(): void {}

  acceptFromClient(data: Uint8Array): void {
    this.dataEmitter.fire(VSBuffer.wrap(new Uint8Array(data)));
  }

  disposeEmitters(): void {
    this.dataEmitter.dispose();
    this.closeEmitter.dispose();
    this.endEmitter.dispose();
  }
}

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  readonly url: string;
  readonly protocolArg: string | undefined;
  closeCalls = 0;
  sent: Uint8Array[] = [];
  serverSocket: ServerSocket | undefined;

  constructor(url: string, protocol?: string) {
    super();
    this.url = url;
    this.protocolArg = protocol;
    FakeWebSocket.instances.push(this);
  }

  send(data: Uint8Array): void {
    const copy = new Uint8Array(data);
    this.sent.push(copy);
    this.serverSocket?.acceptFromClient(copy);
  }

  close(): void {
    this.closeCalls += 1;
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.dispatchClose(1000, "", true);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  dispatchClose(code: number, reason: string, wasClean: boolean): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason, wasClean }));
  }

  dispatchMessage(data: ArrayBufferLike | Uint8Array): void {
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
}

interface WsFixture {
  ws: FakeWebSocket;
  socket: ServerSocket;
  server: ChannelServer;
  cleanup(): void;
}

function installFakeWebSocket(): void {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
}

function latestSocket(): FakeWebSocket {
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (!ws) throw new Error("FakeWebSocket was not constructed");
  return ws;
}

/** 启动一个连接了 FakeWebSocket 的服务端；Initialize 必须在 ws open 后经 ready() 发送。 */
function startServer(): WsFixture {
  const ws = latestSocket();
  const socket = new ServerSocket();
  socket.ws = ws;
  ws.serverSocket = socket;
  const server = new ChannelServer(new SocketProtocol(socket), "ctx", 1000, true);
  return {
    ws,
    socket,
    server,
    cleanup() {
      server.dispose();
      socket.disposeEmitters();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connectWebSocketChannel", () => {
  it("只在收到 Initialize 后 resolve，open 时设置 binaryType 并回调 onOpenSocket", async () => {
    installFakeWebSocket();
    let openedWith: WebSocket | undefined;
    const pending = connectWebSocketChannel("wss://example.test/ws", {
      onOpenSocket: (socket) => {
        openedWith = socket;
      },
    });
    const fixture = startServer();
    try {
      fixture.server.registerChannel("echo", {
        call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> => arg as T,
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      expect(openedWith).toBe(fixture.ws);
      expect(fixture.ws.binaryType).toBe("arraybuffer");

      let settled = false;
      void pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(fixture.ws.url).toBe("wss://example.test/ws");
      expect(fixture.ws.protocolArg).toBeUndefined();

      fixture.server.ready();
      const client = await pending;
      await expect(client.getChannel("echo").call("ping", "hello")).resolves.toBe("hello");
      client.dispose();
    } finally {
      fixture.cleanup();
    }
  });

  it("就绪后远端 close 通知 onClose 明细并使在途请求 ConnectionClosed 失败", async () => {
    installFakeWebSocket();
    const closeEvents: WebSocketConnectionCloseEvent[] = [];
    const pending = connectWebSocketChannel("wss://example.test/ws", {
      onClose: (event) => closeEvents.push(event),
    });
    const fixture = startServer();
    try {
      fixture.server.registerChannel("svc", {
        call: () => new Promise<never>(() => {}),
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const client = await pending;
      const closed = vi.fn();
      client.onDidClose(closed);
      const inFlight = client.getChannel("svc").call("hang");
      const expectation = expect(inFlight).rejects.toMatchObject({ name: "ConnectionClosed" });
      fixture.ws.dispatchClose(1006, "going away", false);
      await expectation;
      expect(closeEvents).toEqual([{ code: 1006, reason: "going away", wasClean: false }]);
      expect(closed).toHaveBeenCalledTimes(1);
      // 客户端终结后会回头关闭底层 ws
      expect(fixture.ws.closeCalls).toBeGreaterThanOrEqual(1);
    } finally {
      fixture.cleanup();
    }
  });

  it("预取消的 signal 直接拒绝且不构造 WebSocket；open 前 abort 关闭 ws 并以关闭原因拒绝", async () => {
    installFakeWebSocket();
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      connectWebSocketChannel("wss://example.test/ws", { signal: preAborted.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWebSocket.instances).toHaveLength(0);

    const controller = new AbortController();
    const pending = connectWebSocketChannel("wss://example.test/ws", { signal: controller.signal });
    const ws = latestSocket();
    const expectation = expect(pending).rejects.toThrow("WebSocket closed before ready (1000)");
    controller.abort();
    await expectation;
    expect(ws.closeCalls).toBeGreaterThanOrEqual(1);
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("readyState 非 OPEN 时写入抛错沿调用拒绝，不静默丢帧", async () => {
    installFakeWebSocket();
    const pending = connectWebSocketChannel("wss://example.test/ws");
    const fixture = startServer();
    try {
      fixture.server.registerChannel("echo", {
        call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> => arg as T,
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const client = await pending;
      await expect(client.getChannel("echo").call("ping", "ok")).resolves.toBe("ok");
      fixture.ws.readyState = FakeWebSocket.CONNECTING;
      await expect(client.getChannel("echo").call("ping", "lost")).rejects.toThrow(
        "WebSocket is not open",
      );
      fixture.ws.readyState = FakeWebSocket.OPEN;
      client.dispose();
    } finally {
      fixture.cleanup();
    }
  });
});

describe("connectWebSocketChannel 就绪后的异常路径", () => {
  it("就绪后 error 事件终结连接，在途请求以 ConnectionClosed 拒绝", async () => {
    installFakeWebSocket();
    const pending = connectWebSocketChannel("wss://example.test/ws");
    const fixture = startServer();
    try {
      fixture.server.registerChannel("svc", {
        call: () => new Promise<never>(() => {}),
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const client = await pending;
      const inFlight = client.getChannel("svc").call("hang");
      const expectation = expect(inFlight).rejects.toMatchObject({ name: "ConnectionClosed" });
      fixture.ws.dispatchEvent(new Event("error"));
      await expectation;
    } finally {
      fixture.cleanup();
    }
  });

  it("重复 Initialize 不影响已就绪连接，随后的调用仍可往返", async () => {
    installFakeWebSocket();
    const pending = connectWebSocketChannel("wss://example.test/ws");
    const fixture = startServer();
    try {
      fixture.server.registerChannel("echo", {
        call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> => arg as T,
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const client = await pending;
      fixture.server.ready();
      await expect(client.getChannel("echo").call("ping", "again")).resolves.toBe("again");
      client.dispose();
    } finally {
      fixture.cleanup();
    }
  });

  it("无效 RPC 帧使客户端 ProtocolError 终结并关闭底层 WebSocket", async () => {
    installFakeWebSocket();
    const pending = connectWebSocketChannel("wss://example.test/ws");
    const fixture = startServer();
    try {
      fixture.server.registerChannel("svc", {
        call: () => new Promise<never>(() => {}),
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const client = await pending;
      const inFlight = client.getChannel("svc").call("hang");
      const expectation = expect(inFlight).rejects.toMatchObject({ name: "ProtocolError" });
      const framed = writeProtocolMessage(
        new ProtocolMessage(
          ProtocolMessageType.Regular,
          0,
          0,
          VSBuffer.wrap(new Uint8Array([0xff, 0xff])),
        ),
      );
      const bytes = framed.buffer.slice(
        framed.buffer.byteOffset,
        framed.buffer.byteOffset + framed.byteLength,
      );
      fixture.ws.dispatchMessage(bytes);
      await expectation;
      expect(fixture.ws.closeCalls).toBeGreaterThanOrEqual(1);
      expect(fixture.ws.readyState).toBe(FakeWebSocket.CLOSED);
    } finally {
      fixture.cleanup();
    }
  });
});

describe("connectViaWebSocket", () => {
  it("返回 RemoteServiceAccess 且真实服务调用经 WebSocket 往返", async () => {
    installFakeWebSocket();
    const pending = connectViaWebSocket("wss://example.test/ws");
    const fixture = startServer();
    try {
      fixture.server.registerChannel("file", {
        call: async <T>(_ctx: string, command: string, arg: unknown): Promise<T> => {
          if (command === "stat") {
            return { path: (arg as unknown[])[0], size: 42 } as unknown as T;
          }
          throw new Error("unexpected");
        },
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const accessor = await pending;
      expect(accessor).toBeInstanceOf(RemoteServiceAccess);
      const fileService = accessor.fileService as unknown as AnyRecord;
      await expect(
        (fileService["stat"] as (...args: unknown[]) => Promise<unknown>)("/tmp/x"),
      ).resolves.toEqual({ path: "/tmp/x", size: 42 });
    } finally {
      fixture.cleanup();
    }
  });
});

describe("connectViaProtocol", () => {
  it("正常经内存协议调用服务，abort 后在途与后续调用被拒绝", async () => {
    const [clientProtocol, serverProtocol] = linkedProtocolPair();
    const controller = new AbortController();
    const accessor = connectViaProtocol(clientProtocol, { signal: controller.signal });
    const server = new ChannelServer(serverProtocol, "ctx", 1000, false);
    try {
      server.registerChannel("file", {
        call: <T>(_ctx: string, command: string, arg: unknown): Promise<T> => {
          if (command === "hang") return new Promise<never>(() => {});
          return Promise.resolve(arg as T);
        },
        listen: () => RpcEvent.None,
      });
      const fileService = accessor.fileService as unknown as AnyRecord;
      await expect(
        (fileService["read"] as (...args: unknown[]) => Promise<unknown>)("payload"),
      ).resolves.toEqual(["payload"]);
      const inFlight = (fileService["hang"] as () => Promise<unknown>)();
      const expectation = expect(inFlight).rejects.toMatchObject({ name: "ConnectionClosed" });
      controller.abort();
      await expectation;
      await expect(
        (fileService["read"] as (...args: unknown[]) => Promise<unknown>)("after"),
      ).rejects.toThrow(/disposed/);
    } finally {
      server.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    }
  });

  it("signal 预先 aborted 时返回的 accessor 调用直接被拒", async () => {
    const [clientProtocol, serverProtocol] = linkedProtocolPair();
    const controller = new AbortController();
    controller.abort();
    const accessor = connectViaProtocol(clientProtocol, { signal: controller.signal });
    const server = new ChannelServer(serverProtocol, "ctx", 1000, false);
    try {
      const fileService = accessor.fileService as unknown as AnyRecord;
      await expect(
        (fileService["read"] as (...args: unknown[]) => Promise<unknown>)("x"),
      ).rejects.toThrow(/disposed/);
    } finally {
      server.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    }
  });

  it("未提供 signal 时正常工作", async () => {
    const [clientProtocol, serverProtocol] = linkedProtocolPair();
    const accessor = connectViaProtocol(clientProtocol);
    const server = new ChannelServer(serverProtocol, "ctx", 1000, false);
    try {
      server.registerChannel("broadcast", {
        call: async <T>(_ctx: string, _command: string, arg: unknown): Promise<T> => arg as T,
        listen: () => RpcEvent.None,
      });
      const broadcast = accessor.broadcastService as unknown as AnyRecord;
      await expect(
        (broadcast["send"] as (...args: unknown[]) => Promise<unknown>)("hi"),
      ).resolves.toEqual(["hi"]);
    } finally {
      server.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    }
  });
});

function recordingClient() {
  const requestedChannels: string[] = [];
  const calls: { channel: string; command: string; arg: unknown }[] = [];
  const listens: { channel: string; event: string; arg: unknown }[] = [];
  const client: IChannelClient = {
    getChannel<T extends IChannel>(channelName: string): T {
      requestedChannels.push(channelName);
      return {
        call: async (command: string, arg?: unknown) => {
          calls.push({ channel: channelName, command, arg });
          return { channelName, command, arg };
        },
        listen: (event: string, arg?: unknown) => {
          listens.push({ channel: channelName, event, arg });
          return RpcEvent.None;
        },
      } as unknown as T;
    },
  };
  return { client, requestedChannels, calls, listens };
}

describe("RemoteServiceAccess", () => {
  it("按固定频道名装配七个服务代理", () => {
    const rec = recordingClient();
    const access = new RemoteServiceAccess(rec.client);
    expect(rec.requestedChannels).toEqual([
      "aireq",
      "file",
      "setting",
      "broadcast",
      "zcode-agent",
      "project",
      "model-selection",
    ]);
    for (const member of [
      "aiReqService",
      "fileService",
      "settingService",
      "broadcastService",
      "zcodeAgentService",
      "projectService",
      "modelSelectionService",
    ] as const) {
      expect(access[member]).toBeDefined();
    }
  });

  it("fileService 不受成员限制，任意方法名都转发到 file 频道", async () => {
    const rec = recordingClient();
    const access = new RemoteServiceAccess(rec.client);
    const whateverMethod = (access.fileService as unknown as AnyRecord)["whateverMethod"] as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const result = await whateverMethod("a", 2);
    expect(result).toEqual({ channelName: "file", command: "whateverMethod", arg: ["a", 2] });
    expect(rec.calls).toEqual([{ channel: "file", command: "whateverMethod", arg: ["a", 2] }]);
  });

  it("zcodeAgentService 与 modelSelectionService 仅公开各自成员表内成员", async () => {
    const rec = recordingClient();
    const access = new RemoteServiceAccess(rec.client);
    const agent = access.zcodeAgentService as unknown as AnyRecord;
    expect(typeof agent["listRecentAIReqDiscussions"]).toBe("function");
    expect(agent["listRecentChatSessions"]).toBeUndefined();
    expect(agent["notAMember"]).toBeUndefined();

    const models = access.modelSelectionService as unknown as AnyRecord;
    expect(typeof models["getView"]).toBe("function");
    expect(models["setModelLevel"]).toBeUndefined();

    await (agent["listRecentAIReqDiscussions"] as () => Promise<unknown>)();
    expect(rec.calls).toEqual([
      { channel: "zcode-agent", command: "listRecentAIReqDiscussions", arg: [] },
    ]);
  });

  it("AIReq 动态事件成员把订阅参数转发给 listen", () => {
    const rec = recordingClient();
    const access = new RemoteServiceAccess(rec.client);
    const agent = access.zcodeAgentService as unknown as AnyRecord;
    (agent["onDynamicConversationFrame"] as (arg: unknown) => unknown)({ sessionId: "s1" });
    expect(rec.listens).toEqual([
      { channel: "zcode-agent", event: "onDynamicConversationFrame", arg: { sessionId: "s1" } },
    ]);
  });
});

describe("createWebChatAgent", () => {
  it("聊天代理只公开聊天成员，models 公开聊天模型成员", async () => {
    const rec = recordingClient();
    const { agent, models } = createWebChatAgent(rec.client);
    const agentRecord = agent as unknown as AnyRecord;
    const modelsRecord = models as unknown as AnyRecord;
    expect(typeof agentRecord["listRecentChatSessions"]).toBe("function");
    expect(agentRecord["listRecentAIReqDiscussions"]).toBeUndefined();
    expect(typeof modelsRecord["getProviderUsage"]).toBe("function");
    expect(modelsRecord["notAMember"]).toBeUndefined();

    await (agentRecord["listRecentChatSessions"] as () => Promise<unknown>)();
    expect(rec.calls).toContainEqual({
      channel: "zcode-agent",
      command: "listRecentChatSessions",
      arg: [],
    });
  });

  it("mentions 只委托文件搜索与项目树的最小成员", async () => {
    const rec = recordingClient();
    const { mentions } = createWebChatAgent(rec.client);
    await (mentions.searchWorkspaceFiles as (request: unknown) => Promise<unknown>)({
      query: "a.ts",
      sessionId: "s1",
    });
    await mentions.readSessionTree();
    expect(rec.calls).toEqual([
      {
        channel: "file",
        command: "searchWorkspaceFiles",
        arg: [{ query: "a.ts", sessionId: "s1" }],
      },
      { channel: "project", command: "readTree", arg: [] },
    ]);
  });
});

describe("connectWebChatAgent", () => {
  it("以普通 WebSocket 子协议连接并返回可用的聊天代理", async () => {
    installFakeWebSocket();
    const pending = connectWebChatAgent("wss://example.test/chat");
    const fixture = startServer();
    try {
      fixture.server.registerChannel("zcode-agent", {
        call: async <T>(_ctx: string, command: string): Promise<T> =>
          `agent:${command}` as unknown as T,
        listen: () => RpcEvent.None,
      });
      fixture.server.registerChannel("file", {
        call: async <T>(): Promise<T> => [] as unknown as T,
        listen: () => RpcEvent.None,
      });
      fixture.server.registerChannel("project", {
        call: async <T>(): Promise<T> => [] as unknown as T,
        listen: () => RpcEvent.None,
      });
      fixture.server.registerChannel("model-selection", {
        call: async <T>(): Promise<T> => ({}) as T,
        listen: () => RpcEvent.None,
      });
      fixture.ws.open();
      fixture.server.ready();
      const { agent, models, mentions } = await pending;
      expect(fixture.ws.protocolArg).toBeUndefined();
      const agentRecord = agent as unknown as AnyRecord;
      await expect(
        (agentRecord["listRecentChatSessions"] as () => Promise<unknown>)(),
      ).resolves.toBe("agent:listRecentChatSessions");
      expect(typeof (models as unknown as AnyRecord)["getView"]).toBe("function");
      expect(mentions.readSessionTree).toBeTypeOf("function");
    } finally {
      fixture.cleanup();
    }
  });
});

describe("connectFreeDiscussion", () => {
  it("以自由讨论子协议连接并把最近会话变更事件重命名为自由讨论事件", async () => {
    installFakeWebSocket();
    const pending = connectFreeDiscussion("wss://example.test/free");
    const fixture = startServer();
    const frames = new Emitter<string>();
    const heard: { event: string; arg: unknown }[] = [];
    try {
      fixture.server.registerChannel("zcode-agent", {
        call: async <T>(): Promise<T> => undefined as unknown as T,
        listen: (_ctx: string, event: string, arg: unknown) => {
          heard.push({ event, arg });
          return frames.event as never;
        },
      });
      fixture.ws.open();
      fixture.server.ready();
      const { agent } = await pending;
      expect(fixture.ws.protocolArg).toBe("aireq.free-discussion");
      const seen: string[] = [];
      const agentRecord = agent as unknown as AnyRecord;
      const subscription = (
        agentRecord["onDynamicRecentChatSessionsChanged"] as (arg: unknown) => RpcEvent<string>
      )("sub-7")((v) => seen.push(v));
      expect(heard).toEqual([{ event: "onDynamicFreeDiscussionChanged", arg: "sub-7" }]);
      const otherSubscription = (
        agentRecord["onDynamicConversationFrame"] as (arg: unknown) => RpcEvent<string>
      )("sub-8")((v) => seen.push(v));
      expect(heard).toEqual([
        { event: "onDynamicFreeDiscussionChanged", arg: "sub-7" },
        { event: "onDynamicConversationFrame", arg: "sub-8" },
      ]);
      otherSubscription.dispose();
      frames.fire("changed");
      subscription.dispose();
      expect(seen).toEqual(["changed"]);
    } finally {
      fixture.cleanup();
      frames.dispose();
    }
  });
});
