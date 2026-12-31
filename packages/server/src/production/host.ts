import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServiceLogger } from "@zcode/services/logger";
import type { HttpServerOptions } from "../http.js";
import {
  offlineHelp,
  parseDeploymentArgs,
  prepareDirectories,
  productionHelp,
  resolveDeployment,
  resolveProductRoot,
  type Deployment,
} from "./options.js";
import { assertStartupSafe } from "./maintenance/index.js";
import { acquireWriter, withConfiguration } from "./managed-service/runtime.js";
import { CommandError, instance } from "./managed-service/shared.js";
import type { DefaultModelProbe } from "./omp-models.js";
import type { SdkModules } from "./omp-sdk.js";
import { startServiceLogs } from "./service-logs.js";
import { StartupDiagnostics, StartupError } from "./startup-diagnostics.js";

export interface ProductionOptions {
  sdk: () => Promise<SdkModules>;
  staticRoot?: string | ReadonlyMap<string, string>;
  args?: string[];
  deployment?: Deployment;
  singlePort?: boolean;
  serviceHelp?: string;
  startup?: StartupDiagnostics;
}

export interface ProductRuntime {
  stop(): Promise<void>;
  beginDrain(): void;
  activeTasks(): number;
  addresses: string[];
  handoff?(): unknown;
  modelProbe?(): DefaultModelProbe | undefined;
}

type Cleanup = () => void | Promise<void>;
interface HostAssembly {
  port: number;
  drain?(): void;
  activeTasks(): number;
  handoff?(): unknown;
  modelProbe?(): DefaultModelProbe | undefined;
}

interface HostContext {
  config: Deployment;
  sdk: SdkModules;
  startup: StartupDiagnostics;
  http: Omit<HttpServerOptions, "downloadPublishedFile" | "previewPublishedFile">;
  webProxyToken?: string;
  defer: (cleanup: Cleanup) => void;
}

export interface HostDefinition {
  configure(config: Deployment): void;
  assemble(context: HostContext): Promise<HostAssembly>;
}

const logger = createServiceLogger("production");

function accessAddresses(host: string, port: number) {
  const wildcard = host === "0.0.0.0" || host === "::";
  const addresses = [wildcard ? "127.0.0.1" : host];
  if (wildcard) {
    for (const infos of Object.values(networkInterfaces())) {
      for (const info of infos ?? []) {
        if (!info.internal && info.family === "IPv4" && !addresses.includes(info.address))
          addresses.push(info.address);
      }
    }
  }
  return addresses.map((address) => `http://${address.includes(":") ? `[${address}]` : address}:${port}`);
}

export async function runProduction(
  options: ProductionOptions,
  definition: HostDefinition,
): Promise<ProductRuntime | undefined> {
  const startup = options.startup ?? new StartupDiagnostics(options.singlePort ? "offline" : "source-api");
  const cleanup: Cleanup[] = [];
  const finish = async () => {
    const errors: unknown[] = [];
    while (cleanup.length) {
      try {
        await cleanup.pop()!();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "关闭实例时未能释放全部资源。");
  };
  try {
    const { singlePort, serviceHelp } = options;
    const base = singlePort
      ? dirname(process.execPath)
      : resolve(import.meta.dir, import.meta.dir.endsWith("dist") ? "../../.." : "../../../..");
    startup.stage = "config";
    const args = options.args ?? process.argv.slice(2);
    const parsed = options.deployment ? undefined : parseDeploymentArgs(args);
    if (parsed?.help) {
      const usage = singlePort ? `aireq ${offlineHelp}` : productionHelp;
      process.stdout.write(serviceHelp ? `${serviceHelp}\n${usage}\n` : `${usage}\n`);
      return;
    }
    const sourceRoot = singlePort || parsed?.config || options.deployment?.developmentRoot
      ? undefined
      : options.deployment ? options.deployment.productRoot : await resolveProductRoot(parsed?.root, base);
    let config: Deployment;
    if (sourceRoot) {
      // 成品由 worker 持锁；源码由实际写库的 API 进程持锁，避免启动器退出后活库被维护命令换入。
      const target = { product: "aireq" as const, productRoot: sourceRoot };
      startup.setContext(target);
      startup.stage = "conflict";
      try {
        config = await withConfiguration(instance(target), async () => {
          // 与恢复保持相同锁序，保护首次写配置到分区写权接管之间的窗口。
          startup.stage = "config";
          const deployment = options.deployment ?? await resolveDeployment(args, "prod", base);
          startup.setContext({ zone: deployment.zone });
          startup.stage = "conflict";
          cleanup.push(await acquireWriter(instance({ ...target, zone: deployment.zone })));
          return deployment;
        });
      } catch (error) {
        if (error instanceof CommandError && error.code === "instance-busy")
          throw new StartupError("service-conflict", error.message, { commandExit: error.commandExit });
        throw error;
      }
      startup.stage = "config";
    } else {
      config = options.deployment ?? await resolveDeployment(
        args, singlePort ? "offline" : "prod", base, (context) => startup.setContext(context),
      );
    }
    const diagnosticContext = { zone: config.zone, productRoot: config.productRoot };
    startup.setContext(diagnosticContext);
    if (config.productRoot) await assertStartupSafe({ productRoot: config.productRoot });
    const mode = singlePort ? "offline" : config.developmentRoot ? "dev" : "prod";
    // 内部 --config 也用于仅启动 API 的隔离验收；正式源码启动默认使用该产品自己的网页。
    const staticRoot = options.staticRoot ??
      (mode === "prod" && !options.deployment && !parsed?.config
        ? join(base, "packages", "web", "dist", "aireq")
        : undefined);
    if (typeof staticRoot === "string" && !await Bun.file(join(staticRoot, "index.html")).exists()) {
      throw new StartupError("invalid-configuration", "缺少网页资源，请先运行 bun run build:web。");
    }
    startup.stage = "dirs";
    await prepareDirectories(config);
    startup.stage = "log-init";
    const stopLogs = startServiceLogs(config.root, startup, diagnosticContext);
    if (stopLogs) cleanup.push(stopLogs);
    if (mode !== "dev") {
      const state = config.computer ? "开启" : "关闭";
      process.stdout.write(`OMP 浏览器操作：${state}，计算机操作：${state}\n`);
    }
    process.env["ZCODE_OMP_COMPUTER"] = config.computer ? "1" : "0";
    const proxyToken = mode === "dev" ? process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"] : undefined;
    delete process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"];
    if (config.profile !== undefined) process.env["OMP_PROFILE"] = config.profile;
    startup.stage = "services";
    definition.configure(config);
    startup.stage = "sdk";
    logger.info(undefined, "正在准备 OMP SDK", { mode, product: "aireq", zone: config.zone });
    const sdk = await options.sdk();
    let draining = false;
    const host = await definition.assemble({
      config,
      sdk,
      startup,
      http: {
        host: config.host,
        port: config.port,
        staticRoot,
        isDraining: () => draining,
      },
      webProxyToken: proxyToken,
      defer: (action) => cleanup.push(action),
    });
    const webPort = proxyToken ? config.webPort : host.port;
    const addresses = accessAddresses(config.host, webPort);
    startup.stage = "notify";
    logger.info(undefined, "Web 服务已启动", {
      product: "aireq", zone: config.zone, port: host.port, webPort, cloud: config.cloud,
    });
    function beginDrain() {
      if (draining) return;
      draining = true;
      host.drain?.();
    }
    let stop: Promise<void> | undefined;
    return {
      addresses,
      activeTasks: host.activeTasks,
      handoff: host.handoff,
      modelProbe: host.modelProbe,
      beginDrain,
      stop() {
        beginDrain();
        startup.stage = "shutdown";
        startup.operation = "stop";
        return stop ??= finish().catch((error: unknown) => {
          startup.write("shutdown", error);
          throw error;
        });
      },
    };
  } catch (error) {
    startup.failure(error);
    try {
      await finish();
    } catch (cleanupError) {
      startup.operation = "stop";
      startup.write("shutdown", cleanupError);
    }
    throw error;
  }
}
