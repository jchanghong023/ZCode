import { VSBuffer } from "./buffer.js";
import { CancellationToken, Event, Emitter, type IDisposable } from "./foundation.js";
import { BufferReader, BufferWriter, deserialize, serialize } from "./serialization.js";
import type { IMessagePassingProtocol } from "./protocol.js";
import {
  type IChannel,
  type IChannelClient,
  type IHandler,
  type IRawResponse,
  RequestType,
  ResponseType,
} from "./channels.shared.js";

enum State {
  Uninitialized,
  Idle,
}

/** Initialize 等待上限：半开连接不能让请求永久挂在 Uninitialized 队列（P0-1）。 */
const INITIALIZE_TIMEOUT_MS = 15_000;

export class ChannelClient implements IChannelClient, IDisposable {
  private state = State.Uninitialized;
  private isDisposed = false;
  private activeRequests = new Set<IDisposable>();
  private handlers = new Map<number, IHandler>();
  // Promise 请求和事件监听共用 handlers，但只有前者需要在连接终结时 reject。
  // 单独维护 reject map，避免 dispose 把事件订阅误当成挂起的 RPC 请求。
  private pendingRejections = new Map<number, (error: Error) => void>();
  private lastRequestId = 0;
  private protocolListener: IDisposable | null;
  private protocolCloseListener: IDisposable | null = null;
  private initializeTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly _onDidInitialize = new Emitter<void>();
  readonly onDidInitialize = this._onDidInitialize.event;

  private readonly _onDidClose = new Emitter<Error>();
  /** 连接终结（协议错误、传输关闭、Initialize 超时或本地 dispose）通知。 */
  readonly onDidClose = this._onDidClose.event;

  constructor(private protocol: IMessagePassingProtocol) {
    this.protocolListener = this.protocol.onMessage((msg) => this.onBuffer(msg));
    // 修复原因（P0-1）：传输关闭必须 fail-closed 所有 pending 请求并终结事件订阅，
    // 否则断线后 in-flight Promise 永不 settle、事件流永久静默。
    if (this.protocol.onClose) {
      this.protocolCloseListener = this.protocol.onClose(() => {
        const error = new Error("RPC transport closed");
        error.name = "ConnectionClosed";
        this.dispose(error);
      });
    }
    this.initializeTimer = setTimeout(() => {
      if (this.state === State.Uninitialized && !this.isDisposed) {
        const error = new Error(`RPC Initialize timed out after ${INITIALIZE_TIMEOUT_MS}ms`);
        error.name = "ConnectionClosed";
        this.dispose(error);
      }
    }, INITIALIZE_TIMEOUT_MS);
  }

  getChannel<T extends IChannel>(channelName: string): T {
    return {
      call: (command: string, arg?: any, cancellationToken?: CancellationToken) => {
        if (this.isDisposed) {
          return Promise.reject(new Error("ChannelClient is disposed"));
        }
        return this.requestPromise(channelName, command, arg, cancellationToken);
      },
      listen: (event: string, arg?: any) => {
        if (this.isDisposed) {
          return Event.None;
        }
        return this.requestEvent(channelName, event, arg);
      },
    } as T;
  }

  private requestPromise(
    channelName: string,
    name: string,
    arg?: any,
    cancellationToken = CancellationToken.None,
  ): Promise<any> {
    const id = this.lastRequestId++;

    if (cancellationToken.isCancellationRequested) {
      return Promise.reject(new Error("Cancelled"));
    }

    let disposable: IDisposable | undefined;
    const result = new Promise<any>((resolve, reject) => {
      this.pendingRejections.set(id, reject);
      const doRequest = () => {
        // dispose/cancel 可能发生在 Initialize 之前；此时不能再把已经 rejected
        // 的请求发送到新连接或已终结的传输上。
        if (this.isDisposed || !this.pendingRejections.has(id)) {
          return;
        }

        const handler: IHandler = (response) => {
          switch (response.type) {
            case ResponseType.PromiseSuccess:
              this.handlers.delete(id);
              this.pendingRejections.delete(id);
              resolve(response.data);
              return;
            case ResponseType.PromiseError: {
              const error = new Error(response.data.message) as Error & Record<string, unknown>;
              error.name = response.data.name;
              if (response.data.stack) {
                error.stack = response.data.stack.join("\n");
              }
              const passthroughKeys = [
                "code",
                "kind",
                "status",
                "retryAfterMs",
                "data",
                "detail",
                "details",
                "taskId",
                "traceId",
                "retryable",
                "profileId",
              ] as const;
              for (const key of passthroughKeys) {
                const value = response.data[key];
                if (value !== undefined) {
                  error[key] = value;
                }
              }
              // 错误响应无法解析时，仍要由连接终结路径拒绝这个请求。
              this.handlers.delete(id);
              this.pendingRejections.delete(id);
              reject(error);
              return;
            }
            case ResponseType.PromiseErrorObj:
              this.handlers.delete(id);
              this.pendingRejections.delete(id);
              reject(response.data);
              return;
          }
        };

        this.handlers.set(id, handler);
        this.sendRequest(RequestType.Promise, id, channelName, name, arg);
      };

      if (this.state === State.Idle) {
        doRequest();
      } else {
        this.whenInitialized().then(doRequest);
      }

      disposable = cancellationToken.onCancellationRequested(() => {
        if (!this.pendingRejections.has(id)) {
          return;
        }
        this.pendingRejections.delete(id);
        // Initialize 前取消的请求尚未发送，不需要通知服务端。
        if (this.handlers.delete(id)) {
          this.sendCancelOrDispose(RequestType.PromiseCancel, id);
        }
        reject(new Error("Cancelled"));
      });
      this.activeRequests.add(disposable);
    });

    return result.finally(() => {
      disposable?.dispose();
      if (disposable) {
        this.activeRequests.delete(disposable);
      }
    });
  }

  private requestEvent(channelName: string, name: string, arg?: any): Event<any> {
    let requestId: number | undefined;
    let waitingForInitialize: IDisposable | undefined;
    const doRequest = () => {
      if (this.isDisposed) return;
      const id = this.lastRequestId++;
      requestId = id;
      this.handlers.set(id, (response) => {
        if (response.type === ResponseType.EventFire) {
          emitter.fire(response.data);
        } else if (response.type === ResponseType.EventError) {
          // 订阅失败必须结束其监听器，不能把错误对象写入正常事件流。
          requestId = undefined;
          this.handlers.delete(id);
          this.activeRequests.delete(emitter);
          emitter.dispose();
          const error = new Error(response.data.message);
          error.name = response.data.name;
          if (response.data.stack) error.stack = response.data.stack.join("\n");
          console.error(`RPC event subscription failed: ${channelName}.${name}`, error);
        }
      });
      this.sendRequest(RequestType.EventListen, id, channelName, name, arg);
    };

    const emitter = new Emitter<any>({
      onWillAddFirstListener: () => {
        if (this.isDisposed) return;
        this.activeRequests.add(emitter);
        if (this.state === State.Idle) {
          doRequest();
        } else {
          const listener = Event.once(this.onDidInitialize)(() => {
            queueMicrotask(() => {
              // 等待初始化时若已退订，不能在连接就绪后建立旧订阅或覆盖后来的订阅。
              if (waitingForInitialize !== listener) return;
              waitingForInitialize = undefined;
              doRequest();
            });
          });
          waitingForInitialize = listener;
        }
      },
      onDidRemoveLastListener: () => {
        this.activeRequests.delete(emitter);
        waitingForInitialize?.dispose();
        waitingForInitialize = undefined;
        const id = requestId;
        requestId = undefined;
        if (id === undefined) return;
        this.handlers.delete(id);
        if (!this.isDisposed) {
          this.sendCancelOrDispose(RequestType.EventDispose, id);
        }
      },
    });

    return emitter.event;
  }

  private sendRequest(
    type: RequestType,
    id: number,
    channelName: string,
    name: string,
    arg?: any,
  ): void {
    const writer = new BufferWriter();
    serialize(writer, [type, id, channelName, name]);
    serialize(writer, arg);
    try {
      this.protocol.send(writer.buffer);
    } catch (error) {
      // 修复原因（P0-1）：发送失败（序列化异常或传输已关闭）原来被静默吞掉，
      // 请求永久挂起。Promise 请求必须立即 fail-closed；事件订阅终结其 emitter。
      const reject = this.pendingRejections.get(id);
      if (reject) {
        this.pendingRejections.delete(id);
        this.handlers.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const handler = this.handlers.get(id);
      if (handler) {
        this.handlers.delete(id);
        handler({
          type: ResponseType.EventError,
          id,
          data: {
            message: error instanceof Error ? error.message : String(error),
            name: error instanceof Error ? error.name : "Error",
            stack: undefined,
          },
        });
      }
    }
  }

  private sendCancelOrDispose(
    type: RequestType.PromiseCancel | RequestType.EventDispose,
    id: number,
  ): void {
    const writer = new BufferWriter();
    serialize(writer, [type, id]);
    serialize(writer, undefined);
    try {
      this.protocol.send(writer.buffer);
    } catch {
      /* noop */
    }
  }

  private onBuffer(message: VSBuffer): void {
    try {
      // 双向共用 transport：先读消息头，本端不重复解码反向 ChannelServer 的请求体。
      const reader = new BufferReader(message);
      const header = deserialize(reader);
      if (!Array.isArray(header)) throw new Error("Invalid RPC header");
      const [type, id] = header;
      if (type !== ResponseType.Initialize && (!Number.isSafeInteger(id) || id < 0))
        throw new Error("Invalid RPC message id");

      switch (type) {
        case RequestType.Promise:
        case RequestType.EventListen:
          if (header.length !== 4 || typeof header[2] !== "string" || typeof header[3] !== "string")
            throw new Error("Invalid RPC request header");
          return;
        case RequestType.PromiseCancel:
        case RequestType.EventDispose:
          if (header.length !== 2) throw new Error("Invalid RPC cancellation header");
          return;
        case ResponseType.Initialize:
          if (header.length !== 1 || deserialize(reader) !== undefined || reader.remaining !== 0)
            throw new Error("Invalid RPC Initialize response");
          this.onResponse({ type });
          return;
        case ResponseType.PromiseSuccess:
        case ResponseType.PromiseError:
        case ResponseType.EventFire:
        case ResponseType.EventError:
        case ResponseType.PromiseErrorObj: {
          if (header.length !== 2) throw new Error("Invalid RPC response header");
          const data = deserialize(reader);
          if (reader.remaining !== 0) throw new Error("Trailing bytes in RPC response");
          if (
            (type === ResponseType.PromiseError || type === ResponseType.EventError) &&
            (data == null ||
              typeof data.message !== "string" ||
              typeof data.name !== "string" ||
              (data.stack !== undefined &&
                (!Array.isArray(data.stack) ||
                  data.stack.some((entry: unknown) => typeof entry !== "string"))))
          )
            throw new Error("Invalid RPC error response");
          this.onResponse({ type, id, data });
          return;
        }
        default:
          throw new Error("Unknown RPC message type");
      }
    } catch (cause) {
      // 解码异常若逃到 Emitter 会被吞掉，已发及排队请求都可能永远等待。
      // 先以协议错误终结客户端，再关传输，避免同步 close 把原因改成普通断线。
      const error = new Error("Invalid RPC frame", { cause });
      error.name = "ProtocolError";
      try {
        this.dispose(error);
      } finally {
        this.protocol.disconnect?.();
      }
    }
  }

  private onResponse(response: IRawResponse): void {
    if (response.type === ResponseType.Initialize) {
      this.state = State.Idle;
      if (this.initializeTimer) {
        clearTimeout(this.initializeTimer);
        this.initializeTimer = null;
      }
      this._onDidInitialize.fire();
      return;
    }

    this.handlers.get(response.id)?.(response);
  }

  private whenInitialized(): Promise<void> {
    if (this.state === State.Idle) {
      return Promise.resolve();
    }
    return Event.toPromise(this.onDidInitialize);
  }

  dispose(reason?: Error): void {
    if (this.isDisposed) {
      return;
    }
    this.isDisposed = true;
    if (this.initializeTimer) {
      clearTimeout(this.initializeTimer);
      this.initializeTimer = null;
    }
    this.protocolListener?.dispose();
    this.protocolListener = null;
    this.protocolCloseListener?.dispose();
    this.protocolCloseListener = null;

    const rejection = reason ?? new Error("ChannelClient disposed");
    if (!reason) {
      rejection.name = "ConnectionClosed";
    }
    this._onDidClose.fire(rejection);
    // 传输已终结时，所有已发出以及排队等待 Initialize 的 Promise 请求都必须
    // fail-closed。否则上层的 in-flight 去重 Promise 会永久占用 workspace key。
    for (const [id, reject] of this.pendingRejections) {
      this.pendingRejections.delete(id);
      this.handlers.delete(id);
      reject(rejection);
    }
    for (const disposable of this.activeRequests) {
      disposable.dispose();
    }
    this.activeRequests.clear();
    this.pendingRejections.clear();
    // 事件订阅的 handler 不持有 reject，必须显式清空，避免已终结连接的映射残留。
    this.handlers.clear();
    this._onDidInitialize.dispose();
    this._onDidClose.dispose();
  }
}
