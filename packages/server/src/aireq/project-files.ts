import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
  toNamespacedPath,
} from "node:path";
import {
  AIREQ_MATERIAL_ROOT,
  aireqMaterialPath,
  type AIReqMaterialView,
} from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import type { DeploymentZone, ProductionStore } from "./production-store.js";
import type { SystemRequirement } from "./workflow-state.js";

export const sharedPublicationPrefix = "shared-publication:";

export function queueSharedDocument(store: ProductionStore, projectId: string, irId: string): void {
  store.set(sharedPublicationPrefix + JSON.stringify([projectId, irId]), { projectId, irId });
}

const windows = process.platform === "win32";

export function isProjectPathSegment(value: string): boolean {
  return Boolean(
    value &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !/\p{Cc}/u.test(value) &&
    !(windows && /:|[. ]$/.test(value)),
  );
}

function directory(path: string) {
  if (!lstatSync(path).isDirectory()) throw businessRule("项目目录已被文件或软链接占用。");
  return path;
}

function* newlyCreatedDirectories(path: string, first: string) {
  // Bun 在 Windows 的递归 mkdir 返回扩展路径；先统一表示，再做严格的祖先判断。
  let current = toNamespacedPath(resolve(first));
  const remainder = relative(current, toNamespacedPath(path));
  if (
    dirname(current) === current ||
    isAbsolute(remainder) ||
    remainder === ".." ||
    remainder.startsWith(".." + sep)
  )
    throw businessRule("无法确定新建的工作目录。");
  yield current;
  if (!remainder) return;
  for (const name of remainder.split(sep)) {
    current = join(current, name);
    yield current;
  }
}

function createSharedDirectories(path: string): void {
  const first = mkdirSync(path, { recursive: true });
  if (!first) return;
  for (const created of newlyCreatedDirectories(path, first)) chmodSync(created, 0o755);
}

async function createSharedDirectoriesAsync(path: string): Promise<void> {
  const first = await fs.mkdir(path, { recursive: true });
  if (!first) return;
  for (const created of newlyCreatedDirectories(path, first)) await fs.chmod(created, 0o755);
}

export async function resolveProjectDirectory(workDirectory: string): Promise<string> {
  try {
    return await fs.realpath(workDirectory);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "ENOENT" ||
      dirname(workDirectory) === workDirectory
    )
      throw businessRule("无法访问项目工作目录，请检查服务端路径及权限。");
    return join(await resolveProjectDirectory(dirname(workDirectory)), basename(workDirectory));
  }
}

async function ensureSharedDirectory(path: string): Promise<void> {
  try {
    await fs.mkdir(path);
    await fs.chmod(path, 0o755);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!(await fs.lstat(path)).isDirectory()) throw businessRule("项目目录已被文件或软链接占用。");
}

export async function prepareProjectDocuments(
  workDirectory: string,
  storageDirectory: string,
): Promise<void> {
  await createSharedDirectoriesAsync(storageDirectory);
  if ((await fs.realpath(workDirectory)) !== storageDirectory)
    throw businessRule("工作目录已变化，请核对路径后重试。");
  const documents = join(storageDirectory, AIREQ_MATERIAL_ROOT);
  await ensureSharedDirectory(dirname(documents));
  await ensureSharedDirectory(documents);
}

export function projectDocumentDirectory(
  storageDirectory: string,
  workDirectory = storageDirectory,
): string {
  if (relative(storageDirectory, realpathSync(workDirectory)))
    throw businessRule("项目工作目录已变化，请重新配置。");
  const documents = join(storageDirectory, AIREQ_MATERIAL_ROOT);
  directory(dirname(documents));
  return directory(documents);
}

function discardSnapshot(path: string) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // 已发布的目录不因清理旧版本失败而回滚。
  }
}

function irDirectory(documents: string, irId: string) {
  if (!isProjectPathSegment(irId)) throw businessRule("需求文档路径无效。");
  const target = join(documents, irId);
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) return { target, path: stat ? target : undefined };
  if (!windows && stat.isSymbolicLink()) {
    // 旧版 POSIX 发布目录只能指向同级的 .ir-*；不跟随其他链接。
    const stage = readlinkSync(target);
    if (/^\.ir-[a-zA-Z0-9]+$/.test(stage))
      return { target, path: directory(join(documents, stage)) };
  }
  throw businessRule("需求文档目录已被占用。");
}

export function prepareNativeIrDirectory(documents: string, irId: string): void {
  const { target, path } = irDirectory(documents, irId);
  if (path && path !== target) {
    const backup = mkdtempSync(join(documents, ".ir-link-"));
    const link = join(backup, "link");
    try {
      renameSync(target, link);
      try {
        renameSync(path, target);
      } catch (error) {
        renameSync(link, target);
        throw error;
      }
    } finally {
      // 切换失败后保留尚未恢复的链接，不删除仍在原处的快照。
      if (lstatSync(target, { throwIfNoEntry: false })) discardSnapshot(backup);
    }
  }
}

/** 红区只投递黄区的需求依据；其他文件由 OMP 原地维护。 */
export function publishImportedRequirement(
  documents: string,
  irId: string,
  content: string | undefined,
): void {
  prepareNativeIrDirectory(documents, irId);
  if (content === undefined) return;
  const target = join(documents, irId);
  createSharedDirectories(target);
  const output = join(target, "requirements.md");
  const current = lstatSync(output, { throwIfNoEntry: false });
  if (current && !current.isFile()) throw businessRule("需求正文路径已被占用。");
  const bytes = Buffer.from(content);
  if (current && readFileSync(output).equals(bytes)) return;
  const stage = mkdtempSync(join(target, ".requirements-"));
  try {
    const file = join(stage, "requirements.md");
    writeFileSync(file, bytes, { mode: 0o644 });
    chmodSync(file, 0o644);
    renameSync(file, output);
  } finally {
    discardSnapshot(stage);
  }
}

const solutionFiles = Object.entries({
  "proposal.md": "sr",
  "design.md": "solution",
  "tasks.md": "plan",
  "test-plan.md": "test-plan",
  "spec.md": "sr",
} as const);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function markdownTitle(content: string | undefined, id: string): string | undefined {
  const title = content
    ?.match(/^(?:\uFEFF)? {0,3}#[ \t]+([^\r\n]+)/m)?.[1]
    ?.replace(/[ \t]+#+[ \t]*$/, "")
    .trim();
  return title && title !== id ? title : undefined;
}

export function readProjectDocuments(
  documents: string,
  projectId: string,
  irId: string,
  zone: DeploymentZone,
): { materials: AIReqMaterialView[]; srs: SystemRequirement[]; requirementUpdatedAt?: string } {
  const { path } = irDirectory(documents, irId);
  const materials: AIReqMaterialView[] = [];
  const srs: SystemRequirement[] = [];
  if (!path) return { materials, srs };
  let requirementUpdatedAt: string | undefined;
  function readMaterial(
    root: string,
    name: string,
    kind: AIReqMaterialView["kind"],
    srId?: string,
  ): string | undefined {
    const file = join(root, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    const path = aireqMaterialPath(irId, name, srId);
    if (!stat.isFile()) throw businessRule(`无法读取材料 ${path}。`);
    if (kind === "ir") requirementUpdatedAt = stat.mtime.toISOString();
    const bytes = readFileSync(file);
    const content = utf8.decode(bytes);
    materials.push({
      projectId,
      irId,
      path,
      kind,
      ...(srId === undefined ? {} : { srId }),
      content,
      valid: true,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
    });
    return content;
  }

  readMaterial(path, "requirements.md", "ir");
  if (zone === "yellow") return { materials, srs, requirementUpdatedAt };
  readMaterial(path, "sr-dependencies.json", "solution");
  const entries = readdirSync(path, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const id = entry.name;
    if (!entry.isDirectory() || !isProjectPathSegment(id)) continue;
    const root = join(path, id);
    const files = new Set(readdirSync(directory(root)));
    if (!solutionFiles.some(([name]) => files.has(name))) continue;
    let spec: string | undefined;
    let proposal: string | undefined;
    for (const [name, kind] of solutionFiles) {
      if (!files.has(name)) continue;
      const content = readMaterial(root, name, kind, id);
      if (name === "spec.md") spec = content;
      else if (name === "proposal.md") proposal = content;
    }
    srs.push({
      projectId,
      irId,
      id,
      title: markdownTitle(spec, id) ?? markdownTitle(proposal, id) ?? id,
      documentPath: aireqMaterialPath(irId, "spec.md", id),
    });
  }
  return { materials, srs, requirementUpdatedAt };
}
