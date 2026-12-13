/**
 * slashCommandHelpers — 纯函数辅助工具，供 SlashCommandPlugin.tsx 使用
 */
import type { ConversationCommandCatalogEntry } from "@zcode/shared/zcode-protocol-v4";
import type { PromptInputSuggestionItem } from "./lib/promptInputTriggers.js";

export function buildConversationCommandSuggestions(
  commands: readonly ConversationCommandCatalogEntry[],
  source: ConversationCommandCatalogEntry["source"],
): PromptInputSuggestionItem[] {
  return commands
    .filter((command) => command.source === source)
    .map((command) => ({
      id: `conversation-command:${command.name}`,
      trigger: "/",
      value: command.name,
      label: `/${command.name}`,
      description: command.description,
    }));
}


