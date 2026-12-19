import {
  ChannelClient,
  ChannelServer,
  Emitter,
  type IMessagePassingProtocol,
  type RpcServerFailure,
  type VSBuffer,
} from "../../../packages/rpc/src/index.js";

/** 一对内存协议：send 同步投递给对端；disconnect 只终结对端（模拟对端 socket 关闭）。 */
export class LinkedProtocol implements IMessagePassingProtocol {
  readonly onMessageEmitter = new Emitter<VSBuffer>();
  readonly onCloseEmitter = new Emitter<void>();
  readonly onMessage = this.onMessageEmitter.event;
  readonly onClose = this.onCloseEmitter.event;
  peer: LinkedProtocol | undefined;
  disconnectCalls = 0;
  sentFrames: VSBuffer[] = [];

  send(buffer: VSBuffer): void {
    this.sentFrames.push(buffer);
    this.peer?.onMessageEmitter.fire(buffer);
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.peer?.onCloseEmitter.fire();
  }

  fireClose(): void {
    this.onCloseEmitter.fire();
  }

  disposeEmitters(): void {
    this.onMessageEmitter.dispose();
    this.onCloseEmitter.dispose();
  }
}

export function linkedProtocolPair(): [LinkedProtocol, LinkedProtocol] {
  const a = new LinkedProtocol();
  const b = new LinkedProtocol();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

export interface MemoryRpcOptions {
  timeoutDelay?: number;
  deferInit?: boolean;
  context?: string;
  onServerFailure?: (failure: RpcServerFailure) => void;
  clientProtocol?: LinkedProtocol;
  serverProtocol?: LinkedProtocol;
}

export interface MemoryRpc {
  client: ChannelClient;
  server: ChannelServer<string>;
  clientProtocol: LinkedProtocol;
  serverProtocol: LinkedProtocol;
  dispose(): void;
}

export function createMemoryRpc(options: MemoryRpcOptions = {}): MemoryRpc {
  const [clientProtocol, serverProtocol] =
    options.clientProtocol && options.serverProtocol
      ? [options.clientProtocol, options.serverProtocol]
      : linkedProtocolPair();
  const client = new ChannelClient(clientProtocol);
  const server = new ChannelServer(
    serverProtocol,
    options.context ?? "server-context",
    options.timeoutDelay ?? 1000,
    options.deferInit ?? false,
    options.onServerFailure,
  );
  return {
    client,
    server,
    clientProtocol,
    serverProtocol,
    dispose() {
      client.dispose();
      server.dispose();
      clientProtocol.disposeEmitters();
      serverProtocol.disposeEmitters();
    },
  };
}
