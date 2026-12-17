import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { copyFile, mkdir, rename, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createServiceLogger } from "@zcode/services/logger";
import type { ProductionStore } from "../aireq/contract.js";

const logger = createServiceLogger("published-files");

function directory(store: ProductionStore, id: string) {
  return join(store.root, "published-files", id);
}

export function removePublishedCopy(store: ProductionStore, id: string) {
  try {
    rmSync(directory(store, id), { recursive: true, force: true });
  } catch (error) {
    // 删除已提交，不能因磁盘清理失败把成功的会话删除回报为失败。
    logger.warn(undefined, "无法清理已失效的文件副本", {
      code: (error as NodeJS.ErrnoException).code,
    });
  }
}

export async function publishFile(
  store: ProductionStore,
  sessionId: string,
  cwd: string,
  path: string,
  signal?: AbortSignal,
  canPublishFile?: () => boolean,
) {
  if (typeof path !== "string" || !path.trim()) throw new Error("请选择一个文件。");
  signal?.throwIfAborted();
  const source = resolve(cwd, path);
  const info = await stat(source).catch((cause: NodeJS.ErrnoException) => {
    throw new Error(cause.code === "ENOENT" ? "文件不存在。" : "无法读取文件。", { cause });
  });
  if (!info.isFile()) throw new Error("只能发布单个普通文件。");
  const id = randomUUID();
  const name = basename(source).replace(/[\\/\r\n]/g, "_");
  const dir = directory(store, id);
  const staged = join(dir, "pending");
  let committed = false;
  try {
    await mkdir(dir, { recursive: true });
    await copyFile(source, staged);
    const { size } = await stat(staged);
    await rename(staged, join(dir, "content"));
    // 复制期间可能停止回合或删除会话。最后一次核对与登记之间不得让出执行权。
    signal?.throwIfAborted();
    if (canPublishFile && !canPublishFile()) throw new Error("会话已不可用。");
    store.db
      .query("INSERT INTO published_files(id, session, name, size) VALUES (?,?,?,?)")
      .run(id, sessionId, name, size);
    committed = true;
    return { kind: "published_file" as const, id, name, size };
  } catch (cause) {
    signal?.throwIfAborted();
    const { code, syscall } = cause as NodeJS.ErrnoException;
    if (!code) throw cause;
    const unreadable = syscall === "copyfile" && (code === "EACCES" || code === "EPERM");
    throw new Error(unreadable ? "无法读取文件。" : "无法保存文件副本。", { cause });
  } finally {
    if (!committed) removePublishedCopy(store, id);
  }
}

export async function publishedFileResponse(store: ProductionStore, id: string) {
  const record = store.db
    .query<{ name: string; size: number }, [string]>("SELECT name, size FROM published_files WHERE id=?")
    .get(id);
  if (!record) return;
  const file = Bun.file(join(directory(store, id), "content"));
  if (!(await file.exists()) || file.size !== record.size) return;
  const encoded = encodeURIComponent(record.name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
  return new Response(file, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
      "Content-Length": String(record.size),
      "X-Content-Type-Options": "nosniff",
    },
  });
}
