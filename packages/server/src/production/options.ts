import { access, constants, mkdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkOwnership, overlaps } from "./managed-paths.js";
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
  if (managed && offline && process.platform === "win32" && !home && !local)
    configError(configPath, "Windows 公司环境仅支持黄区");
  if (values.useClouddragon && (!local || home))
    configError(configPath, home ? "家庭模式不支持 useClouddragon: true" : "红区不支持 useClouddragon: true");
  if (!home && (values.redApiPort !== undefined || values.redWebPort !== undefined || values.redWorkspace !== undefined))
    configError(configPath, "redApiPort、redWebPort 和 redWorkspace 仅用于家庭模式");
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

export async function validatePaths(deployment: Deployment, launchMode: LaunchMode, base: string) {
  const { root, productRoot, configPath, exchange, mode, workspace, discussionDirectory } = deployment;
  if (productRoot === undefined) {
    if (launchMode === "offline" && isWithin(await physicalPath(base), await physicalPath(root)))
      configError(configPath, "dataDir 必须位于程序目录之外");
    return workspace;
  }
  const actual = await checkDirectory(root, configPath, "数据目录");
  if (actual !== root) configError(configPath, "分区数据目录不能使用链接");
  const work = await checkDirectory(workspace, configPath, "workspace");
  if (await checkDirectory(discussionDirectory, configPath, "自由讨论工作目录") !== discussionDirectory)
    configError(configPath, "自由讨论工作目录不能使用链接");
  const physical = await checkDirectory(exchange, configPath, "exchange");
  if (launchMode === "dev") {
    const { home, configRoot } = developmentPaths(deployment.developmentRoot!, deployment.zone);
    if (work !== workspace || physical !== exchange ||
      await checkDirectory(home, configPath, "开发用户目录") !== home ||
      await checkDirectory(configRoot, configPath, "开发 OMP 目录") !== configRoot)
      configError(configPath, "开发沙箱不能使用链接");
  } else {
    if (mode === "home" && physical !== exchange) configError(configPath, "家庭 exchange 不能使用链接");
    checkOwnership(productRoot, deployment.zone, configPath, workspace, exchange);
    // 维护按根内相对路径替换目录，不能让链接改变其实际归属。
    if (work !== workspace || physical !== exchange) {
      checkOwnership(productRoot, deployment.zone, configPath, work, physical);
      if (work !== workspace && (isWithin(productRoot, work) || isWithin(productRoot, workspace)))
        configError(configPath, "产品根内 workspace 不能使用链接");
    }
  }
  return work;
}

async function validateSelection(values: ConfigValues, mode: LaunchMode, base: string, target: ConfigTarget) {
  const deployment = projectConfig(values, mode, base, target);
  const work = await validatePaths(deployment, mode, base);
  if (deployment.mode !== "home") return { deployment, peer: undefined };
  const zone = deployment.zone === "yellow" ? "red" : "yellow";
  const peer = projectConfig(values, mode, base, { ...target, zone });
  const other = await validatePaths(peer, mode, base);
  if (overlaps(work, other) || overlaps(deployment.workspace, peer.workspace))
    configError(target.configPath, "家庭 workspace 与 redWorkspace 工作目录重叠");
  return { deployment, peer };
}

async function evaluateManaged(values: ConfigValues, mode: LaunchMode, base: string, target: ConfigTarget) {
  // 必须先校验文件本身，不能让启动参数掩盖平台不支持的区域或另一分区的非法路径。
  const saved = await validateSelection(values, mode, base, {
    ...target, mode: undefined, zone: mode === "offline" ? undefined : values.zone ?? target.zone,
  });
  if (!target.mode || target.mode === saved.deployment.mode) {
    if (!target.zone || target.zone === saved.deployment.zone) return saved;
    if (saved.peer) return { deployment: saved.peer, peer: saved.deployment };
  }
  return validateSelection(values, mode, base, target);
}

export function validateManagedConfig(
  values: ConfigValues, productRoot: string, zone: Zone, mode: "prod" | "offline" = "prod",
) {
  return evaluateManaged(values, mode, productRoot, { productRoot, zone, configPath: productConfigPath(productRoot) });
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
  // 显式开发根和默认根使用同一隔离布局。旧根顶层可能是正式配置及交接包，不读取、不迁移。
  const sandbox = dev ? join(await resolveProductRoot(parsed.root ?? base), ".zcode-runtime") : undefined;
  const configRoot = sandbox ? join(sandbox, "dev-config", "aireq") : parsed.root;
  const productRoot = await resolveProductRoot(configRoot, dev ? undefined : base);
  if (dev && productRoot !== configRoot) configError(productRoot, "开发配置目录不能使用链接");
  return {
    productRoot, configPath: productConfigPath(productRoot),
    developmentRoot: sandbox ? join(sandbox, "dev") : undefined,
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
    const { deployment } = await validateSelection(parseConfig("product: aireq\n", target.configPath), mode, base, target);
    // 首启选中的公司区域和家庭模式落盘；家庭两区共用一份配置且默认入口为黄区。
    const settings = deployment.mode ? `mode: ${deployment.mode}\nzone: ${deployment.mode === "home" ? "yellow" : deployment.zone}\n` : "";
    await initializeConfig(target.configPath, `product: aireq\n${settings}`);
    values = await readConfig(target.configPath, true);
  }
  const { deployment } = await evaluateManaged(values, mode, base, target);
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
  return (await evaluateManaged(values, mode, base, target)).deployment;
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
