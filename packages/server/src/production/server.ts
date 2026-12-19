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
  prepareDirectories,
  productionHelp,
} from "./options.js";
import { startChatDiscovery } from "./chat-discovery.js";
import { startServiceLogs } from "./service-logs.js";
import type { SdkModules } from "./omp-sdk.js";
import { sessionModelService } from "./model-selection.js";
import { publishedFileResponse } from "./published-files.js";
import { StartupDiagnostics } from "./startup-diagnostics.js";

const logger = createServiceLogger("production");
export async function startProduction(options: {
  sdk: () => Promise<SdkModules>;
  staticRoot?: string | ReadonlyMap<string, string>;
  args?: string[];
  deployment?: Deployment;
  singlePort?: boolean;
  serviceHelp?: string;
  startup?: StartupDiagnostics;
}) {
  const startup =
    options.startup ?? new StartupDiagnostics(options.singlePort ? "offline" : "source-api");
  return start(options, startup).catch((error: unknown) => {
    startup.failure(error);
    throw error;
  });
}

async function start(options: Parameters<typeof startProduction>[0], startup: StartupDiagnostics) {
  const { singlePort, serviceHelp } = options;
  const base = singlePort
    ? dirname(process.execPath)
    : resolve(import.meta.dir, import.meta.dir.endsWith("dist") ? "../../.." : "../../../..");
  startup.stage = "config";
  let config = options.deployment;
  if (!config) {
    const args = parseDeploymentArgs(options.args ?? process.argv.slice(2));
    if (args.help) {
      const usage = singlePort ? offlineHelp : productionHelp;
      process.stdout.write(serviceHelp ? `${serviceHelp}\n${usage}\n` : `${usage}\n`);
      return;
    }
    config = await loadDeployment(
      resolveConfigPath(args.config, base),
      singlePort ? "offline" : "prod",
      base,
    );
  }
  startup.stage = "dirs";
  await prepareDirectories(config);
  startup.stage = "log-init";
  const stopLogs = startServiceLogs(singlePort ? config.root : base, startup);
  const mode = singlePort ? "offline" : config.developmentRoot ? "dev" : "prod";
  if (mode !== "dev") {
    const state = config.computer ? "开启" : "关闭";
    process.stdout.write(`OMP 浏览器操作：${state}，计算机操作：${state}\n`);
  }
  process.env["ZCODE_OMP_COMPUTER"] = config.computer ? "1" : "0";
  const webProxyToken =
    !singlePort && options.deployment ? process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"] : undefined;
  delete process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"];
  if (config.profile !== undefined) process.env["OMP_PROFILE"] = config.profile;
  process.env["ZCODE_CLOUDDRAGON_MODE"] = config.cloud;
  if (config.zone === "yellow" && config.cloud === "mock") {
    process.env["ZCODE_CLOUDDRAGON_MOCK_DB"] = resolve(config.root, "clouddragon.sqlite");
  }
  // 准备 SDK 可能阻塞在安装或跨实例锁上，需在监听前先反馈启动阶段。
  startup.stage = "sdk";
  logger.info(undefined, "正在准备 OMP SDK", { mode, zone: config.zone });
  const sdk = await options.sdk();
  startup.stage = "db";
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
  startup.stage = "model";
  const engine = new OmpEngine(sdk, store);
  await engine.models.discover(config.workspace);
  startup.stage = "services";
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
  const chatServices = createWebChatServices(config.workspace, { engine, store });
  startup.stage = "listen";
  const server = createHttpServer(services, {
    downloadPublishedFile: (id) => publishedFileResponse(store, id),
    port: config.port,
    host: config.host,
    webProxyToken,
    chatServices,
    discussionDirectory: config.discussionDirectory,
    discussionServices: chatServices,
    ...(staticRoot && { staticRoot, spaFallback: true }),
  });
  const webPort = webProxyToken ? config.webPort : server.port!;
  startup.stage = "notify";
  const stopChatDiscovery =
    config.zone === "yellow" ? startChatDiscovery(config.host, webPort, config.root) : undefined;
  // 绑定完成后一次给出本实例的完整启动事实，避免只按端口/默认值推断区和模型来源。
  logger.info(undefined, "Web 服务已启动", {
    zone: config.zone,
    port: server.port,
    webPort,
    cloud: config.cloud,
  });
  return {
    async stop() {
      // 持久库由进程独占；先停止监听，再释放导入任务和数据库锁。
      stopChatDiscovery?.();
      await server.stop(true);
      process.off("exit", closeStore);
      closeStore();
      stopLogs?.();
    },
  };
}
