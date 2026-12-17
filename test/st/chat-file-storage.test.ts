import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProductionStore } from "../../packages/server/src/aireq/production-store.js";
import { NativeStorage } from "../../packages/server/src/production/native-storage.js";
import { publishFile, publishedFileResponse } from "../../packages/server/src/production/published-files.js";

it("keeps links when deletion rolls back and refuses a publication that finishes after deletion", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-st-published-files-"));
  try {
    const store = new ProductionStore("yellow", join(root, "data"), join(root, "exchange"));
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
