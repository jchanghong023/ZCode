import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setServiceLogWriter } from "@zcode/services/logger";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import {
  publishFile,
  publishedFilePreviewResponse,
  publishedFileResponse,
  removePublishedCopy,
} from "../../../packages/server/src/production/published-files.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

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

  it("只把实际字节为受支持位图的发布记为图片", async () => {
    await source("report.txt", "plain");
    await source("fake.png", "not an image");
    await source("vector.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await source("scan.tiff", Buffer.from([0x49, 0x49, 0x2a, 0x00]));
    for (const name of ["report.txt", "fake.png", "vector.svg", "scan.tiff"]) {
      const published = await publishFile(store, "s", join(root, "cwd"), name);
      expect(published).toMatchObject({ kind: "published_file", name });
      expect(published).not.toHaveProperty("mediaType");
    }
  });

  it("按实际字节签名识别受支持的位图并返回 mediaType", async () => {
    await source("chart.png", PNG);
    await source("chart-renamed.dat", PNG);
    for (const name of ["chart.png", "chart-renamed.dat"]) {
      await expect(publishFile(store, "s", join(root, "cwd"), name)).resolves.toMatchObject({
        kind: "published_file",
        name,
        mediaType: "image/png",
      });
    }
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

  it("rejects incomplete registered downloads and logs what is wrong with the copy", async () => {
    await source("a.txt", "12345");
    const published = await publishFile(store, "s", join(root, "cwd"), "a.txt");
    const contentPath = join(storeRoot, "published-files", published.id, "content");
    const warnings: unknown[] = [];
    setServiceLogWriter((level, _prefix, args) => {
      if (level === "warn") warnings.push(args[1]);
    });
    try {
      await writeFile(contentPath, "123456");
      expect(await publishedFileResponse(store, published.id)).toBeUndefined();

      await writeFile(contentPath, "12345");
      const intact = await publishedFileResponse(store, published.id);
      expect(await intact?.text()).toBe("12345");

      await rm(contentPath);
      expect(await publishedFileResponse(store, published.id)).toBeUndefined();
      expect(warnings).toMatchObject([
        { fileId: published.id, operation: "download", reason: "copy-size-mismatch" },
        { fileId: published.id, operation: "download", reason: "copy-missing" },
      ]);
    } finally {
      setServiceLogWriter(undefined);
    }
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

describe("publishedFilePreviewResponse", () => {
  it("serves a committed image inline with its detected type and encoded name", async () => {
    const name = "图表 (终版)'x.png";
    await source(name, PNG);
    const published = await publishFile(store, "sess-1", join(root, "cwd"), name);
    expect(published).toMatchObject({ mediaType: "image/png" });
    const response = await publishedFilePreviewResponse(store, published.id);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(response?.headers.get("content-type")).toBe("image/png");
    expect(response?.headers.get("content-length")).toBe(String(PNG.length));
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    const disposition = response?.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^inline; filename\*=UTF-8''/u);
    expect(disposition).toContain("%28");
    expect(disposition).toContain("%29");
    expect(disposition).toContain("%27");
    expect(Buffer.from(await response!.arrayBuffer())).toEqual(PNG);
  });

  it.each([
    ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ["image/gif", Buffer.from("GIF89a", "ascii")],
    ["image/webp", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])],
    ["image/bmp", Buffer.concat([Buffer.from("BM"), Buffer.alloc(12)])],
    ["image/avif", Buffer.concat([Buffer.alloc(4), Buffer.from("ftypavif")])],
  ])("returns %s previews from the stored copy", async (contentType, bytes) => {
    await source("asset.bin", bytes);
    const published = await publishFile(store, "s", join(root, "cwd"), "asset.bin");
    const response = await publishedFilePreviewResponse(store, published.id);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe(contentType);
    expect(Buffer.from(await response!.arrayBuffer())).toEqual(bytes);
  });

  it("returns 415 text for non-images and unsupported image formats", async () => {
    await source("report.txt", "plain text");
    await source("vector.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await source("scan.tiff", Buffer.from([0x49, 0x49, 0x2a, 0x00]));
    for (const name of ["report.txt", "vector.svg", "scan.tiff"]) {
      const published = await publishFile(store, "s", join(root, "cwd"), name);
      const response = await publishedFilePreviewResponse(store, published.id);
      expect(response?.status).toBe(415);
      expect(response?.headers.get("cache-control")).toBe("no-store");
      expect(response?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response?.headers.get("content-disposition")).toBeNull();
      expect(await response?.text()).toBe("该文件不能作为图片预览，仍可下载原文件。");
    }
  });

  it("returns undefined for unknown, missing, mismatched or deleted copies", async () => {
    expect(
      await publishedFilePreviewResponse(store, "00000000-0000-0000-0000-000000000000"),
    ).toBeUndefined();
    await source("chart.png", PNG);
    const published = await publishFile(store, "s", join(root, "cwd"), "chart.png");
    const contentPath = join(storeRoot, "published-files", published.id, "content");
    await writeFile(contentPath, Buffer.concat([PNG, Buffer.from([0])]));
    expect(await publishedFilePreviewResponse(store, published.id)).toBeUndefined();
    await writeFile(contentPath, PNG);
    expect(await publishedFilePreviewResponse(store, published.id)).toBeDefined();
    await rm(contentPath);
    expect(await publishedFilePreviewResponse(store, published.id)).toBeUndefined();

    await writeFile(contentPath, PNG);
    let calls = 0;
    db.selectHook = () => {
      calls++;
      if (calls === 2) db.rows.delete(published.id);
    };
    expect(await publishedFilePreviewResponse(store, published.id)).toBeUndefined();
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
