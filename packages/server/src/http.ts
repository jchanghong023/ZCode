// 黄区和红区实例共用 HTTP、WebSocket 二进制 RPC 和静态资源托管。
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import localAppConfig from "../../../config/default.json" with { type: "json" };
import { Hono } from "hono";
import type { ServerWebSocket } from "bun";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import {
  Emitter,
  VSBuffer,
  SocketProtocol,
  ChannelServer,
  LoggingChannelServer,
  type ISocket,
  type RpcServerFailure,
} from "@zcode/rpc";
import {
  ServiceCollection,
  IAIReqService,
  IBroadcastService,
  IFileService,
  IModelSelectionService,
  IProjectService,
  ISettingService,
  IZCodeAgentService,
  WEB_MODEL_SELECTION_METHODS,
  CHAT_MODEL_METHODS,
  type ServiceDescriptor,
  type ServiceExposurePolicy,
  type WebBroadcastMessage,
  type WebBroadcastService,
  type WebProjectService,
  type SessionModelService,
  createZCodeAgentConnectionScope,
} from "@zcode/services";
import {
  WEB_AIREQ_AGENT_EVENTS,
  WEB_AIREQ_AGENT_METHODS,
  FREE_DISCUSSION_AGENT_EVENTS,
  FREE_DISCUSSION_PROTOCOL,
  WEB_CHAT_AGENT_EVENTS,
  WEB_CHAT_AGENT_METHODS,
} from "@zcode/services/zcode-agent";
import { sanitizeTelemetryEventRequest, telemetryEventRequestSchema } from "@zcode/shared";
import { PROTOCOL_V4_LIMITS } from "@zcode/shared/zcode-protocol-v4";
import {
  getConnectionServices,
  registerAIReqConnection,
  presenceIP,
  validateAIReqIdentity,
  withAIReqIdentity,
} from "./aireq/contract.js";
import type { AIReqIdentity } from "@zcode/services/aireq";
import { bindWebChatConnection } from "./chat/service.js";
import { registerStaticAssets, type StaticAssetOptions } from "./http-static-assets.js";
import {
  assertAIReqEmployeeAllowed,
  isAIReqEmployeeAllowed,
  onSystemAllowlistChanged,
  readDirectoryEmployeeNumber,
} from "./aireq/system-allowlist.js";

type ConnectionData = (
  | {
      kind: "aireq";
      discussion: boolean;
      identity: AIReqIdentity;
      ip: string | null;
      employeeNumber?: string;
    }
  | { kind: "chat"; clientId: string }
) & {
  diagnostics: ConnectionDiagnostics;
  leavePresence?: () => void;
  leaveAllowlist?: () => void;
  transport?: ReturnType<typeof wrapWebSocket>;
};

function wrapWebSocket(ws: ServerWebSocket<ConnectionData>) {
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
const opaqueUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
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

type ConnectionDiagnostics = {
  connectionId: string;
  surface: "aireq" | "discussion" | "chat";
  clientId?: string;
  pageId?: string;
};

function connectionDiagnostics(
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
function publicService<T>(
  descriptor: ServiceDescriptor<T>,
  methods: readonly (keyof T & string)[],
  events: readonly (keyof T & string)[] = [],
) {
  return [
    descriptor.channelName,
    { methods: new Set<string>(methods), events: new Set<string>(events) },
  ] as const;
}

// 收口原因：白名单与当前契约逐项对齐；退役能力不能仅从 SDK 隐藏后仍可手写 RPC 调用。
const publicMembers = new Map([
  publicService(IAIReqService, ["bootstrap", "call"], ["onDidChange"]),
  publicService(IZCodeAgentService, WEB_AIREQ_AGENT_METHODS, WEB_AIREQ_AGENT_EVENTS),
  publicService(IFileService, [
    "searchWorkspaceFiles",
    "stat",
    "checkFilesExist",
    "readMediaPreview",
    "readFileRange",
  ]),
  publicService(IProjectService, ["resolveSessionDirectories", "readTree"]),
  publicService(IBroadcastService, ["send"], ["onMessage"]),
  publicService(ISettingService, ["get", "update"]),
  publicService(IModelSelectionService, WEB_MODEL_SELECTION_METHODS),
]);
const publicExposure: ServiceExposurePolicy = { allowedMembers: publicMembers };
const chatExposure: ServiceExposurePolicy = {
  allowedMembers: new Map([
    publicService(IFileService, ["searchWorkspaceFiles"]),
    publicService(IProjectService, ["readTree"]),
    publicService(IModelSelectionService, CHAT_MODEL_METHODS),
    publicService(IZCodeAgentService, WEB_CHAT_AGENT_METHODS, WEB_CHAT_AGENT_EVENTS),
  ]),
};

const discussionExposure: ServiceExposurePolicy = {
  allowedMembers: new Map([
    publicService(IFileService, ["searchWorkspaceFiles"]),
    publicService(IProjectService, ["readTree"]),
    publicService(IModelSelectionService, [...WEB_MODEL_SELECTION_METHODS, "getModelLevels"]),
    publicService(IZCodeAgentService, WEB_CHAT_AGENT_METHODS, FREE_DISCUSSION_AGENT_EVENTS),
  ]),
};

function setupChatChannelServer(
  socket: ISocket,
  services: ServiceCollection,
  connection: Parameters<typeof bindWebChatConnection>[1],
  diagnostics: ConnectionDiagnostics,
) {
  const overrides = new Map<string, unknown>();
  for (const descriptor of [
    IZCodeAgentService,
    IModelSelectionService,
    IFileService,
    IProjectService,
  ]) {
    overrides.set(
      descriptor.channelName,
      bindWebChatConnection(services.get<object>(descriptor), connection),
    );
  }
  setupChannelServer(
    socket,
    services,
    overrides,
    connection.discussion ? discussionExposure : chatExposure,
    diagnostics,
  );
}

let nextBroadcastSourceId = 0;

/** 为一条 WebSocket 连接装配 ChannelServer，只暴露产品公开成员。 */
function setupChannelServer(
  socket: ISocket,
  services: ServiceCollection,
  overrides: Map<string, unknown>,
  exposure: ServiceExposurePolicy,
  diagnostics: ConnectionDiagnostics,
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
  services.exposeOnChannelServer(loggedServer, overrides, exposure);
}

function setupAIReqChannelServer(
  socket: ISocket,
  services: ServiceCollection,
  identity: AIReqIdentity,
  employeeNumber: string | undefined,
  diagnostics: ConnectionDiagnostics,
) {
  const overrides = getConnectionServices(
    services, identity, diagnostics.pageId, socket.onClose, employeeNumber,
  );
  // 项目读取复用 AIReq 的可信连接身份，防止 mention 投影越权读取他人的私有会话。
  const project = services.get(IProjectService);
  const connectionIdentity = Object.freeze(validateAIReqIdentity(identity));
  const models = services.get(IModelSelectionService);
  const connectionModels: SessionModelService = {
    getView: (...args) => models.getView(...args),
    getSessionModelLevels: (...args) =>
      withAIReqIdentity(connectionIdentity, () => {
        assertAIReqEmployeeAllowed(connectionIdentity.employeeId);
        return models.getSessionModelLevels(...args);
      }),
  };
  overrides.set(IModelSelectionService.channelName, connectionModels);
  const connectionProject: WebProjectService = {
    resolveSessionDirectories: (request, ...extra: unknown[]) => {
      if (extra.length !== 0) {
        throw Object.assign(new Error("会话目录查询只接收会话引用。"), {
          code: "INVALID_ARGUMENT",
          publicMessage: true,
        });
      }
      return withAIReqIdentity(connectionIdentity, () =>
        project.resolveSessionDirectories(request),
      );
    },
    readTree: (...args: unknown[]) => {
      if (args.length !== 0) {
        throw Object.assign(new Error("项目树查询不接收参数。"), {
          code: "INVALID_ARGUMENT",
          publicMessage: true,
        });
      }
      return withAIReqIdentity(connectionIdentity, () => project.readTree());
    },
  };
  overrides.set(IProjectService.channelName, connectionProject);
  const broadcast = services.get(IBroadcastService);
  const sourceWindowId = ++nextBroadcastSourceId;
  const incoming = new Emitter<WebBroadcastMessage>();
  let closed = false;
  // 来源归连接而非客户端正文；同 clientId 的两个标签页也必须互相收到。
  const broadcastListener = broadcast.onMessage(({ sourceWindowId: source, channel, payload }) => {
    if (!closed && source !== sourceWindowId) incoming.fire({ channel, payload });
  });
  const connectionBroadcast: WebBroadcastService = {
    send: (message, ...extra: unknown[]) => {
      if (closed) return Promise.reject(new Error("广播连接已关闭。"));
      if (
        extra.length !== 0 ||
        typeof message !== "object" ||
        message === null ||
        Object.getPrototypeOf(message) !== Object.prototype ||
        Reflect.ownKeys(message).length !== 2 ||
        !Object.hasOwn(message, "channel") ||
        typeof message.channel !== "string" ||
        !Object.hasOwn(message, "payload")
      ) {
        return Promise.reject(
          Object.assign(new Error("Web 广播只接收一个包含 channel 和 payload 的消息对象。"), {
            code: "INVALID_ARGUMENT",
            publicMessage: true,
          }),
        );
      }
      const { channel, payload } = message;
      return broadcast.send({ channel, payload, sourceWindowId });
    },
    onMessage: incoming.event,
  };
  overrides.set(IBroadcastService.channelName, connectionBroadcast);
  socket.onClose(() => {
    closed = true;
    broadcastListener.dispose();
    incoming.dispose();
  });
  setupChannelServer(socket, services, overrides, publicExposure, diagnostics);
}

export interface HttpServerOptions extends StaticAssetOptions {
  host?: string;
  port?: number;
  chatServices: ServiceCollection;
  discussionServices: ServiceCollection;
  downloadPublishedFile: (id: string) => Promise<Response | undefined>;
  discussionDirectory: string;
  /** 启动时颁发给同实例 Vite 的转发凭据，仅用于在线名单 IP。 */
  webProxyToken?: string;
}

export function createHttpServer(services: ServiceCollection, options: HttpServerOptions) {
  const host = options.host?.trim() || "127.0.0.1";
  const expectedWebProxyToken = options.webProxyToken
    ? Buffer.from(options.webProxyToken)
    : undefined;
  const app = new Hono<{ Bindings: { server: Bun.Server<ConnectionData> } }>();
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

  app.get("/api/v1/chat/files/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) || new URL(c.req.url).search)
      return c.text("下载地址无效。", 400);
    return (await options.downloadPublishedFile(id)) ?? c.text("文件不存在或已不可用。", 404);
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

  app.get("/ws", (c) => {
    const query = new URL(c.req.url).searchParams;
    const allowedQuery = new Set(["employeeId", "clientId", "pageId"]);
    const discussion = c.req.header("Sec-WebSocket-Protocol") === FREE_DISCUSSION_PROTOCOL;
    const pageId = query.get("pageId") ?? undefined;
    if ([...query.keys()].some((key) => !allowedQuery.has(key) || query.getAll(key).length !== 1)) {
      return c.json({ error: { code: "INVALID_ARGUMENT", message: "连接参数无效。" } }, 400);
    }
    if (pageId !== undefined && !opaqueUuid.test(pageId))
      return c.json({ error: { code: "INVALID_ARGUMENT", message: "页面标识无效。" } }, 400);
    let identity: AIReqIdentity;
    try {
      identity = validateAIReqIdentity({
        employeeId: query.get("employeeId") ?? "",
        clientId: query.get("clientId") ?? "",
      });
    } catch {
      return c.json(
        { error: { code: "INVALID_IDENTITY", message: "账号或客户端身份无效。" } },
        400,
      );
    }
    c.header("Cache-Control", "no-store");
    const diagnostics = connectionDiagnostics(discussion ? "discussion" : "aireq", identity.clientId, pageId);
    if (!isAIReqEmployeeAllowed(identity.employeeId)) {
      // 普通 HTTP 读取是浏览器紧随失败握手的准入探测，不重复记录。
      if (c.req.header("Upgrade")?.toLowerCase() === "websocket") {
        logger.warn(undefined, "WebSocket failure", {
          ...diagnostics,
          stage: "admission",
          reason: "not_allowlisted",
          status: 403,
        });
      }
      return c.json(
        { error: { code: "NOT_ALLOWLISTED", message: "当前账号未加入系统白名单。" } },
        403,
      );
    }
    let peer = c.env.server.requestIP(c.req.raw)?.address;
    const proxyPeer = c.req.header("x-zcode-proxy-peer");
    if (expectedWebProxyToken && proxyPeer && isIP(proxyPeer)) {
      const token = Buffer.from(c.req.header("x-zcode-proxy-token") ?? "");
      if (
        token.length === expectedWebProxyToken.length &&
        timingSafeEqual(token, expectedWebProxyToken)
      )
        peer = proxyPeer;
    }
    const ip = presenceIP(peer);
    if (discussion) c.header("Sec-WebSocket-Protocol", FREE_DISCUSSION_PROTOCOL);
    if (
      c.env.server.upgrade(c.req.raw, {
        data: {
          kind: "aireq",
          discussion,
          identity,
          ip,
          diagnostics,
          employeeNumber: readDirectoryEmployeeNumber(identity.employeeId),
        },
        headers: c.res.headers,
      })
    ) {
      return new Response(null);
    }
    if (c.req.header("Upgrade")?.toLowerCase() === "websocket")
      logger.warn(undefined, "WebSocket failure", { ...diagnostics, stage: "upgrade", reason: "upgrade_rejected" });
    return c.text("WebSocket upgrade required", 400);
  });

  app.get("/ws/chat", (c) => {
    const query = new URL(c.req.url).searchParams;
    const clientId = query.get("clientId") ?? "";
    if (
      [...query.keys()].some((key) => key !== "clientId" || query.getAll(key).length !== 1) ||
      !opaqueUuid.test(clientId)
    )
      return c.json({ error: "Invalid chat connection" }, 400);
    const diagnostics = connectionDiagnostics("chat", clientId);
    if (
      c.env.server.upgrade(c.req.raw, {
        data: { kind: "chat", clientId, diagnostics },
        headers: c.res.headers,
      })
    ) {
      return new Response(null);
    }
    if (c.req.header("Upgrade")?.toLowerCase() === "websocket")
      logger.warn(undefined, "WebSocket failure", { ...diagnostics, stage: "upgrade", reason: "upgrade_rejected" });
    return c.text("WebSocket upgrade required", 400);
  });

  registerStaticAssets(app, options);

  const server = Bun.serve<ConnectionData>({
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
          if (ws.data.kind === "chat") {
            setupChatChannelServer(transport.socket, options.chatServices, {
              clientId: ws.data.clientId,
            }, diagnostics);
          } else {
            const { identity, ip, employeeNumber } = ws.data;
            const checkAdmission = () => {
              if (
                isAIReqEmployeeAllowed(identity.employeeId) &&
                readDirectoryEmployeeNumber(identity.employeeId) === employeeNumber
              )
                return true;
              logger.warn(undefined, "WebSocket failure", {
                ...diagnostics,
                stage: "admission",
                reason: "admission_revoked",
                closeCode: 4003,
              });
              ws.close(4003, "AIReq allowlist");
              return false;
            };
            if (!checkAdmission()) return;
            const listener = onSystemAllowlistChanged(checkAdmission);
            ws.data.leaveAllowlist = () => listener.dispose();
            if (ws.data.discussion) {
              // 同一工作台的第二条连接只观察会话，不重复登记在线人数。
              setupChatChannelServer(transport.socket, options.discussionServices, {
                clientId: identity.clientId,
                discussion: {
                  employeeId: identity.employeeId,
                  directory: options.discussionDirectory,
                },
              }, diagnostics);
              return;
            }
            ws.data.leavePresence = registerAIReqConnection(services, identity, ip, employeeNumber);
            setupAIReqChannelServer(transport.socket, services, identity, employeeNumber, diagnostics);
          }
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
        // 先释放该连接的 RPC 订阅，再广播离线，避免向已经关闭的 socket 写自身离线事件。
        try {
          try {
            ws.data.transport?.close();
          } finally {
            ws.data.leaveAllowlist?.();
            ws.data.leavePresence?.();
          }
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
