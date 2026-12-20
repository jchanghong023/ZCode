import { connectWebChatAgent } from "@zcode/client/agent";
import { createUuid } from "@zcode/shared/uuid";
import { initializeChatConnection, observeAgentConnection } from "./useAgentConnection.js";

const clientKey = "zcode-web-chat-client";

export function getWebChatClientId(): string {
  try {
    const saved = localStorage.getItem(clientKey);
    if (saved) return saved;
    const id = createUuid();
    localStorage.setItem(clientKey, id);
    return id;
  } catch {
    return createUuid();
  }
}

export const connectBrowserChat = observeAgentConnection(
  "chat",
  undefined,
  async ({ clientId, signal, onClose }) => {
    const url = new URL("/ws/chat", location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("clientId", clientId);
    return initializeChatConnection(
      clientId,
      await connectWebChatAgent(url.toString(), { signal, onClose }),
    );
  },
);
