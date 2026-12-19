import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN } from "@zcode/services/aireq";
import { access, constants, mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isMap, isScalar, parseDocument, visit } from "yaml";
import { z } from "zod";
import { StartupError } from "./startup-diagnostics.js";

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
  // 与 SDK normalizeProfileName 一致，在启动 Vite 或注册系统服务前拒绝非法名称。
  profile: text
    .refine(
      (name) =>
        /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name) &&
        !name.endsWith(".") &&
        !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/.test(name),
    )
    .optional(),
  computer: z.boolean().optional(),
  useClouddragon: z.boolean().default(false),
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
  developmentRoot?: string;
  profile?: string;
  computer: boolean;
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
    "--workspace": "workspace",
    "--computer": "computer",
    "--data-dir": "dataDir",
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
      throw new StartupError(
        "invalid-cli-arguments",
        `不再支持 ${flag}，请在配置文件中设置 ${field}，启动仅支持 --config <路径>。`,
      );
    throw new StartupError(
      "invalid-cli-arguments",
      "仅支持一次 --config <路径>，不能省略路径或追加参数。",
    );
  }
  return { config, help };
}

export function resolveConfigPath(config: string | undefined, base: string) {
  return config === undefined ? resolve(base, "aireq.yaml") : resolve(config);
}

export function developmentPaths(developmentRoot: string, zone: Zone) {
  const sandbox = resolve(developmentRoot, zone);
  return {
    sandbox,
    data: join(sandbox, "data"),
    home: join(sandbox, "home"),
    workspace: join(sandbox, "workspace"),
    configRoot: join(sandbox, "omp"),
    exchange: resolve(developmentRoot, "exchange"),
  };
}

async function readConfig(path: string) {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
  } catch (cause) {
    throw new StartupError(
      "config-unreadable",
      `${path}：无法读取 UTF-8 配置。请检查 aireq.yaml 路径和读取权限。`,
      { cause },
    );
  }
  const doc = parseDocument(source, { prettyErrors: true, strict: true, uniqueKeys: true });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    const pos = problem.linePos?.[0];
    const reason = problem.code === "DUPLICATE_KEY" ? "重复键" : "语法或标签错误";
    // 解析器的完整 message 包含原始行，可能泄漏误填的凭据。
    throw new StartupError(
      problem.code === "DUPLICATE_KEY" ? "duplicate-yaml-key" : "invalid-yaml",
      `${path}:${pos?.line ?? 1}:${pos?.col ?? 1}：YAML ${reason}。`,
    );
  }
  if (!isMap(doc.contents)) throw new StartupError("invalid-yaml", `${path}：需要单个 YAML 映射。`);
  visit(doc, {
    Node(_, node) {
      if (node.tag || node.anchor)
        throw new StartupError("invalid-yaml", `${path}：不支持 YAML 标签或锚点。`);
    },
    Alias() {
      throw new StartupError("invalid-yaml", `${path}：不支持 YAML 别名。`);
    },
    Pair(_, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== "string")
        throw new StartupError("invalid-configuration", `${path}：字段名必须是字符串。`);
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
    throw new StartupError("invalid-configuration", `${path}：${field} ${hint}。`);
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
  const { zone, host, useClouddragon } = values;
  const local = zone === "yellow";
  const dev = mode === "dev";
  const offline = mode === "offline";
  const fromFile = (value: string) => resolve(dirname(configPath), value);
  if (!local && useClouddragon)
    throw new StartupError("invalid-configuration", `${configPath}：红区不支持 useClouddragon: true。`);
  if (offline && values.webPort !== undefined)
    throw new StartupError("invalid-configuration", `${configPath}：离线程序不接受 webPort。`);
  const port = values.apiPort ?? (dev ? 9334 : 9336);
  const webPort = offline ? port : (values.webPort ?? (dev ? 9332 : 9335));
  if (!offline && port === webPort)
    throw new StartupError("invalid-configuration", `${configPath}：apiPort 与 webPort 不能相同。`);
  if (offline && !values.dataDir)
    throw new StartupError("invalid-configuration", `${configPath}：离线程序必须指定 dataDir。`);
  if (dev) {
    const ignored = (["profile", "computer", "dataDir", "workspace"] as const).filter(
      (key) => values[key] !== undefined,
    );
    if (ignored.length)
      process.stderr.write(`${configPath}：开发模式忽略 ${ignored.join(", ")}。\n`);
  }
  const developmentRoot = dev ? resolve(dirname(configPath), ".zcode-runtime/dev") : undefined;
  const paths = developmentRoot ? developmentPaths(developmentRoot, zone) : undefined;
  const root =
    paths?.data ??
    (values.dataDir ? fromFile(values.dataDir) : resolve(base, ".zcode-runtime", zone));
  if (offline) {
    const rel = relative(await physicalPath(base), await physicalPath(root));
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
      throw new StartupError("invalid-configuration", `${configPath}：dataDir 必须位于程序目录之外。`);
  }
  const workspace =
    paths?.workspace ?? (values.workspace ? fromFile(values.workspace) : join(root, "workspace"));
  return {
    configPath,
    zone,
    host,
    port,
    webPort,
    root,
    workspace,
    developmentRoot,
    discussionDirectory: join(root, "discussion"),
    exchange: paths?.exchange ?? join(root, local ? "outbox" : "inbox"),
    profile: dev ? undefined : values.profile,
    computer: !dev && (values.computer ?? true),
    cloud: !local ? "disabled" : useClouddragon ? "real" : "mock",
    appendAdmins: [...new Set(values.appendAdmins)],
  };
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
  config.discussionDirectory = await prepareWorkingDirectory(
    config.discussionDirectory,
    "自由讨论工作目录",
  );
  await prepareWorkingDirectory(config.workspace, "工作目录");
}

const usage = "[--config <路径>]（默认 aireq.yaml，首次启动请复制 aireq.example.yaml）";
export const productionHelp = `prod ${usage}`;
export const developmentHelp = `dev ${usage}`;
export const offlineHelp =
  "aireq [--config <路径>]（默认程序旁的 aireq.yaml）\naireq --version | --licenses";
