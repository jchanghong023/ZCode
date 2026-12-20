import { Database } from "bun:sqlite";

/** Break the real offline CLI's project-list read in the isolated test database. */
export function interruptOfflineYunlong(path: string): () => void {
  function update<T>(run: (db: Database) => T): T {
    const db = new Database(path, { create: false });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      return db.transaction(() => run(db)).immediate();
    } finally {
      db.close();
    }
  }
  const saved = update((db) => {
    const row = db.query<{ data: string }, []>("SELECT data FROM catalogue WHERE id = 1").get();
    if (!row) throw new Error("隔离云龙目录还未读取。");
    db.query("UPDATE catalogue SET data = ? WHERE id = 1").run("{");
    return row.data;
  });
  return () => {
    update((db) => { db.query("UPDATE catalogue SET data = ? WHERE id = 1").run(saved); });
  };
}
