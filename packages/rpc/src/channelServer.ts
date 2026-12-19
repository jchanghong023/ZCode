import { VSBuffer } from "./buffer.js";
import { type IDisposable, CancellationTokenSource, toDisposable } from "./foundation.js";
import { BufferReader, BufferWriter, deserialize, serialize } from "./serialization.js";
import type { IMessagePassingProtocol } from "./protocol.js";
import {
  type IChannelServer,
  type IRawResponse,
  type IServerChannel,
  RequestType,
  ResponseType,
} from "./channels.shared.js";

type PublicRpcError = Extract<IRawResponse, { type: ResponseType.PromiseError }>["data"];
const INTERNAL_ERROR_MESSAGE = "请求未能完成，请稍后重试。";

// 传输库同时用于浏览器；由宿主投影错误和已公开的成员，再写入默认日志。
export type RpcServerFailure = {
  stage: "decode" | "encode" | "send" | "call" | "subscribe" | "release";
  error: unknown;
  requestId?: number;
  channel?: string;
  member?: string;
  responseType?: ResponseType;
};

type InvocationRequest = {
  type: RequestType.Promise | RequestType.EventListen;
  id: number;
  channelName: string;
  name: string;
  arg: unknown;
};
type RawRequest =
  | InvocationRequest
  | { type: RequestType.PromiseCancel | RequestType.EventDispose; id: number };

function decodeRequest(message: VSBuffer): RawRequest | undefined {
  // 双向共用 transport：对端的响应由 ChannelClient 处理，这里只读请求体。
  const reader = new BufferReader(message);
  const header = deserialize(reader);
  if (!Array.isArray(header)) throw new Error("Invalid RPC header");
  const [type, id, channelName, name] = header;
  switch (type) {
    case ResponseType.Initialize:
    case ResponseType.PromiseSuccess:
    case ResponseType.PromiseError:
    case ResponseType.PromiseErrorObj:
    case ResponseType.EventFire:
    case ResponseType.EventError:
      return;
    case RequestType.Promise:
    case RequestType.EventListen: {
      if (
        header.length !== 4 ||
        !Number.isSafeInteger(id) ||
        id < 0 ||
        typeof channelName !== "string" ||
        typeof name !== "string"
      ) {
        throw new Error("Invalid RPC request header");
      }
      const arg = deserialize(reader);
      if (reader.remaining !== 0) throw new Error("Trailing bytes in RPC request");
      return { type, id, channelName, name, arg };
    }
    case RequestType.PromiseCancel:
    case RequestType.EventDispose:
      if (
        header.length !== 2 ||
        !Number.isSafeInteger(id) ||
        id < 0 ||
        deserialize(reader) !== undefined ||
        reader.remaining !== 0
      ) {
        throw new Error("Invalid RPC cancellation request");
      }
      return { type, id };
    default:
      throw new Error("Unknown RPC message type");
  }
}

/** 远程错误只包含明确公开的业务消息与稳定标识，服务端诊断留在服务端。 */
function serializePublicError(error: unknown): PublicRpcError {
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const code =
    typeof record.code === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(record.code)
      ? record.code
      : error instanceof Error && /^(?:fault|proto)\.[A-Za-z0-9_.-]+$/.test(error.message)
        ? error.message
        : "INTERNAL_ERROR";
  const publicMessage =
    record.publicMessage === true &&
    typeof record.message === "string" &&
    record.message.length > 0 &&
    record.message.length <= 1000;
  const payload: PublicRpcError = {
    name: "Error",
    message: publicMessage ? (record.message as string) : INTERNAL_ERROR_MESSAGE,
    stack: undefined,
    code,
  };
  // 仅保留调用方判断重试所需的标量；data/detail/details 可能含本机路径或原始响应。
  if (typeof record.retryable === "boolean") payload.retryable = record.retryable;
  if (
    typeof record.status === "number" &&
    Number.isInteger(record.status) &&
    record.status >= 100 &&
    record.status <= 599
  )
    payload.status = record.status;
  if (
    typeof record.retryAfterMs === "number" &&
    Number.isFinite(record.retryAfterMs) &&
    record.retryAfterMs >= 0 &&
    record.retryAfterMs <= 86_400_000
  )
    payload.retryAfterMs = record.retryAfterMs;
  if (typeof record.traceId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(record.traceId))
    payload.traceId = record.traceId;
  return payload;
}

export class ChannelServer<TContext = string> implements IChannelServer<TContext>, IDisposable {
  private channels = new Map<string, IServerChannel<TContext>>();
  private requestDisposables = new Map<number, IDisposable>();
  private pendingRequests = new Map<string, Map<number, InvocationRequest>>();
  private protocolListener: IDisposable | null;
  private sendFailed = false;

  constructor(
    private protocol: IMessagePassingProtocol,
    private ctx: TContext,
    private timeoutDelay = 1000,
    private deferInit = false,
    private onFailure?: (failure: RpcServerFailure) => void,
  ) {
    this.protocolListener = this.protocol.onMessage((msg) => this.onRawMessage(msg));
    if (!this.deferInit) {
      this.sendResponse({ type: ResponseType.Initialize });
    }
  }

  ready(): void {
    this.sendResponse({ type: ResponseType.Initialize });
  }

  registerChannel(channelName: string, channel: IServerChannel<TContext>): void {
    this.channels.set(channelName, channel);
    if (this.pendingRequests.has(channelName)) {
      setTimeout(() => this.flushPendingRequests(channelName), 0);
    }
  }

  private sendResponse(response: IRawResponse): void {
    switch (response.type) {
      case ResponseType.Initialize:
        this.send(response.type);
        return;
      case ResponseType.PromiseSuccess:
      case ResponseType.PromiseError:
      case ResponseType.EventFire:
      case ResponseType.EventError:
      case ResponseType.PromiseErrorObj:
        this.send(response.type, response.id, response.data);
        return;
    }
  }

  private send(responseType: ResponseType, requestId?: number, body: unknown = undefined): void {
    const writer = new BufferWriter();
    let frame: VSBuffer;
    try {
      serialize(writer, requestId === undefined ? [responseType] : [responseType, requestId]);
      serialize(writer, body);
      frame = writer.buffer;
    } catch (error) {
      if (this.protocolListener) {
        this.onFailure?.({ stage: "encode", responseType, requestId, error });
        // 无法生成回包时只能终结连接，避免对端请求永久等待。
        this.protocol.disconnect?.();
      }
      return;
    }
    try {
      this.protocol.send(frame);
      this.sendFailed = false;
    } catch (error) {
      // 连接写失败可能连带多个回包；只记录从可写进入失败的边沿。
      if (this.protocolListener && !this.sendFailed) {
        this.sendFailed = true;
        this.onFailure?.({ stage: "send", responseType, requestId, error });
      }
    }
  }

  private reportInvocationFailure(
    request: InvocationRequest,
    error: unknown,
    reply: PublicRpcError,
  ): void {
    // 正常业务拒绝（包括旧客户端不可用的成员）已通过回包表达；公开的服务异常仍须诊断。
    const isExpectedPublicRejection =
      reply.message !== INTERNAL_ERROR_MESSAGE &&
      reply.code !== "INTERNAL_ERROR" &&
      (typeof reply.status !== "number" || reply.status < 500);
    if (isExpectedPublicRejection) return;
    this.onFailure?.({
      stage: request.type === RequestType.Promise ? "call" : "subscribe",
      requestId: request.id,
      channel: request.channelName,
      member: request.name,
      error,
    });
  }

  private onRawMessage(message: VSBuffer): void {
    let request: RawRequest | undefined;
    try {
      request = decodeRequest(message);
    } catch (error) {
      this.onFailure?.({ stage: "decode", error });
      // 帧不可信，不能用其请求编号回包；终结本条连接，让对端的待处理调用一并失败。
      try {
        this.dispose();
      } finally {
        this.protocol.disconnect?.();
      }
      return;
    }
    if (!request) return;

    switch (request.type) {
      case RequestType.Promise:
        this.onPromise(request);
        return;
      case RequestType.EventListen:
        this.onEventListen(request);
        return;
      case RequestType.PromiseCancel:
      case RequestType.EventDispose:
        this.disposeRequest(request.id);
        return;
    }
  }

  private onPromise(request: InvocationRequest): void {
    const channel = this.channels.get(request.channelName);
    if (!channel) {
      this.collectPendingRequest(request);
      return;
    }

    const cts = new CancellationTokenSource();
    let promise: Promise<any>;

    try {
      promise = channel.call(this.ctx, request.name, request.arg, cts.token);
    } catch (error) {
      promise = Promise.reject(error);
    }

    this.requestDisposables.set(request.id, toDisposable(() => cts.cancel()));
    // 正常完成只释放令牌监听器，不应把已完成的调用标记为取消。
    const complete = () => {
      this.requestDisposables.delete(request.id);
      cts.dispose();
    };
    promise.then(
      (data) => {
        complete();
        this.sendResponse({
          id: request.id,
          data,
          type: ResponseType.PromiseSuccess,
        });
      },
      (error) => {
        const cancelled = cts.token.isCancellationRequested;
        complete();
        const data = serializePublicError(error);
        if (!cancelled) this.reportInvocationFailure(request, error, data);
        this.sendResponse({ id: request.id, data, type: ResponseType.PromiseError });
      },
    );
  }

  private onEventListen(request: InvocationRequest): void {
    const channel = this.channels.get(request.channelName);
    if (!channel) {
      this.collectPendingRequest(request);
      return;
    }

    try {
      const disposable = channel.listen(
        this.ctx,
        request.name,
        request.arg,
      )((data) => {
        this.sendResponse({
          id: request.id,
          data,
          type: ResponseType.EventFire,
        });
      });
      this.requestDisposables.set(request.id, disposable);
    } catch (error) {
      // 已结束的终端等资源会拒绝迟到订阅；该拒绝属于本次请求，不能逃逸并退出整个 Host。
      // 独立失败帧不会被旧客户端当作业务事件，也不会建立无法释放的活动订阅。
      const data = serializePublicError(error);
      this.reportInvocationFailure(request, error, data);
      this.sendResponse({ id: request.id, type: ResponseType.EventError, data });
    }
  }

  private disposeRequest(id: number): void {
    const disposable = this.requestDisposables.get(id);
    if (!disposable) return;
    this.requestDisposables.delete(id);
    try {
      disposable.dispose();
    } catch (error) {
      this.onFailure?.({ stage: "release", requestId: id, error });
    }
  }

  private collectPendingRequest(request: InvocationRequest): void {
    let pending = this.pendingRequests.get(request.channelName);
    if (!pending) {
      pending = new Map();
      this.pendingRequests.set(request.channelName, pending);
    }
    pending.set(request.id, request);

    const timer = setTimeout(() => {
      // 超时是最终失败；先移出队列，避免之后注册频道又执行这笔调用或订阅。
      this.disposeRequest(request.id);
      const data = {
        name: "Error",
        message: "此功能暂不可用，请刷新后重试。",
        stack: undefined,
        code: "SERVICE_UNAVAILABLE",
      };
      if (request.type === RequestType.EventListen) {
        this.sendResponse({ id: request.id, type: ResponseType.EventError, data });
      } else {
        this.sendResponse({ id: request.id, type: ResponseType.PromiseError, data });
      }
    }, this.timeoutDelay);

    this.requestDisposables.set(request.id, toDisposable(() => {
      clearTimeout(timer);
      pending.delete(request.id);
      if (pending.size === 0) this.pendingRequests.delete(request.channelName);
    }));
  }

  private flushPendingRequests(channelName: string): void {
    const requests = this.pendingRequests.get(channelName);
    if (!requests) {
      return;
    }

    for (const request of requests.values()) {
      this.disposeRequest(request.id);
      switch (request.type) {
        case RequestType.Promise:
          this.onPromise(request);
          break;
        case RequestType.EventListen:
          this.onEventListen(request);
          break;
      }
    }
  }

  dispose(): void {
    this.protocolListener?.dispose();
    this.protocolListener = null;
    for (const id of this.requestDisposables.keys()) {
      this.disposeRequest(id);
    }
  }
}
