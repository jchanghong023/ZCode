import { access, constants, mkdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  configError,
  type ConfigValues,
  deploymentModeSchema,
  errorCode,
  initializeConfig,
  isWithin,
  parseConfig,
  physicalPath,
  type Product,
  productConfigPath,
  productSchema,
  readConfig,
  replaceConfig,
  resolveProductRoot,
  zoneSchema,
} from "./product-config.js";
import { type DiagnosticContext, StartupError } from "./startup-diagnostics.js";

export { physicalPath, type Product, productConfigPath, resolveProductRoot } from "./product-config.js";

type Zone = NonNullable<ConfigValues["zone"]>;
type Environment = NonNullable<ConfigValues["mode"]>;
type LaunchMode = "dev" | "prod" | "offline";

export interface Deployment {
  configPath: string;
  product?: Product;
  productRoot?: string;
  mode?: Environment;
  zone: Zone;
  host: string;
  port: number;
  webPort: number;
  root: string;
  workspace: string;
  discussionDirectory: string;
  exchange: string;
  transferTool?: string;
  transferLog?: string;
  developmentRoot?: string;
  profile?: string;
  computer: boolean;
  cloud: "disabled" | "real" | "mock";
  appendAdmins: string[];
}

interface DeploymentArgs {
  help: boolean;
  config?: string;
  root?: string;
  product?: Product;
  zone?: Zone;
  mode?: Environment;
}

const oldFlags = new Map(Object.entries({
  "-P": "profile",
  "--profile": "profile",
  "--host": "host",
  "--apiPort": "apiPort",
  "--webPort": "webPort",
  "--workspace": "workspace",
  "--computer": "computer",
  "--data-dir": "dataDir",
  "--append-admin": "appendAdmins",
  "--use-clouddragon": "useClouddragon",
}));

function invalidArgs(message: string): never {
  throw new StartupError("invalid-cli-arguments", message, { commandExit: 2 });
}

const usage = "[--root <路径> | --config <内部配置路径>] [--product aireq|omp-chat] [--zone yellow|red] [--mode company|home]";

export function parseDeploymentArgs(args: string[]): DeploymentArgs {
  const parsed: DeploymentArgs = { config: undefined, help: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!parsed.help && (flag === "--help" || flag === "-h")) {
      parsed.help = true;
      continue;
    }
    const field = oldFlags.get(flag.split("=", 1)[0]!);
    if (field) invalidArgs(`不再支持 ${flag}，请在配置文件中设置 ${field}。`);
    const value = args[i + 1];
    if (value?.trim() && !value.startsWith("-") && !value.includes("\0") && !/[\r\n]/.test(value)) {
      if (flag === "--config" && parsed.config === undefined) parsed.config = value;
      else if (flag === "--root" && parsed.root === undefined) parsed.root = value;
      else if (flag === "--product" && parsed.product === undefined && productSchema.safeParse(value).success)
        parsed.product = value as Product;
      else if (flag === "--zone" && parsed.zone === undefined && zoneSchema.safeParse(value).success)
        parsed.zone = value as Zone;
      else if (flag === "--mode" && parsed.mode === undefined && deploymentModeSchema.safeParse(value).success)
        parsed.mode = value as Environment;
      else invalidArgs(`无效或重复的启动参数。用法：${usage}。`);
      i++;
    } else invalidArgs(`无效或缺少启动参数。用法：${usage}。`);
  }
  if (parsed.config !== undefined && parsed.root !== undefined)
    invalidArgs("不能同时使用 --config 和 --root。");
  if (parsed.product === "omp-chat" && (parsed.zone !== undefined || parsed.mode !== undefined))
    invalidArgs("OMP Chat 不接受 --zone 或 --mode。");
  return parsed;
}

export function resolveConfigPath(config: string | undefined, base: string) {
  return config === undefined ? resolve(base, "aireq.yaml") : resolve(config);
}

export function developmentPaths(developmentRoot: string, instance: Zone | "chat") {
  const sandbox = resolve(developmentRoot, instance);
  return {
    sandbox,
    data: join(sandbox, "data"),
    home: join(sandbox, "home"),
    workspace: join(sandbox, "workspace"),
    configRoot: join(sandbox, "omp"),
    exchange: instance === "chat" ? join(sandbox, "exchange") : resolve(developmentRoot, "exchange"),
  };
}

interface ConfigTarget {
  configPath: string;
  product?: Product;
  productRoot?: string;
  developmentRoot?: string;
  zone?: Zone;
  mode?: Environment;
}

const teamFields = ["zone", "mode", "useClouddragon", "appendAdmins", "exchange", "transferTool", "transferLog", "redApiPort", "redWebPort", "redWorkspace"] as const;

function projectConfig(values: ConfigValues, launchMode: LaunchMode, base: string, target: ConfigTarget): Deployment {
  const { configPath, productRoot } = target;
  if (target.product && values.product && values.product !== target.product)
    configError(configPath, "product 与启动产品不一致");
  const product = target.product ?? values.product ?? "aireq";
  const chat = product === "omp-chat";
  if (chat) {
    const field = teamFields.find((key) => values[key] !== undefined);
    if (field) configError(configPath, `OMP Chat 不接受 ${field}`);
    if (target.zone || target.mode) invalidArgs("OMP Chat 不接受 --zone 或 --mode。");
  }

  const dev = launchMode === "dev";
  const offline = launchMode === "offline";
  const managed = productRoot !== undefined;
  const mode = chat ? undefined : target.mode ?? values.mode ?? (managed ? dev ? "home" : "company" : undefined);
  const home = mode === "home";
  const zone = target.zone ?? values.zone ?? (managed && !chat && !home && !dev && process.platform === "linux" ? "red" : "yellow");
  const local = zone === "yellow";
  if (managed && offline && process.platform === "linux" && (chat || local || home))
    configError(configPath, "Linux 离线版只支持 AIReq 公司红区");
  if (values.useClouddragon && (!local || home))
    configError(configPath, home ? "家庭模式不支持 useClouddragon: true" : "红区不支持 useClouddragon: true");
  if (!home && (values.redApiPort !== undefined || values.redWebPort !== undefined || values.redWorkspace !== undefined))
    configError(configPath, "redApiPort、redWebPort 和 redWorkspace 仅用于家庭模式");
  if (home && (values.transferTool !== undefined || values.transferLog !== undefined))
    configError(configPath, "家庭模式不使用 transferTool 或 transferLog");
  if (managed && values.dataDir !== undefined)
    configError(configPath, "产品数据目录由 --root 决定，不接受 dataDir");
  if (offline && !managed && !values.dataDir)
    configError(configPath, "离线程序必须指定 dataDir");

  const singlePort = offline || (managed && !dev);
  if (singlePort && (values.webPort !== undefined || values.redWebPort !== undefined))
    configError(configPath, "单端口部署不接受 webPort 或 redWebPort");
  const yellowPort = values.apiPort ?? (dev ? 9334 : 9336);
  const redPort = values.redApiPort ?? (dev ? 9434 : 9436);
  const yellowWeb = singlePort ? yellowPort : values.webPort ?? (dev ? 9332 : 9335);
  const redWeb = singlePort ? redPort : values.redWebPort ?? (dev ? 9432 : 9435);
  const chatPort = values.apiPort ?? (dev ? 9534 : 9335);
  const port = chat ? chatPort : home && !local ? redPort : yellowPort;
  const webPort = chat ? singlePort ? chatPort : values.webPort ?? (dev ? 9532 : 9535) : home && !local ? redWeb : yellowWeb;
  if (home) {
    const ports = singlePort ? [yellowPort, redPort] : [yellowPort, redPort, yellowWeb, redWeb];
    if (new Set(ports).size !== ports.length)
      configError(configPath, "家庭两区的 apiPort、redApiPort、webPort、redWebPort 不能冲突");
  } else if (!singlePort && port === webPort) configError(configPath, "apiPort 与 webPort 不能相同");

  const developmentRoot = dev ? target.developmentRoot ?? resolve(dirname(configPath), ".zcode-runtime/dev") : undefined;
  const instance = chat ? "chat" : zone;
  const paths = developmentRoot ? developmentPaths(developmentRoot, instance) : undefined;
  const fromFile = (value: string) => resolve(dirname(configPath), value);
  const root = paths?.data ?? (productRoot ? chat ? productRoot : join(productRoot, zone) : values.dataDir ? fromFile(values.dataDir) : resolve(base, ".zcode-runtime", instance));
  const workspaceSetting = home && !local ? values.redWorkspace : values.workspace;
  const workspace = paths?.workspace ?? (workspaceSetting ? fromFile(workspaceSetting) : join(root, "workspace"));
  const exchange = chat ? "" : paths?.exchange ?? (values.exchange ? fromFile(values.exchange) : home ? join(productRoot ?? dirname(configPath), "exchange") : join(root, local ? "outbox" : "inbox"));
  if (home && managed && !dev && (
    !isWithin(productRoot, exchange) || exchange === productRoot ||
    isWithin(join(productRoot, "yellow"), exchange) || isWithin(join(productRoot, "red"), exchange)
  )) configError(configPath, "家庭 exchange 必须位于产品根内，并独立于 yellow 和 red");

  return {
    configPath, product, productRoot, mode, zone, host: values.host, port, webPort,
    root, workspace, developmentRoot,
    discussionDirectory: join(root, "discussion"),
    exchange,
    transferTool: values.transferTool ? fromFile(values.transferTool) : undefined,
    transferLog: values.transferLog ? fromFile(values.transferLog) : undefined,
    profile: dev ? undefined : values.profile,
    computer: !dev && (values.computer ?? process.platform === "win32"),
    cloud: chat || !local ? "disabled" : home ? "mock" : mode === "company" ? values.useClouddragon === false ? "disabled" : "real" : values.useClouddragon ? "real" : "mock",
    appendAdmins: values.appendAdmins ? [...new Set(values.appendAdmins)] : [],
  };
}

async function checkDirectory(path: string, configPath: string, field: string): Promise<string> {
  try {
    const physical = await physicalPath(path);
    const info = await stat(physical).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
      return undefined;
    });
    if (info && !info.isDirectory()) configError(configPath, `${field} 必须是目录：${path}`);
    return physical;
  } catch (cause) {
    if (cause instanceof StartupError) throw cause;
    throw new StartupError("invalid-configuration", `${configPath}：无法定位 ${field}：${path}。`, { cause });
  }
}

async function validatePaths(deployment: Deployment, launchMode: LaunchMode, base: string) {
  const { root, productRoot, configPath, exchange, mode, workspace, discussionDirectory, product } = deployment;
  if (productRoot === undefined) {
    if (launchMode === "offline" && isWithin(await physicalPath(base), await physicalPath(root)))
      configError(configPath, "dataDir 必须位于程序目录之外");
    return;
  }
  const actual = await checkDirectory(root, configPath, "数据目录");
  if (actual !== root) configError(configPath, "分区数据目录不能使用链接");
  await checkDirectory(workspace, configPath, "workspace");
  if (product === "aireq") {
    if (await checkDirectory(discussionDirectory, configPath, "自由讨论工作目录") !== discussionDirectory)
      configError(configPath, "自由讨论工作目录不能使用链接");
    const physical = await checkDirectory(exchange, configPath, "exchange");
    if (mode === "home" && launchMode !== "dev" && physical !== exchange)
      configError(configPath, "家庭 exchange 不能使用链接");
  }
}

function warnIgnoredConfig(values: ConfigValues, mode: LaunchMode, configPath: string) {
  if (mode !== "dev") return;
  const ignored = (["profile", "computer", "dataDir", "workspace", "redWorkspace", "exchange"] as const)
    .filter((key) => values[key] !== undefined);
  if (ignored.length) process.stderr.write(`${configPath}：开发模式忽略 ${ignored.join(", ")}。\n`);
}

async function readInternal(configPath: string, mode: LaunchMode, base: string, target: Omit<ConfigTarget, "configPath"> = {}) {
  const values = await readConfig(configPath);
  const deployment = projectConfig(values, mode, base, { ...target, configPath });
  await validatePaths(deployment, mode, base);
  warnIgnoredConfig(values, mode, configPath);
  return deployment;
}

export async function loadDeployment(configPath: string, mode: LaunchMode, base: string): Promise<Deployment> {
  return readInternal(resolve(configPath), mode, base);
}

async function managedTarget(parsed: DeploymentArgs, mode: LaunchMode, base: string, product: Product): Promise<ConfigTarget> {
  const dev = mode === "dev";
  const developmentRoot = dev ? resolve(base, ".zcode-runtime/dev") : undefined;
  // 开发实例从不继承用户的正式产品根，未指定时只使用项目自己的沙箱。
  const productRoot = await resolveProductRoot(parsed.root ?? (dev ? resolve(base, ".zcode-runtime/dev-config", product) : undefined), product, dev ? undefined : base);
  return {
    product, productRoot, configPath: productConfigPath(productRoot, product),
    developmentRoot: dev && parsed.root ? productRoot : developmentRoot,
    zone: parsed.zone, mode: parsed.mode,
  };
}

function selectProduct(parsed: DeploymentArgs, product?: Product): Product {
  if (product && parsed.product && product !== parsed.product)
    invalidArgs("--product 与程序产品不一致。");
  const selected = product ?? parsed.product ?? "aireq";
  if (selected === "omp-chat" && (parsed.zone || parsed.mode))
    invalidArgs("OMP Chat 不接受 --zone 或 --mode。");
  return selected;
}

async function readResolved(
  args: string[], mode: LaunchMode, base: string, product: Product | undefined, initialize: boolean,
  onTarget?: (context: DiagnosticContext) => void,
): Promise<Deployment> {
  const parsed = parseDeploymentArgs(args);
  const selected = selectProduct(parsed, product);
  if (parsed.config) {
    return readInternal(resolveConfigPath(parsed.config, base), mode, base, {
      product: product ?? parsed.product,
      zone: parsed.zone, mode: parsed.mode,
    });
  }
  const target = await managedTarget(parsed, mode, base, selected);
  onTarget?.({ product: selected, productRoot: target.productRoot, zone: target.zone });
  let values: ConfigValues;
  try {
    values = await readConfig(target.configPath, true);
  } catch (error) {
    if (!initialize || !(error instanceof StartupError) || error.reason !== "config-unreadable" || errorCode(error.cause) !== "ENOENT") throw error;
    const deployment = projectConfig(parseConfig(`product: ${selected}\n`, target.configPath), mode, base, target);
    // 首启选中的公司区域和家庭模式落盘；家庭两区共用一份配置且默认入口为黄区。
    const settings = deployment.mode ? `mode: ${deployment.mode}\nzone: ${deployment.mode === "home" ? "yellow" : deployment.zone}\n` : "";
    await validatePaths(deployment, mode, base);
    await initializeConfig(target.configPath, `product: ${selected}\n${settings}`);
    values = await readConfig(target.configPath, true);
  }
  const deployment = projectConfig(values, mode, base, target);
  await validatePaths(deployment, mode, base);
  warnIgnoredConfig(values, mode, target.configPath);
  return deployment;
}

export function resolveDeployment(
  args: string[], mode: LaunchMode, base: string, product?: Product,
  onTarget?: (context: DiagnosticContext) => void,
): Promise<Deployment> {
  return readResolved(args, mode, base, product, true, onTarget);
}

export function readDeploymentConfig(args: string[], mode: LaunchMode, base: string, product?: Product): Promise<Deployment> {
  return readResolved(args, mode, base, product, false);
}

async function evaluateCandidate(args: string[], mode: LaunchMode, base: string, source: string, product?: Product) {
  const parsed = parseDeploymentArgs(args);
  if (parsed.config) invalidArgs("配置管理只接受产品根，不接受 --config。");
  const target = await managedTarget(parsed, mode, base, selectProduct(parsed, product));
  const values = parseConfig(source, target.configPath);
  const saved = projectConfig(values, mode, base, { ...target, zone: undefined, mode: undefined });
  await validatePaths(saved, mode, base);
  if (saved.mode === "home") {
    const other = projectConfig(values, mode, base, { ...target, mode: "home", zone: saved.zone === "yellow" ? "red" : "yellow" });
    await validatePaths(other, mode, base);
  }
  const deployment = projectConfig(values, mode, base, target);
  await validatePaths(deployment, mode, base);
  return deployment;
}

export function validateDeploymentConfig(args: string[], mode: LaunchMode, base: string, source: string, product?: Product): Promise<Deployment> {
  return evaluateCandidate(args, mode, base, source, product);
}

export async function saveDeploymentConfig(args: string[], mode: LaunchMode, base: string, source: string, product?: Product): Promise<Deployment> {
  const deployment = await evaluateCandidate(args, mode, base, source, product);
  await replaceConfig(deployment.configPath, source);
  return deployment;
}

export async function prepareWorkingDirectory(path: string, label: string): Promise<string> {
  try {
    await mkdir(path, { recursive: true });
    const directory = await realpath(path);
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    return directory;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${label}不可用：${path}。${detail}`, { cause });
  }
}

export async function prepareDirectories(config: Deployment) {
  if (config.product !== "omp-chat") {
    config.discussionDirectory = await prepareWorkingDirectory(config.discussionDirectory, "自由讨论工作目录");
  }
  await prepareWorkingDirectory(config.workspace, "工作目录");
}

export const productionHelp = `prod ${usage}`;
export const developmentHelp = `dev ${usage}`;
export const offlineHelp = `${usage}\n--version | --licenses`;
