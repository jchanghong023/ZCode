// 两个产品共用传输与静态资源。业务身份、RPC 白名单和路由由各自入口装配。
import localAppConfig from "../../../config/default.json" with { type: "json" };
import { Hono } from "hono";
import type { ServerWebSocket } from "bun";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import {
  Emitter, VSBuffer, SocketProtocol, ChannelServer, LoggingChannelServer,
  type ISocket, type RpcServerFailure,
} from "@zcode/rpc";
import {
  IZCodeAgentService, createZCodeAgentConnectionScope,
  type ServiceCollection, type ServiceDescriptor, type ServiceExposurePolicy,
} from "@zcode/services";
import { sanitizeTelemetryEventRequest, telemetryEventRequestSchema } from "@zcode/shared";
import { PROTOCOL_V4_LIMITS } from "@zcode/shared/zcode-protocol-v4";
import { registerStaticAssets, type StaticAssetOptions } from "./http-static-assets.js";

interface WebSocketTransport {
  socket: ISocket;
  receive(data: Uint8Array): void;
  close(): void;
}

type ConnectionData = { diagnostics: ConnectionDiagnostics; transport?: WebSocketTransport };

function wrapWebSocket(ws: ServerWebSocket<unknown>): WebSocketTransport {
  const onData = new Emitter<VSBuffer>();
  const onClose = new Emitter<void>();
  const onEnd = new Emitter<void>();
  let closed = false;

  const socket: ISocket = {
    onData: onData.event,
    onClose: onClose.event,
    onEnd: onEnd.event,
    write(buffer) {
      // Bun 的 0 表示发送失败，-1 表示已缓存；不能把失败伪装成成功。
      if (ws.readyState !== 1 || ws.send(buffer.buffer) === 0) {
        throw new Error("WebSocket send failed");
      }
    },
    end() {
      ws.close();
    },
    drain() {
      return Promise.resolve();
    },
    dispose() {
      ws.close();
    },
  };

  return {
    socket,
    receive(data: Uint8Array) {
      onData.fire(VSBuffer.wrap(data));
    },
    close() {
      if (closed) return;
      closed = true;
      onClose.fire();
      onEnd.fire();
      onData.dispose();
      onClose.dispose();
      onEnd.dispose();
    },
  };
}

const logger = createServiceLogger("http");
const rpcLogger = createServiceLogger("rpc");
export const opaqueUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const opaqueClientId = /^(?:client-)?[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const browserVersion = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-(?:dev|alpha|beta|rc)(?:\.\d{1,6})?)?$/;
const expectedRpcMisses = {
  "fault.connection.closed": true,
  "fault.subscription.notOwned": true,
  "fault.subscription.unknownSubscription": true,
  "proto.sessionNotResident": true,
} as const;
const rpcTransportReasons = {
  decode: "invalid_rpc_frame",
  encode: "rpc_encode_failed",
  send: "rpc_write_failed",
  release: "rpc_release_failed",
  call: undefined,
  subscribe: undefined,
} as const;

export type ConnectionDiagnostics = {
  connectionId: string;
  surface: "aireq" | "discussion" | "chat";
  clientId?: string;
  pageId?: string;
};

export function connectionDiagnostics(
  surface: ConnectionDiagnostics["surface"],
  clientId: string,
  pageId?: string,
): ConnectionDiagnostics {
  return {
    connectionId: `web-ws-${crypto.randomUUID()}`,
    surface,
    clientId: opaqueClientId.test(clientId) ? clientId : undefined,
    pageId,
  };
}

function createBrowserDiagnosticReceiver() {
  // 全局上限防止伪造页面标识绕过限制；每页、每入口、每阶段每个窗口仅一次。
  const seen = new Set<string>();
  let resetAt = 0;
  return (properties: Record<string, unknown> | undefined): void => {
    const { phase, status, surface, closeCode, pageId, clientId, version } = properties ?? {};
    const identity = pageId ?? clientId;
    if (
      (surface !== "aireq" && surface !== "discussion" && surface !== "chat") ||
      (phase !== "startup" && phase !== "initial" && phase !== "reconnect" && phase !== "close") ||
      (pageId !== undefined && (typeof pageId !== "string" || !opaqueUuid.test(pageId))) ||
      (clientId !== undefined && (typeof clientId !== "string" || !opaqueClientId.test(clientId))) ||
      typeof identity !== "string"
    ) return;

    if (phase === "close") {
      if (
        status !== "abnormal" ||
        (closeCode !== "other" &&
          (typeof closeCode !== "number" || !Number.isInteger(closeCode) ||
            closeCode < 1002 || closeCode > 1015))
      ) return;
    } else if (status !== "failed" && (phase === "startup" || status !== "denied")) {
      return;
    }
    const now = Date.now();
    if (now >= resetAt) {
      resetAt = now + 60_000;
      seen.clear();
    }
    const key = `${identity.toLowerCase()}:${surface}:${phase}`;
    if (seen.size >= 60 || seen.has(key)) return;
    seen.add(key);
    logger.warn(undefined, "Browser connection diagnostic", {
      surface,
      phase,
      status,
      closeCode: phase === "close" ? closeCode : undefined,
      pageId,
      clientId,
      browserVersion: typeof version === "string" && browserVersion.test(version) ? version : undefined,
    });
  };
}

function logRpcFailure(
  connection: ConnectionDiagnostics,
  exposure: ServiceExposurePolicy,
  { stage, requestId, channel, member, responseType, error }: RpcServerFailure,
): void {
  // 只有名单中的名称能写日志，不能把请求提供的频道／成员名当成可信字符串。
  const policy = channel === undefined ? undefined : exposure.allowedMembers?.get(channel);
  const knownMember =
    member !== undefined &&
    (stage === "subscribe" ? policy?.events.has(member) : policy?.methods.has(member));
  const projected = diagnosticError(error);
  if (
    (stage === "call" || stage === "subscribe") &&
    (projected.reason === "cancelled" ||
      (error instanceof Error && Object.hasOwn(expectedRpcMisses, error.message)))
  ) return;
  const failure = {
    ...connection,
    stage,
    reason: rpcTransportReasons[stage],
    requestId,
    channel: policy ? channel : undefined,
    member: knownMember ? member : undefined,
    responseType,
    error: projected,
  };
  if (stage === "decode" || stage === "send") rpcLogger.warn(undefined, "RPC failure", failure);
  else rpcLogger.error(undefined, "RPC failure", failure);
}

/** 成员名称在编译期对齐服务契约；部署列表不从实现类反射，避免公开 private 方法。 */
export function publicService<T>(
  descriptor: ServiceDescriptor<T>,
  methods: readonly (keyof T & string)[],
  events: readonly (keyof T & string)[] = [],
) {
  return [
    descriptor.channelName,
    { methods: new Set<string>(methods), events: new Set<string>(events) },
  ] as const;
}

/** 为一条 WebSocket 连接装配 ChannelServer，只暴露产品公开成员。 */
export function setupChannelServer(
  socket: ISocket,
  services: ServiceCollection,
  overrides: Map<string, unknown>,
  exposure: ServiceExposurePolicy,
  diagnostics: ConnectionDiagnostics,
  isDraining?: () => boolean,
  blockedCall?: (channel: string, member: string, args: unknown) => boolean,
): void {
  const protocol = new SocketProtocol(socket);
  const rawServer = new ChannelServer(protocol, "server", undefined, false, (failure) =>
    logRpcFailure(diagnostics, exposure, failure),
  );
  socket.onClose(() => {
    rawServer.dispose();
    protocol.dispose();
  });
  // 日志中间件：与真实 server 相同的 RPC 调用日志口径，便于对照调试。
  const loggedServer = new LoggingChannelServer(rawServer, (...args) =>
    logger.debug(undefined, ...args),
  );
  const agentService = overrides.get(IZCodeAgentService.channelName) as IZCodeAgentService;
  const connectionScope = createZCodeAgentConnectionScope(
    agentService,
    {
      connectionId: diagnostics.connectionId,
      clientMode: "web-remote-replayable",
      role: "terminal-client",
    },
    {
      // Web 回执由 owner 用固定连接身份及请求的工作区、会话、命令逐笔查找。
      allowCommandQueriesAcrossWorkspaces: true,
      // 不展开作用域代理：订阅和会话方法通过它转发，不能从可枚举属性重建。
      webProtocol: true,
    },
  );
  socket.onClose(() => {
    void connectionScope.dispose().catch((error) => {
      logger.error(undefined, "WebSocket failure", {
        ...diagnostics,
        stage: "release",
        error: diagnosticError(error),
      });
    });
  });
  overrides.set(IZCodeAgentService.channelName, connectionScope.service);
  services.exposeOnChannelServer(isDraining ? {
    registerChannel(name, channel) {
      loggedServer.registerChannel(name, {
        listen: (context, event, args) => channel.listen(context, event, args),
        call(context, member, args, cancellation) {
          if (isDraining() && (
            (name === IZCodeAgentService.channelName && blocksSessionCall(member, args)) ||
            blockedCall?.(name, member, args)
          )) {
            return Promise.reject(Object.assign(new Error("服务正在等待当前任务结束，暂不接受新操作。"), {
              code: "INSTANCE_DRAINING",
              publicMessage: true,
            }));
          }
          return channel.call(context, member, args, cancellation);
        },
      });
    },
  } : loggedServer, overrides, exposure);
}

const newSessionWork = {
  sendConversationSubagentTextV4: true,
  attachmentBeginV4: true,
  attachmentChunkV4: true,
  attachmentCommitV4: true,
} as const satisfies Partial<Record<keyof IZCodeAgentService, true>>;

const settlingCommands = {
  stop: true,
  cancelBackgroundWork: true,
  resolveInteraction: true,
  snoozeInteractionAutoResolution: true,
} as const;

function blocksSessionCall(member: string, args: unknown): boolean {
  if (member !== "sendConversationCommandV4") return Object.hasOwn(newSessionWork, member);
  // 排空不接受新回合，但已有回合仍须能回答审批、结束任务，才能自然收尾。
  const type: unknown = Array.isArray(args) ? args[0]?.envelope?.type : undefined;
  return typeof type !== "string" || !Object.hasOwn(settlingCommands, type);
}

export interface HttpServerOptions extends StaticAssetOptions {
  host?: string;
  port?: number;
  downloadPublishedFile: (id: string) => Promise<Response | undefined>;
  previewPublishedFile: (id: string) => Promise<Response | undefined>;
  isDraining?: () => boolean;
}

type HttpProductRoutes<Data extends ConnectionData> = {
  register(app: Hono<{ Bindings: { server: Bun.Server<Data> } }>): void;
  open(ws: ServerWebSocket<Data>, socket: ISocket): void;
};

export function createHttpServer<Data extends ConnectionData>(options: HttpServerOptions, routes: HttpProductRoutes<Data>) {
  const host = options.host?.trim() || "127.0.0.1";
  const app = new Hono<{ Bindings: { server: Bun.Server<Data> } }>();
  const receiveBrowserDiagnostic = createBrowserDiagnosticReceiver();
  app.onError((error, c) => {
    logger.error(undefined, "HTTP request failed", { stage: "request", error: diagnosticError(error) });
    return c.json(
      { error: { code: "INTERNAL_ERROR", message: "请求未能完成，请稍后重试。" } },
      500,
    );
  });

  app.use("*", async (c, next) => {
    c.header("Referrer-Policy", "no-referrer");
    await next();
  });

  // 纯 Web 形态下客户端配置由本后端同源提供，避免浏览器直连外部 ZCode endpoint。
  app.get("/api/v1/client/configs", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ code: 0, data: { configs: { feedbackUrl: localAppConfig } } });
  });

  const publishedFileId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

  app.get("/api/v1/chat/files/:id", async (c) => {
    const id = c.req.param("id");
    if (!publishedFileId.test(id) || new URL(c.req.url).search)
      return c.text("下载地址无效。", 400);
    return (await options.downloadPublishedFile(id)) ?? c.text("文件不存在或已不可用。", 404);
  });

  app.get("/api/v1/chat/files/:id/preview", async (c) => {
    const id = c.req.param("id");
    if (!publishedFileId.test(id) || new URL(c.req.url).search)
      return c.text("预览地址无效。", 400);
    return (await options.previewPublishedFile(id)) ?? c.text("文件不存在或已不可用。", 404);
  });

  app.post("/api/v1/telemetry/events", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: "INVALID_ARGUMENT", message: "遥测事件格式无效。" } }, 400);
    }
    const parsed = telemetryEventRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "INVALID_ARGUMENT", message: "遥测事件格式无效。" } }, 400);
    }
    if (parsed.data.kind === "arms" && parsed.data.payload.name === "web_connection_diagnostic") {
      // 诊断事件不能进入通用遥测日志；接收状态与投影是否有效、是否去重无关。
      if (parsed.data.payload.group === "web")
        receiveBrowserDiagnostic(parsed.data.payload.properties);
    } else {
      // 接收 owner 在 202 前交给真实服务诊断；不公开读取或持久化承诺。
      logger.info(undefined, "telemetry:accepted", sanitizeTelemetryEventRequest(parsed.data));
    }
    return c.body(null, 202);
  });

  routes.register(app);
  registerStaticAssets(app, options);

  const server = Bun.serve<Data>({
    port: options.port ?? 3031,
    hostname: host,
    fetch(request, server) {
      return app.fetch(request, { server });
    },
    websocket: {
      // ping/pong 保持无人操作的订阅，同时清理断网后没有 close 帧的失联连接。
      idleTimeout: 60,
      sendPings: true,
      // 逻辑快照会成批发送；base64 后可超过 Bun 默认的 16 MiB 写缓冲。
      backpressureLimit: 2 * PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes,
      closeOnBackpressureLimit: true,
      open(ws) {
        const { diagnostics } = ws.data;
        try {
          ws.binaryType = "uint8array";
          const transport = wrapWebSocket(ws);
          ws.data.transport = transport;
          routes.open(ws, transport.socket);
        } catch (error) {
          logger.error(undefined, "WebSocket failure", {
            ...diagnostics,
            stage: "setup",
            reason: error instanceof Error && error.message.startsWith("Service not registered: ")
              ? "service_not_registered"
              : undefined,
            error: diagnosticError(error),
          });
          ws.close(1011, "Connection setup failed");
        }
      },
      message(ws, message) {
        if (typeof message === "string") {
          logger.warn(undefined, "WebSocket failure", {
            ...ws.data.diagnostics,
            stage: "decode",
            reason: "binary_frame_required",
          });
          ws.close(1003, "Binary RPC frames required");
          return;
        }
        try {
          ws.data.transport?.receive(message);
        } catch (error) {
          logger.error(undefined, "WebSocket failure", {
            ...ws.data.diagnostics,
            stage: "receive",
            error: diagnosticError(error),
          });
          ws.close(1011, "Transport failure");
        }
      },
      close(ws, code) {
        // Bun 用 1005 表示已收到不带状态码的正常关闭帧，1006 才表示异常断开。
        if (code !== 1000 && code !== 1001 && code !== 1005 && code !== 4003) {
          logger.warn(undefined, "WebSocket failure", {
            ...ws.data.diagnostics,
            stage: "close",
            closeCode: code >= 1002 && code <= 4999 ? code : "other",
          });
        }
        try {
          ws.data.transport?.close();
        } catch (error) {
          logger.error(undefined, "WebSocket failure", {
            ...ws.data.diagnostics,
            stage: "release",
            error: diagnosticError(error),
          });
        }
      },
    },
  });
  logger.info(undefined, "Listening", { port: server.port });

  return server;
}
