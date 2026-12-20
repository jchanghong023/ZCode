import type { ServiceCollection } from "@zcode/services";
import { currentChatConnection } from "../native/standalone-connection.js";
import { createStandaloneConversationServices } from "../native/standalone-services.js";
import type { ProductionNativeOptions } from "../native/zcodeAgent.js";

export function createDiscussionServices(
  directory: string,
  production: ProductionNativeOptions,
): ServiceCollection {
  return createStandaloneConversationServices(
    {
      actorKey() {
        const connection = currentChatConnection();
        if (!connection?.discussion || connection.discussion.directory !== directory)
          throw new Error("讨论连接身份无效。");
        return `discussion:${connection.discussion.employeeId}:${connection.clientId}`;
      },
      discussionDirectory: () => directory,
    },
    production,
  );
}
