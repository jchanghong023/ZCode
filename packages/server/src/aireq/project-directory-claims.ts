import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { businessRule } from "./errors.js";
import type { InstanceStore } from "../production/instance-store.js";

export interface DirectoryClaims {
  zone: "yellow" | "red";
  index: string;
  other: string[];
}

type Entries = Iterable<readonly [string, { storageDirectory?: string; workDirectory?: string }]>;

function contains(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export function overlapsDirectory(left: string, right: string): boolean {
  return contains(left, right) || contains(right, left);
}

function directories(entries: Entries): string[] {
  const roots: string[] = [];
  for (const [, entry] of entries) {
    const root = entry.storageDirectory ?? entry.workDirectory;
    if (root) roots.push(root);
  }
  return roots;
}

function peerZone(zone: DirectoryClaims["zone"]) {
  return zone === "yellow" ? "red" : "yellow";
}

// 家庭两区的业务库运行时独占。仅启动时迁移离线旧库（含恢复的备份），
// 对端在线则使用与其仓库配置原子提交的目录索引，不读写其业务状态。
const directoryPath = z.string().refine((path) => isAbsolute(path) && !path.includes("\0"));
const savedRepositories = z.array(z.tuple([
  z.string().trim().min(1),
  z.object({ storageDirectory: directoryPath.optional(), workDirectory: directoryPath.optional() })
    .refine((entry) => !!(entry.storageDirectory || entry.workDirectory)),
]));

function savedDirectories(value: unknown): string[] {
  // 不把损坏的仓库记录当作空配置，否则恢复或升级后可能直接覆盖另一区的文件。
  const parsed = savedRepositories.safeParse(value);
  if (!parsed.success) throw new Error("项目工作目录配置损坏，无法核实目录归属。");
  return parsed.data.map(([, entry]) => entry.storageDirectory ?? entry.workDirectory!);
}

export function readOfflineProjectDirectories(file: string): string[] | undefined {
  if (!statSync(file, { throwIfNoEntry: false })) return [];
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const row = db.query<{ value: string }, []>("SELECT value FROM records WHERE name='repositories'").get();
    return row ? savedDirectories(JSON.parse(row.value)) : [];
  } catch (error) {
    if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return;
    throw error;
  } finally {
    db?.close();
  }
}

export function openWithDirectoryClaims<T extends InstanceStore>(
  home: string, zone: DirectoryClaims["zone"], root: string, open: (claims: DirectoryClaims) => T,
): T {
  mkdirSync(home, { recursive: true });
  const index = join(home, "project-directories.sqlite");
  const db = new Database(index, { create: true });
  let store: T | undefined;
  try {
    db.exec("PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS claims(zone TEXT PRIMARY KEY, roots TEXT NOT NULL, file TEXT NOT NULL)");
    // 首次并行启动也必须先串行迁移，再持有本区独占锁，不能让两个空索引互相放行。
    db.transaction(() => {
      const peer = peerZone(zone);
      const suffix = relative(join(home, zone), root);
      const known = db.query<{ roots: string; file: string }, [string]>("SELECT roots, file FROM claims WHERE zone=?").get(peer);
      const peerFile = suffix === "" || suffix === "data" || !known
        ? join(home, peer, suffix === "data" ? "data" : "", "aireq.sqlite") : known.file;
      const other = readOfflineProjectDirectories(peerFile) ?? (known && JSON.parse(known.roots) as string[]);
      if (!other) throw new Error("无法核实另一区的项目工作目录，请停止旧版服务后重新启动。");
      store = open({ zone, index, other });
      const configured = store.get<unknown>("repositories");
      const own = configured === undefined ? [] : savedDirectories(configured);
      db.run("INSERT OR REPLACE INTO claims VALUES (?,?,?), (?,?,?)", [
        zone, JSON.stringify(own), resolve(root, "aireq.sqlite"), peer, JSON.stringify(other), peerFile,
      ]);
    }).immediate();
    return store!;
  } catch (error) {
    store?.db.close();
    throw error;
  } finally {
    db.close();
  }
}

function assertIndependentDirectory(db: Database, peer: DirectoryClaims["zone"], directory: string): void {
  const row = db.query<{ roots: string }, [string]>("SELECT roots FROM claims WHERE zone=?").get(peer);
  if (!row) throw new Error("无法核实另一区的项目工作目录。");
  const roots: string[] = JSON.parse(row.roots);
  if (roots.some((root) => overlapsDirectory(root, directory)))
    throw businessRule("该工作目录与另一区的项目工作目录重叠，请选择独立目录。", "AIREQ_CROSS_ZONE_OVERLAP");
}

export function checkDirectoryBeforePreparation(claims: DirectoryClaims | undefined, directory: string) {
  if (!claims) return;
  const db = new Database(claims.index, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout=3000");
    assertIndependentDirectory(db, peerZone(claims.zone), directory);
  } finally {
    db.close();
  }
}

/** 短时挂接共享索引，使用 SQLite 回滚日志把跨进程互斥、占用更新、本区配置和回执合成一次提交。 */
export function commitDirectoryClaims(
  { db, directoryClaims }: { db: Database; directoryClaims?: DirectoryClaims },
  entries: Entries, directory: string, commit: () => void,
) {
  if (!directoryClaims) return db.transaction(commit)();
  db.run("ATTACH DATABASE ? AS ownership", [directoryClaims.index]);
  try {
    db.transaction(() => {
      assertIndependentDirectory(db, peerZone(directoryClaims.zone), directory);
      db.run("UPDATE ownership.claims SET roots=? WHERE zone=?", [JSON.stringify(directories(entries)), directoryClaims.zone]);
      commit();
    }).immediate();
  } finally {
    db.exec("DETACH DATABASE ownership");
  }
}
