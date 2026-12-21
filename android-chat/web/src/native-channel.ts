import type { WebSocketConnectionCloseEvent } from "@zcode/client";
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
  | { id: number; type: "external-opened" }
  | { id: number; type: "error"; message: string }
  | ({ id: number; type: "close" } & WebSocketConnectionCloseEvent)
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

export const completionReminderModes = ["ring", "vibrate", "notification"] as const;
export const completionReminderDurations = [15, 30, 60, 120] as const;

export interface CompletionReminderPreferences {
  mode: (typeof completionReminderModes)[number];
  autoStop: boolean;
  seconds: (typeof completionReminderDurations)[number];
}

export interface CompletionReminderState extends CompletionReminderPreferences {
  serverKey: string | null;
  foreground: boolean;
  activeSessionId: string | null;
  activeEventId: string | null;
  completedSessionId: string | null;
  completedEventId: string | null;
}

type CompletionReminderMessage =
  | { type: "completion-reminder.scope"; serverKey: string | null }
  | { type: "completion-reminder.get" }
  | ({ type: "completion-reminder.set" } & Partial<CompletionReminderPreferences>)
  | { type: "completion-reminder.stop"; serverKey: string; eventId: string };

export function sendCompletionReminder(message: CompletionReminderMessage) {
  const host = window as AndroidWindow;
  if (host.zcodeAndroid || host.zcodeAndroidText) getMessageSender()(JSON.stringify(message));
}

export function onCompletionReminderState(receive: (state: CompletionReminderState) => void) {
  function listener(event: Event) {
    receive((event as CustomEvent<CompletionReminderState>).detail);
  }
  window.addEventListener("completion-reminder.state", listener);
  return () => window.removeEventListener("completion-reminder.state", listener);
}

// 临时原生监听只占用连接生命周期内 ChannelClient 从 0 递增不会用到的编号。
const nativeTurnRequest = 0x7fff_ffff;
function rpcHeader(...fields: (string | number)[]) {
  const writer = new BufferWriter();
  serialize(writer, fields);
  return Array.from(writer.buffer.buffer);
}

async function requestNativeAction(
  action: { type: "copy"; text: string } | { type: "open-external"; url: string },
  success: "copied" | "external-opened",
  failure: string,
): Promise<void> {
  const send = getMessageSender();
  const id = nextId++ >>> 0;
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      receivers.delete(id);
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new NativeConnectionError(failure));
    }, 4_000);
    receivers.set(id, (event) => {
      if (event instanceof Uint8Array) return;
      cleanup();
      if (event.type === success) resolve();
      else reject(new NativeConnectionError(failure));
    });
    try {
      send(JSON.stringify({ ...action, id }));
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function writeNativeClipboard(text: string): Promise<void> {
  return requestNativeAction({ type: "copy", text }, "copied", "无法写入系统剪贴板。");
}

export function openNativeExternalLink(url: string): Promise<void> {
  return requestNativeAction(
    { type: "open-external", url },
    "external-opened",
    "无法打开外部链接。",
  );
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
  onDisconnect?: (event: WebSocketConnectionCloseEvent) => void,
  serverKey?: string,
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

    function finish(error: Error, cancelNative: boolean, close?: WebSocketConnectionCloseEvent) {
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
      // 原生桥的 onClosed 已携带完整关闭事件。无关闭帧的网络故障按 WebSocket 异常断开处理，
      // 避免诊断回调读到空事件而中断重连。
      if (!signal.aborted) onDisconnect?.(close ?? { code: 1006, reason: "", wasClean: false });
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
        // 只登记回执与回合事件的 RPC 头；重连可复用只读订阅和握手，不能重发输入。
        const reader = new BufferReader(buffer.slice(13));
        const [kind, requestId, channel, event] = deserialize(reader);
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
          kind === 100 &&
          channel === "zcode-agent" &&
          event === "sendConversationCommandV4"
        ) {
          const [{ envelope }] = deserialize(reader);
          if (
            envelope.type === "sendText" ||
            (envelope.type === "createSession" && envelope.payload.firstInput)
          ) {
            send(
              JSON.stringify({
                id,
                type: "turn-input",
                commandId: envelope.commandId,
                sessionId: envelope.sessionId,
                success: rpcHeader(201, requestId),
                errors: [rpcHeader(202, requestId), rpcHeader(203, requestId)],
                eventHeader: rpcHeader(204, nativeTurnRequest),
                listenHeader: rpcHeader(102, nativeTurnRequest, channel, "onDynamicChatTurnState"),
                disposeHeader: [...rpcHeader(103, nativeTurnRequest), 0],
                directLan,
                handshake,
              }),
            );
          }
        } else if (
          kind === 102 &&
          channel === "zcode-agent" &&
          event === "onDynamicChatTurnState"
        ) {
          turnListener = requestId;
          send(
            JSON.stringify({
              id,
              type: "turn-listen",
              sessionId: deserialize(reader),
              header: rpcHeader(204, requestId),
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
        const { code, reason, wasClean } = event;
        finish(new Error(reason || "Chat connection closed"), false, { code, reason, wasClean });
      }
    });
    signal.addEventListener("abort", abort, { once: true });
    try {
      send(JSON.stringify({ type: "connect", id, url, directLan, serverKey }));
    } catch {
      finish(new Error("Android WebSocket bridge could not connect"), false);
    }
  });
}
