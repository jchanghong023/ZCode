import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { readOfflineProjectDirectories } from "../../aireq/contract.js";
import { overlaps, zoneDirectories, zoneFiles } from "../managed-paths.js";
import { type Deployment, validateManagedConfig } from "../options.js";
import { type ConfigValues, errorCode, isWithin as beneath, physicalPath, readConfig } from "../product-config.js";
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
  offline?: boolean;
  input: string;
  confirm: boolean;
  prepareYellow?: (staging: string, liveRoot: string) => Promise<HandoffRecovery>;
}

interface RecoveryLayout {
  entries: Layout;
  values: ConfigValues;
  deployment: Deployment;
  peer?: Deployment;
}

async function layoutFor(target: MaintenanceTarget, configPath: string, offline: boolean | undefined): Promise<RecoveryLayout> {
  const { productRoot, zone } = target;
  // 备份配置中的相对路径按最终产品根解析，不能按备份目录解析，也不能在读取失败时猜默认目录。
  const values = await readConfig(configPath, true);
  if (values.mode !== "home" && values.zone && values.zone !== zone)
    throw new MaintenanceError(`配置中的公司区域与维护目标不匹配：${configPath}`, 2);
  const { deployment, peer } = await validateManagedConfig(values, productRoot, zone, offline ? "offline" : "prod");
  const entries: Layout = new Map([["aireq.yaml", "file"]]);
  for (const file of zoneFiles) entries.set(`${zone}/${file}`, "file");
  for (const directory of zoneDirectories) entries.set(`${zone}/${directory}`, "directory");
  if (beneath(productRoot, deployment.workspace))
    entries.set(relative(productRoot, deployment.workspace).split(sep).join("/"), "directory");
  return { entries, values, deployment, peer };
}

async function assertPeerProjectsSafe({ productRoot, zone }: MaintenanceTarget, entries: Layout) {
  // 项目设置可独立于部署工作目录。停机时以另一区业务库为准，不能用可能过期的在线索引。
  const peer = join(productRoot, zone === "yellow" ? "red" : "yellow");
  await assertOrdinaryDirectory(peer, true);
  const database = join(peer, "aireq.sqlite");
  const file = await statIfPresent(database);
  if (!file) return;
  if (!file.isFile()) throw new MaintenanceError(`另一区数据库不是普通文件：${database}`, 2);
  let directories: string[] | undefined;
  try {
    directories = readOfflineProjectDirectories(database);
  } catch (error) {
    throw new MaintenanceError(`无法核实另一区项目工作目录：${database}（${errorCode(error) ?? "项目记录无效"}）。`, 2);
  }
  if (!directories) throw new MaintenanceError("另一区数据库正在使用，无法核实项目工作目录。", 3);
  if (!directories.length) return;
  const destinations = [...entries.keys()].map((path) => join(productRoot, path));
  for (const directory of directories) {
    const actual = await physicalPath(directory);
    if (destinations.some((path) => overlaps(path, directory) || overlaps(path, actual)))
      throw new MaintenanceError(`恢复范围与另一区项目工作目录重叠：${directory}`, 2);
  }
}

async function assertRestoreOwnership(
  target: MaintenanceTarget, candidate: RecoveryLayout, offline: boolean | undefined,
) {
  const root = target.productRoot;
  const path = join(root, "aireq.yaml");
  if (!(await statIfPresent(path))) {
    // 新根允许只放待恢复的备份；非空旧根丢失配置，无法证明自定义目录仍归本区。
    if (await statIfPresent(root) && (await readdir(root)).some((name) => name !== "backups"))
      throw new MaintenanceError("现有产品根缺少 aireq.yaml，无法确定目录归属，请先恢复配置。", 2);
    return;
  }
  const current = await layoutFor(target, path, offline);
  // 单区恢复也会换入共享配置。即使备份自身两区互斥，历史目录也可能已划给另一区。
  if (!isDeepStrictEqual(current.peer, candidate.peer) ||
      (current.peer && (current.values.zone ?? "yellow") !== (candidate.values.zone ?? "yellow")))
    throw new MaintenanceError("恢复会改变另一区的配置或工作目录，请核对两区配置。", 2);
  const exchange = await physicalPath(current.deployment.exchange);
  const workspace = await physicalPath(current.deployment.workspace);
  if (overlaps(exchange, await physicalPath(candidate.deployment.workspace)) ||
      overlaps(workspace, await physicalPath(candidate.deployment.exchange)))
    throw new MaintenanceError("恢复配置中的工作目录与现有交接交换目录归属冲突。", 2);
}

async function statIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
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
export async function backupInstance(target: MaintenanceTarget, options: { output?: string; offline?: boolean } = {}) {
  await assertDataRoots(target);
  await assertStartupSafe(target);
  const { entries, values } = await layoutFor(target, join(target.productRoot, "aireq.yaml"), options.offline);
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
    if (!isDeepStrictEqual(await readConfig(join(staging, dataDirectory, "aireq.yaml"), true), values))
      throw new MaintenanceError("备份期间配置已变化，请核对配置后重试。", 2);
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
  const candidate = await layoutFor(target, join(source, "aireq.yaml"), options.offline);
  await assertRestoreOwnership(target, candidate, options.offline);
  const { entries } = candidate;
  if ([...entries.keys()].some((path) => overlaps(join(root, path), input)))
    throw new MaintenanceError("备份输入与要恢复的产品数据目录重叠。", 2);
  await assertOrdinaryParents(root, entries);
  await assertPeerProjectsSafe(target, entries);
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
    if (!isDeepStrictEqual(await readConfig(join(staging, "aireq.yaml"), true), candidate.values))
      throw new MaintenanceError("恢复期间备份配置已变化，请核对备份。", 2);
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
