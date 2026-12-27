import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { readConfig, type ConfigValues } from "../product-config.js";
import { StartupError } from "../startup-diagnostics.js";
import { MaintenanceError, type MaintenanceTarget } from "./types.js";

export const DATA_FORMAT_VERSION = 1;
const manifestName = "manifest.json";
const dataDirectory = "data";
const restoreMarkerName = ".restore-incomplete";
const excluded = ["logs", "cache", "backups", "exchange and external transfer tool/log",
  "external workspaces, projects and shared documents", "OMP native configuration and personal history"];
const entry = z.strictObject({
  path: z.string().refine(validRelative), bytes: z.int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/), executable: z.boolean(),
});
const inventory = z.strictObject({
  format: z.literal(DATA_FORMAT_VERSION),
  product: z.literal("aireq"),
  zone: z.enum(["yellow", "red"]),
  createdAt: z.iso.datetime(),
  files: z.array(entry).min(1),
  excluded: z.array(z.string()),
  skippedLinks: z.array(z.string()),
});
type Manifest = z.infer<typeof inventory>;
type Layout = Map<string, "file" | "directory">;
export interface HandoffRecovery {
  minimumSent: number;
  restoredSent: number;
}
interface RestoreOptions {
  input: string;
  confirm: boolean;
  prepareYellow?: (staging: string, liveRoot: string) => Promise<HandoffRecovery>;
}

function layout(target: MaintenanceTarget, workspace: string | undefined, exchange: string): Layout {
  const { zone, productRoot } = target;
  const files = ["aireq.sqlite", "aireq.sqlite-journal", "clouddragon.sqlite", "clouddragon.sqlite-journal",
    "aireq-transfer-accepted.json", "aireq-transfer-pending.json"].map((path) => `${zone}/${path}`);
  const directories = ["files", "published-files", "discussion", "omp-sessions", "projects", "skills", "handoff-outgoing"]
    .map((path) => `${zone}/${path}`);
  const entries: Layout = new Map([
    ["aireq.yaml", "file"],
    ...files.map((path) => [path, "file"] as const),
    ...directories.map((path) => [path, "directory"] as const),
  ]);
  if (workspace) {
    const path = join(productRoot, workspace);
    // 根内工作目录不能落入已排除或另一区目录，否则备份会归档排除数据，恢复会替换错误目录。
    const protectedDirectories: readonly [string, string][] = [
      [join(productRoot, zone === "yellow" ? "red" : "yellow"), "另一区数据目录"],
      [join(productRoot, "backups"), "已有备份目录"],
      [join(productRoot, zone, "logs"), "日志目录"],
      [join(productRoot, zone, "cache"), "缓存目录"],
      [exchange, "交接交换目录"],
    ];
    for (const [protectedPath, label] of protectedDirectories) {
      if (overlaps(protectedPath, path))
        throw new MaintenanceError(`工作目录与${label}重叠：${protectedPath}`, 2);
    }
    for (const [entry, type] of entries) {
      if (!overlaps(join(productRoot, entry), path)) continue;
      if (entry === workspace && type === "directory") return entries;
      throw new MaintenanceError(`工作目录与其他产品数据路径重叠：${workspace}`, 2);
    }
    entries.set(workspace, "directory");
  }
  return entries;
}

async function layoutFor(target: MaintenanceTarget, configPath: string) {
  const { productRoot: root, zone } = target;
  let values: ConfigValues | undefined;
  try {
    values = await readConfig(configPath, true);
  } catch (error) {
    if (!(error instanceof StartupError)) throw error;
  }
  let workspace: string | undefined = `${zone}/workspace`;
  if (values) {
    // 与 options.ts 一致：家庭红区使用 redWorkspace，其余使用 workspace。
    const configured = values.mode === "home" && zone === "red" ? values.redWorkspace : values.workspace;
    if (configured) {
      const path = resolve(root, configured);
      workspace = path === root || !beneath(root, path)
        ? undefined
        : relative(root, path).split(sep).join("/");
    }
  }
  const home = values?.mode === "home";
  const exchange = values?.exchange
    ? resolve(root, values.exchange)
    : home ? join(root, "exchange") : join(root, zone, zone === "yellow" ? "outbox" : "inbox");
  return layout(target, workspace, exchange);
}

async function statIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

function beneath(parent: string, child: string) {
  const difference = relative(parent, child);
  return !isAbsolute(difference) && difference !== ".." && !difference.startsWith(`..${sep}`);
}

function overlaps(a: string, b: string) {
  return beneath(a, b) || beneath(b, a);
}

async function assertOrdinaryDirectory(path: string, missingOkay = false) {
  const stat = await statIfPresent(path);
  if ((!stat && !missingOkay) || (stat && !stat.isDirectory()))
    throw new MaintenanceError(`需要普通目录（不接受链接）：${path}`, 2);
}

async function assertOrdinaryParents(root: string, entries: Layout) {
  const parents = new Set<string>();
  for (const path of entries.keys()) {
    for (let parent = dirname(path); parent !== "." && parent !== ""; parent = dirname(parent))
      parents.add(parent);
  }
  for (const parent of parents) await assertOrdinaryDirectory(join(root, parent), true);
}

/** Refuse to start over a partially switched restore (including a process crash). */
export async function assertStartupSafe(target: Pick<MaintenanceTarget, "productRoot">) {
  if (await statIfPresent(join(target.productRoot, restoreMarkerName)))
    throw new StartupError(
      "restore-incomplete",
      `存在未完成的恢复；请保留数据并核对 ${join(target.productRoot, restoreMarkerName)} 和其记录的恢复目录。`,
      { commandExit: 3 },
    );
}

async function assertDataRoots(target: MaintenanceTarget) {
  await assertOrdinaryDirectory(target.productRoot, true);
  await assertOrdinaryDirectory(join(target.productRoot, target.zone), true);
}

function validRelative(path: string) {
  return path.split("/").every((part) => part && part !== "." && part !== ".." &&
    !/[\\:\p{Cc}]/u.test(part) && (process.platform !== "win32" ||
      !/[<>"|?*]|[ .]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)));
}

async function assertBackupScope(source: string, entries: Layout) {
  const paths = [...entries.keys()];
  async function walk(directory: string, prefix: string) {
    for (const name of await readdir(directory)) {
      const path = prefix ? `${prefix}/${name}` : name;
      const stat = await statIfPresent(join(directory, name));
      if (!stat || entries.has(path)) continue;
      if (!paths.some((entry) => entry.startsWith(`${path}/`)))
        throw new MaintenanceError(`备份含有范围外的数据：${path}`, 2);
      if (!stat.isDirectory())
        throw new MaintenanceError(`需要普通目录（不接受链接）：${path}`, 2);
      await walk(join(directory, name), path);
    }
  }
  await walk(source, "");
}

async function eachFile(
  root: string,
  entries: Layout,
  skippedLinks: string[],
  visit?: (path: string, executable: boolean) => Promise<void>,
) {
  async function walk(path: string, type?: "file" | "directory") {
    if (visit && !validRelative(path)) throw new MaintenanceError(`文件名不能用于可移植备份：${path}`, 2);
    const stat = await statIfPresent(join(root, path));
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      skippedLinks.push(path);
      return;
    }
    if (stat.isDirectory() && (!visit || type !== "file")) {
      for (const child of await readdir(join(root, path))) await walk(`${path}/${child}`);
    } else if (stat.isFile() && type !== "directory") {
      await visit?.(path, (stat.mode & 0o100) !== 0);
    } else if (visit) {
      throw new MaintenanceError(`备份范围内存在非普通文件或不匹配的类型：${path}`, 2);
    }
  }
  for (const [path, type] of entries) await walk(path, type);
}

// Stream the owned file exactly once, pairing its bytes and digest with the copied destination.
async function copy(source: string, destination: string, executable: boolean) {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const digest = createHash("sha256");
  let bytes = 0;
  await pipeline(createReadStream(source), new Transform({
    transform(chunk: Buffer, _encoding, done) {
      digest.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  }), createWriteStream(destination, { flags: "wx", mode: executable ? 0o700 : 0o600, flush: true }));
  return { bytes, sha256: digest.digest("hex") };
}

async function outputPath(target: MaintenanceTarget, requested?: string) {
  const root = target.productRoot;
  if (!requested) {
    // The default backup directory must itself belong to the product, not be redirected elsewhere.
    const backups = join(root, "backups");
    await assertOrdinaryDirectory(root);
    await mkdir(backups, { recursive: true, mode: 0o700 });
    await assertOrdinaryDirectory(backups);
    return join(backups, `aireq-${target.zone}-${Date.now()}-${randomUUID().slice(0, 8)}`);
  }
  const path = resolve(requested);
  const physical = join(await realpath(dirname(path)), basename(path));
  if (beneath(physical, root) || (beneath(root, physical) && !beneath(join(root, "backups"), physical)))
    throw new MaintenanceError("备份只能写到产品的 backups 目录或产品根外。", 2);
  return physical;
}

/** Caller holds the stopped instance's exclusive management lock (and the peer zone's for AIReq). */
export async function backupInstance(target: MaintenanceTarget, options: { output?: string } = {}) {
  await assertDataRoots(target);
  await assertStartupSafe(target);
  const entries = await layoutFor(target, join(target.productRoot, "aireq.yaml"));
  await assertOrdinaryParents(target.productRoot, entries);
  const output = await outputPath(target, options.output);
  if (await statIfPresent(output)) throw new MaintenanceError("备份输出已存在；请选择一个新目录。", 3);
  const staging = await mkdtemp(join(dirname(output), ".backup-"));
  try {
    const manifest: Manifest = {
      format: DATA_FORMAT_VERSION, product: target.product, zone: target.zone,
      createdAt: new Date().toISOString(), files: [], excluded, skippedLinks: [],
    };
    await eachFile(target.productRoot, entries, manifest.skippedLinks, async (path, executable) => {
      const details = await copy(join(target.productRoot, path), join(staging, dataDirectory, path), executable);
      manifest.files.push({ path, executable, ...details });
    });
    if (!manifest.files.length) throw new MaintenanceError("指定实例没有可备份的数据。", 2);
    if (manifest.skippedLinks.includes(`${target.zone}/aireq.sqlite`) || manifest.skippedLinks.includes("aireq.yaml"))
      throw new MaintenanceError("配置和数据库不能通过链接保存。", 2);
    manifest.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    await writeFile(join(staging, manifestName), JSON.stringify(manifest, null, 2) + "\n", {
      flag: "wx", mode: 0o600, flush: true,
    });
    await rename(staging, output);
    return { path: output, files: manifest.files.length, excluded, skippedLinks: manifest.skippedLinks };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function readManifest(input: string, target: MaintenanceTarget) {
  const path = join(input, manifestName);
  if (!(await statIfPresent(path))?.isFile()) throw new MaintenanceError("找不到普通备份清单文件。", 2);
  let value: unknown;
  try { value = JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new MaintenanceError("备份清单不是有效 JSON。", 2);
  }
  const result = inventory.safeParse(value);
  if (!result.success) throw new MaintenanceError("备份清单不完整或数据格式不匹配。", 2);
  const manifest = result.data;
  if (manifest.zone !== target.zone)
    throw new MaintenanceError("备份的产品或区域与恢复目标不匹配。", 2);
  return manifest;
}

/** Validate all copies in the target filesystem before moving any live data. */
export async function restoreInstance(target: MaintenanceTarget, options: RestoreOptions) {
  await assertDataRoots(target);
  await assertStartupSafe(target);
  const requested = resolve(options.input);
  await assertOrdinaryDirectory(requested);
  const input = await realpath(requested);
  const root = target.productRoot;
  if (beneath(input, root))
    throw new MaintenanceError("备份输入与要恢复的产品数据目录重叠。", 2);
  const manifest = await readManifest(input, target);
  if (target.zone === "yellow" && !options.prepareYellow)
    throw new MaintenanceError("此入口没有配置黄区恢复水位保护。", 2);
  const expected = new Map(manifest.files.map((file) => [file.path, file]));
  if (expected.size !== manifest.files.length) throw new MaintenanceError("备份清单有重复文件。", 2);
  const source = join(input, dataDirectory);
  await assertOrdinaryDirectory(source);
  const entries = await layoutFor(target, join(source, "aireq.yaml"));
  if ([...entries.keys()].some((path) => overlaps(join(root, path), input)))
    throw new MaintenanceError("备份输入与要恢复的产品数据目录重叠。", 2);
  await assertOrdinaryParents(root, entries);
  await assertBackupScope(source, entries);
  let exists = false;
  for (const path of entries.keys()) {
    const stat = await statIfPresent(join(root, path));
    if (stat) exists = true;
  }
  if (exists && !options.confirm) throw new MaintenanceError("目标已有数据；确认替换后再恢复。", 3);

  await mkdir(root, { recursive: true, mode: 0o700 });
  const transaction = await mkdtemp(join(root, ".restore-"));
  const staging = join(transaction, "staged");
  const original = join(transaction, "original");
  const marker = join(root, restoreMarkerName);
  const replaced: string[] = [];
  const installed: string[] = [];
  const preservedLinks: string[] = [];
  let keepOriginal = false;
  let switching = false;
  try {
    const invalid: string[] = [];
    await eachFile(source, entries, invalid, async (path) => {
      const file = expected.get(path);
      if (!file) throw new MaintenanceError(`备份包含未登记的文件：${path}`, 2);
      const actual = await copy(join(source, path), join(staging, path), file.executable);
      if (actual.sha256 !== file.sha256 || actual.bytes !== file.bytes)
        throw new MaintenanceError(`备份文件校验失败：${path}`, 2);
      expected.delete(path);
    });
    if (invalid.length || expected.size) throw new MaintenanceError("备份文件缺失或包含链接。", 2);
    const handoffRecovery = target.zone === "yellow" ? await options.prepareYellow!(staging, root) : undefined;
    await mkdir(join(root, target.zone), { recursive: true, mode: 0o700 });
    await mkdir(join(original, target.zone), { recursive: true, mode: 0o700 });

    const liveLinks: string[] = [];
    await eachFile(root, entries, liveLinks);
    const nestedLinks = new Map<string, string[]>();
    for (const path of liveLinks) {
      const owner = [...entries.keys()].find((entry) => path === entry || path.startsWith(`${entry}/`))!;
      if (await statIfPresent(join(staging, path)))
        throw new MaintenanceError(`备份数据与现有外部链接冲突：${path}`, 3);
      if (path !== owner) {
        // Build parents before changing any live path; a collision with a restored file is rejected.
        await mkdir(dirname(join(staging, path)), { recursive: true, mode: 0o700 });
        const links = nestedLinks.get(owner);
        if (links) links.push(path);
        else nestedLinks.set(owner, [path]);
      }
    }
    const topLinks = new Set(liveLinks.filter((path) => entries.has(path)));
    const preparedMarker = join(transaction, "marker");
    await writeFile(preparedMarker, `${basename(transaction)}/original\n`, { flag: "wx", mode: 0o600, flush: true });
    await rename(preparedMarker, marker);
    switching = true;
    for (const path of entries.keys()) {
      if (topLinks.has(path)) continue;
      const live = join(root, path);
      const prepared = join(staging, path);
      if (await statIfPresent(live)) {
        await mkdir(dirname(join(original, path)), { recursive: true, mode: 0o700 });
        await rename(live, join(original, path));
        replaced.push(path);
      }
      for (const link of nestedLinks.get(path) ?? []) {
        await rename(join(original, link), join(staging, link));
        preservedLinks.push(link);
      }
      if (await statIfPresent(prepared)) {
        await mkdir(dirname(live), { recursive: true, mode: 0o700 });
        await rename(prepared, live);
        installed.push(path);
      }
    }
    await rm(marker);
    switching = false;
    return { path: input, files: manifest.files.length, handoffRecovery };
  } catch (error) {
    try {
      for (const path of installed.reverse()) await rename(join(root, path), join(staging, path));
      for (const link of preservedLinks.reverse()) await rename(join(staging, link), join(original, link));
      for (const path of replaced.reverse()) await rename(join(original, path), join(root, path));
      if (switching) await rm(marker);
    } catch (rollback) {
      keepOriginal = true;
      throw new AggregateError([error, rollback], `恢复和撤回均失败；不要启动实例，原数据保留于 ${original}。`);
    }
    throw error;
  } finally {
    if (!keepOriginal) await rm(transaction, { recursive: true, force: true });
  }
}
