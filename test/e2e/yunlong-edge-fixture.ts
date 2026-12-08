import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { e2ePaths } from "./runtime.ts";

type Target = { projectId: string; irId: string };
type Issue = { projectId: string; record: { businessNo: string }; comments: unknown[] | null };
type Catalogue = { issues: Issue[]; projects: { id: string; domains: unknown[] | null }[] };

function openCatalogue() {
  const db = new Database(e2ePaths("yellow").cloudDragonDb, { create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function withCatalogue<T>(work: (db: Database) => T): T {
  const db = openCatalogue();
  try {
    return db.transaction(() => work(db)).immediate();
  } finally {
    db.close();
  }
}

function getCatalogue(db: Database): string {
  const row = db.query<{ data: string }, []>("SELECT data FROM catalogue WHERE id = 1").get();
  if (!row)
    throw new Error("Open the yellow workbench before accessing the offline Yunlong catalogue.");
  return row.data;
}

function updateCatalogue(db: Database, data: string) {
  db.query("UPDATE catalogue SET data = ? WHERE id = 1").run(data);
}

function editCatalogue<T>(edit: (catalogue: Catalogue) => T) {
  return withCatalogue((db) => {
    const catalogue = JSON.parse(getCatalogue(db)) as Catalogue;
    const result = edit(catalogue);
    updateCatalogue(db, JSON.stringify(catalogue));
    return result;
  });
}

function getIssue(catalogue: Catalogue, { projectId, irId }: Target): Issue {
  const issue = catalogue.issues.find(
    (row) => row.projectId === projectId && row.record.businessNo === irId,
  );
  if (!issue) throw new Error(`Offline Yunlong fixture IR not found: ${projectId}/${irId}`);
  return issue;
}

/** Leave project discovery intact but make the real CLI's IR list fail for one project. */
export function invalidateYunlongProjectRequirements(projectId: string): () => void {
  const project = (catalogue: Catalogue) => {
    const match = catalogue.projects.find(({ id }) => id === projectId);
    if (!match) throw new Error(`Offline Yunlong fixture project not found: ${projectId}`);
    return match;
  };
  const original = editCatalogue((catalogue) => {
    const match = project(catalogue);
    if (!Array.isArray(match.domains))
      throw new Error("The fixture project has no readable domains.");
    const domains = match.domains;
    match.domains = null;
    return domains;
  });
  return () =>
    editCatalogue((catalogue) => {
      project(catalogue).domains = original;
    });
}

/** Make only this IR's comment collection unreadable. Other catalogue changes survive restoration. */
export function invalidateYunlongComments(target: Target): () => void {
  const original = editCatalogue((catalogue) => {
    const issue = getIssue(catalogue, target);
    if (!Array.isArray(issue.comments)) throw new Error("The fixture IR has no readable comments.");
    const comments = issue.comments;
    issue.comments = null;
    return comments;
  });
  return () =>
    editCatalogue((catalogue) => {
      getIssue(catalogue, target).comments = original;
    });
}

/** Each real CLI command enters an immediate transaction before reading. Release in finally. */
export function lockYunlongCatalogue(): () => void {
  const db = openCatalogue();
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    throw error;
  }
  return () => {
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  };
}

/** Allow N actual comment commits, then reject further growth on this IR at the SQLite boundary. */
export function rejectYunlongCommentAddsAfter(target: Target, successfulAdds: number): () => void {
  const trigger = `e2e_comment_limit_${randomUUID().replaceAll("-", "")}`;
  // SQLite does not support bound parameters in persistent trigger definitions.
  const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const count = (payload: string) => `(
    SELECT json_array_length(issue.value, '$.comments')
    FROM json_each(${payload}, '$.issues') AS issue
    WHERE json_extract(issue.value, '$.projectId') = ${literal(target.projectId)}
      AND json_extract(issue.value, '$.record.businessNo') = ${literal(target.irId)}
  )`;
  withCatalogue((db) => {
    const issue = getIssue(JSON.parse(getCatalogue(db)) as Catalogue, target);
    if (!Array.isArray(issue.comments)) throw new Error("The fixture IR has no readable comments.");
    const ceiling = issue.comments.length + successfulAdds;
    if (
      !Number.isSafeInteger(successfulAdds) ||
      successfulAdds < 0 ||
      !Number.isSafeInteger(ceiling)
    ) {
      throw new Error("An offline Yunlong comment limit requires a nonnegative integer.");
    }
    const next = count("NEW.data");
    const prior = count("(SELECT data FROM catalogue WHERE id = NEW.id)");
    // The real CLI writes catalogue changes using INSERT OR REPLACE. Reads and deletes still work.
    db.exec(`
      CREATE TRIGGER ${trigger} BEFORE INSERT ON catalogue
      WHEN NEW.id = 1 AND ${next} > ${ceiling} AND ${next} > COALESCE(${prior}, 0)
      BEGIN
        SELECT RAISE(ABORT, 'Offline Yunlong fixture rejected the comment write');
      END;
    `);
  });
  return () => withCatalogue((db) => db.exec(`DROP TRIGGER ${trigger}`));
}

const packetPath = () => join(e2ePaths("yellow").exchange, "aireq-transfer.json");
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** A real non-file at the destination makes the regular staging-file rename fail on Windows too. */
export async function blockRedZoneTransfer(): Promise<() => Promise<void>> {
  const target = packetPath();
  const backup = `${target}.${randomUUID()}.backup`;
  const previous = await lstat(target).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
  });
  if (previous) {
    if (!previous.isFile())
      throw new Error("The sandbox transfer destination is not a packet file.");
    await rename(target, backup);
  }
  try {
    await mkdir(target);
  } catch (error) {
    if (previous) await rename(backup, target);
    throw error;
  }
  return async () => {
    await rmdir(target);
    if (previous) await rename(backup, target);
  };
}

export async function readRedZoneTransferSequence(): Promise<number | undefined> {
  const packet = await readFile(packetPath(), "utf8").catch((error: unknown) => {
    if (!isMissing(error)) throw error;
  });
  if (packet === undefined) return undefined;
  return (JSON.parse(packet) as { data: { sequence: number } }).data.sequence;
}
