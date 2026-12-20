import { useEffect, useState } from "react";
import type { WebSocketConnectionCloseEvent } from "@zcode/client";
import { abnormalWebCloseCode, reportWebConnectionDiagnostic } from "#src/platform/index.js";
import type { ChatMentionSources, WebChatAgent, WebModelSelectionService } from "@zcode/client/agent";
import { V4_WIRE_PROTOCOL_VERSION, webHelloMessageSchema } from "@zcode/shared/zcode-protocol-v4";

export const connectionLabels = {
  connecting: "正在连接",
  connected: "已连接",
  reconnecting: "正在重新连接",
  offline: "连接暂不可用",
  incompatible: "协议版本不匹配",
  unconfigured: "未设置服务器",
};

interface AgentServices {
  agent: WebChatAgent;
  models: WebModelSelectionService;
  mentions: ChatMentionSources;
}

export interface AgentConnection extends AgentServices {
  clientId: string;
}

export type ChatConnectionFactory = (options: {
  clientId: string;
  signal: AbortSignal;
  onClose: (event: WebSocketConnectionCloseEvent) => void;
}) => Promise<AgentConnection>;

export class ChatProtocolMismatchError extends Error {
  constructor() {
    super("OMP Chat 协议版本不匹配，请安装匹配版本。");
  }
}

export async function initializeChatConnection(
  clientId: string,
  { agent, models, mentions }: AgentServices,
): Promise<AgentConnection> {
  const reply: unknown = await agent.helloConversationV4();
  // 严格 schema 会先拒绝协议字面量；在解析前区分版本不匹配与握手数据损坏。
  if (
    reply &&
    typeof reply === "object" &&
    "kind" in reply &&
    reply.kind === "hello" &&
    "protocolVersion" in reply &&
    typeof reply.protocolVersion === "number" &&
    reply.protocolVersion !== V4_WIRE_PROTOCOL_VERSION
  ) {
    throw new ChatProtocolMismatchError();
  }
  const hello = webHelloMessageSchema.parse(reply);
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

type ConnectionView = {
  connection: AgentConnection | null;
  status: "connecting" | "connected" | "reconnecting" | "offline" | "incompatible";
};

export function useAgentConnection(connect: ChatConnectionFactory | null, clientId: string) {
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
      } catch (error) {
        if (error instanceof ChatProtocolMismatchError && !signal.aborted) {
          transport.abort();
          // 重连不能解决协议不匹配；保留手动重试，等待用户升级服务。
          setView({ connection: null, status: "incompatible" });
        } else {
          reconnect();
        }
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
