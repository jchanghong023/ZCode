import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ServiceCollection } from "@zcode/services";
import { isInsideDirectory } from "../web-file-contract.js";
import { currentChatConnection } from "../native/standalone-connection.js";
import { createStandaloneConversationServices } from "../native/standalone-services.js";
import type { ProductionNativeOptions } from "../native/zcodeAgent.js";

async function resolveChatDirectory(root: string, input: string): Promise<string> {
  try {
    if (typeof input === "string" && input.trim()) {
      const rootPath = resolve(root);
      const base = await realpath(rootPath);
      const requested = resolve(rootPath, input);
      // 先拦截根外输入，避免匿名请求触发根外目录读取；解析后再确认内部链接没有越界。
      if (isInsideDirectory(rootPath, requested) || isInsideDirectory(base, requested)) {
        const directory = await realpath(requested);
        if (isInsideDirectory(base, directory) && (await stat(directory)).isDirectory())
          return directory;
      }
    }
  } catch {
    // 错误只描述用户可用的选项，避免泄露服务端真实路径。
  }
  throw Object.assign(new Error("工作目录不可用，请输入服务端工作目录根下已有的目录。"), {
    code: "fault.chat.invalidDirectory",
    publicMessage: true,
  });
}

export function createWebChatServices(
  workspacePath: string,
  production: ProductionNativeOptions,
): ServiceCollection {
  return createStandaloneConversationServices(
    {
      actorKey() {
        const connection = currentChatConnection();
        if (!connection || connection.discussion) throw new Error("聊天连接身份无效。");
        return connection.clientId;
      },
      connection: currentChatConnection,
      resolveDirectory: (path) => resolveChatDirectory(workspacePath, path),
      tuiHistory: production.engine.tuiChatHistory(),
    },
    production,
  );
}
