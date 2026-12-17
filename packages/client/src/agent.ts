import { ProxyChannel, type IChannel, type IChannelClient } from "@zcode/rpc";
import {
  IFileService,
  IProjectService,
  type WebFileService,
  type WebProjectService,
} from "@zcode/services";
import {
  IZCodeAgentService,
  FREE_DISCUSSION_PROTOCOL,
  WEB_CHAT_AGENT_EVENTS,
  WEB_CHAT_AGENT_METHODS,
  type WebChatAgent,
} from "@zcode/services/zcode-agent";
import {
  IModelSelectionService,
  CHAT_MODEL_METHODS,
  type WebModelSelectionService,
} from "@zcode/services/model-selection";
import { connectWebSocketChannel, type WebSocketConnectionOptions } from "./channelWebSocket.js";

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
export interface ChatMentionSources {
  searchWorkspaceFiles(
    request: Parameters<WebFileService["searchWorkspaceFiles"]>[0] & {
      sessionId?: string;
      workspaceIdentity?: string;
      historyProjectSessionId?: string;
    },
  ): ReturnType<WebFileService["searchWorkspaceFiles"]>;
  readSessionTree: WebProjectService["readTree"];
}

const agentMembers = new Set([...WEB_CHAT_AGENT_METHODS, ...WEB_CHAT_AGENT_EVENTS]);
const modelSelectionMembers = new Set(CHAT_MODEL_METHODS);

function chatServices(
  client: IChannelClient,
  channel: IChannel,
): {
  agent: WebChatAgent;
  models: WebModelSelectionService;
  mentions: ChatMentionSources;
} {
  const models = ProxyChannel.toService<WebModelSelectionService>(
    client.getChannel(IModelSelectionService.channelName),
    { members: modelSelectionMembers },
  );
  const files = ProxyChannel.toService<Pick<WebFileService, "searchWorkspaceFiles">>(
    client.getChannel(IFileService.channelName),
    { members: new Set(["searchWorkspaceFiles"]) },
  );
  const projects = ProxyChannel.toService<Pick<WebProjectService, "readTree">>(
    client.getChannel(IProjectService.channelName),
    { members: new Set(["readTree"]) },
  );
  return {
    agent: ProxyChannel.toService<WebChatAgent>(channel, {
      members: agentMembers,
    }),
    models,
    mentions: {
      searchWorkspaceFiles: (request) => files.searchWorkspaceFiles(request),
      readSessionTree: () => projects.readTree(),
    },
  };
}

export function createWebChatAgent(client: IChannelClient) {
  return chatServices(client, client.getChannel(IZCodeAgentService.channelName));
}

export async function connectWebChatAgent(url: string, options?: WebSocketConnectionOptions) {
  return createWebChatAgent(await connectWebSocketChannel(url, options));
}

export async function connectFreeDiscussion(url: string, options?: WebSocketConnectionOptions) {
  const client = await connectWebSocketChannel(url, options, FREE_DISCUSSION_PROTOCOL);
  const channel = client.getChannel(IZCodeAgentService.channelName);
  return chatServices(client, {
    call: channel.call.bind(channel),
    listen: (event, arg) =>
      channel.listen(
        event === "onDynamicRecentChatSessionsChanged" ? "onDynamicFreeDiscussionChanged" : event,
        arg,
      ),
  });
}
