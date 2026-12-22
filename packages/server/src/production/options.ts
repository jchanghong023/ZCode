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
  productConfigPath,
  readConfig,
  replaceConfig,
  resolveProductRoot,
  zoneSchema,
} from "./product-config.js";
import { type DiagnosticContext, StartupError } from "./startup-diagnostics.js";

export { physicalPath, productConfigPath, resolveProductRoot } from "./product-config.js";

type Zone = NonNullable<ConfigValues["zone"]>;
type Environment = NonNullable<ConfigValues["mode"]>;
type LaunchMode = "dev" | "prod" | "offline";

export interface Deployment {
  configPath: string;
  product?: "aireq";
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

const usage = "[--root <路径> | --config <内部配置路径>] [--zone yellow|red] [--mode company|home]";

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
  return parsed;
}

export function resolveConfigPath(config: string | undefined, base: string) {
  return config === undefined ? resolve(base, "aireq.yaml") : resolve(config);
}

export function developmentPaths(developmentRoot: string, instance: Zone) {
  const sandbox = resolve(developmentRoot, instance);
  return {
    sandbox,
    data: join(sandbox, "data"),
    home: join(sandbox, "home"),
    workspace: join(sandbox, "workspace"),
    configRoot: join(sandbox, "omp"),
    exchange: resolve(developmentRoot, "exchange"),
  };
}

interface ConfigTarget {
  configPath: string;
  productRoot?: string;
  developmentRoot?: string;
  zone?: Zone;
  mode?: Environment;
}

function projectConfig(values: ConfigValues, launchMode: LaunchMode, base: string, target: ConfigTarget): Deployment {
  const { configPath, productRoot } = target;
  const dev = launchMode === "dev";
  const offline = launchMode === "offline";
  const managed = productRoot !== undefined;
  const mode = target.mode ?? values.mode ?? (managed ? dev ? "home" : "company" : undefined);
  const home = mode === "home";
  const zone = target.zone ?? values.zone ?? (managed && !home && !dev && process.platform === "linux" ? "red" : "yellow");
  const local = zone === "yellow";
  if (managed && offline && process.platform === "linux" && (local || home))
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
  const port = home && !local ? redPort : yellowPort;
  const webPort = home && !local ? redWeb : yellowWeb;
  if (home) {
    const ports = singlePort ? [yellowPort, redPort] : [yellowPort, redPort, yellowWeb, redWeb];
    if (new Set(ports).size !== ports.length)
      configError(configPath, "家庭两区的 apiPort、redApiPort、webPort、redWebPort 不能冲突");
  } else if (!singlePort && port === webPort) configError(configPath, "apiPort 与 webPort 不能相同");

  const developmentRoot = dev ? target.developmentRoot ?? resolve(dirname(configPath), ".zcode-runtime/dev") : undefined;
  const paths = developmentRoot ? developmentPaths(developmentRoot, zone) : undefined;
  const fromFile = (value: string) => resolve(dirname(configPath), value);
  const root = paths?.data ?? (productRoot ? join(productRoot, zone) : values.dataDir ? fromFile(values.dataDir) : resolve(base, ".zcode-runtime", zone));
  const workspaceSetting = home && !local ? values.redWorkspace : values.workspace;
  const workspace = paths?.workspace ?? (workspaceSetting ? fromFile(workspaceSetting) : join(root, "workspace"));
  const exchange = paths?.exchange ?? (values.exchange ? fromFile(values.exchange) : home ? join(productRoot ?? dirname(configPath), "exchange") : join(root, local ? "outbox" : "inbox"));
  if (home && managed && !dev && (
    !isWithin(productRoot, exchange) || exchange === productRoot ||
    isWithin(join(productRoot, "yellow"), exchange) || isWithin(join(productRoot, "red"), exchange)
  )) configError(configPath, "家庭 exchange 必须位于产品根内，并独立于 yellow 和 red");

  return {
    configPath, product: "aireq", productRoot, mode, zone, host: values.host, port, webPort,
    root, workspace, developmentRoot,
    discussionDirectory: join(root, "discussion"),
    exchange,
    transferTool: values.transferTool ? fromFile(values.transferTool) : undefined,
    transferLog: values.transferLog ? fromFile(values.transferLog) : undefined,
    profile: dev ? undefined : values.profile,
    computer: !dev && (values.computer ?? process.platform === "win32"),
    cloud: !local ? "disabled" : home ? "mock" : mode === "company" ? values.useClouddragon === false ? "disabled" : "real" : values.useClouddragon ? "real" : "mock",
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
  const { root, productRoot, configPath, exchange, mode, workspace, discussionDirectory } = deployment;
  if (productRoot === undefined) {
    if (launchMode === "offline" && isWithin(await physicalPath(base), await physicalPath(root)))
      configError(configPath, "dataDir 必须位于程序目录之外");
    return;
  }
  const actual = await checkDirectory(root, configPath, "数据目录");
  if (actual !== root) configError(configPath, "分区数据目录不能使用链接");
  await checkDirectory(workspace, configPath, "workspace");
  if (await checkDirectory(discussionDirectory, configPath, "自由讨论工作目录") !== discussionDirectory)
    configError(configPath, "自由讨论工作目录不能使用链接");
  const physical = await checkDirectory(exchange, configPath, "exchange");
  if (mode === "home" && launchMode !== "dev" && physical !== exchange)
    configError(configPath, "家庭 exchange 不能使用链接");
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

async function managedTarget(parsed: DeploymentArgs, mode: LaunchMode, base: string): Promise<ConfigTarget> {
  const dev = mode === "dev";
  const developmentRoot = dev ? resolve(base, ".zcode-runtime/dev") : undefined;
  // 开发实例从不继承用户的正式产品根，未指定时只使用项目自己的沙箱。
  const productRoot = await resolveProductRoot(parsed.root ?? (dev ? resolve(base, ".zcode-runtime/dev-config/aireq") : undefined), dev ? undefined : base);
  return {
    productRoot, configPath: productConfigPath(productRoot),
    developmentRoot: dev && parsed.root ? productRoot : developmentRoot,
    zone: parsed.zone, mode: parsed.mode,
  };
}

async function readResolved(
  args: string[], mode: LaunchMode, base: string, initialize: boolean,
  onTarget?: (context: DiagnosticContext) => void,
): Promise<Deployment> {
  const parsed = parseDeploymentArgs(args);
  if (parsed.config) {
    return readInternal(resolveConfigPath(parsed.config, base), mode, base, {
      zone: parsed.zone, mode: parsed.mode,
    });
  }
  const target = await managedTarget(parsed, mode, base);
  onTarget?.({ product: "aireq", productRoot: target.productRoot, zone: target.zone });
  let values: ConfigValues;
  try {
    values = await readConfig(target.configPath, true);
  } catch (error) {
    if (!initialize || !(error instanceof StartupError) || error.reason !== "config-unreadable" || errorCode(error.cause) !== "ENOENT") throw error;
    const deployment = projectConfig(parseConfig("product: aireq\n", target.configPath), mode, base, target);
    // 首启选中的公司区域和家庭模式落盘；家庭两区共用一份配置且默认入口为黄区。
    const settings = deployment.mode ? `mode: ${deployment.mode}\nzone: ${deployment.mode === "home" ? "yellow" : deployment.zone}\n` : "";
    await validatePaths(deployment, mode, base);
    await initializeConfig(target.configPath, `product: aireq\n${settings}`);
    values = await readConfig(target.configPath, true);
  }
  const deployment = projectConfig(values, mode, base, target);
  await validatePaths(deployment, mode, base);
  warnIgnoredConfig(values, mode, target.configPath);
  return deployment;
}

export function resolveDeployment(
  args: string[], mode: LaunchMode, base: string,
  onTarget?: (context: DiagnosticContext) => void,
): Promise<Deployment> {
  return readResolved(args, mode, base, true, onTarget);
}

export function readDeploymentConfig(args: string[], mode: LaunchMode, base: string): Promise<Deployment> {
  return readResolved(args, mode, base, false);
}

async function evaluateCandidate(args: string[], mode: LaunchMode, base: string, source: string) {
  const parsed = parseDeploymentArgs(args);
  if (parsed.config) invalidArgs("配置管理只接受产品根，不接受 --config。");
  const target = await managedTarget(parsed, mode, base);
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

export function validateDeploymentConfig(args: string[], mode: LaunchMode, base: string, source: string): Promise<Deployment> {
  return evaluateCandidate(args, mode, base, source);
}

export async function saveDeploymentConfig(args: string[], mode: LaunchMode, base: string, source: string): Promise<Deployment> {
  const deployment = await evaluateCandidate(args, mode, base, source);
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
  config.discussionDirectory = await prepareWorkingDirectory(config.discussionDirectory, "自由讨论工作目录");
  await prepareWorkingDirectory(config.workspace, "工作目录");
}

export const productionHelp = `prod ${usage}`;
export const developmentHelp = `dev ${usage}`;
export const offlineHelp = `${usage}\n--version | --licenses`;
