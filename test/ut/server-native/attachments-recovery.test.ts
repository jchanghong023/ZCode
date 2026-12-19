import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  sha256Ref,
  userRow,
  type Harness,
} from "./helpers.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness("chat");
});

afterEach(() => {
  harness.cleanup();
});

function target(sessionId: string) {
  return {
    workspacePath: harness.workspace.workspacePath,
    workspaceIdentity: harness.workspace.workspaceIdentity,
    sessionId,
  };
}

function beginParams(sessionId: string, overrides: Record<string, unknown> = {}) {
  const bytes = Buffer.from("hello-attachment");
  return {
    ...target(sessionId),
    uploadId: "upload-1",
    fileName: "note.txt",
    mime: "text/plain",
    totalBytes: bytes.length,
    totalChunks: 2,
    checksum: sha256Ref(bytes),
    ...overrides,
  };
}

const chunkA = Buffer.from("hello-attach");
const chunkB = Buffer.from("ment");

async function beginTwoChunk(sessionId: string, uploadId = "upload-1") {
  const bytes = Buffer.concat([chunkA, chunkB]);
  const params = {
    ...target(sessionId),
    uploadId,
    fileName: "note.txt",
    mime: "text/plain",
    totalBytes: bytes.length,
    totalChunks: 2,
    checksum: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
  await harness.service.attachmentBeginV4(params);
  return params;
}

describe("attachment begin validation", () => {
  it("rejects malformed metadata without creating an upload", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-begin", "cmd-att-begin-1");
    const valid = beginParams(sessionId);
    const invalids: Array<[string, Record<string, unknown>]> = [
      ["bad upload id", { uploadId: "bad id!" }],
      ["empty file name", { fileName: "" }],
      ["newline file name", { fileName: "a\nb.txt" }],
      ["long file name", { fileName: "a".repeat(256) }],
      ["bad mime", { mime: "not-a-mime" }],
      ["negative bytes", { totalBytes: -1 }],
      ["oversize bytes", { totalBytes: 20 * 1024 * 1024 + 1 }],
      ["fractional chunks", { totalChunks: 1.5 }],
      ["zero bytes with chunks", { totalBytes: 0, totalChunks: 1 }],
      ["bytes without chunks", { totalBytes: 3, totalChunks: 0 }],
      ["bad checksum", { checksum: "sha256:xyz" }],
    ];
    for (const [label, patch] of invalids) {
      await expect(
        harness.service.attachmentBeginV4({ ...valid, ...patch } as never),
        label,
      ).rejects.toThrow(/附件元数据无效/);
    }
    // None of the invalid attempts left a usable upload behind.
    await expect(
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: "upload-1",
        chunkIndex: 0,
        dataBase64: chunkA.toString("base64"),
      }),
    ).rejects.toThrow(/附件上传不存在/);
  });

  it("resumes at the acknowledged chunk and rejects upload-id reuse with different metadata", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-resume", "cmd-att-resume-1");
    const params = await beginTwoChunk(sessionId);
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: params.uploadId,
      chunkIndex: 0,
      dataBase64: chunkA.toString("base64"),
    });
    const resumed = await harness.service.attachmentBeginV4(params);
    expect(resumed).toEqual({ state: "staging", nextChunkIndex: 1 });

    await expect(
      harness.service.attachmentBeginV4({ ...params, fileName: "other.txt" }),
    ).rejects.toThrow(/上传编号已用于其他文件/);
    await expect(
      harness.service.attachmentBeginV4({
        ...params,
        checksum: sha256Ref(Buffer.from("different")),
      }),
    ).rejects.toThrow(/上传编号已用于其他文件/);
  });
});

describe("attachment chunking and commit", () => {
  it("enforces order, replay identity, base64, index and size limits", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-chunk", "cmd-att-chunk-1");
    const params = await beginTwoChunk(sessionId);
    const chunk = (chunkIndex: number, bytes: Buffer) =>
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: params.uploadId,
        chunkIndex,
        dataBase64: bytes.toString("base64"),
      });

    await expect(
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: "no-such-upload",
        chunkIndex: 0,
        dataBase64: chunkA.toString("base64"),
      }),
    ).rejects.toThrow(/附件上传不存在/);

    await expect(
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: params.uploadId,
        chunkIndex: 0,
        dataBase64: "!!!not-base64!!!",
      }),
    ).rejects.toThrow(/不是有效 base64/);

    // Out-of-order chunk (skipping index 0).
    await expect(chunk(1, chunkB)).rejects.toThrow(/顺序或大小不符/);
    // Index beyond the declared chunk count.
    await expect(chunk(2, chunkB)).rejects.toThrow(/附件块无效或过大/);

    await expect(chunk(0, chunkA)).resolves.toEqual({ nextChunkIndex: 1 });
    // Identical replay of an accepted chunk is idempotent.
    await expect(chunk(0, chunkA)).resolves.toEqual({ nextChunkIndex: 1 });
    // Rewriting an accepted chunk with different bytes is refused.
    await expect(chunk(0, Buffer.from("tampered!!!!"))).rejects.toThrow(/不能改写/);

    await expect(chunk(1, chunkB)).resolves.toEqual({ nextChunkIndex: 2 });
    await expect(chunk(1, chunkB)).resolves.toEqual({ nextChunkIndex: 2 });
  });

  it("rejects chunks that would exceed the declared total size", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-size", "cmd-att-size-1");
    const bytes = Buffer.from("abcd");
    await harness.service.attachmentBeginV4({
      ...target(sessionId),
      uploadId: "upload-small",
      fileName: "small.txt",
      mime: "text/plain",
      totalBytes: 2,
      totalChunks: 1,
      checksum: sha256Ref(bytes),
    });
    await expect(
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: "upload-small",
        chunkIndex: 0,
        dataBase64: bytes.toString("base64"),
      }),
    ).rejects.toThrow(/顺序或大小不符/);
  });

  it("commit requires complete chunks, exact size and the declared checksum, then is idempotent", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-commit", "cmd-att-commit-1");
    const params = await beginTwoChunk(sessionId);
    const commit = (uploadId = params.uploadId) =>
      harness.service.attachmentCommitV4({ ...target(sessionId), uploadId });
    const sendChunk = (chunkIndex: number, bytes: Buffer) =>
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: params.uploadId,
        chunkIndex,
        dataBase64: bytes.toString("base64"),
      });

    await expect(commit()).rejects.toThrow(/尚未上传完整/);
    await sendChunk(0, chunkA);
    await expect(commit()).rejects.toThrow(/尚未上传完整/);
    await sendChunk(1, chunkB);

    const committed = await commit();
    expect(committed.ref).toMatch(/^att_/);
    await expect(commit()).resolves.toEqual(committed);
    await expect(harness.service.attachmentBeginV4(params)).resolves.toEqual({
      state: "committed",
      ref: committed.ref,
    });
    // Committed uploads accept no further chunks that would change content.
    await expect(sendChunk(0, Buffer.from("tampered!!!!"))).rejects.toThrow(/不能改写/);
  });

  it("commit fails on checksum mismatch and on declared-size mismatch, leaving the upload staging", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-mismatch", "cmd-att-mismatch-1");

    // Checksum of different content, correct size.
    const wrongChecksum = Buffer.from("wxyz");
    await harness.service.attachmentBeginV4({
      ...target(sessionId),
      uploadId: "upload-wrongsum",
      fileName: "sum.txt",
      mime: "text/plain",
      totalBytes: wrongChecksum.length,
      totalChunks: 1,
      checksum: sha256Ref(Buffer.from("other!")),
    });
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: "upload-wrongsum",
      chunkIndex: 0,
      dataBase64: wrongChecksum.toString("base64"),
    });
    await expect(
      harness.service.attachmentCommitV4({ ...target(sessionId), uploadId: "upload-wrongsum" }),
    ).rejects.toThrow(/校验失败/);

    // Declared size larger than the delivered bytes, checksum matches delivered bytes.
    const short = Buffer.from("abc");
    await harness.service.attachmentBeginV4({
      ...target(sessionId),
      uploadId: "upload-short",
      fileName: "short.txt",
      mime: "text/plain",
      totalBytes: 10,
      totalChunks: 1,
      checksum: sha256Ref(short),
    });
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: "upload-short",
      chunkIndex: 0,
      dataBase64: short.toString("base64"),
    });
    await expect(
      harness.service.attachmentCommitV4({ ...target(sessionId), uploadId: "upload-short" }),
    ).rejects.toThrow(/校验失败/);
  });

  it("abort drops the upload handle, is retry-safe for unknown ids, and rejects cross-session aborts", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-abort", "cmd-att-abort-1");
    const otherId = await createDraftSession(harness, "sess-att-abort-2", "cmd-att-abort-2");
    const params = await beginTwoChunk(sessionId);
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: params.uploadId,
      chunkIndex: 0,
      dataBase64: chunkA.toString("base64"),
    });

    await expect(
      harness.service.attachmentAbortV4({ ...target(otherId), uploadId: params.uploadId }),
    ).rejects.toThrow(/上传归属不符/);

    await harness.service.attachmentAbortV4({ ...target(sessionId), uploadId: params.uploadId });
    // Idempotent retry / unknown uploads resolve without touching the session.
    await harness.service.attachmentAbortV4({ ...target(sessionId), uploadId: params.uploadId });
    await harness.service.attachmentAbortV4({
      ...target("sess-does-not-exist"),
      uploadId: "never-existed",
    });

    await expect(
      harness.service.attachmentChunkV4({
        ...target(sessionId),
        uploadId: params.uploadId,
        chunkIndex: 1,
        dataBase64: chunkB.toString("base64"),
      }),
    ).rejects.toThrow(/附件上传不存在/);

    // The same upload id can start cleanly afterwards.
    await expect(harness.service.attachmentBeginV4(params)).resolves.toEqual({
      state: "staging",
      nextChunkIndex: 0,
    });
  });
});

describe("attachment references in sendText", () => {
  it("rejects unknown, mismatched and non-text attachments before any engine run", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-send", "cmd-att-send-1");
    const send = (commandId: string, attachments: unknown[]) =>
      harness.send(
        harness.envelope({
          type: "sendText",
          sessionId,
          commandId,
          payload: { text: "看附件", attachments },
        }),
      );

    const unknown = await send("cmd-att-unknown", [
      { ref: "att-missing", fileName: "a.txt", mime: "text/plain", bytes: 3 },
    ]);
    expect(unknown).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidAttachment",
    });

    const tooMany = await send(
      "cmd-att-many",
      Array.from({ length: 9 }, (_, i) => ({
        ref: `att-${i}`,
        fileName: "a.txt",
        mime: "text/plain",
        bytes: 1,
      })),
    );
    expect(tooMany).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidAttachment",
      message: "最多接纳八个附件。",
    });

    // A real committed text attachment with wrong declared size is refused.
    const bytes = Buffer.from("real-bytes");
    await harness.service.attachmentBeginV4({
      ...target(sessionId),
      uploadId: "upload-send",
      fileName: "real.txt",
      mime: "text/plain",
      totalBytes: bytes.length,
      totalChunks: 1,
      checksum: sha256Ref(bytes),
    });
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: "upload-send",
      chunkIndex: 0,
      dataBase64: bytes.toString("base64"),
    });
    const { ref } = await harness.service.attachmentCommitV4({
      ...target(sessionId),
      uploadId: "upload-send",
    });
    const mismatched = await send("cmd-att-mismatch", [
      { ref, fileName: "real.txt", mime: "text/plain", bytes: bytes.length + 1 },
    ]);
    expect(mismatched).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidAttachment",
    });

    // Binary (non-UTF8) non-image content is refused even with correct metadata.
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x01]);
    await harness.service.attachmentBeginV4({
      ...target(sessionId),
      uploadId: "upload-binary",
      fileName: "data.bin",
      mime: "application/octet-stream",
      totalBytes: binary.length,
      totalChunks: 1,
      checksum: sha256Ref(binary),
    });
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: "upload-binary",
      chunkIndex: 0,
      dataBase64: binary.toString("base64"),
    });
    const { ref: binaryRef } = await harness.service.attachmentCommitV4({
      ...target(sessionId),
      uploadId: "upload-binary",
    });
    const binaryRejected = await send("cmd-att-binary", [
      {
        ref: binaryRef,
        fileName: "data.bin",
        mime: "application/octet-stream",
        bytes: binary.length,
      },
    ]);
    expect(binaryRejected).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidAttachment",
    });
    expect(harness.engine.run).not.toHaveBeenCalled();
  });
});

describe("attachment read (aireq mode)", () => {
  it("reads own draft bytes in slices, validates ranges, and only shares adopted attachments across actors", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, { sessionId: "sess-read" });
      aireq.runtime.sessions.set(session.sessionId, session);
      const targetOf = (sessionId: string) => ({
        workspacePath: aireq.workspace.workspacePath,
        workspaceIdentity: aireq.workspace.workspaceIdentity,
        sessionId,
      });
      const bytes = Buffer.from("0123456789abcdef");
      await aireq.service.attachmentBeginV4({
        ...targetOf(session.sessionId),
        uploadId: "upload-read",
        fileName: "data.txt",
        mime: "text/plain",
        totalBytes: bytes.length,
        totalChunks: 2,
        checksum: sha256Ref(bytes),
      });
      await aireq.service.attachmentChunkV4({
        ...targetOf(session.sessionId),
        uploadId: "upload-read",
        chunkIndex: 0,
        dataBase64: bytes.subarray(0, 8).toString("base64"),
      });
      await aireq.service.attachmentChunkV4({
        ...targetOf(session.sessionId),
        uploadId: "upload-read",
        chunkIndex: 1,
        dataBase64: bytes.subarray(8).toString("base64"),
      });
      const { ref } = await aireq.service.attachmentCommitV4({
        ...targetOf(session.sessionId),
        uploadId: "upload-read",
      });
      const read = (patch: Record<string, unknown>) =>
        aireq.service.attachmentReadV4({
          ...targetOf(session.sessionId),
          ref,
          offset: 0,
          limit: 4,
          ...patch,
        } as never);

      const head = await read({});
      expect(head).toEqual({
        dataBase64: Buffer.from("0123").toString("base64"),
        mediaType: "text/plain",
        totalBytes: bytes.length,
      });
      const tail = await read({ offset: 14, limit: 100 });
      expect(Buffer.from(tail.dataBase64, "base64").toString()).toBe("ef");
      const beyond = await read({ offset: bytes.length + 5, limit: 4 });
      expect(beyond.dataBase64).toBe("");

      await expect(read({ offset: -1 })).rejects.toThrow(/读取范围无效/);
      await expect(read({ limit: 0 })).rejects.toThrow(/读取范围无效/);
      await expect(read({ limit: 512 * 1024 + 1 })).rejects.toThrow(/读取范围无效/);
      await expect(read({ ref: "att-missing" })).rejects.toThrow(/附件不存在/);

      // Another actor cannot read a private draft.
      aireq.setActor("actor-2");
      await expect(read({})).rejects.toThrow(/附件不属于当前会话投影/);

      // Once a published session row adopts the attachment, the other actor may read it.
      const row = userRow(1, "附件已采用", {
        attachments: [{ ref, fileName: "data.txt", mime: "text/plain", bytes: bytes.length }],
      });
      session.rows.push(row);
      const shared = await read({ offset: 4, limit: 4 });
      expect(Buffer.from(shared.dataBase64, "base64").toString()).toBe("4567");

      // Targeted reads must match the adopting row exactly.
      const entityId = row.kind === "userInput" ? row.entityId : undefined;
      await expect(read({ target: { rowId: 999, entityId } })).rejects.toThrow(
        /附件不属于当前会话投影/,
      );
      await expect(read({ attachmentIndex: 3 })).rejects.toThrow(/附件不属于当前会话投影/);

      // A different session of the same workspace still cannot reach the attachment.
      const other = makeSession(aireq.workspace, { sessionId: "sess-read-other" });
      aireq.runtime.sessions.set(other.sessionId, other);
      await expect(
        aireq.service.attachmentReadV4({
          ...targetOf(other.sessionId),
          ref,
          offset: 0,
          limit: 4,
        }),
      ).rejects.toThrow(/附件不属于当前会话投影/);
    } finally {
      aireq.cleanup();
    }
  });
});

describe("restart recovery", () => {
  it("restores sessions, receipts, partial uploads and queued inputs as returned drafts", async () => {
    const sessionId = await createDraftSession(harness, "sess-recover", "cmd-recover-create");
    const renameAck = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-recover-rename",
        payload: { text: "/rename 恢复后标题" },
      }),
    );
    expect(renameAck.status).toBe("accepted");

    const params = await beginTwoChunk(sessionId, "upload-recover");
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: params.uploadId,
      chunkIndex: 0,
      dataBase64: chunkA.toString("base64"),
    });

    const session = harness.runtime.sessions.get(sessionId);
    if (!session) throw new Error("missing session");
    session.activeTurn = makeActiveTurn("turn-recover");
    const queued = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-recover-queue",
        payload: { text: "重启后应退回的后续", streamingBehavior: "followUp" },
      }),
    );
    expect(queued.status).toBe("accepted");
    session.activeTurn = null;

    harness.reopen();

    const restored = harness.runtime.sessions.get(sessionId);
    if (!restored) throw new Error("session not restored");
    expect(restored.meta).toEqual({ title: "恢复后标题", titleSource: "custom" });
    expect(restored.phase).toBe("completedInterrupted");
    expect(restored.queuedInputs).toEqual([]);
    expect(restored.returnedInputs?.get(harness.actor())?.map((input) => input.text)).toEqual([
      "重启后应退回的后续",
    ]);

    // Receipts survive: querying returns the original ack instead of "unknown".
    const query = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [{ sessionId, commandId: "cmd-recover-rename" }],
    });
    expect(query.results[0]?.result).toMatchObject({ status: "accepted" });

    // The partial upload resumes where it left off and can finish after restart.
    await expect(harness.service.attachmentBeginV4(params)).resolves.toEqual({
      state: "staging",
      nextChunkIndex: 1,
    });
    await harness.service.attachmentChunkV4({
      ...target(sessionId),
      uploadId: params.uploadId,
      chunkIndex: 1,
      dataBase64: chunkB.toString("base64"),
    });
    const { ref } = await harness.service.attachmentCommitV4({
      ...target(sessionId),
      uploadId: params.uploadId,
    });
    expect(ref).toMatch(/^att_/);

    // A fresh subscription snapshot carries the returned draft for its actor.
    const frames: ConversationTopicWireCandidate[] = [];
    const disposable = harness.service.onDynamicConversationFrame({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
    })((frame) => frames.push(frame));
    await harness.service.subscribeConversationV4({ ...target(sessionId) });
    disposable.dispose();
    const [logical] = logicalFrames(frames);
    if (logical?.payload.kind !== "snapshot") throw new Error("expected snapshot after restart");
    expect(logical.payload.snapshot.queue.returnedInputs?.map((input) => input.text)).toEqual([
      "重启后应退回的后续",
    ]);
    expect(harness.engine.run).not.toHaveBeenCalled();
  });
});
