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
  type Deployment,
} from "./options.js";
import { assertStartupSafe } from "./maintenance/index.js";
import type { SdkModules } from "./omp-sdk.js";
import { startServiceLogs } from "./service-logs.js";
import { StartupDiagnostics, StartupError } from "./startup-diagnostics.js";

export type HostProduct = NonNullable<Deployment["product"]>;
export type ProductDeployment = Deployment & { product: HostProduct };

export interface ProductionOptions {
  sdk: () => Promise<SdkModules>;
  staticRoot?: string | ReadonlyMap<string, string>;
  args?: string[];
  deployment?: Deployment;
  product?: HostProduct;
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
}

type Cleanup = () => void | Promise<void>;
interface HostAssembly {
  port: number;
  drain?(): void;
  activeTasks(): number;
  handoff?(): unknown;
}

interface HostContext {
  config: ProductDeployment;
  sdk: SdkModules;
  startup: StartupDiagnostics;
  http: Omit<HttpServerOptions, "downloadPublishedFile" | "previewPublishedFile">;
  webProxyToken?: string;
  defer: (cleanup: Cleanup) => void;
}

export interface HostDefinition {
  configure?(config: ProductDeployment): void;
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
  loadHost: (product: HostProduct) => HostDefinition | Promise<HostDefinition>,
  fixedProduct?: HostProduct,
): Promise<ProductRuntime | undefined> {
  const startup = options.startup ?? new StartupDiagnostics(
    options.singlePort ? "offline" : "source-api", undefined,
    { product: fixedProduct ?? options.product ?? options.deployment?.product },
  );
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
    const product = fixedProduct ?? options.product ?? options.deployment?.product ?? parsed?.product;
    startup.setContext({ product });
    if (parsed?.help) {
      const usage = singlePort ? `${product ?? "aireq"} ${offlineHelp}` : productionHelp;
      process.stdout.write(serviceHelp ? `${serviceHelp}\n${usage}\n` : `${usage}\n`);
      return;
    }
    const deployment = options.deployment ?? await resolveDeployment(
      args, singlePort ? "offline" : "prod", base, product,
      (context) => startup.setContext(context),
    );
    const selected = product ?? deployment.product ?? "aireq";
    if ((deployment.product && deployment.product !== selected) ||
        (options.product && options.product !== selected)) {
      throw new StartupError("invalid-configuration", "启动入口与部署配置的产品不匹配。");
    }
    const config: ProductDeployment = { ...deployment, product: selected };
    const diagnosticContext = {
      product: config.product,
      zone: config.product === "aireq" ? config.zone : undefined,
      productRoot: config.productRoot,
    };
    startup.setContext(diagnosticContext);
    if (config.productRoot) {
      await assertStartupSafe({
        product: config.product,
        zone: diagnosticContext.zone,
        productRoot: config.productRoot,
      });
    }
    const mode = singlePort ? "offline" : config.developmentRoot ? "dev" : "prod";
    // 内部 --config 也用于仅启动 API 的隔离验收；正式源码启动默认使用该产品自己的网页。
    const staticRoot = options.staticRoot ??
      (mode === "prod" && !options.deployment && !parsed?.config
        ? join(base, "packages", "web", "dist", config.product)
        : undefined);
    if (typeof staticRoot === "string" && !await Bun.file(join(staticRoot, "index.html")).exists()) {
      const target = config.product === "aireq" ? "aireq" : "chat";
      throw new StartupError("invalid-configuration", `缺少网页资源，请先运行 bun run build:web:${target}。`);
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
    const definition = await loadHost(config.product);
    definition.configure?.(config);
    startup.stage = "sdk";
    logger.info(undefined, "正在准备 OMP SDK", { mode, product: config.product, zone: diagnosticContext.zone });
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
      product: config.product, zone: diagnosticContext.zone, port: host.port, webPort,
      ...(config.product === "aireq" && { cloud: config.cloud }),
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
