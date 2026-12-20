import { z } from "zod";
import {
  ServiceCollection,
  IFileService,
  IZCodeAgentService,
  IModelSelectionService,
  IProjectService,
  type SessionModelService,
  type WebFileService,
  type WebModelSelectionService,
  type WebProjectService,
} from "@zcode/services";
import { requireSingleFileRequest, workspaceFileSearchInputSchema } from "../web-file-contract.js";
import { searchChatWorkspaceFiles } from "./file-search.js";
import { draftModelTarget, sessionModelService } from "../production/model-selection.js";
import { SessionRuntime } from "./runtime.js";
import { NativeZCodeAgentService, type ProductionNativeOptions, type StandaloneChat } from "./zcodeAgent.js";

const chatFileSearchSchema = workspaceFileSearchInputSchema.extend({
  sessionId: z.string().min(1).optional(),
  workspaceIdentity: z.string().optional(),
  historyProjectSessionId: z.string().min(1).optional(),
});

export function createStandaloneConversationServices(
  source: StandaloneChat,
  production: ProductionNativeOptions,
): ServiceCollection {
  const { engine } = production;
  const agent = new NativeZCodeAgentService(new SessionRuntime(), undefined, source, production);
  return new ServiceCollection()
    .register<Pick<WebFileService, "searchWorkspaceFiles">>(IFileService, {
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
    })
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
    .register<
      SessionModelService &
        Pick<WebModelSelectionService, "getModelLevels"> &
        Partial<Pick<WebModelSelectionService, "getProviderUsage" | "setModelLevel">>
    >(IModelSelectionService, {
      ...sessionModelService(engine, agent),
      ...(!source.discussionDirectory && {
        async getProviderUsage(...args: unknown[]) {
          if (args.length) throw new Error("提供商额度查询不接收参数。");
          return engine.models.providerUsage();
        },
        setModelLevel: engine.models.setModelLevel,
      }),
      async getModelLevels(...args) {
        if (!args.length) return engine.models.getModelLevels();
        requireSingleFileRequest(args.length);
        const { workspacePath, workspaceIdentity, sessionId, historyProjectSessionId } =
          draftModelTarget.parse(args[0]);
        const directory = await agent.resolveChatMentionDirectory(
          { workspacePath, workspaceIdentity },
          sessionId,
          historyProjectSessionId,
        );
        if ((await engine.models.prepareChatModelCatalogue(directory)) === false)
          throw new Error("无法读取项目模型目录。");
        return engine.models.getModelLevels({ workspacePath: directory });
      },
    });
}
