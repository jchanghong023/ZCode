import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN } from "@zcode/services/aireq";
import { access, constants, mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isMap, isScalar, parseDocument, visit } from "yaml";
import { z } from "zod";

const text = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !value.includes("\0") && !/[\r\n]/.test(value));
const port = z
  .int()
  .min(1)
  .max(65535)
  .refine((value) => value !== 9337);
const schema = z.strictObject({
  zone: z.enum(["yellow", "red"]).default("yellow"),
  host: text.refine((value) => !/[\s/\\]/.test(value)).default("0.0.0.0"),
  apiPort: port.optional(),
  webPort: port.optional(),
  dataDir: text.optional(),
  workspace: text.optional(),
  pwd: text.optional(),
  exchangeDir: text.optional(),
  devRoot: text.optional(),
  // 与 SDK normalizeProfileName 一致，在启动 Vite 或注册系统服务前拒绝非法名称。
  profile: text
    .refine(
      (name) =>
        /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name) &&
        !name.endsWith(".") &&
        !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/.test(name),
    )
    .optional(),
  ompConfigRoot: text.optional(),
  computer: z.boolean().optional(),
  useClouddragon: z.boolean().default(false),
  account: text.optional(),
  appendAdmins: z
    .array(z.string().trim().toLowerCase().regex(AIREQ_EMPLOYEE_ACCOUNT_PATTERN))
    .default([]),
});

type Zone = z.infer<typeof schema>["zone"];
export interface Deployment {
  configPath: string;
  zone: Zone;
  host: string;
  port: number;
  webPort: number;
  root: string;
  workspace: string;
  discussionDirectory: string;
  exchange: string;
  devRoot?: string;
  profile?: string;
  ompConfigRoot?: string;
  computer: boolean;
  account?: string;
  localTuiHistory: boolean;
  cloud: "disabled" | "real" | "mock";
  appendAdmins: string[];
}

const oldFlags = new Map(
  Object.entries({
    "-P": "profile",
    "--profile": "profile",
    "--zone": "zone",
    "--host": "host",
    "--apiPort": "apiPort",
    "--webPort": "webPort",
    "--account": "account",
    "--workspace": "workspace",
    "--pwd": "pwd",
    "--computer": "computer",
    "--data-dir": "dataDir",
    "--exchange-dir": "exchangeDir",
    "--omp-config-root": "ompConfigRoot",
    "--append-admin": "appendAdmins",
    "--use-clouddragon": "useClouddragon",
  }),
);

export function parseDeploymentArgs(args: string[]) {
  let help = false;
  let config: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!help && (arg === "--help" || arg === "-h")) {
      help = true;
      continue;
    }
    if (arg === "--config" && !config && args[i + 1]?.trim() && !args[i + 1]!.startsWith("-")) {
      config = args[++i];
      continue;
    }
    const flag = arg.split("=", 1)[0]!;
    const field = oldFlags.get(flag);
    if (field)
      throw new Error(`不再支持 ${flag}，请在配置文件中设置 ${field}，启动仅支持 --config <路径>。`);
    throw new Error("仅支持一次 --config <路径>，不能省略路径或追加参数。");
  }
  return { config, help };
}

export function resolveConfigPath(config: string | undefined, base: string) {
  return config === undefined ? resolve(base, "aireq.yaml") : resolve(config);
}

export function developmentPaths(devRoot: string, zone: Zone) {
  const sandbox = resolve(devRoot, zone);
  return {
    sandbox,
    data: join(sandbox, "data"),
    home: join(sandbox, "home"),
    workspace: join(sandbox, "workspace"),
    configRoot: join(sandbox, "omp"),
    exchange: resolve(devRoot, "exchange"),
  };
}

async function readConfig(path: string) {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
  } catch {
    throw new Error(
      `${path}：无法读取 UTF-8 配置。请检查文件和权限，首次启动可复制 aireq.example.yaml。`,
    );
  }
  const doc = parseDocument(source, { prettyErrors: true, strict: true, uniqueKeys: true });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    const pos = problem.linePos?.[0];
    const reason = problem.code === "DUPLICATE_KEY" ? "重复键" : "语法或标签错误";
    // 解析器的完整 message 包含原始行，可能泄漏误填的凭据。
    throw new Error(`${path}:${pos?.line ?? 1}:${pos?.col ?? 1}：YAML ${reason}。`);
  }
  if (!isMap(doc.contents)) throw new Error(`${path}：需要单个 YAML 映射。`);
  visit(doc, {
    Node(_, node) {
      if (node.tag || node.anchor) throw new Error(`${path}：不支持 YAML 标签或锚点。`);
    },
    Alias() {
      throw new Error(`${path}：不支持 YAML 别名。`);
    },
    Pair(_, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== "string")
        throw new Error(`${path}：字段名必须是字符串。`);
    },
  });
  const result = schema.safeParse(doc.toJS());
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const field = issue.code === "unrecognized_keys" ? issue.keys.join(", ") : issue.path.join(".");
    const hint =
      field === "apiPort" || field === "webPort"
        ? "端口须为 1–65535 的整数，9337 保留给 VidaiMock"
        : "未知字段或无效值";
    throw new Error(`${path}：${field} ${hint}。`);
  }
  return result.data;
}

// 不创建目录；即使末级还不存在，也要识别上层指向程序目录的链接。
export async function physicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    return join(await physicalPath(parent), basename(path));
  }
}

export async function loadDeployment(
  configPath: string,
  mode: "dev" | "prod" | "offline",
  base: string,
): Promise<Deployment> {
  const values = await readConfig(configPath);
  const { zone, host, account, useClouddragon } = values;
  const local = zone === "yellow";
  const dev = mode === "dev";
  const offline = mode === "offline";
  const fromFile = (value: string) => resolve(dirname(configPath), value);
  if (!local && useClouddragon) throw new Error(`${configPath}：红区不支持 useClouddragon: true。`);
  if (offline && values.webPort !== undefined)
    throw new Error(`${configPath}：离线程序不接受 webPort。`);
  if (offline && values.computer)
    process.stderr.write(`${configPath}：离线模式忽略 computer，浏览器和计算机操作保持关闭。\n`);
  const port = values.apiPort ?? (dev ? 9334 : 9336);
  const webPort = offline ? port : (values.webPort ?? (dev ? 9332 : 9335));
  if (!offline && port === webPort) throw new Error(`${configPath}：apiPort 与 webPort 不能相同。`);
  if (offline && (!values.dataDir || !values.workspace))
    throw new Error(`${configPath}：离线程序必须指定 dataDir 和 workspace。`);
  if (dev) {
    const ignored = (
      ["profile", "ompConfigRoot", "computer", "dataDir", "workspace", "exchangeDir"] as const
    ).filter((key) => values[key] !== undefined);
    if (ignored.length)
      process.stderr.write(`${configPath}：开发模式忽略 ${ignored.join(", ")}。\n`);
  }
  const devRoot = dev
    ? values.devRoot
      ? fromFile(values.devRoot)
      : resolve(base, ".zcode-runtime/dev")
    : undefined;
  const paths = devRoot ? developmentPaths(devRoot, zone) : undefined;
  const root =
    paths?.data ??
    (values.dataDir ? fromFile(values.dataDir) : resolve(base, ".zcode-runtime", zone));
  if (offline) {
    const rel = relative(await physicalPath(base), await physicalPath(root));
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
      throw new Error(`${configPath}：dataDir 必须位于程序目录之外。`);
  }
  const workspace =
    paths?.workspace ?? (values.workspace ? fromFile(values.workspace) : resolve(base));
  return {
    configPath,
    zone,
    host,
    account,
    port,
    webPort,
    root,
    workspace,
    devRoot,
    discussionDirectory: values.pwd ? fromFile(values.pwd) : workspace,
    exchange:
      paths?.exchange ??
      (values.exchangeDir
        ? fromFile(values.exchangeDir)
        : resolve(root, local ? "outbox" : "inbox")),
    profile: dev ? undefined : values.profile,
    ompConfigRoot:
      paths?.configRoot ?? (values.ompConfigRoot ? fromFile(values.ompConfigRoot) : undefined),
    computer: mode === "prod" && !!values.computer,
    localTuiHistory: local,
    cloud: !local ? "disabled" : useClouddragon ? "real" : "mock",
    appendAdmins: [...new Set(values.appendAdmins)],
  };
}

export async function prepareDiscussionDirectory(path: string): Promise<string> {
  try {
    await mkdir(path, { recursive: true });
    const directory = await realpath(path);
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    return directory;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`自由讨论工作目录不可用（pwd）：${path}。${detail}`, { cause });
  }
}

const usage = "[--config <路径>]（默认 aireq.yaml，首次启动请复制 aireq.example.yaml）";
export const productionHelp = `prod ${usage}`;
export const developmentHelp = `dev ${usage}`;
export const offlineHelp = `aireq ${usage}`;
