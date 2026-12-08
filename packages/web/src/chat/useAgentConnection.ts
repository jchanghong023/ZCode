import { useEffect, useState } from "react";
import {
  connectWebChatAgent,
  type WebChatAgent,
  type WebModelSelectionView,
  type ChatMentionSources,
} from "@zcode/client/agent";
import { createUuid } from "@zcode/shared/uuid";
import { V4_WIRE_PROTOCOL_VERSION, webHelloMessageSchema } from "@zcode/shared/zcode-protocol-v4";

const clientKey = "zcode-web-chat-client";

function getBrowserId(): string {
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
  agent: WebChatAgent;
  mentions: ChatMentionSources;
  clientId: string;
  modelCatalog: WebModelSelectionView;
}

type ConnectionView = {
  connection: AgentConnection | null;
  status: "connecting" | "connected" | "reconnecting" | "offline";
};

export function useAgentConnection() {
  const [clientId] = useState(getBrowserId);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<ConnectionView>({ connection: null, status: "connecting" });

  useEffect(() => {
    const lifetime = new AbortController();
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delays = [500, 1000, 2000, 4000, 8000];
    const url = new URL("/ws/chat", location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("clientId", clientId);

    async function connect(): Promise<void> {
      timer = undefined;
      const transport = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, transport.signal]);
      let disconnected = false;
      const reconnect = () => {
        if (disconnected || lifetime.signal.aborted) return;
        disconnected = true;
        transport.abort();
        const delay = delays[attempt++];
        setView({ connection: null, status: delay === undefined ? "offline" : "reconnecting" });
        if (delay !== undefined) timer = setTimeout(() => void connect(), delay);
      };
      try {
        const { agent, getModelCatalog, mentions } = await connectWebChatAgent(url.toString(), {
          signal,
          onClose: reconnect,
        });
        const hello = webHelloMessageSchema.parse(await agent.helloConversationV4());
        if (hello.protocolVersion !== V4_WIRE_PROTOCOL_VERSION)
          throw new Error("Agent protocol mismatch");
        await agent.initializeConversationV4({
          kind: "clientHello",
          protocolVersion: hello.protocolVersion,
          clientId,
        });
        const modelCatalog = await getModelCatalog();
        if (signal.aborted) return;
        attempt = 0;
        setView({ connection: { agent, clientId, modelCatalog, mentions }, status: "connected" });
      } catch {
        reconnect();
      }
    }

    void connect();
    return () => {
      lifetime.abort();
      clearTimeout(timer);
    };
  }, [clientId, retry]);

  return {
    ...view,
    clientId,
    reconnect: () => {
      setView({ connection: null, status: "reconnecting" });
      setRetry((value) => value + 1);
    },
  };
}
