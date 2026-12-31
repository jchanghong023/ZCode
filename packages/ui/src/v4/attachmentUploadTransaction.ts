import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { BufferWriter, serialize } from "@zcode/rpc";
import { ServiceChannels } from "@zcode/shared";
import {
  PROTOCOL_V4_LIMITS,
  type V4AttachmentPutParams,
  type V4AttachmentPutResult,
} from "@zcode/shared/zcode-protocol-v4";
import type {
  ZCodeAgentAttachmentBeginParams,
  ZCodeAgentAttachmentBeginResult,
  ZCodeAgentAttachmentChunkParams,
  ZCodeAgentAttachmentChunkResult,
  ZCodeAgentAttachmentTerminalParams,
} from "@zcode/services/zcode-agent";
import { encodeAttachmentBytes } from "@/lib/chatAttachments.js";
import { logger } from "@/logger.js";

/** 384KiB 可被 3 整除，除末片外 base64 不含 padding；同时为两层 envelope 留足空间。 */
export const ATTACHMENT_UPLOAD_CHUNK_BYTES = 384 * 1024;

export interface AttachmentUploadAgent {
  attachmentBeginV4(
    params: ZCodeAgentAttachmentBeginParams,
  ): Promise<ZCodeAgentAttachmentBeginResult>;
  attachmentChunkV4(
    params: ZCodeAgentAttachmentChunkParams,
  ): Promise<ZCodeAgentAttachmentChunkResult>;
  attachmentCommitV4(params: ZCodeAgentAttachmentTerminalParams): Promise<V4AttachmentPutResult>;
  attachmentAbortV4(params: ZCodeAgentAttachmentTerminalParams): Promise<void>;
}

export interface AttachmentUploadWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
}

export interface AttachmentUploadProgress {
  phase: "uploading" | "committing";
  uploadedBytes: number;
  totalBytes: number;
}

export interface AttachmentUploadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: AttachmentUploadProgress) => void;
  onCommitted?: (release: () => Promise<void>) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("Attachment upload canceled");
  error.name = "AbortError";
  throw error;
}

function decodeBase64(dataBase64: string): Uint8Array {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodedBase64ByteLength(dataBase64: string): number {
  if (dataBase64.length === 0) return 0;
  if (dataBase64.length % 4 !== 0) throw new Error("proto.invalidBase64");
  const padding = dataBase64.endsWith("==") ? 2 : dataBase64.endsWith("=") ? 1 : 0;
  // 原因：超限附件的 base64 长达数千万字符，逐字符 charCodeAt 校验会阻塞
  // 数十秒；原生正则保持相同字符集和尾部 padding 规则，校验语义不变。
  if (!/^[A-Za-z0-9+/]*={0,2}(?![\s\S])/.test(dataBase64)) {
    throw new Error("proto.invalidBase64");
  }
  return (dataBase64.length / 4) * 3 - padding;
}

async function checksum(bytes: Uint8Array): Promise<string> {
  // 原因：Firefox 的局域网 HTTP 不暴露 subtle；仍计算真实 SHA-256，不能跳过上传完整性校验。
  if (!globalThis.crypto?.subtle) return `sha256:${bytesToHex(sha256(bytes))}`;
  // WebCrypto 的 BufferSource 要求 ArrayBuffer；复制也避免调用期间底层 view 被复用。
  const digest = await globalThis.crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer);
  return `sha256:${bytesToHex(new Uint8Array(digest))}`;
}

function createUploadId(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return `upload-${globalThis.crypto.randomUUID()}`;
  }
  const words = globalThis.crypto.getRandomValues(new Uint32Array(4));
  return `upload-${[...words].map((word) => word.toString(16).padStart(8, "0")).join("")}`;
}

/** 用 production ChannelClient 相同的 serializer 计量完整 method+args physical request。 */
export function measureAttachmentChannelRequestBytes(method: string, params: unknown): number {
  const writer = new BufferWriter();
  // RequestType.Promise=100；max int id 比正常短生命周期 request id 更保守。
  serialize(writer, [100, 2_147_483_647, ServiceChannels.ZCodeAgent, method]);
  serialize(writer, [params]);
  return writer.buffer.byteLength;
}

function assertAttachmentChannelRequest(method: string, params: unknown): void {
  if (measureAttachmentChannelRequestBytes(method, params) > PROTOCOL_V4_LIMITS.maxFrameBytes) {
    throw new Error("proto.frameTooLarge");
  }
}

export function createChatAttachmentBatch(agent: AttachmentUploadAgent) {
  const uploads = new Set<ZCodeAgentAttachmentTerminalParams>();
  return {
    async upload(workspace: AttachmentUploadWorkspace, sessionId: string, file: File) {
      const fileName = file.name;
      const mime = file.type || "application/octet-stream";
      const input = {
        sessionId,
        fileName,
        mime,
        dataBase64: encodeAttachmentBytes(new Uint8Array(await file.arrayBuffer())),
      };
      const { ref } = await transferAttachment(agent, workspace, input, {}, (params) => {
        // begin 或 commit 回执丢失时仍持有上传编号；确认消息未被采用后再按编号释放。
        uploads.add(params);
      });
      return { ref, fileName, mime, bytes: file.size };
    },
    async release(connection = agent): Promise<void> {
      const results = await Promise.allSettled(
        Array.from(uploads, async (params) => {
          await connection.attachmentAbortV4(params);
          uploads.delete(params);
        }),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    },
  };
}

export function uploadAttachmentTransaction(
  agent: AttachmentUploadAgent,
  workspace: AttachmentUploadWorkspace,
  input: V4AttachmentPutParams,
  options: AttachmentUploadOptions = {},
): Promise<V4AttachmentPutResult> {
  return transferAttachment(agent, workspace, input, options);
}

async function transferAttachment(
  agent: AttachmentUploadAgent,
  workspace: AttachmentUploadWorkspace,
  input: V4AttachmentPutParams,
  options: AttachmentUploadOptions,
  track?: (params: ZCodeAgentAttachmentTerminalParams) => void,
): Promise<V4AttachmentPutResult> {
  throwIfAborted(options.signal);
  const decodedBytes = decodedBase64ByteLength(input.dataBase64);
  if (decodedBytes > PROTOCOL_V4_LIMITS.attachmentMaxBytes) {
    throw new Error("proto.payloadTooLarge");
  }
  const bytes = decodeBase64(input.dataBase64);
  if (bytes.byteLength !== decodedBytes) throw new Error("proto.invalidBase64");
  const uploadId = createUploadId();
  const common = { ...workspace, sessionId: input.sessionId, uploadId };
  const totalChunks = Math.ceil(bytes.byteLength / ATTACHMENT_UPLOAD_CHUNK_BYTES);
  const beginParams: ZCodeAgentAttachmentBeginParams = {
    ...common,
    fileName: input.fileName,
    mime: input.mime,
    totalBytes: bytes.byteLength,
    totalChunks,
    checksum: await checksum(bytes),
  };
  assertAttachmentChannelRequest("attachmentBeginV4", beginParams);

  // commit 后仍属草稿；保留原上传编号，移除时不能用文件名或消息引用猜测上传事务。
  const committed = (result: V4AttachmentPutResult) => {
    options.onCommitted?.(async () => {
      try {
        await agent.attachmentAbortV4(common);
      } catch (error) {
        logger.warn(`[v4-attachment] 释放草稿附件失败 uploadId=${uploadId}`, error);
      }
    });
    return result;
  };
  let began = false;
  try {
    throwIfAborted(options.signal);
    track?.(common);
    const begin = await agent.attachmentBeginV4(beginParams);
    began = true;
    if (begin.state === "committed") {
      options.onProgress?.({
        phase: "committing",
        uploadedBytes: bytes.byteLength,
        totalBytes: bytes.byteLength,
      });
      return committed({ ref: begin.ref });
    }
    if (begin.nextChunkIndex > totalChunks) {
      throw new Error("fault.attachment.invalidServerProgress");
    }
    options.onProgress?.({
      phase: "uploading",
      uploadedBytes: Math.min(
        begin.nextChunkIndex * ATTACHMENT_UPLOAD_CHUNK_BYTES,
        bytes.byteLength,
      ),
      totalBytes: bytes.byteLength,
    });
    for (let chunkIndex = begin.nextChunkIndex; chunkIndex < totalChunks; chunkIndex += 1) {
      throwIfAborted(options.signal);
      const start = chunkIndex * ATTACHMENT_UPLOAD_CHUNK_BYTES;
      const chunkParams: ZCodeAgentAttachmentChunkParams = {
        ...common,
        chunkIndex,
        dataBase64: encodeAttachmentBytes(
          bytes.subarray(start, Math.min(start + ATTACHMENT_UPLOAD_CHUNK_BYTES, bytes.length)),
        ),
      };
      assertAttachmentChannelRequest("attachmentChunkV4", chunkParams);
      const result = await agent.attachmentChunkV4(chunkParams);
      if (result.nextChunkIndex !== chunkIndex + 1) {
        throw new Error("fault.attachment.invalidServerProgress");
      }
      options.onProgress?.({
        phase: "uploading",
        uploadedBytes: Math.min((chunkIndex + 1) * ATTACHMENT_UPLOAD_CHUNK_BYTES, bytes.byteLength),
        totalBytes: bytes.byteLength,
      });
    }
    throwIfAborted(options.signal);
    options.onProgress?.({
      phase: "committing",
      uploadedBytes: bytes.byteLength,
      totalBytes: bytes.byteLength,
    });
    const terminal = common satisfies ZCodeAgentAttachmentTerminalParams;
    assertAttachmentChannelRequest("attachmentCommitV4", terminal);
    return committed(await agent.attachmentCommitV4(terminal));
  } catch (error) {
    if (began && !track) {
      try {
        await agent.attachmentAbortV4(common);
      } catch (abortError) {
        logger.warn("[v4-attachment] failed to abort upload transaction", abortError);
      }
    }
    throw error;
  }
}
