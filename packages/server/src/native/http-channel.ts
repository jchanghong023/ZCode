import type { ISocket } from "@zcode/rpc";
import {
  IZCodeAgentService, IModelSelectionService, IFileService, IProjectService,
  type ServiceCollection, type ServiceExposurePolicy,
} from "@zcode/services";
import { setupChannelServer, type ConnectionDiagnostics } from "../http.js";
import { bindWebChatConnection, type ChatConnection } from "./standalone-connection.js";

export function setupChatChannelServer(
  socket: ISocket,
  services: ServiceCollection,
  connection: ChatConnection,
  diagnostics: ConnectionDiagnostics,
  exposure: ServiceExposurePolicy,
  draining?: () => boolean,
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
    exposure,
    diagnostics,
    draining,
    (channel, member) => channel === IModelSelectionService.channelName && member === "setModelLevel",
  );
}
