import type { IChannelClient } from "@zcode/rpc";
import { IZCodeAgentService } from "@zcode/services/zcode-agent";
import { connectWebSocketChannel, type WebSocketConnectionOptions } from "./channelWebSocket.js";
import { chatServices } from "./chat-services.js";

export type {
  ChatTurnState,
  RecentChatDirectory,
  RecentChatSession,
  WebChatAgent,
  ZCodeAgentSessionTarget,
} from "@zcode/services/zcode-agent";
export type {
  WebModelSelectionView,
  ModelLevelsView,
  ProviderUsageView,
  ModelLevelChange,
  ModelLevelChoice,
  ModelLevelRole,
  WebModelSelectionService,
} from "@zcode/services/model-selection";
export type { ChatMentionSources } from "./chat-services.js";

export function createWebChatAgent(client: IChannelClient) {
  return chatServices(client, client.getChannel(IZCodeAgentService.channelName));
}

export async function connectWebChatAgent(url: string, options?: WebSocketConnectionOptions) {
  return createWebChatAgent(await connectWebSocketChannel(url, options));
}
