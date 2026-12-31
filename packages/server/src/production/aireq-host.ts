import { join } from "node:path";
import {
  IBroadcastService,
  IModelSelectionService,
  IZCodeAgentService,
  ServiceCollection,
  type SessionModelService,
} from "@zcode/services";
import { IAIReqService } from "@zcode/services/aireq";
import { createAIReqHttpServer } from "../aireq/http.js";
import {
  AIReqService,
  companyTransferClient,
  configureAIReqAdministrators,
  drainRedZoneImport,
  fileTransfer,
  openProduction,
  setOmpDefaultModel,
  startRedZoneImport,
  withAIReqIdentity,
} from "../aireq/contract.js";
import { createDiscussionServices } from "../aireq/discussion-service.js";
import { readPublishedSkills } from "../aireq/published-skills.js";
import { isAIReqAdministrator } from "../aireq/system-allowlist.js";
import { AIReqTeamModelSettings } from "../aireq/team-models.js";
import { InMemoryBroadcastService } from "../native/broadcast.js";
import { SessionRuntime } from "../native/runtime.js";
import { NativeZCodeAgentService, type ProductionNativeOptions } from "../native/zcodeAgent.js";
import { type HostDefinition, type ProductionOptions, runProduction } from "./host.js";
import { sessionModelService } from "./model-selection.js";
import { OmpEngine } from "./omp.js";
import { registerProductionPlatformServices } from "./platform-services.js";
import { publishedFilePreviewResponse, publishedFileResponse } from "./published-files.js";

const aireqHost: HostDefinition = {
  configure(config) {
    process.env["ZCODE_CLOUDDRAGON_MODE"] = config.cloud;
    if (config.zone === "yellow" && config.cloud === "mock") {
      process.env["ZCODE_CLOUDDRAGON_MOCK_DB"] = join(config.root, "clouddragon.sqlite");
    }
  },
  async assemble({ config, sdk, startup, http, webProxyToken, defer }) {
    startup.stage = "db";
    configureAIReqAdministrators(config.appendAdmins);
    // 内部开发双区可只指定区域，仍共用同一开发根，必须与家庭部署一样保护项目目录。
    const directoryScope = config.developmentRoot ??
      (config.mode === "home" ? config.productRoot ?? config.exchange : undefined);
    const store = openProduction(config.zone, config.root, config.exchange, directoryScope);
    defer(() => store.db.close());
    const engine = new OmpEngine(sdk, store);
    // 模型供应商故障只影响发送和选择模型，不应阻塞工作台、历史或交接读取。
    const discovery = engine.models.discover(config.workspace, setOmpDefaultModel);
    defer(async () => {
      await engine.stop();
      await discovery;
    });
    startup.stage = "services";
    // 公司单向传输固定使用 GreeneTransClient 的 Windows 标准安装位置；工具缺失或平台不支持时
    // 记录发送失败，不能误投家庭目录并报告成功。
    const company = config.mode === "company" ? companyTransferClient() : undefined;
    const transfer = fileTransfer(store, company);
    const teamModels = new AIReqTeamModelSettings(sdk, engine.models, config.workspace, store, isAIReqAdministrator, setOmpDefaultModel);
    const business = new AIReqService(transfer, teamModels);
    const agents: NativeZCodeAgentService[] = [];
    defer(async () => {
      const results = await Promise.allSettled(agents.map((agent) => agent.stop()));
      const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "关闭团队会话运行时失败。");
    });
    // 先终结已接纳业务调用，防止它在原生会话服务停止后才登记评审任务。
    defer(() => business.stopHandoff(true));
    const production: ProductionNativeOptions = {
      engine,
      store,
      team: {
        runAsActor(actor, operation) {
          const separator = actor.indexOf(":");
          withAIReqIdentity({ employeeId: actor.slice(0, separator), clientId: actor.slice(separator + 1) }, operation);
        },
        readSkills: (workspacePath) => readPublishedSkills(store, workspacePath),
        refreshModelDefault: () => teamModels.refreshDefaultIfChanged(),
      },
    };
    const services = new ServiceCollection();
    const runtime = new SessionRuntime();
    const native = new NativeZCodeAgentService(runtime, business, undefined, production);
    agents.push(native);
    business.bindReviewRuntime((work) => native.enqueueDocumentReview(work));
    business.bindDiscussionHistoryRuntime((sessionId, logEpoch, seq) =>
      native.clearDiscussionHistory(sessionId, logEpoch, seq),
    );
    services.register(IAIReqService, business.remote);
    services.register(IZCodeAgentService, native);
    services.register<SessionModelService>(IModelSelectionService, sessionModelService(engine, native));
    services.register(IBroadcastService, new InMemoryBroadcastService());
    await registerProductionPlatformServices(services, runtime, store);
    let stopImport = config.zone === "red" ? startRedZoneImport(store) : undefined;
    const stopImporter = () => {
      stopImport?.();
      stopImport = undefined;
    };
    defer(stopImporter);
    const discussionServices = createDiscussionServices(config.discussionDirectory, production);
    const discussion = discussionServices.get(IZCodeAgentService) as NativeZCodeAgentService;
    agents.push(discussion);
    startup.stage = "listen";
    const server = createAIReqHttpServer(services, {
      ...http,
      downloadPublishedFile: (id) => publishedFileResponse(store, id),
      previewPublishedFile: (id) => publishedFilePreviewResponse(store, id),
      discussionDirectory: config.discussionDirectory,
      discussionServices,
      webProxyToken,
    });
    defer(() => server.stop(true));
    return {
      port: server.port!,
      drain() {
        stopImporter();
        if (config.zone === "red") drainRedZoneImport();
        business.pauseHandoff();
      },
      activeTasks: () => engine.getActiveTaskCount((function* () {
        for (const agent of agents) yield* agent.activeTaskKeys();
      })()) + business.activeHandoffCount() + business.activeBusinessCallCount(),
      handoff: () => business.readHandoffStatus(),
      modelProbe: () => engine.models.defaultModelProbe,
    };
  },
};

export function startAIReqProduction(options: ProductionOptions) {
  return runProduction(options, aireqHost);
}
