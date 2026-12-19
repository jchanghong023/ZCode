import { useEffect, useState } from "react";
import type { WebSocketConnectionCloseEvent } from "@zcode/client";
import { abnormalWebCloseCode, reportWebConnectionDiagnostic } from "#src/platform/index.js";
import {
  connectWebChatAgent,
  type WebChatAgent,
  type ChatMentionSources,
} from "@zcode/client/agent";
import { createUuid } from "@zcode/shared/uuid";
import { V4_WIRE_PROTOCOL_VERSION, webHelloMessageSchema } from "@zcode/shared/zcode-protocol-v4";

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

export interface AgentConnection {
  models: Awaited<ReturnType<typeof connectWebChatAgent>>["models"];
  agent: WebChatAgent;
  mentions: ChatMentionSources;
  clientId: string;
}

export type ChatConnectionFactory = (options: {
  clientId: string;
  signal: AbortSignal;
  onClose: (event: WebSocketConnectionCloseEvent) => void;
}) => Promise<AgentConnection>;

export async function initializeChatConnection(
  clientId: string,
  { agent, models, mentions }: Awaited<ReturnType<typeof connectWebChatAgent>>,
): Promise<AgentConnection> {
  const hello = webHelloMessageSchema.parse(await agent.helloConversationV4());
  if (hello.protocolVersion !== V4_WIRE_PROTOCOL_VERSION)
    throw new Error("Agent protocol mismatch");
  await agent.initializeConversationV4({
    kind: "clientHello",
    protocolVersion: hello.protocolVersion,
    clientId,
  });
  return { agent, models, clientId, mentions };
}

export function observeAgentConnection(
  surface: "chat" | "discussion",
  pageId: string | undefined,
  connect: ChatConnectionFactory,
): ChatConnectionFactory {
  let attempted = false;
  return async ({ clientId, signal, onClose }) => {
    const identity = { clientId, pageId };
    const phase = attempted ? "reconnect" : "initial";
    attempted = true;
    let ready = false;
    try {
      const connection = await connect({
        clientId,
        signal,
        onClose(event) {
          if (!signal.aborted) {
            if (!ready) {
              reportWebConnectionDiagnostic(surface, identity, {
                phase, status: event.code === 4003 ? "denied" : "failed",
              });
            } else {
              const closeCode = abnormalWebCloseCode(event.code);
              if (closeCode !== undefined) {
                reportWebConnectionDiagnostic(surface, identity, { phase: "close", status: "abnormal", closeCode });
              }
            }
          }
          onClose(event);
        },
      });
      ready = true;
      return connection;
    } catch (error) {
      if (!signal.aborted) reportWebConnectionDiagnostic(surface, identity, { phase, status: "failed" });
      throw error;
    }
  };
}

const connectBrowserChat = observeAgentConnection("chat", undefined, async ({ clientId, signal, onClose }) => {
  const url = new URL("/ws/chat", location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("clientId", clientId);
  return initializeChatConnection(
    clientId,
    await connectWebChatAgent(url.toString(), { signal, onClose }),
  );
});

type ConnectionView = {
  connection: AgentConnection | null;
  status: "connecting" | "connected" | "reconnecting" | "offline";
};

export function useAgentConnection(
  connect: ChatConnectionFactory | null = connectBrowserChat,
  clientIdOverride?: string,
) {
  const [clientId] = useState(() => clientIdOverride ?? getWebChatClientId());
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<ConnectionView>({ connection: null, status: "connecting" });

  useEffect(() => {
    if (!connect) return;
    let disposed = false;
    let activeTransport: AbortController | undefined;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delays = [500, 1000, 2000, 4000, 8000];
    const start = async (): Promise<void> => {
      timer = undefined;
      // 每次只有一个连接；换连接和卸载都取消它，无需旧浏览器没有的 AbortSignal.any。
      const transport = (activeTransport = new AbortController());
      const { signal } = transport;
      const reconnect = () => {
        if (disposed || signal.aborted) return;
        transport.abort();
        const delay = delays[attempt++];
        setView({ connection: null, status: delay === undefined ? "offline" : "reconnecting" });
        if (delay !== undefined) timer = setTimeout(() => void start(), delay);
      };
      try {
        const connection = await connect({
          clientId,
          signal,
          onClose: reconnect,
        });
        if (signal.aborted) return;
        attempt = 0;
        setView({ connection, status: "connected" });
      } catch {
        reconnect();
      }
    };

    void start();
    return () => {
      disposed = true;
      clearTimeout(timer);
      activeTransport?.abort();
    };
  }, [clientId, connect, retry]);

  return {
    ...(connect ? view : { connection: null, status: "unconfigured" as const }),
    clientId,
    reconnect: () => {
      setView({ connection: null, status: "reconnecting" });
      setRetry((value) => value + 1);
    },
  };
}
