import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { InstanceStore } from "../../packages/server/src/production/instance-store.js";
import { NativeStorage } from "../../packages/server/src/production/native-storage.js";
import {
  publishFile,
  publishedFilePreviewResponse,
  publishedFileResponse,
} from "../../packages/server/src/production/published-files.js";
import { startServiceLogs } from "../../packages/server/src/production/service-logs.js";

it("logs failed publication and damaged downloads or previews without warning about unknown links", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-st-published-logs-"));
  try {
    const store = new InstanceStore(join(root, "data"));
    let stopLogs: (() => void) | undefined;
    const name = "private-published-name.txt";
    const sessionId = randomUUID();
    let fileId: string;
    try {
      stopLogs = startServiceLogs(root);
      new NativeStorage(store, "discussion");
      await expect(publishFile(store, sessionId, root, name)).rejects.toThrow("文件不存在。");
      await writeFile(join(root, name), "private-published-content");
      ({ id: fileId } = await publishFile(store, sessionId, root, name));
      const copy = join(store.root, "published-files", fileId, "content");

      await writeFile(copy, "short");
      expect(await publishedFileResponse(store, fileId)).toBeUndefined();
      await rm(copy);
      expect(await publishedFileResponse(store, fileId)).toBeUndefined();
      expect(await publishedFilePreviewResponse(store, fileId)).toBeUndefined();

      expect(await publishedFileResponse(store, randomUUID())).toBeUndefined();
      expect(await publishedFilePreviewResponse(store, randomUUID())).toBeUndefined();
    } finally {
      stopLogs?.();
      store.db.close();
    }

    const warnings = await readFile(join(root, "logs", "warn_aireq.log"), "utf8");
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
