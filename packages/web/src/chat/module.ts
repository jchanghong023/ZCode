export const webAgentChatModule = {
  id: "web-agent-chat",
  requires: ["client", "shared", "ui", "web-platform"],
  provides: ["web-agent-chat"],
  publicEntrypoints: ["index.tsx", "FreeDiscussion.tsx", "useAgentConnection.ts"],
} as const;
