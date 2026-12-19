import {
  BufferReader,
  ChannelClient,
  ChannelServer,
  Emitter,
  Event as RpcEvent,
  type VSBuffer,
} from "@zcode/rpc";
import { expect, it, vi } from "vitest";
import { connectWebSocketChannel } from "../../../packages/client/src/channelWebSocket.js";

it("服务端读帧失败会终结待答复调用，而不是让它一直等待", async () => {
  const requests = new Emitter<VSBuffer>();
  const responses = new Emitter<VSBuffer>();
  const closed = new Emitter<void>();
  const client = new ChannelClient({
    onMessage: responses.event,
    onClose: closed.event,
    send: (frame) => requests.fire(frame),
  });
  const server = new ChannelServer(
    {
      onMessage: requests.event,
      send: (frame) => responses.fire(frame),
      disconnect: () => closed.fire(),
    },
    "server",
  );
  const channel = client.getChannel("echo");
  server.registerChannel("echo", {
    call: async <T>(_context: string, _method: string, arg: unknown): Promise<T> => arg as T,
    listen: () => RpcEvent.None,
  });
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
    server.dispose();
    client.dispose();
    requests.dispose();
    responses.dispose();
    closed.dispose();
  }
});

it("RPC 回包发送失败时保留请求号，只记录首次不可写边沿", async () => {
  const requests = new Emitter<VSBuffer>();
  const responses = new Emitter<VSBuffer>();
  const failure = vi.fn();
  const sendError = Object.assign(new Error("private socket detail"), { code: "EPIPE" });
  let writable = true;
  const client = new ChannelClient({
    send: (frame) => requests.fire(frame),
    onMessage: responses.event,
  });
  const server = new ChannelServer(
    {
      onMessage: requests.event,
      send: (frame) => {
        if (!writable) throw sendError;
        responses.fire(frame);
      },
    },
    "server",
    undefined,
    false,
    failure,
  );
  server.registerChannel("echo", {
    call: async <T>(_context: string, _name: string, value: unknown) => value as T,
    listen: () => RpcEvent.None,
  });
  try {
    const channel = client.getChannel("echo");
    writable = false;
    const pending = [channel.call("echo"), channel.call("echo")];
    const closed = Promise.allSettled(pending);
    await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "send",
        requestId: 0,
        error: sendError,
      }),
    );
    writable = true;
    await expect(channel.call("echo", "ready")).resolves.toBe("ready");
    client.dispose();
    await closed;
    expect(failure).toHaveBeenCalledTimes(1);
  } finally {
    client.dispose();
    server.dispose();
    requests.dispose();
    responses.dispose();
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
