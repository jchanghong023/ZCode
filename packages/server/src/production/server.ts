import { dirname, resolve } from "node:path";
import {
  ServiceCollection,
  type SessionModelService,
  IBroadcastService,
  IModelSelectionService,
  IZCodeAgentService,
} from "@zcode/services";
import { IAIReqService } from "@zcode/services/aireq";
import { createServiceLogger } from "@zcode/services/logger";
import {
  type Deployment,
  loadDeployment,
  resolveConfigPath,
  offlineHelp,
  parseDeploymentArgs,
  prepareDiscussionDirectory,
  productionHelp,
} from "./options.js";
import { startChatDiscovery } from "./chat-discovery.js";
import type { SdkModules } from "./omp-sdk.js";
import { sessionModelService } from "./model-selection.js";
import { publishedFileResponse } from "./published-files.js";

const logger = createServiceLogger("production");
export async function startProduction(options: {
  sdk: () => Promise<SdkModules>;
  staticRoot?: string;
  args?: string[];
  deployment?: Deployment;
  singlePort?: boolean;
  serviceHelp?: string;
}) {
  const { singlePort, serviceHelp } = options;
  let config = options.deployment;
  if (!config) {
    const args = parseDeploymentArgs(options.args ?? process.argv.slice(2));
    if (args.help) {
      const usage = singlePort ? offlineHelp : productionHelp;
      process.stdout.write(serviceHelp ? `${serviceHelp}\n${usage}\n` : `${usage}\n`);
      return;
    }
    const base = singlePort
      ? dirname(process.execPath)
      : resolve(import.meta.dir, import.meta.dir.endsWith("dist") ? "../../.." : "../../../..");
    config = await loadDeployment(
      resolveConfigPath(args.config, base),
      singlePort ? "offline" : "prod",
      base,
    );
  }
  config.discussionDirectory = await prepareDiscussionDirectory(config.discussionDirectory);
  const mode = singlePort ? "offline" : config.devRoot ? "dev" : "prod";
  if (mode === "prod") {
    const state = config.computer ? "开启" : "关闭";
    process.stdout.write(`OMP 浏览器操作：${state}，计算机操作：${state}\n`);
  }
  process.env["ZCODE_OMP_COMPUTER"] = config.computer ? "1" : "0";
  if (config.ompConfigRoot) process.env["OMP_CONFIG_ROOT"] = config.ompConfigRoot;
  const ompProfile = config.profile ?? process.env["OMP_PROFILE"] ?? "default";
  const webProxyToken =
    !singlePort && options.deployment ? process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"] : undefined;
  delete process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"];
  if (config.profile !== undefined) process.env["OMP_PROFILE"] = config.profile;
  process.env["ZCODE_CLOUDDRAGON_MODE"] = config.cloud;
  if (config.zone === "yellow" && config.cloud === "mock") {
    process.env["ZCODE_CLOUDDRAGON_MOCK_DB"] = resolve(config.root, "clouddragon.sqlite");
  }
  // 准备 SDK 可能阻塞在安装或跨实例锁上，需在监听前先反馈启动阶段。
  logger.info(undefined, "正在准备 OMP SDK", {
    configPath: config.configPath,
    mode,
    zone: config.zone,
  });
  const sdk = await options.sdk();
  const {
    openProduction,
    fileTransfer,
    startRedZoneImport,
    AIReqService,
    configureAIReqAdministrators,
  } = await import("../aireq/contract.js");
  const { OmpEngine } = await import("./omp.js");
  configureAIReqAdministrators(config.appendAdmins);
  const store = openProduction(config.zone, config.root, config.exchange);
  let stopImport: (() => void) | undefined;
  const closeStore = () => {
    stopImport?.();
    store.db.close();
  };
  process.once("exit", closeStore);
  const engine = new OmpEngine(sdk, store);
  await engine.models.discover(config.workspace);
  const { createHttpServer } = await import("../http.js");
  const { SessionRuntime } = await import("../native/runtime.js");
  const { NativeZCodeAgentService } = await import("../native/zcodeAgent.js");
  const { InMemoryBroadcastService } = await import("../native/broadcast.js");
  const { createWebChatServices } = await import("../chat/service.js");
  const { registerProductionPlatformServices } = await import("./platform-services.js");
  const services = new ServiceCollection();
  const runtime = new SessionRuntime();
  const business = new AIReqService(fileTransfer(store));
  const native = new NativeZCodeAgentService(runtime, business, undefined, { engine, store });
  business.bindReviewRuntime((work) => native.enqueueDocumentReview(work));
  business.bindDiscussionHistoryRuntime((sessionId, logEpoch, seq) =>
    native.clearDiscussionHistory(sessionId, logEpoch, seq),
  );
  services.register(IAIReqService, business.remote);
  services.register(IZCodeAgentService, native);
  services.register<SessionModelService>(
    IModelSelectionService,
    sessionModelService(engine, native),
  );
  services.register(IBroadcastService, new InMemoryBroadcastService());
  await registerProductionPlatformServices(services, runtime, store);
  if (config.zone === "red") stopImport = startRedZoneImport(store);
  const staticRoot = options.staticRoot ?? process.env["ZCODE_WEB_STATIC_ROOT"]?.trim();
  const chatServices = createWebChatServices(
    config.workspace,
    { engine, store },
    config.localTuiHistory,
  );
  const server = createHttpServer(services, {
    downloadPublishedFile: (id) => publishedFileResponse(store, id),
    port: config.port,
    host: config.host,
    webProxyToken,
    chatServices,
    discussionDirectory: config.discussionDirectory,
    discussionServices: config.localTuiHistory
      ? chatServices
      : createWebChatServices(config.discussionDirectory, { engine, store }, true, true),
    ...(staticRoot && { staticRoot, spaFallback: true }),
  });
  const webPort = webProxyToken ? config.webPort : server.port!;
  const stopChatDiscovery =
    config.zone === "yellow" ? startChatDiscovery(config.host, webPort, config.root) : undefined;
  // 绑定完成后一次给出本实例的完整启动事实，避免只按端口/默认值推断区和模型来源。
  logger.info(undefined, "Web 服务已启动", {
    zone: config.zone,
    host: config.host,
    port: server.port,
    webPort,
    profile: ompProfile,
    cloud: config.cloud,
  });
  return {
    async stop() {
      // 持久库由进程独占；先停止监听，再释放导入任务和数据库锁。
      stopChatDiscovery?.();
      await server.stop(true);
      process.off("exit", closeStore);
      closeStore();
    },
  };
}
