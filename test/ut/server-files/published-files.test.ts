import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import {
  publishFile,
  publishedFileResponse,
  removePublishedCopy,
} from "../../../packages/server/src/production/published-files.js";

interface PublishedRow {
  name: string;
  size: number;
  session: string;
}

/** In-memory stand-in for the two published_files statements the module issues. */
class FakeDb {
  readonly rows = new Map<string, PublishedRow>();
  insertError: Error | undefined;
  selectHook: (() => void) | undefined;
  selectCalls = 0;

  query(sql: string, ..._params: unknown[]) {
    if (sql.startsWith("INSERT INTO published_files")) {
      return {
        run: (id: string, session: string, name: string, size: number) => {
          if (this.insertError) throw this.insertError;
          this.rows.set(id, { name, size, session });
        },
      };
    }
    if (sql.startsWith("SELECT name, size, session FROM published_files")) {
      return {
        get: (id: string) => {
          this.selectCalls++;
          this.selectHook?.();
          const row = this.rows.get(id);
          return row ? { ...row } : null;
        },
      };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  }
}

let root: string;
let storeRoot: string;
let db: FakeDb;
let store: ProductionStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "published-files-"));
  storeRoot = join(root, "store");
  db = new FakeDb();
  store = { root: storeRoot, db } as unknown as ProductionStore;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function source(rel: string, body: string | Buffer): Promise<string> {
  const path = join(root, "cwd", rel);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, body);
  return rel;
}

describe("publishFile", () => {
  it("copies a file, registers it, and returns its published identity", async () => {
    await source("docs/report.txt", "hello published world");
    const result = await publishFile(store, "sess-1", join(root, "cwd"), "docs/report.txt");
    expect(result.kind).toBe("published_file");
    expect(result.name).toBe("report.txt");
    expect(result.size).toBe(21);
    expect(result.id).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    expect(db.rows.get(result.id)).toEqual({
      name: "report.txt",
      size: 21,
      session: "sess-1",
    });
    const dir = join(storeRoot, "published-files", result.id);
    expect(await readFile(join(dir, "content"), "utf8")).toBe("hello published world");
    // The staging file is promoted, not left behind.
    expect(await readdir(dir)).toEqual(["content"]);
  });

  it("preserves unicode and spaces in the published name", async () => {
    await source("my 文件 (final).txt", "x");
    const result = await publishFile(store, "sess-1", join(root, "cwd"), "my 文件 (final).txt");
    expect(result.name).toBe("my 文件 (final).txt");
  });

  it.each(["", "   "])("rejects an empty path %j without creating copies", async (path) => {
    await expect(publishFile(store, "s", root, path)).rejects.toThrow("请选择一个文件。");
    await expect(stat(join(storeRoot, "published-files"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects a non-string path", async () => {
    await expect(publishFile(store, "s", root, undefined as unknown as string)).rejects.toThrow(
      "请选择一个文件。",
    );
  });

  it("rejects before any work when the signal is already aborted", async () => {
    await source("a.txt", "data");
    const controller = new AbortController();
    controller.abort();
    await expect(
      publishFile(store, "s", join(root, "cwd"), "a.txt", controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(db.rows.size).toBe(0);
  });

  it("distinguishes a missing file from an unreadable one and rejects directories", async () => {
    await mkdir(join(root, "cwd", "adir"), { recursive: true });
    await expect(publishFile(store, "s", join(root, "cwd"), "nope.txt")).rejects.toThrow(
      "文件不存在。",
    );
    await expect(publishFile(store, "s", join(root, "cwd"), "adir")).rejects.toThrow(
      "只能发布单个普通文件。",
    );
    expect(db.rows.size).toBe(0);
  });

  it("rolls back the copy when the session becomes unavailable right before registering", async () => {
    await source("a.txt", "data");
    await expect(
      publishFile(store, "sess-gone", join(root, "cwd"), "a.txt", undefined, () => false),
    ).rejects.toThrow("会话已不可用。");
    expect(db.rows.size).toBe(0);
    expect(await readdir(join(storeRoot, "published-files"))).toEqual([]);
  });

  it("rolls back when the signal aborts after the copy but before registration", async () => {
    await source("a.txt", "data");
    let calls = 0;
    const marker = new Error("aborted-by-test");
    const signal = {
      aborted: false,
      throwIfAborted() {
        calls++;
        // First check (entry) passes; the post-copy check aborts.
        if (calls === 2) throw marker;
      },
    } as unknown as AbortSignal;
    await expect(publishFile(store, "s", join(root, "cwd"), "a.txt", signal)).rejects.toBe(marker);
    expect(db.rows.size).toBe(0);
    expect(await readdir(join(storeRoot, "published-files"))).toEqual([]);
  });

  it("maps a coded registration failure to a save error and cleans up", async () => {
    await source("a.txt", "data");
    db.insertError = Object.assign(new Error("constraint"), { code: "SQLITE_CONSTRAINT" });
    await expect(publishFile(store, "s", join(root, "cwd"), "a.txt")).rejects.toThrow(
      "无法保存文件副本。",
    );
    expect(db.rows.size).toBe(0);
    expect(await readdir(join(storeRoot, "published-files"))).toEqual([]);
  });

  it("propagates an uncoded registration failure unchanged and still cleans up", async () => {
    await source("a.txt", "data");
    const boom = new Error("boom");
    db.insertError = boom;
    await expect(publishFile(store, "s", join(root, "cwd"), "a.txt")).rejects.toBe(boom);
    expect(await readdir(join(storeRoot, "published-files"))).toEqual([]);
  });

  it("reports a save failure when the staging directory cannot be prepared", async () => {
    await source("a.txt", "data");
    // A regular file where the published-files directory must go blocks mkdir.
    await mkdir(storeRoot, { recursive: true });
    await writeFile(join(storeRoot, "published-files"), "blocker");
    await expect(publishFile(store, "s", join(root, "cwd"), "a.txt")).rejects.toThrow(
      "无法保存文件副本。",
    );
    expect(db.rows.size).toBe(0);
  });
});

describe("publishedFileResponse", () => {
  it("serves the registered copy with download headers and encoded filename", async () => {
    await source("my 文件 (final)'x.txt", "payload-bytes");
    const published = await publishFile(
      store,
      "sess-1",
      join(root, "cwd"),
      "my 文件 (final)'x.txt",
    );
    const response = await publishedFileResponse(store, published.id);
    expect(response).toBeDefined();
    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(response?.headers.get("content-type")).toBe("application/octet-stream");
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response?.headers.get("content-length")).toBe(String(published.size));
    const disposition = response?.headers.get("content-disposition") ?? "";
    expect(disposition).toContain("attachment; filename*=UTF-8''");
    expect(disposition).toContain("%28");
    expect(disposition).toContain("%29");
    expect(disposition).toContain("%27");
    expect(disposition).not.toContain("(");
    expect(await response?.text()).toBe("payload-bytes");
  });

  it("returns undefined for an unknown id", async () => {
    expect(
      await publishedFileResponse(store, "00000000-0000-0000-0000-000000000000"),
    ).toBeUndefined();
  });

  it("returns undefined when the copy is missing or its size no longer matches", async () => {
    await source("a.txt", "12345");
    const published = await publishFile(store, "s", join(root, "cwd"), "a.txt");
    const contentPath = join(storeRoot, "published-files", published.id, "content");

    await writeFile(contentPath, "123456");
    expect(await publishedFileResponse(store, published.id)).toBeUndefined();

    await writeFile(contentPath, "12345");
    expect(await publishedFileResponse(store, published.id)).toBeDefined();

    await rm(contentPath);
    expect(await publishedFileResponse(store, published.id)).toBeUndefined();
  });

  it("treats a record deleted during verification as unavailable, not an error", async () => {
    await source("a.txt", "data");
    const published = await publishFile(store, "s", join(root, "cwd"), "a.txt");
    await rm(join(storeRoot, "published-files", published.id, "content"));
    // First lookup finds the record; by the re-check the row is gone (session deleted).
    let calls = 0;
    db.selectHook = () => {
      calls++;
      if (calls === 2) db.rows.delete(published.id);
    };
    expect(await publishedFileResponse(store, published.id)).toBeUndefined();
  });
});

describe("removePublishedCopy", () => {
  it("removes a published copy and is idempotent for missing ids", async () => {
    await source("a.txt", "data");
    const published = await publishFile(store, "s", join(root, "cwd"), "a.txt");
    const dir = join(storeRoot, "published-files", published.id);
    removePublishedCopy(store, published.id);
    await expect(stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(() => removePublishedCopy(store, published.id)).not.toThrow();
    expect(() => removePublishedCopy(store, "never-existed")).not.toThrow();
  });
});
