import { Database } from "bun:sqlite";
import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { HandoffRecovery } from "./backup.js";
import { MaintenanceError, type MaintenanceTarget } from "./types.js";

export const outgoingSequenceRecord = "outgoing-sequence";
export const outgoingRecoveryRecord = "outgoing-recovery";
export const outgoingRecoveryFloorRecord = "outgoing-recovery-floor";

type Verification = { sent: number; received: number; next: number };

async function openYellow(root: string, readonly: boolean) {
  const path = join(root, "yellow", "aireq.sqlite");
  const file = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return;
  if (!file.isFile()) throw new MaintenanceError("黄区数据库不是普通文件。", 2);
  return new Database(path, { readonly, strict: true });
}

function read<T>(db: Database, name: string): T | undefined {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM records WHERE name=?").get(name);
  return row ? JSON.parse(row.value) as T : undefined;
}

function set(db: Database, name: string, value: unknown) {
  db.query("INSERT INTO records VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value")
    .run(name, JSON.stringify(value));
}

function highestSent(db: Database) {
  return Math.max(
    read<number>(db, outgoingSequenceRecord) ?? 0,
    read<number>(db, outgoingRecoveryFloorRecord) ?? 0,
    read<HandoffRecovery>(db, outgoingRecoveryRecord)?.minimumSent ?? 0,
  );
}

export async function markRestoredYellow(staging: string, liveRoot: string) {
  // Only the staged database is modified. Opening it writable also recovers any paired rollback journal.
  let restored = await openYellow(staging, false);
  if (!restored) {
    const zone = join(staging, "yellow");
    await mkdir(zone, { recursive: true, mode: 0o700 });
    restored = new Database(join(zone, "aireq.sqlite"), { create: true, strict: true });
  }
  const database = restored;
  try {
    const current = await openYellow(liveRoot, true);
    let currentSent = 0;
    if (current) {
      try {
        currentSent = highestSent(current);
      } catch (error) {
        // A restore is also used after database corruption. Red-side verification remains mandatory.
        if (!(error && typeof error === "object" && "code" in error && typeof error.code === "string" &&
          /^SQLITE_(?:CORRUPT|NOTADB)(?:_|$)/.test(error.code))) throw error;
      } finally {
        current.close();
      }
    }
    return database.transaction(() => {
      database.run("CREATE TABLE IF NOT EXISTS records (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
      const recovery: HandoffRecovery = {
        minimumSent: Math.max(highestSent(database), currentSent),
        restoredSent: read<number>(database, outgoingSequenceRecord) ?? 0,
      };
      set(database, outgoingRecoveryRecord, recovery);
      return recovery;
    }).immediate();
  } finally {
    restored.close();
  }
}

export async function confirmRestoredHandoff(target: MaintenanceTarget, { sent, received, next }: Verification) {
  if (target.product !== "aireq" || target.zone !== "yellow")
    throw new MaintenanceError("交接水位核对仅适用于 AIReq 黄区。", 2);
  if (![sent, received, next].every((value) => Number.isSafeInteger(value) && value >= 0) ||
      next <= Math.max(sent, received) || next >= Number.MAX_SAFE_INTEGER)
    throw new MaintenanceError("请输入已核对的已发及红区已收水位；下一序号必须高于两者。", 2);
  const zone = await lstat(join(target.productRoot, "yellow"));
  if (!zone.isDirectory()) throw new MaintenanceError("黄区数据目录不是普通目录。", 2);
  const db = await openYellow(target.productRoot, false);
  if (!db) throw new MaintenanceError("没有可核对的黄区数据库。", 2);
  try {
    return db.transaction(() => {
      const recovery = read<HandoffRecovery>(db, outgoingRecoveryRecord);
      if (!recovery) throw new MaintenanceError("黄区没有等待核对的恢复记录。", 3);
      if (sent < highestSent(db))
        throw new MaintenanceError(`已发水位不能低于本地记录 ${highestSent(db)}。`, 2);
      set(db, outgoingSequenceRecord, next - 1);
      set(db, outgoingRecoveryFloorRecord, next - 1);
      db.query("DELETE FROM records WHERE name=?").run(outgoingRecoveryRecord);
      return { sent, received, next };
    }).immediate();
  } finally {
    db.close();
  }
}
