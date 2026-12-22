export const webAgentChatModule = {
  id: "web-agent-chat",
  requires: ["client", "shared", "ui", "web-platform"],
  provides: ["web-agent-chat"],
  publicEntrypoints: ["FreeDiscussion.tsx", "useAgentConnection.ts"],
} as const;
