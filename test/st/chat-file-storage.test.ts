import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openPersonalStore } from "../../packages/server/src/production/instance-store.js";
import { NativeStorage } from "../../packages/server/src/production/native-storage.js";
import {
  publishFile,
  publishedFilePreviewResponse,
  publishedFileResponse,
} from "../../packages/server/src/production/published-files.js";
import { startServiceLogs } from "../../packages/server/src/production/service-logs.js";

it("keeps links when deletion rolls back and refuses a publication that finishes after deletion", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-st-published-files-"));
  try {
    const store = openPersonalStore(join(root, "data"));
    try {
      const storage = new NativeStorage(store, "chat");
      const contents = Buffer.from([255, 0, 128, 13, 10]);
      const source = join(root, "source.bin");
      await writeFile(source, contents);
      const removed = await publishFile(store, "removed", root, "source.bin");
      const kept = await publishFile(store, "kept", root, "source.bin");
      const copies = join(store.root, "published-files");
      const ids = () => store.db.query<{ id: string }, []>("SELECT id FROM published_files ORDER BY id").all().map(({ id }) => id);
      const rollback = new Error("ST 取消删除事务");
      expect(() => storage.transaction(() => {
        storage.deleteSession("removed", [], []);
        throw rollback;
      })).toThrow(rollback);
      expect(ids()).toEqual([removed.id, kept.id].sort());
      const preserved = await publishedFileResponse(store, removed.id);
      expect(preserved?.status).toBe(200);
      expect(Buffer.from(await preserved!.arrayBuffer())).toEqual(contents);

      // 最后一份复制已写入磁盘、还没登记时，完成会话删除。
      await expect(publishFile(store, "removed", root, "source.bin", undefined, () => {
        storage.transaction(() => storage.deleteSession("removed", [], []));
        return false;
      })).rejects.toThrow("会话已不可用");
      expect(await publishedFileResponse(store, removed.id)).toBeUndefined();
      expect(ids()).toEqual([kept.id]);
      expect(await readdir(copies)).toEqual([kept.id]);
      expect(await readFile(join(copies, kept.id, "content"))).toEqual(contents);
      expect(await readFile(source)).toEqual(contents);
    } finally {
      store.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("logs failed publications and damaged downloads or previews by default without warning about deleted links", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-st-published-logs-"));
  try {
    const store = openPersonalStore(join(root, "data"));
    let stopLogs: (() => void) | undefined;
    const name = "private-published-name.txt";
    const sessionId = randomUUID();
    let fileId: string;
    try {
      stopLogs = startServiceLogs(root, undefined, { product: "omp-chat" });
      const storage = new NativeStorage(store, "chat");
      await expect(publishFile(store, sessionId, root, name)).rejects.toThrow("文件不存在。");
      await writeFile(join(root, name), "private-published-content");
      ({ id: fileId } = await publishFile(store, sessionId, root, name));
      const copy = join(store.root, "published-files", fileId, "content");

      await writeFile(copy, "short");
      expect(await publishedFileResponse(store, fileId)).toBeUndefined();
      await rm(copy);
      expect(await publishedFileResponse(store, fileId)).toBeUndefined();
      expect(await publishedFilePreviewResponse(store, fileId)).toBeUndefined();

      // 查副本期间完成删除，随后再访问旧链接，都不是副本丢失故障。
      const pending = publishedFileResponse(store, fileId);
      storage.transaction(() => storage.deleteSession(sessionId, [], []));
      expect(await pending).toBeUndefined();
      expect(await publishedFileResponse(store, fileId)).toBeUndefined();
    } finally {
      stopLogs?.();
      store.db.close();
    }

    const warnings = await readFile(join(root, "logs", "warn_omp-chat.log"), "utf8");
    const lines = warnings.trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("read-source");
    expect(lines[0]).toContain("ENOENT");
    for (const [line, reason] of [[lines[1], "copy-size-mismatch"], [lines[2], "copy-missing"]]) {
      expect(line).toContain("verify-copy");
      expect(line).toContain(reason);
      expect(line).toContain(fileId);
      expect(line).toContain(sessionId);
    }
    expect(lines[3]).toContain("preview");
    expect(lines[3]).toContain("verify-copy");
    expect(lines[3]).toContain("copy-missing");
    expect(lines[3]).toContain(fileId);
    expect(lines[3]).toContain(sessionId);
    expect(warnings).not.toContain(name);
    expect(warnings).not.toContain("private-published-content");
    expect(warnings).not.toContain("zcode-st-published-logs-");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
