import { ChannelClient, type IMessagePassingProtocol } from "@zcode/rpc";
import type { IServiceAccessor } from "@zcode/services";
import { FREE_DISCUSSION_PROTOCOL, IZCodeAgentService } from "@zcode/services/zcode-agent";
import { RemoteServiceAccess } from "./remoteServiceAccess.js";
import { connectWebSocketChannel, type WebSocketConnectionOptions } from "./channelWebSocket.js";
import { chatServices } from "./chat-services.js";

export { RemoteServiceAccess } from "./remoteServiceAccess.js";
export type {
  RecentChatDirectory,
  RecentChatSession,
  WebChatAgent,
  ZCodeAgentSessionTarget,
} from "@zcode/services/zcode-agent";
export type {
  ModelLevelChoice,
  ModelLevelRole,
  ModelLevelsView,
  WebModelSelectionService,
  WebModelSelectionView,
} from "@zcode/services/model-selection";
export type { ChatMentionSources } from "./chat-services.js";

export async function connectViaWebSocket(
  wsUrl: string,
  options?: WebSocketConnectionOptions,
): Promise<RemoteServiceAccess> {
  return new RemoteServiceAccess(await connectWebSocketChannel(wsUrl, options));
}

export function connectViaProtocol(
  protocol: IMessagePassingProtocol,
  options: { signal?: AbortSignal } = {},
): IServiceAccessor {
  const client = new ChannelClient(protocol);
  // bridge 只释放传输时，旧 RPC 会永久等待，发送前已 claim 的草稿也无法进入失败恢复。
  // 生命周期由调用方持有；终结时复用 ChannelClient 的统一拒绝，包括等待 Initialize 的请求。
  const dispose = () => client.dispose();
  if (options.signal?.aborted) dispose();
  else options.signal?.addEventListener("abort", dispose, { once: true });
  return new RemoteServiceAccess(client);
}

export async function connectFreeDiscussion(url: string, options?: WebSocketConnectionOptions) {
  const client = await connectWebSocketChannel(url, options, FREE_DISCUSSION_PROTOCOL);
  return chatServices(client, client.getChannel(IZCodeAgentService.channelName));
}
