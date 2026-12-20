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
  AIREQ_DOCUMENT_PATHS,
  AIREQ_MATERIAL_ROOT,
  aireqIrRoot,
  aireqMaterialPath,
  type AIReqMaterialView,
} from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import { diagnosticError } from "@zcode/services/logger";
import type { DeploymentZone, ProductionStore } from "./production-store.js";
import type { SystemRequirement } from "./workflow-state.js";

export const sharedPublicationPrefix = "shared-publication:";

export function queueSharedDocument(
  store: ProductionStore,
  projectId: string,
  irId: string,
  sequence?: number,
): void {
  store.set(sharedPublicationPrefix + JSON.stringify([projectId, irId]), { projectId, irId, sequence });
}

const windows = process.platform === "win32";

type ProjectFileReason =
  | "directory-changed"
  | "directory-occupied"
  | "directory-creation-unresolved"
  | "document-path-occupied"
  | "invalid-requirement-path";

const fileReasons = new WeakMap<Error, ProjectFileReason>();
function projectFileRule(message: string, reason: ProjectFileReason) {
  const error = businessRule(message);
  fileReasons.set(error, reason);
  return error;
}

export function projectFileDiagnostic(error: unknown) {
  const result = diagnosticError(error);
  if (error instanceof Error) result.reason = fileReasons.get(error) ?? result.reason;
  return result;
}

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
  if (!lstatSync(path).isDirectory())
    throw projectFileRule("项目目录已被文件或软链接占用。", "directory-occupied");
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
    throw projectFileRule("无法确定新建的工作目录。", "directory-creation-unresolved");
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
      throw error;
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
  if (!(await fs.lstat(path)).isDirectory())
    throw projectFileRule("项目目录已被文件或软链接占用。", "directory-occupied");
}

export async function prepareProjectDocuments(
  workDirectory: string,
  storageDirectory: string,
): Promise<void> {
  await createSharedDirectoriesAsync(storageDirectory);
  if ((await fs.realpath(workDirectory)) !== storageDirectory)
    throw projectFileRule("工作目录已变化，请核对路径后重试。", "directory-changed");
  const documents = join(storageDirectory, AIREQ_MATERIAL_ROOT);
  await ensureSharedDirectory(dirname(documents));
  await ensureSharedDirectory(documents);
}

export interface DocumentDirectoryIssue {
  path: string;
  reason: string;
  srId?: string;
}

function unreadableDirectory(path: string, reason: string, srId?: string): DocumentDirectoryIssue {
  return { path, reason: `无法读取目录 ${path}：${reason}`, srId };
}

export function inspectProjectDocumentDirectory(
  storageDirectory: string,
  workDirectory = storageDirectory,
  onFailure?: (error: unknown) => void,
): { path: string } | { issue: DocumentDirectoryIssue } {
  const failedWorkspace = (reason: string) => ({
    issue: unreadableDirectory(AIREQ_MATERIAL_ROOT, `项目工作目录 ${workDirectory} ${reason}`),
  });
  // 配置仍然可读；真实路径被移走或改指时，只把该项目的材料标为不可读。
  let actual: string;
  try {
    actual = realpathSync(workDirectory);
  } catch (error) {
    onFailure?.(error);
    return failedWorkspace("不可访问。");
  }
  if (relative(storageDirectory, actual)) {
    onFailure?.(projectFileRule("工作目录已变化，请核对路径后重试。", "directory-changed"));
    return failedWorkspace("已变化，请重新配置。");
  }
  try {
    directory(storageDirectory);
  } catch (error) {
    onFailure?.(error);
    return failedWorkspace("不可访问或不是普通目录。");
  }
  for (const path of [dirname(AIREQ_MATERIAL_ROOT), AIREQ_MATERIAL_ROOT]) {
    try {
      directory(join(storageDirectory, path));
    } catch (error) {
      onFailure?.(error);
      return { issue: unreadableDirectory(path, "不存在、不可访问或不是普通目录。") };
    }
  }
  return { path: join(storageDirectory, AIREQ_MATERIAL_ROOT) };
}

export function projectDocumentDirectory(
  storageDirectory: string,
  workDirectory = storageDirectory,
  onFailure?: (error: unknown) => void,
): string {
  const result = inspectProjectDocumentDirectory(storageDirectory, workDirectory, onFailure);
  if ("issue" in result) throw businessRule(result.issue.reason);
  return result.path;
}

function discardSnapshot(path: string) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // 已发布的目录不因清理旧版本失败而回滚。
  }
}

function irDirectory(documents: string, irId: string) {
  if (!isProjectPathSegment(irId))
    throw projectFileRule("需求文档路径无效。", "invalid-requirement-path");
  const target = join(documents, irId);
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) return { target, path: stat ? target : undefined };
  if (!windows && stat.isSymbolicLink()) {
    // 旧版 POSIX 发布目录只能指向同级的 .ir-*；不跟随其他链接。
    const stage = readlinkSync(target);
    if (/^\.ir-[a-zA-Z0-9]+$/.test(stage))
      return { target, path: directory(join(documents, stage)) };
  }
  throw projectFileRule("需求文档目录已被占用。", "directory-occupied");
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
  expectedSha256?: string,
): void {
  if (content !== undefined && expectedSha256 !== undefined &&
      createHash("sha256").update(content).digest("hex") !== expectedSha256)
    throw businessRule("待投递正文与当前正式需求依据不一致。");
  prepareNativeIrDirectory(documents, irId);
  if (content === undefined) return;
  const target = join(documents, irId);
  createSharedDirectories(target);
  const output = join(target, "requirements.md");
  const current = lstatSync(output, { throwIfNoEntry: false });
  if (current && !current.isFile())
    throw projectFileRule("需求正文路径已被占用。", "document-path-occupied");
  const bytes = Buffer.from(content);
  if (current && readFileSync(output).equals(bytes)) return;
  const stage = mkdtempSync(join(target, ".requirements-"));
  try {
    const file = join(stage, "requirements.md");
    writeFileSync(file, bytes, { mode: 0o644, flush: true });
    chmodSync(file, 0o644);
    renameSync(file, output);
  } finally {
    discardSnapshot(stage);
  }
}

/** 只核验正式正文，避免原生发送前枚举和读取所有方案与 SR。 */
export function readRequirementFileDigest(documents: string, irId: string): string | undefined {
  const { path } = irDirectory(documents, irId);
  if (!path) return;
  const file = join(path, "requirements.md");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** 恢复单个受管材料：提交前再次核对当前摘要，成功后原子替换；不触碰定版快照与个人文件。 */
export function restoreManagedMaterial(
  documents: string,
  irId: string,
  path: string,
  expectedSha256: string,
  content: string,
): void {
  const root = aireqIrRoot(irId);
  if (!path.startsWith(`${root}/`)) throw businessRule("恢复目标路径无效。");
  const parts = path.slice(root.length + 1).split("/");
  const srId = parts.length === 2 ? parts[0] : undefined;
  const name = parts.at(-1);
  if (
    parts.length < 1 ||
    parts.length > 2 ||
    !name ||
    !(name === "sr-dependencies.json" || name in AIREQ_DOCUMENT_PATHS) ||
    (srId !== undefined && !isProjectPathSegment(srId)) ||
    aireqMaterialPath(irId, name, srId) !== path
  )
    throw businessRule("恢复目标路径无效。");
  const irPath = irDirectory(documents, irId).path;
  if (!irPath) throw businessRule("需求文档目录不可访问。");
  const directoryPath = srId === undefined ? irPath : join(irPath, srId);
  directory(directoryPath);
  const output = join(directoryPath, name);
  const current = lstatSync(output, { throwIfNoEntry: false });
  if (!current?.isFile()) throw businessRule("目标文件不存在或不是普通文件。");
  const bytes = Buffer.from(content);
  const existing = readFileSync(output);
  if (createHash("sha256").update(existing).digest("hex") !== expectedSha256)
    throw businessRule("目标在核对期间已被修改，请重新读取当前版本。");
  if (existing.equals(bytes)) return;
  createSharedDirectories(directoryPath);
  const stage = mkdtempSync(join(directoryPath, ".restore-"));
  try {
    const file = join(stage, name);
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

export interface ProjectDocumentRead {
  materials: AIReqMaterialView[];
  srs: SystemRequirement[];
  directoryIssues: DocumentDirectoryIssue[];
  requirementUpdatedAt?: string;
}

export function readProjectDocuments(
  documents: string,
  projectId: string,
  irId: string,
  zone: DeploymentZone,
): ProjectDocumentRead {
  const materials: AIReqMaterialView[] = [];
  const srs: SystemRequirement[] = [];
  const directoryIssues: DocumentDirectoryIssue[] = [];
  const irRoot = aireqIrRoot(irId);
  const result = { materials, srs, directoryIssues };
  let path: string | undefined;
  try {
    path = irDirectory(documents, irId).path;
  } catch {
    // IR 路径被占用或不可访问不是缺正文；仅该 IR 的读取受影响。
    directoryIssues.push(unreadableDirectory(irRoot, "不可访问或不是普通目录。"));
  }
  if (!path) return result;
  let requirementUpdatedAt: string | undefined;
  function badMaterial(
    path: string,
    kind: AIReqMaterialView["kind"],
    srId: string | undefined,
    reason: string,
    bytes?: Buffer,
  ): void {
    // 根因：单份材料异常曾整批抛错；按路径返回无效条目，让预检逐文件拦截。
    materials.push({
      projectId,
      irId,
      path,
      kind,
      ...(srId === undefined ? {} : { srId }),
      valid: false,
      sha256: bytes ? createHash("sha256").update(bytes).digest("hex") : "",
      size: bytes?.byteLength ?? 0,
      error: `无法读取材料 ${path}：${reason}`,
    });
  }
  function readMaterial(
    root: string,
    name: string,
    kind: AIReqMaterialView["kind"],
    srId?: string,
  ): string | undefined {
    const file = join(root, name);
    const path = aireqMaterialPath(irId, name, srId);
    let stat;
    try {
      stat = lstatSync(file, { throwIfNoEntry: false });
    } catch {
      // 单条路径元数据 I/O 失败也按该文件报告，缺失（ENOENT）仍保持原语义。
      badMaterial(path, kind, srId, "无法读取文件元数据。");
      return;
    }
    if (!stat) return;
    if (!stat.isFile()) {
      badMaterial(path, kind, srId, "不是普通文件。");
      return;
    }
    if (kind === "ir") requirementUpdatedAt = stat.mtime.toISOString();
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      badMaterial(path, kind, srId, "文件不可读。");
      return;
    }
    let content: string;
    try {
      content = utf8.decode(bytes);
    } catch {
      badMaterial(path, kind, srId, "不是有效的 UTF-8 文本。", bytes);
      return;
    }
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
  const live = { ...result, requirementUpdatedAt };
  if (zone === "yellow") return live;
  readMaterial(path, "sr-dependencies.json", "solution");
  let entries;
  try {
    entries = readdirSync(directory(path), { withFileTypes: true });
  } catch {
    // 枚举失败不丢弃此前已读的需求正文和依赖清单。
    directoryIssues.push(unreadableDirectory(irRoot, "无法枚举 SR 目录。"));
    return live;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const id = entry.name;
    if (!entry.isDirectory() || !isProjectPathSegment(id)) continue;
    const root = join(path, id);
    let files: Set<string>;
    try {
      files = new Set(readdirSync(directory(root)));
    } catch {
      // 只标记不可枚举的 SR，继续检查同一 IR 下的其他 SR。
      directoryIssues.push(unreadableDirectory(`${irRoot}/${id}`, "无法枚举材料。", id));
      continue;
    }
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
  return live;
}
