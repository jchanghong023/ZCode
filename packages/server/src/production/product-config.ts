import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN } from "@zcode/shared/employee-account";
import { randomUUID } from "node:crypto";
import {
  link, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isMap, isScalar, parseDocument, visit } from "yaml";
import { z } from "zod";
import { StartupError } from "./startup-diagnostics.js";

export const zoneSchema = z.enum(["yellow", "red"]);
export const deploymentModeSchema = z.enum(["company", "home"]);

const text = z.string().trim().min(1).refine((value) => !value.includes("\0") && !/[\r\n]/.test(value));
const port = z.int().min(1).max(65535).refine((value) => value !== 9337);
const schema = z.strictObject({
  product: z.literal("aireq").optional(),
  mode: deploymentModeSchema.optional(),
  zone: zoneSchema.optional(),
  host: text.refine((value) => !/[\s/\\]/.test(value)).default("0.0.0.0"),
  apiPort: port.optional(),
  redApiPort: port.optional(),
  webPort: port.optional(),
  redWebPort: port.optional(),
  dataDir: text.optional(),
  workspace: text.optional(),
  redWorkspace: text.optional(),
  exchange: text.optional(),
  // 与 SDK normalizeProfileName 一致，启动前拒绝非法名称。
  profile: text.refine((name) =>
    /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name) &&
    !name.endsWith(".") && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/.test(name)
  ).optional(),
  computer: z.boolean().optional(),
  useClouddragon: z.boolean().optional(),
  appendAdmins: z.array(z.string().trim().toLowerCase().regex(AIREQ_EMPLOYEE_ACCOUNT_PATTERN)).optional(),
});

export type ConfigValues = z.infer<typeof schema>;

export function configError(path: string, message: string): never {
  throw new StartupError("invalid-configuration", `${path}：${message}。`);
}

export function parseConfig(source: string, path: string): ConfigValues {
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
        configError(path, "字段名必须是字符串");
    },
  });
  const result = schema.safeParse(doc.toJS());
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const field = issue.code === "unrecognized_keys" ? issue.keys.join(", ") : issue.path.join(".");
    const hint = field.endsWith("Port")
      ? "端口须为 1–65535 的整数，9337 保留给 VidaiMock"
      : "未知字段或无效值";
    configError(path, `${field} ${hint}`);
  }
  return result.data;
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export async function readConfig(path: string, managed = false): Promise<ConfigValues> {
  return parseConfig(await readConfigSource(path, managed), path);
}

export async function readConfigSource(path: string, managed = false): Promise<string> {
  try {
    if (managed && !(await lstat(path)).isFile()) configError(path, "配置必须是根内的普通文件");
    return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
  } catch (cause) {
    if (cause instanceof StartupError) throw cause;
    throw new StartupError("config-unreadable", `${path}：无法读取 UTF-8 配置。请检查配置路径和读取权限。`, { cause });
  }
}

// 不创建目录；即使末级不存在，也要识别上级目录链接指向的实际位置。
export async function physicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if (errorCode(error) !== "ENOENT" || parent === path) throw error;
    // 悬空链接不是尚未创建的目录；不能当成新数据根继续初始化。
    const entry = await lstat(path).catch((cause: unknown) => {
      if (errorCode(cause) !== "ENOENT") throw cause;
      return undefined;
    });
    if (entry?.isSymbolicLink()) throw error;
    // 并行首启时父目录可能在 realpath 与 lstat 之间刚被另一个进程创建。
    if (entry) return realpath(path);
    return join(await physicalPath(parent), basename(path));
  }
}

export function isWithin(directory: string, path: string): boolean {
  const rel = relative(directory, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export function productConfigPath(root: string): string {
  return join(root, "aireq.yaml");
}

export async function resolveProductRoot(root: string | undefined, base?: string): Promise<string> {
  const home = homedir();
  const env = process.env.AIREQ_CONFIG_ROOT;
  if (root === undefined && env !== undefined && !isAbsolute(env))
    configError("AIREQ_CONFIG_ROOT", "产品根环境变量必须是绝对路径");
  const path = root ?? env ?? join(home, ".aireq");
  if (!path.trim() || path.includes("\0") || /[\r\n]/.test(path))
    configError("--root", "无效的产品根目录");
  const forbidden = [join(home, ".omp"), process.env.OMP_CONFIG_ROOT, base];
  try {
    const directory = resolve(path);
    const canonical = await physicalPath(directory);
    const info = await stat(canonical).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
      return undefined;
    });
    if (info && !info.isDirectory()) configError(path, "产品根必须是目录");
    for (const conflict of forbidden) {
      if (!conflict) continue;
      const target = resolve(conflict);
      const physical = await physicalPath(target).catch(() => target);
      if (isWithin(physical, canonical) || isWithin(canonical, physical))
        configError(path, "产品根不能与程序目录或 OMP 原生环境重叠");
    }
    return canonical;
  } catch (cause) {
    if (cause instanceof StartupError) throw cause;
    throw new StartupError("invalid-configuration", `${path}：无法定位产品根目录。`, { cause });
  }
}

export async function initializeConfig(path: string, source: string): Promise<boolean> {
  const root = dirname(path);
  const temporary = join(root, `.initializing-product.${randomUUID()}.tmp`);
  try {
    await mkdir(root, { mode: 0o700, recursive: true });
    const files = await readdir(root);
    if (files.includes(basename(path))) return false;
    if (files.some((file) => !/^\.initializing-product\.[\da-f-]{36}\.tmp$/.test(file)))
      configError(path, "配置文件缺失，现有产品根非空；请恢复配置，避免在错误目录初始化");
    await writeFile(temporary, source, { encoding: "utf8", flag: "wx", mode: 0o600 });
    try {
      // 并行首启只发布一份完整配置，后来的进程读取已经发布的文件。
      await link(temporary, path);
      return true;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      return false;
    } finally {
      await rm(temporary, { force: true });
    }
  } catch (cause) {
    if (cause instanceof StartupError) throw cause;
    throw new StartupError("invalid-configuration", `${path}：无法初始化产品配置。`, { cause });
  }
}

export async function replaceConfig(path: string, source: string): Promise<void> {
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    const current = await lstat(path).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
      return undefined;
    });
    if (!current && await initializeConfig(path, source)) return;
    if (!(current ?? await lstat(path)).isFile()) configError(path, "配置必须是根内的普通文件");
    await writeFile(temporary, source, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } catch (cause) {
    if (cause instanceof StartupError) throw cause;
    throw new StartupError("invalid-configuration", `${path}：无法保存产品配置。`, { cause });
  } finally {
    await rm(temporary, { force: true });
  }
}
