import { ChannelServer, Emitter, Event, SocketProtocol, VSBuffer } from "@zcode/rpc";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

// 使用真正的 ChannelServer 编解码请求。宿主只在外层加减连接编号，不替业务生成回执。
async function bridge(textOnly = false) {
  const controls: Array<{ id: number; type: string; handshake?: unknown[] }> = [];
  const frames = new Emitter<VSBuffer>();
  const postMessage = vi.fn((message: string | ArrayBuffer) => {
    if (typeof message === "string" && !message.startsWith("~")) {
      controls.push(JSON.parse(message));
      return;
    }
    const bytes =
      typeof message === "string"
        ? Buffer.from(message.slice(1), "base64")
        : new Uint8Array(message);
    const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
    if (id !== controls[0]?.id) throw new Error("wrong connection");
    frames.fire(VSBuffer.wrap(bytes.subarray(4)));
  });
  const binary = {
    postMessage,
    onmessage: null as ((event: { data: string | ArrayBuffer }) => void) | null,
  };
  const host: {
    zcodeAndroid?: typeof binary;
    zcodeAndroidText?: { postMessage(message: string): void };
    zcodeAndroidReceive?: (message: string) => void;
  } = textOnly ? { zcodeAndroidText: { postMessage } } : { zcodeAndroid: binary };
  vi.stubGlobal("window", host);
  function deliver(message: string | ArrayBuffer) {
    if (!textOnly) binary.onmessage!({ data: message });
    else {
      host.zcodeAndroidReceive!(
        typeof message === "string" ? message : `~${Buffer.from(message).toString("base64")}`,
      );
    }
  }
  function reply(index: number, type: string, fields: object = {}) {
    deliver(JSON.stringify({ id: controls[index]!.id, type, ...fields }));
  }
  function attachServer() {
    const protocol = new SocketProtocol({
      onData: frames.event,
      onClose: Event.None,
      onEnd: Event.None,
      write(payload) {
        const frame = new ArrayBuffer(4 + payload.byteLength);
        new DataView(frame).setUint32(0, controls[0]!.id);
        new Uint8Array(frame, 4).set(payload.buffer);
        deliver(frame);
      },
      async drain() {},
      end: () => frames.dispose(),
      dispose: () => frames.dispose(),
    });
    const server = new ChannelServer(protocol, "browser");
    const received: unknown[] = [];
    const updates = new Emitter<string>();
    server.registerChannel("zcode-agent", {
      async call<T>(_ctx: string, name: string, args: unknown) {
        received.push({ name, args });
        return { received: received.length } as T;
      },
      listen: <T>() => updates.event as Event<T>,
    });
    onTestFinished(() => {
      server.dispose();
      protocol.dispose();
      updates.dispose();
    });
    return { received, updates };
  }
  return {
    ...(await import("../../../android-chat/web/src/native-channel.js")),
    controls,
    reply,
    attachServer,
    postMessage,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([false, true])(
  "桥接连接按编号隔离；只登记握手和订阅，不把正文写入重连元数据（文本桥 %s）",
  async (textOnly) => {
    const b = await bridge(textOnly);
    const controller = new AbortController();
    const disconnected = vi.fn();
    const pending = b.connectNativeChannel(
      "ws://example.test/chat",
      true,
      controller.signal,
      disconnected,
    );
    b.reply(0, "open");
    const { received, updates } = b.attachServer();
    const client = await pending;
    const channel = client.getChannel("zcode-agent");
    await channel.call("helloConversationV4", []);
    await channel.call("initializeConversationV4", []);
    const observed: string[] = [];
    const subscription = channel.listen<string>(
      "onDynamicChatTurnState",
      "s-1",
    )((state) => observed.push(state));
    updates.fire("started");
    const body = "不应在重连时重发".repeat(1500);
    const input = [
      {
        envelope: { type: "sendText", sessionId: "s-1", commandId: "c-1", payload: { text: body } },
      },
    ];
    await expect(channel.call("sendConversationCommandV4", input)).resolves.toEqual({
      received: 3,
    });
    expect(received[2]).toEqual({ name: "sendConversationCommandV4", args: input });
    expect(b.controls[1]).toMatchObject({ type: "turn-listen", sessionId: "s-1", directLan: true });
    expect(b.controls[2]).toMatchObject({ type: "turn-input", commandId: "c-1", sessionId: "s-1" });
    expect(b.controls[2]!.handshake).toHaveLength(2);
    expect(JSON.stringify(b.controls)).not.toContain("不应在重连时重发");
    await channel.call("sendConversationCommandV4", [
      { envelope: { type: "createSession", payload: {} } },
    ]);
    subscription.dispose();
    updates.fire("finished");
    expect(observed).toEqual(["started"]);
    controller.abort();
    b.reply(0, "close");
    expect(b.controls.map((m) => m.type)).toEqual([
      "connect",
      "turn-listen",
      "turn-input",
      "turn-dispose",
      "close",
    ]);
    expect(disconnected).not.toHaveBeenCalled();
  },
);

it("并发剪贴板和外链请求分别结算，外部失败不显示原生错误详情", async () => {
  const b = await bridge();
  const copy = b.writeNativeClipboard("复制内容");
  const open = b.openNativeExternalLink("https://example.test");
  b.reply(1, "external-opened");
  b.reply(0, "error", { message: "private detail" });
  await expect(copy).rejects.toThrow("无法写入系统剪贴板。");
  await open;
  expect(b.controls).toMatchObject([
    { type: "copy", text: "复制内容" },
    { type: "open-external", url: "https://example.test" },
  ]);
});

it("操作超时后旧回执不能完成下一次请求", async () => {
  const b = await bridge();
  vi.useFakeTimers();
  const timedOut = expect(b.openNativeExternalLink("https://example.test")).rejects.toThrow(
    "无法打开外部链接。",
  );
  await vi.advanceTimersByTimeAsync(4000);
  await timedOut;
  const copy = b.writeNativeClipboard("second");
  b.reply(0, "error");
  b.reply(1, "copied");
  await copy;
  expect(vi.getTimerCount()).toBe(0);
});

it("搜索取消只终止本轮；迟到结果不能覆盖新列表", async () => {
  const b = await bridge();
  const controller = new AbortController();
  const pending = b.discoverLanServers(controller.signal);
  controller.abort(new Error("切换网络"));
  await expect(pending).rejects.toThrow("切换网络");
  expect(b.controls[1]).toEqual({ type: "cancel-discovery", id: b.controls[0]!.id });
  await expect(b.discoverLanServers(controller.signal)).rejects.toThrow("切换网络");
  const next = b.discoverLanServers(new AbortController().signal);
  b.reply(0, "discovered", { servers: [] });
  const servers = [{ id: "new", name: "测试", address: "host.test" }];
  b.reply(2, "discovered", { servers });
  await expect(next).resolves.toEqual(servers);
});

it("原生连接错误、普通断开和主动取消反馈不同，迟到通知不重复断开", async () => {
  const b = await bridge();
  const controller = new AbortController();
  const closed = vi.fn();
  const connect = () => b.connectNativeChannel("ws://host.test", false, controller.signal, closed);
  const refused = connect();
  b.reply(0, "error", { message: "网络不可用" });
  b.reply(0, "close");
  await expect(refused).rejects.toBeInstanceOf(b.NativeConnectionError);
  const dropped = connect();
  b.reply(1, "close", { code: 1000, reason: "", wasClean: true });
  await expect(dropped).rejects.toThrow("Chat connection closed");
  const cancelled = connect();
  controller.abort();
  await expect(cancelled).rejects.toThrow("cancelled");
  expect(closed.mock.calls).toEqual([
    [{ code: 1006, reason: "", wasClean: false }],
    [{ code: 1000, reason: "", wasClean: true }],
  ]);
  expect(b.controls[3]).toEqual({ type: "close", id: b.controls[2]!.id });
});
