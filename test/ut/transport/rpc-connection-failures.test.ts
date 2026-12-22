import { expect, it, vi } from "bun:test";
import { connectWebSocketChannel } from "../../../packages/client/src/channelWebSocket.js";
import { BufferReader, Event as RpcEvent } from "../../../packages/rpc/src/index.js";
import { createMemoryRpc } from "./memory-rpc.js";

const echoChannel = {
  call: async <T>(_context: string, _method: string, arg: unknown): Promise<T> => arg as T,
  listen: () => RpcEvent.None,
};

it("服务端读帧失败会终结待答复调用，而不是让它一直等待", async () => {
  const rpc = createMemoryRpc();
  const channel = rpc.client.getChannel("echo");
  rpc.server.registerChannel("echo", echoChannel);
  try {
    await expect(channel.call("echo", "ready")).resolves.toBe("ready");
    // 用正常客户端发帧，只注入一次读取异常以测试传输终结。
    const read = vi.spyOn(BufferReader.prototype, "read").mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    try {
      const result = channel.call("echo", "pending");
      await expect(result).rejects.toMatchObject({ name: "ConnectionClosed" });
    } finally {
      read.mockRestore();
    }
  } finally {
    rpc.dispose();
  }
});

it("RPC 回包发送失败时保留请求号，只记录首次不可写边沿", async () => {
  const failure = vi.fn();
  const sendError = Object.assign(new Error("private socket detail"), { code: "EPIPE" });
  const rpc = createMemoryRpc({ onServerFailure: failure });
  rpc.server.registerChannel("echo", echoChannel);
  const failedWrites = Promise.withResolvers<void>();
  const send = vi
    .spyOn(rpc.serverProtocol, "send")
    .mockImplementationOnce(() => {
      throw sendError;
    })
    .mockImplementationOnce(() => {
      failedWrites.resolve();
      throw sendError;
    });
  try {
    const channel = rpc.client.getChannel("echo");
    const closed = Promise.allSettled([channel.call("echo"), channel.call("echo")]);
    await failedWrites.promise;
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "send",
        requestId: 0,
        error: sendError,
      }),
    );
    await expect(channel.call("echo", "ready")).resolves.toBe("ready");
    rpc.client.dispose();
    await closed;
    expect(failure).toHaveBeenCalledTimes(1);
  } finally {
    send.mockRestore();
    rpc.dispose();
  }
});

it("浏览器握手失败的错误不包含地址或远端原因", async () => {
  const socket = new EventTarget();
  vi.stubGlobal("WebSocket", function () {
    return socket;
  });
  const url = "wss://example.invalid/ws?employeeId=g00000000&clientId=test-client";
  try {
    const failed = connectWebSocketChannel(url);
    socket.dispatchEvent(new Event("error"));
    await expect(failed).rejects.toThrow(/^WebSocket connection failed$/);

    const closedSocket = new EventTarget();
    vi.stubGlobal("WebSocket", function () {
      return closedSocket;
    });
    const closed = connectWebSocketChannel(url);
    closedSocket.dispatchEvent(
      Object.assign(new Event("close"), { code: 1006, reason: url, wasClean: false }),
    );
    await expect(closed).rejects.toThrow(/^WebSocket closed before ready \(1006\)$/);
  } finally {
    vi.unstubAllGlobals();
  }
});
