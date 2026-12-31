import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { Emitter, type ISocket } from "@zcode/rpc";
import {
  IBroadcastService, IFileService, IModelSelectionService, IProjectService, ISettingService,
  IZCodeAgentService, CHAT_MODEL_METHODS, WEB_MODEL_SELECTION_METHODS, type ServiceCollection, type ServiceExposurePolicy,
  type WebBroadcastMessage, type WebBroadcastService, type WebProjectService, type SessionModelService,
} from "@zcode/services";
import { IAIReqService, type AIReqIdentity } from "@zcode/services/aireq";
import {
  WEB_AIREQ_AGENT_EVENTS, WEB_AIREQ_AGENT_METHODS, FREE_DISCUSSION_AGENT_EVENTS,
  FREE_DISCUSSION_PROTOCOL, WEB_CHAT_AGENT_METHODS,
} from "@zcode/services/zcode-agent";
import { createServiceLogger } from "@zcode/services/logger";
import {
  createHttpServer, connectionDiagnostics, opaqueUuid, publicService, setupChannelServer,
  type ConnectionDiagnostics, type HttpServerOptions,
} from "../http.js";
import { setupChatChannelServer } from "../native/http-channel.js";
import { getConnectionServices, registerAIReqConnection } from "./service.js";
import { presenceIP } from "./presence.js";
import {
  createAIReqConnectionEmployeeBinding, validateAIReqIdentity, withAIReqIdentity,
  type AIReqConnectionEmployeeBinding,
} from "./identity.js";
import {
  assertAIReqEmployeeAllowed, isAIReqEmployeeAllowed, onSystemAllowlistChanged, readDirectoryEmployeeNumber,
} from "./system-allowlist.js";

const logger = createServiceLogger("http");

type AIReqConnectionData = {
  diagnostics: ConnectionDiagnostics;
  kind: "aireq";
  discussion: boolean;
  identity: AIReqIdentity;
  ip: string | null;
  employeeNumber?: string;
};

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
const discussionExposure: ServiceExposurePolicy = {
  allowedMembers: new Map([
    publicService(IFileService, ["searchWorkspaceFiles"]),
    publicService(IProjectService, ["readTree"]),
    publicService(IModelSelectionService, CHAT_MODEL_METHODS),
    publicService(IZCodeAgentService, WEB_CHAT_AGENT_METHODS, FREE_DISCUSSION_AGENT_EVENTS),
  ]),
};

// 排空时拒绝未列明的工作流调用；只读投影和现有订阅仍可使用。
const readOperations = {
  "allowlist.read": true,
  "allowlist.export": true,
  "directory.searchPeople": true,
  readPresence: true,
  readWorkflow: true,
  // 显式刷新会触发红区收件和正文投递，不属于排空期间允许的只读请求。
  readRequirementDetails: true,
  "requirements.editableFields": true,
  readRequirementImage: true,
  "requirementComments.list": true,
  "proposalTable.readPreferences": true,
  validateDocumentVersion: true,
  "handoff.readStatus": true,
  "teamModels.read": true,
} as const;

let nextBroadcastSourceId = 0;

function setupAIReqChannelServer(
  socket: ISocket,
  services: ServiceCollection,
  identity: AIReqIdentity,
  employee: AIReqConnectionEmployeeBinding,
  diagnostics: ConnectionDiagnostics,
  draining?: () => boolean,
) {
  const overrides = getConnectionServices(
    services, identity, diagnostics.pageId, socket.onClose, employee,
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
  setupChannelServer(socket, services, overrides, publicExposure, diagnostics, draining, (channel, member, args) => {
    if (channel === IAIReqService.channelName && member === "call") {
      const operation: unknown = Array.isArray(args) ? args[1] : undefined;
      return typeof operation !== "string" || !Object.hasOwn(readOperations, operation);
    }
    return channel === ISettingService.channelName && member === "update";
  });
}

export interface AIReqHttpOptions extends HttpServerOptions {
  discussionServices: ServiceCollection;
  discussionDirectory: string;
  /** 启动时颁发给同实例网页开发服务的转发凭据，仅用于在线名单 IP。 */
  webProxyToken?: string;
}

export function createAIReqHttpServer(services: ServiceCollection, options: AIReqHttpOptions) {
  const expectedWebProxyToken = options.webProxyToken ? Buffer.from(options.webProxyToken) : undefined;
  return createHttpServer<AIReqConnectionData>(options, {
    register(app) {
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
    },
    open(ws, socket) {
      const { diagnostics, identity, ip, employeeNumber } = ws.data;
      // 首次补录本人白名单工号只是资料更新；已绑定工号后改绑另一工号才断开旧连接。
      const employee = createAIReqConnectionEmployeeBinding(employeeNumber);
      const checkAdmission = () => {
        if (isAIReqEmployeeAllowed(identity.employeeId) &&
            employee.sync(readDirectoryEmployeeNumber(identity.employeeId))) return true;
        logger.warn(undefined, "WebSocket failure", {
          ...diagnostics, stage: "admission", reason: "admission_revoked", closeCode: 4003,
        });
        ws.close(4003, "AIReq allowlist");
        return false;
      };
      if (!checkAdmission()) return;
      const listener = onSystemAllowlistChanged(checkAdmission);
      if (ws.data.discussion) {
        socket.onClose(() => listener.dispose());
        // 同一工作台的第二条连接只观察会话，不重复登记在线人数。
        setupChatChannelServer(socket, options.discussionServices, {
          clientId: identity.clientId,
          discussion: { employeeId: identity.employeeId, directory: options.discussionDirectory },
        }, diagnostics, discussionExposure, options.isDraining);
        return;
      }
      let leavePresence: (() => void) | undefined;
      // 先释放 RPC 订阅，再通知离线，避免向关闭的连接发送离线事件。
      socket.onEnd(() => {
        listener.dispose();
        leavePresence?.();
      });
      leavePresence = registerAIReqConnection(services, identity, ip, employee.employeeNumber);
      setupAIReqChannelServer(socket, services, identity, employee, diagnostics, options.isDraining);
    },
  });
}
