import type { ChatTurnState } from "@zcode/client/agent";
import {
  BufferReader,
  BufferWriter,
  ChannelClient,
  deserialize,
  Emitter,
  serialize,
  SocketProtocol,
  VSBuffer,
} from "@zcode/rpc";

type NativeEvent =
  | { id: number; type: "open" }
  | { id: number; type: "copied" }
  | { id: number; type: "error"; message: string }
  | { id: number; type: "close"; reason: string }
  | { id: number; type: "discovered"; servers: LanServer[] };

export interface LanServer {
  id: string;
  name: string;
  address: string;
}

interface AndroidBridge {
  postMessage(data: string | ArrayBuffer): void;
  onmessage: ((event: MessageEvent<string | ArrayBuffer>) => void) | null;
}

interface AndroidWindow extends Window {
  zcodeAndroid?: AndroidBridge;
  zcodeAndroidText?: { postMessage(data: string): void };
  zcodeAndroidReceive?: (data: string) => void;
}

const receivers = new Map<number, (event: NativeEvent | Uint8Array) => void>();
const frameHeaderBytes = 4;
const textFramePrefix = "~";
let nextId = 1;
let sendNativeMessage: ((data: string | ArrayBuffer) => void) | undefined;

// 只有原生网络层整理过的诊断可以原样显示；WebSocket close reason 可能是服务端原文。
export class NativeConnectionError extends Error {}

function receiveNativeMessage(data: string | ArrayBuffer) {
  if (typeof data === "string") {
    if (!data.startsWith(textFramePrefix)) {
      const event = JSON.parse(data) as NativeEvent;
      receivers.get(event.id)?.(event);
      return;
    }
    // 兼容桥的大帧逐字符迭代和回调成本高；atob 每个码元恰好对应一个字节。
    const binary = atob(data.slice(1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    data = bytes.buffer;
  }
  if (data.byteLength >= frameHeaderBytes) {
    const id = new DataView(data).getUint32(0);
    receivers.get(id)?.(new Uint8Array(data, frameHeaderBytes));
  }
}

function encodeTextFrame(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  const chunkSize = 8192;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return textFramePrefix + btoa(binary);
}

function getMessageSender() {
  if (sendNativeMessage) return sendNativeMessage;
  const host = window as AndroidWindow;
  const bridge = host.zcodeAndroid;
  const textBridge = host.zcodeAndroidText;
  if (bridge) {
    bridge.onmessage = ({ data }) => receiveNativeMessage(data);
    sendNativeMessage = (data) => bridge.postMessage(data);
  } else if (textBridge) {
    host.zcodeAndroidReceive = receiveNativeMessage;
    sendNativeMessage = (data) =>
      textBridge.postMessage(typeof data === "string" ? data : encodeTextFrame(data));
  } else {
    throw new Error("Android WebSocket bridge is unavailable");
  }
  return sendNativeMessage;
}

export function reportTurnState(value: ChatTurnState | null, newlyCreated = false) {
  // 正常回合由原生层直接接收。解锁后不能把 WebView 积压的 busy/completed 再播放一遍。
  if (value && !(newlyCreated && value.state === "completed")) return;
  getMessageSender()(JSON.stringify({ id: 0, type: "turn-state", newlyCreated, ...value }));
}

export async function writeNativeClipboard(text: string): Promise<void> {
  const send = getMessageSender();
  const id = nextId++ >>> 0;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      receivers.delete(id);
      reject(new NativeConnectionError("未收到剪贴板写入结果。"));
    }, 4_000);
    receivers.set(id, (event) => {
      if (event instanceof Uint8Array) return;
      clearTimeout(timer);
      receivers.delete(id);
      if (event.type === "copied") resolve();
      else reject(new NativeConnectionError("无法写入系统剪贴板。"));
    });
    try {
      send(JSON.stringify({ type: "copy", id, text }));
    } catch (error) {
      clearTimeout(timer);
      receivers.delete(id);
      reject(error);
    }
  });
}

export async function discoverLanServers(signal: AbortSignal): Promise<LanServer[]> {
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
  lifetime.throwIfAborted();
  const send = getMessageSender();
  const id = nextId++ >>> 0;
  return new Promise((resolve, reject) => {
    function cleanup() {
      receivers.delete(id);
      lifetime.removeEventListener("abort", abort);
    }
    function abort() {
      cleanup();
      send(JSON.stringify({ type: "cancel-discovery", id }));
      reject(lifetime.reason);
    }
    receivers.set(id, (event) => {
      if (event instanceof Uint8Array) return;
      cleanup();
      if (event.type === "discovered") resolve(event.servers);
      else if (event.type === "error") reject(new NativeConnectionError(event.message));
      else reject(new Error("Unexpected discovery message"));
    });
    lifetime.addEventListener("abort", abort, { once: true });
    try {
      send(JSON.stringify({ type: "discover", id }));
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function connectNativeChannel(
  url: string,
  directLan: boolean,
  signal: AbortSignal,
  onDisconnect?: () => void,
): Promise<ChannelClient> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const send = getMessageSender();
    const id = nextId++ >>> 0;
    const data = new Emitter<VSBuffer>();
    const closed = new Emitter<void>();
    let protocol: SocketProtocol | undefined;
    let turnListener: number | undefined;
    // 仅保留当前连接的两条握手请求。断网时 WebView 可能被冻结，原生层只能恢复只读订阅。
    const handshake: { request: number[]; success: number[] }[] = [];
    let opened = false;
    let finished = false;

    function finish(error: Error, cancelNative: boolean) {
      if (finished) return;
      finished = true;
      receivers.delete(id);
      signal.removeEventListener("abort", abort);
      if (cancelNative) send(JSON.stringify({ type: "close", id }));
      closed.fire();
      protocol?.dispose();
      data.dispose();
      closed.dispose();
      reject(error);
      if (!signal.aborted) onDisconnect?.();
    }

    function abort() {
      finish(new Error("Chat connection was cancelled"), true);
    }

    const socket = {
      onData: data.event,
      onClose: closed.event,
      onEnd: closed.event,
      write(buffer: VSBuffer) {
        if (!opened || finished) throw new Error("Android WebSocket is not open");
        // SocketProtocol 的 13 字节头之后是 Channel RPC 头；只登记当前回合的 EventFire，
        // 事件编号由真实 ChannelClient 分配，不能缓存或重发其他 RPC（尤其是写命令）。
        const [kind, requestId, channel, event] = deserialize(new BufferReader(buffer.slice(13)));
        if (
          kind === 100 &&
          channel === "zcode-agent" &&
          event === ["helloConversationV4", "initializeConversationV4"][handshake.length]
        ) {
          const success = new BufferWriter();
          serialize(success, [201, requestId]);
          handshake.push({
            request: Array.from(buffer.buffer),
            success: Array.from(success.buffer.buffer),
          });
        } else if (
          kind === 102 &&
          channel === "zcode-agent" &&
          event === "onDynamicChatTurnState"
        ) {
          turnListener = requestId;
          const writer = new BufferWriter();
          serialize(writer, [204, requestId]);
          const header = Array.from(writer.buffer.buffer);
          send(
            JSON.stringify({
              id,
              type: "turn-listen",
              header,
              directLan,
              handshake,
              listen: Array.from(buffer.buffer),
            }),
          );
        } else if (kind === 103 && requestId === turnListener) {
          turnListener = undefined;
          send(JSON.stringify({ id, type: "turn-dispose" }));
        }
        const frame = new ArrayBuffer(frameHeaderBytes + buffer.byteLength);
        new DataView(frame).setUint32(0, id);
        new Uint8Array(frame, frameHeaderBytes).set(buffer.buffer);
        send(frame);
      },
      end: abort,
      dispose: abort,
      drain: () => Promise.resolve(),
    };

    receivers.set(id, (event) => {
      if (event instanceof Uint8Array) {
        data.fire(VSBuffer.wrap(event));
      } else if (event.type === "open") {
        opened = true;
        protocol = new SocketProtocol(socket);
        const client = new ChannelClient(protocol);
        client.onDidClose((error) => finish(error, true));
        client.onDidInitialize(() => resolve(client));
      } else if (event.type === "error") {
        finish(new NativeConnectionError(event.message), false);
      } else if (event.type === "close") {
        finish(new Error(event.reason || "Chat connection closed"), false);
      }
    });
    signal.addEventListener("abort", abort, { once: true });
    try {
      send(JSON.stringify({ type: "connect", id, url, directLan }));
    } catch {
      finish(new Error("Android WebSocket bridge could not connect"), false);
    }
  });
}
