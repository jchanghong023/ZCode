import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  ServiceCollection,
  IFileService,
  IZCodeAgentService,
  IModelSelectionService,
  IProjectService,
  type WebFileService,
  type WebProjectService,
  type WebWorkspaceFileEntry,
} from "@zcode/services";
import { WORKSPACE_FILE_SEARCH_DISPLAY_CAP } from "@zcode/shared/workspaceFileSearch";
import { requireSingleFileRequest, workspaceFileSearchInputSchema } from "../web-file-contract.js";
import { SessionRuntime } from "../native/runtime.js";
import { NativeZCodeAgentService, type ProductionNativeOptions } from "../native/zcodeAgent.js";

const browser = new AsyncLocalStorage<string>();

function isInsideDirectory(root: string, directory: string): boolean {
  const fromRoot = relative(root, directory);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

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

      const needle = query.trim().toLowerCase();
      const cap = Math.min(Math.trunc(limit), WORKSPACE_FILE_SEARCH_DISPLAY_CAP);
      const results: WebWorkspaceFileEntry[] = [];
      async function visit(folder: string): Promise<void> {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const file = resolve(folder, entry.name);
          if (entry.isDirectory()) await visit(file);
          else if (entry.isFile()) {
            const relativePath = relative(directory, file).split(sep).join("/");
            if (relativePath.toLowerCase().includes(needle)) {
              results.push({ path: relativePath, relativePath });
            }
          }
          if (results.length >= cap) return;
        }
      }
      if (cap > 0) await visit(directory);
      return results;
    },
  };
}

export function createWebChatServices(
  workspacePath: string,
  production: ProductionNativeOptions,
  localTuiHistory = false,
): ServiceCollection {
  const runtime = new SessionRuntime();
  const agent = new NativeZCodeAgentService(
    runtime,
    undefined,
    {
      actorKey: () => {
        const id = browser.getStore();
        if (!id) throw new Error("聊天连接身份无效。");
        return id;
      },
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
    .register(IModelSelectionService, production.engine);
}

export function bindWebChatConnection<T extends object>(
  service: T,
  clientId: string,
): T {
  return new Proxy(service, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        browser.run(clientId, () => {
          if (
            key === "sendConversationCommandV4" &&
            (args[0] as { envelope?: { clientId?: string } } | undefined)?.envelope?.clientId !==
              clientId
          )
            throw new Error("聊天连接身份已变化，请刷新页面。");
          return Reflect.apply(value, target, args);
        });
    },
  });
}
