import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export class InstanceStore {
  readonly db: Database;
  readonly root: string;

  constructor(root: string, readonly product: "aireq" | "omp-chat") {
    this.root = resolve(root);
    mkdirSync(this.root, { recursive: true });
    this.db = new Database(resolve(this.root, `${product}.sqlite`), { create: true, strict: true });
    try {
      this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      PRAGMA locking_mode=EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS records (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      COMMIT;`);
    } catch (error) {
      this.db.close();
      // 即使数据库已存在且当前没有业务写入，启动也必须实际取得实例锁。
      if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") {
        throw new Error(`数据目录正在被占用：${this.root}。请停止占用它的实例，或指定其他数据目录。`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  get<T>(name: string): T | undefined {
    const row = this.db
      .query<{ value: string }, [string]>("SELECT value FROM records WHERE name=?")
      .get(name);
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  set(name: string, value: unknown): void {
    this.db
      .query("INSERT INTO records VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value")
      .run(name, JSON.stringify(value));
  }

  entries<T>(prefix: string): [string, T][] {
    return this.db
      .query<{ name: string; value: string }, [string]>(
        "SELECT name,value FROM records WHERE instr(name,?)=1",
      )
      .all(prefix)
      .map((row) => [row.name.slice(prefix.length), JSON.parse(row.value) as T]);
  }
}

export function openPersonalStore(root: string): InstanceStore {
  return new InstanceStore(root, "omp-chat");
}
