import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { copyFile, mkdir, rename, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import {
  isPublishedImageMediaType,
  type PublishedImageMediaType,
} from "@zcode/shared/zcode-protocol-v4";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { mediaTypeOf } from "../web-file-contract.js";
import type { InstanceStore } from "./instance-store.js";

const logger = createServiceLogger("published-files");
const IMAGE_HEAD_BYTES = 64;

type PublishedFileRecord = { name: string; size: number; session: string };
type PublishedCopy = {
  record: PublishedFileRecord;
  file: ReturnType<typeof Bun.file>;
  path: string;
};

function directory(store: InstanceStore, id: string) {
  return join(store.root, "published-files", id);
}

async function sniffPublishedImageType(path: string): Promise<PublishedImageMediaType | undefined> {
  const head = Buffer.from(await Bun.file(path).slice(0, IMAGE_HEAD_BYTES).arrayBuffer());
  const mediaType = mediaTypeOf(head);
  return mediaType && isPublishedImageMediaType(mediaType) ? mediaType : undefined;
}

export function removePublishedCopy(store: InstanceStore, id: string, rollbackSessionId?: string) {
  try {
    rmSync(directory(store, id), { recursive: true, force: true });
  } catch (error) {
    // 清理失败不能改变已提交的删除结果，也不能掩盖发布失败的原始原因。
    logger.warn(undefined, "无法清理已失效的文件副本", {
      operation: rollbackSessionId === undefined ? "delete" : "publish",
      stage: rollbackSessionId === undefined ? "delete-copy" : "rollback-copy",
      fileId: id,
      sessionId: diagnosticOperationId(rollbackSessionId),
      error: diagnosticError(error),
    });
  }
}

export async function publishFile(
  store: InstanceStore,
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
    if (!signal?.aborted) {
      logger.warn(undefined, "发布文件失败", {
        operation: "publish",
        stage: "read-source",
        sessionId: diagnosticOperationId(sessionId),
        error: diagnosticError(cause),
      });
    }
    throw new Error(cause.code === "ENOENT" ? "文件不存在。" : "无法读取文件。", { cause });
  });
  if (!info.isFile()) throw new Error("只能发布单个普通文件。");
  const id = randomUUID();
  const name = basename(source).replace(/[\\/\r\n]/g, "_");
  const dir = directory(store, id);
  const staged = join(dir, "pending");
  let committed = false;
  let stage: string | undefined = "prepare-copy";
  try {
    await mkdir(dir, { recursive: true });
    stage = "write-copy";
    await copyFile(source, staged);
    stage = "stat-copy";
    const { size } = await stat(staged);
    stage = "detect-image";
    const mediaType = await sniffPublishedImageType(staged);
    stage = "promote-copy";
    await rename(staged, join(dir, "content"));
    // 复制期间可能停止回合或删除会话。最后一次核对与登记之间不得让出执行权。
    stage = undefined;
    signal?.throwIfAborted();
    if (canPublishFile && !canPublishFile()) throw new Error("会话已不可用。");
    stage = "register";
    store.db
      .query("INSERT INTO published_files(id, session, name, size) VALUES (?,?,?,?)")
      .run(id, sessionId, name, size);
    committed = true;
    return {
      kind: "published_file" as const,
      id,
      name,
      size,
      ...(mediaType && { mediaType }),
    };
  } catch (cause) {
    signal?.throwIfAborted();
    if (stage) {
      logger.warn(undefined, "发布文件失败", {
        operation: "publish",
        stage,
        sessionId: diagnosticOperationId(sessionId),
        fileId: id,
        error: diagnosticError(cause),
      });
    }
    const { code, syscall } = cause as NodeJS.ErrnoException;
    if (!code) throw cause;
    const unreadable = syscall === "copyfile" && (code === "EACCES" || code === "EPERM");
    throw new Error(unreadable ? "无法读取文件。" : "无法保存文件副本。", { cause });
  } finally {
    if (!committed) removePublishedCopy(store, id, sessionId);
  }
}

async function loadPublishedCopy(
  store: InstanceStore,
  id: string,
  operation: "download" | "preview",
): Promise<PublishedCopy | undefined> {
  const lookup = store.db.query<PublishedFileRecord, [string]>(
    "SELECT name, size, session FROM published_files WHERE id=?",
  );
  const record = lookup.get(id);
  if (!record) return;
  const path = join(directory(store, id), "content");
  const file = Bun.file(path);
  const exists = await file.exists();
  if (!exists || file.size !== record.size) {
    // 查副本期间可能已提交会话删除，此时记录和副本一起消失并非完整性故障。
    if (lookup.get(id)) {
      logger.warn(undefined, "已登记的发布副本不完整", {
        operation,
        stage: "verify-copy",
        fileId: id,
        sessionId: diagnosticOperationId(record.session),
        reason: exists ? "copy-size-mismatch" : "copy-missing",
      });
    }
    return;
  }
  // 副本检查让出了执行权；删除已提交时不能再发出旧文件的成功响应。
  if (!lookup.get(id)) return;
  return { record, file, path };
}

function encodedFileName(name: string) {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
}

function publishedCopyResponse(
  copy: PublishedCopy,
  contentType: string,
  disposition: "attachment" | "inline",
) {
  return new Response(copy.file, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": contentType,
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodedFileName(copy.record.name)}`,
      "Content-Length": String(copy.record.size),
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function publishedFileResponse(store: InstanceStore, id: string) {
  const copy = await loadPublishedCopy(store, id, "download");
  if (!copy) return;
  return publishedCopyResponse(copy, "application/octet-stream", "attachment");
}

export async function publishedFilePreviewResponse(store: InstanceStore, id: string) {
  const copy = await loadPublishedCopy(store, id, "preview");
  if (!copy) return;
  let mediaType: PublishedImageMediaType | undefined;
  try {
    mediaType = await sniffPublishedImageType(copy.path);
  } catch {
    // 校验后副本被会话删除时与下载一致按不可用处理，不暴露读取错误。
    return;
  }
  if (!mediaType) {
    return new Response("该文件不能作为图片预览，仍可下载原文件。", {
      status: 415,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return publishedCopyResponse(copy, mediaType, "inline");
}
