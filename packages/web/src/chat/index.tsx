import {
  PlatformProvider,
  ServiceProvider,
  TooltipProvider,
  ZCodeIntlProvider,
  getDisconnectedRemoteServices,
} from "@zcode/ui/web-chat-view";
import { createWebPlatform } from "../platform/index.js";
import { ChatApp, type ChatAppProps } from "./ChatApp.js";
import "./styles.css";

export {
  getWebChatClientId,
  initializeChatConnection,
  type AgentConnection,
  type ChatConnectionFactory,
} from "./useAgentConnection.js";

export type { ChatAppProps as WebChatProps } from "./ChatApp.js";

const webPlatform = createWebPlatform();

export function WebChat(props: ChatAppProps) {
  return (
    <PlatformProvider platform={webPlatform}>
      <ZCodeIntlProvider>
        {/* 独立页未提供的原生宿主能力保留断开的服务端口。 */}
        <ServiceProvider services={getDisconnectedRemoteServices()}>
          <TooltipProvider>
            <ChatApp {...props} />
          </TooltipProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>
    </PlatformProvider>
  );
}
