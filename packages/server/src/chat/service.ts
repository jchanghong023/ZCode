import { AsyncLocalStorage } from "node:async_hooks";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import {
  ServiceCollection,
  IFileService,
  IZCodeAgentService,
  IModelSelectionService,
  IProjectService,
  type WebFileService,
  type WebProjectService,
} from "@zcode/services";
import {
  isInsideDirectory,
  requireSingleFileRequest,
  workspaceFileSearchInputSchema,
} from "../web-file-contract.js";
import { searchChatWorkspaceFiles } from "./file-search.js";
import { SessionRuntime } from "../native/runtime.js";
import { draftModelTarget, sessionModelService } from "../production/model-selection.js";
import { NativeZCodeAgentService, type ProductionNativeOptions } from "../native/zcodeAgent.js";

interface ChatConnection {
  clientId: string;
  discussion?: { employeeId: string; directory: string };
}

const browser = new AsyncLocalStorage<ChatConnection>();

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

const chatFileSearchSchema = workspaceFileSearchInputSchema.extend({
  sessionId: z.string().min(1).optional(),
  workspaceIdentity: z.string().optional(),
  historyProjectSessionId: z.string().min(1).optional(),
});

function chatFiles(agent: NativeZCodeAgentService): Pick<WebFileService, "searchWorkspaceFiles"> {
  return {
    async searchWorkspaceFiles(request) {
      requireSingleFileRequest(arguments.length);
      const {
        rootPath,
        query,
        limit = 10,
        sessionId,
        workspaceIdentity,
        historyProjectSessionId,
      } = chatFileSearchSchema.parse(request);
      const directory = await agent.resolveChatMentionDirectory(
        { workspacePath: rootPath, workspaceIdentity },
        sessionId,
        historyProjectSessionId,
      );

      return searchChatWorkspaceFiles(directory, query, limit);
    },
  };
}

export function createWebChatServices(
  workspacePath: string,
  production: ProductionNativeOptions,
  localTuiHistory = false,
  discussionOnly = false,
): ServiceCollection {
  const runtime = new SessionRuntime();
  const agent = new NativeZCodeAgentService(
    runtime,
    undefined,
    {
      actorKey: () => {
        const connection = browser.getStore();
        if (!connection) throw new Error("聊天连接身份无效。");
        const { clientId, discussion } = connection;
        return discussion ? `discussion:${discussion.employeeId}:${clientId}` : clientId;
      },
      discussionOnly,
      discussionDirectory: () => browser.getStore()?.discussion?.directory,
      resolveDirectory: (path) => resolveChatDirectory(workspacePath, path),
      tuiHistory: localTuiHistory ? production.engine.tuiChatHistory() : undefined,
    },
    production,
  );
  return new ServiceCollection()
    .register<Pick<WebFileService, "searchWorkspaceFiles">>(IFileService, chatFiles(agent))
    .register<Pick<WebProjectService, "readTree">>(IProjectService, {
      async readTree(...args: unknown[]) {
        if (args.length) throw new Error("会话提及列表不接收参数。");
        const directories = await agent.listChatMentionDirectories();
        const projects = directories.map(({ sessions }, index) => ({
          id: String(index),
          name: sessions[0].entry.workspacePath,
        }));
        const tasks = directories.flatMap(({ sessions }, index) =>
          sessions.map(({ entry: { sessionId, ...session }, createdAt, lastActivityAt }) => ({
            ...session,
            taskId: sessionId,
            projectId: String(index),
            createdAt,
            updatedAt: lastActivityAt,
          })),
        );
        return { projects, tasks };
      },
    })
    .register(IZCodeAgentService, agent)
    .register(IModelSelectionService, {
      ...sessionModelService(production.engine, agent),
      async getProviderUsage(...args: unknown[]) {
        if (args.length) throw new Error("提供商额度查询不接收参数。");
        return production.engine.models.providerUsage();
      },
      setModelLevel: (...args) => production.engine.models.setModelLevel(...args),
      async getModelLevels(...args) {
        if (!args.length) return production.engine.models.getModelLevels();
        requireSingleFileRequest(args.length);
        const { workspacePath, workspaceIdentity, sessionId, historyProjectSessionId } =
          draftModelTarget.parse(args[0]);
        const directory = await agent.resolveChatMentionDirectory(
          { workspacePath, workspaceIdentity },
          sessionId,
          historyProjectSessionId,
        );
        if ((await production.engine.models.prepareChatModelCatalogue(directory)) === false)
          throw new Error("无法读取项目模型目录。");
        return production.engine.models.getModelLevels({ workspacePath: directory });
      },
    });
}

export function bindWebChatConnection<T extends object>(service: T, connection: ChatConnection): T {
  return new Proxy(service, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        browser.run(connection, () => {
          if (
            key === "sendConversationCommandV4" &&
            (args[0] as { envelope?: { clientId?: string } } | undefined)?.envelope?.clientId !==
              connection.clientId
          )
            throw new Error("聊天连接身份已变化，请刷新页面。");
          return Reflect.apply(value, target, args);
        });
    },
  });
}
