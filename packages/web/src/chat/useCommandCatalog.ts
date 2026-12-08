import { useEffect, useState } from "react";
import {
  conversationCommandCatalogEntrySchema,
  type ConversationCommandCatalogEntry,
} from "@zcode/shared/zcode-protocol-v4";
import type { AgentConnection } from "./useAgentConnection.js";

const emptyCommands: readonly ConversationCommandCatalogEntry[] = [];

export function useCommandCatalog(
  connection: AgentConnection | null,
  workspacePath: string,
  workspaceIdentity: string | undefined,
  sessionId: string | undefined,
  historyProjectSessionId: string | undefined,
) {
  const [catalog, setCatalog] = useState<{
    connection: AgentConnection;
    scope: string;
    commands: readonly ConversationCommandCatalogEntry[];
  }>();
  const scope = JSON.stringify([
    workspacePath,
    workspaceIdentity,
    sessionId,
    historyProjectSessionId,
  ]);
  useEffect(() => {
    if (!connection || !workspacePath) return;
    let active = true;
    void connection.agent
      .getConversationCommandCatalog({
        workspacePath,
        workspaceIdentity,
        sessionId,
        ...(historyProjectSessionId && { historyProjectSessionId }),
      })
      .then(({ commands }) => {
        if (!active) return;
        const entries = commands.flatMap((command) => {
          const parsed = conversationCommandCatalogEntrySchema.safeParse(command);
          return parsed.success ? [parsed.data] : [];
        });
        setCatalog({ connection, scope, commands: entries });
      })
      .catch(() => {
        if (active) setCatalog(undefined);
      });
    return () => {
      active = false;
    };
  }, [connection, scope, workspacePath, workspaceIdentity, sessionId, historyProjectSessionId]);
  return catalog?.connection === connection && catalog.scope === scope
    ? catalog.commands
    : emptyCommands;
}
