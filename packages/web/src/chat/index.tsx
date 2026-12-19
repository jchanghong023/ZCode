// 与 AIReq 一样，聊天加载共享工具记录前先补齐旧浏览器缺少的排序 API。
import "core-js/stable/array/to-sorted";
import { useMemo } from "react";
import type { IPlatformService } from "@zcode/shared";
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

export { FreeDiscussion } from "./FreeDiscussion.js";
export {
  getWebChatClientId,
  initializeChatConnection,
  type AgentConnection,
  observeAgentConnection,
  type ChatConnectionFactory,
} from "./useAgentConnection.js";

export interface WebChatProps extends ChatAppProps {
  writeClipboardText?: IPlatformService["writeClipboardText"];
  downloadPublishedFile?: IPlatformService["downloadPublishedFile"];
}

const webPlatform = createWebPlatform();

export function WebChat({ writeClipboardText, downloadPublishedFile, ...props }: WebChatProps) {
  const platform = useMemo(
    () =>
      writeClipboardText || downloadPublishedFile
        ? {
            ...webPlatform,
            writeClipboardText: writeClipboardText ?? webPlatform.writeClipboardText,
            downloadPublishedFile: downloadPublishedFile ?? webPlatform.downloadPublishedFile,
          }
        : webPlatform,
    [writeClipboardText, downloadPublishedFile],
  );
  return (
    <PlatformProvider platform={platform}>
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
