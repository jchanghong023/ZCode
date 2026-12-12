import { ChannelClient, Emitter, SocketProtocol, VSBuffer } from "@zcode/rpc";

type NativeEvent =
  | { id: number; type: "open" }
  | { id: number; type: "error"; message: string }
  | { id: number; type: "close"; reason: string };

interface AndroidBridge {
  postMessage(data: string | ArrayBuffer): void;
  onmessage: ((event: MessageEvent<string | ArrayBuffer>) => void) | null;
}

const sockets = new Map<number, (event: NativeEvent | Uint8Array) => void>();
const frameHeaderBytes = 4;
let nextId = 1;
let activeBridge: AndroidBridge | undefined;

// 只有原生网络层整理过的诊断可以原样显示；WebSocket close reason 可能是服务端原文。
export class NativeConnectionError extends Error {}

function getBridge(): AndroidBridge {
  const bridge = (window as Window & { zcodeAndroid?: AndroidBridge }).zcodeAndroid;
  if (!bridge) throw new Error("Android WebSocket bridge is unavailable");
  if (bridge === activeBridge) return bridge;

  bridge.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer && data.byteLength >= frameHeaderBytes) {
      const id = new DataView(data).getUint32(0);
      sockets.get(id)?.(new Uint8Array(data, frameHeaderBytes));
      return;
    }
    if (typeof data === "string") {
      const event = JSON.parse(data) as NativeEvent;
      sockets.get(event.id)?.(event);
    }
  };
  activeBridge = bridge;
  return bridge;
}

export function connectNativeChannel(
  url: string,
  signal: AbortSignal,
  onDisconnect?: () => void,
): Promise<ChannelClient> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const bridge = getBridge();
    const id = nextId++ >>> 0;
    const data = new Emitter<VSBuffer>();
    const closed = new Emitter<void>();
    let protocol: SocketProtocol | undefined;
    let opened = false;
    let finished = false;

    function finish(error: Error, cancelNative: boolean) {
      if (finished) return;
      finished = true;
      sockets.delete(id);
      signal.removeEventListener("abort", abort);
      if (cancelNative) bridge.postMessage(JSON.stringify({ type: "close", id }));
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
        const frame = new ArrayBuffer(frameHeaderBytes + buffer.byteLength);
        new DataView(frame).setUint32(0, id);
        new Uint8Array(frame, frameHeaderBytes).set(buffer.buffer);
        bridge.postMessage(frame);
      },
      end: abort,
      dispose: abort,
      drain: () => Promise.resolve(),
    };

    sockets.set(id, (event) => {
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
      } else {
        finish(new Error(event.reason || "Chat connection closed"), false);
      }
    });
    signal.addEventListener("abort", abort, { once: true });
    try {
      bridge.postMessage(JSON.stringify({ type: "connect", id, url }));
    } catch {
      finish(new Error("Android WebSocket bridge could not connect"), false);
    }
  });
}
