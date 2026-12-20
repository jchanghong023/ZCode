import { createServiceLogger } from "@zcode/services/logger";
import {
  CHAT_MODEL_METHODS, IFileService, IModelSelectionService, IProjectService, IZCodeAgentService,
  type ServiceCollection, type ServiceExposurePolicy,
} from "@zcode/services";
import { WEB_CHAT_AGENT_EVENTS, WEB_CHAT_AGENT_METHODS } from "@zcode/services/zcode-agent";
import {
  createHttpServer, connectionDiagnostics, opaqueUuid, publicService,
  type ConnectionDiagnostics, type HttpServerOptions,
} from "../http.js";
import { setupChatChannelServer } from "../native/http-channel.js";

const logger = createServiceLogger("http");

const chatExposure: ServiceExposurePolicy = {
  allowedMembers: new Map([
    publicService(IFileService, ["searchWorkspaceFiles"]),
    publicService(IProjectService, ["readTree"]),
    publicService(IModelSelectionService, CHAT_MODEL_METHODS),
    publicService(IZCodeAgentService, WEB_CHAT_AGENT_METHODS, WEB_CHAT_AGENT_EVENTS),
  ]),
};

export function createChatHttpServer(services: ServiceCollection, options: HttpServerOptions) {
  return createHttpServer<{ diagnostics: ConnectionDiagnostics; kind: "chat"; clientId: string }>(options, {
    register(app) {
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
    },
    open(ws, socket) {
      const { clientId, diagnostics } = ws.data;
      setupChatChannelServer(socket, services, { clientId }, diagnostics, chatExposure, options.isDraining);
    },
  });
}
