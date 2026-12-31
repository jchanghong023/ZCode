import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
  sha256Ref,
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

const chunkA = Buffer.from("hello-attach");
const chunkB = Buffer.from("ment");

function beginParams(sessionId: string, uploadId = "upload-1") {
  const bytes = Buffer.concat([chunkA, chunkB]);
  return {
    ...target(sessionId),
    uploadId,
    fileName: "note.txt",
    mime: "text/plain",
    totalBytes: bytes.length,
    totalChunks: 2,
    checksum: sha256Ref(bytes),
  };
}

async function beginTwoChunk(sessionId: string, uploadId = "upload-1") {
  const params = beginParams(sessionId, uploadId);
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
});

describe("attachment chunking and commit", () => {
  it("validates, resumes and commits an ordered upload with idempotent replays", async () => {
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

    const commit = () =>
      harness.service.attachmentCommitV4({ ...target(sessionId), uploadId: params.uploadId });
    await expect(commit()).rejects.toThrow(/尚未上传完整/);

    // Out-of-order chunk (skipping index 0).
    await expect(chunk(1, chunkB)).rejects.toThrow(/顺序或大小不符/);
    // Index beyond the declared chunk count.
    await expect(chunk(2, chunkB)).rejects.toThrow(/附件块无效或过大/);

    await expect(chunk(0, chunkA)).resolves.toEqual({ nextChunkIndex: 1 });
    // Identical replay of an accepted chunk is idempotent.
    await expect(chunk(0, chunkA)).resolves.toEqual({ nextChunkIndex: 1 });
    // Rewriting an accepted chunk with different bytes is refused.
    const tampered = Buffer.from("tampered!!!!");
    await expect(chunk(0, tampered)).rejects.toThrow(/不能改写/);
    await expect(commit()).rejects.toThrow(/尚未上传完整/);
    await expect(harness.service.attachmentBeginV4(params)).resolves.toEqual({
      state: "staging",
      nextChunkIndex: 1,
    });
    await expect(
      harness.service.attachmentBeginV4({ ...params, fileName: "other.txt" }),
    ).rejects.toThrow(/上传编号已用于其他文件/);
    await expect(
      harness.service.attachmentBeginV4({
        ...params,
        checksum: sha256Ref(Buffer.from("different")),
      }),
    ).rejects.toThrow(/上传编号已用于其他文件/);

    await expect(chunk(1, chunkB)).resolves.toEqual({ nextChunkIndex: 2 });
    await expect(chunk(1, chunkB)).resolves.toEqual({ nextChunkIndex: 2 });
    const committed = await commit();
    expect(committed.ref).toMatch(/^att_/);
    await expect(commit()).resolves.toEqual(committed);
    await expect(harness.service.attachmentBeginV4(params)).resolves.toEqual({
      state: "committed",
      ref: committed.ref,
    });
    expect(harness.store.db.query("SELECT count(*) AS n FROM native_bytes WHERE owner LIKE 'upload:%'").get())
      .toEqual({ n: 0 });
    harness.reopen();
    await expect(commit()).resolves.toEqual(committed);
    await expect(chunk(0, chunkA)).resolves.toEqual({ nextChunkIndex: 2 });
    await expect(chunk(1, chunkB)).resolves.toEqual({ nextChunkIndex: 2 });
    // Committed uploads accept no further chunks that would change content.
    await expect(chunk(0, tampered)).rejects.toThrow(/不能改写/);
  });

  it("keeps adopted bytes when the upload is released before foreground delivery", async () => {
    const sessionId = await createDraftSession(harness);
    const params = await beginTwoChunk(sessionId);
    const upload = { ...target(sessionId), uploadId: params.uploadId };
    for (const [chunkIndex, bytes] of [chunkA, chunkB].entries())
      await harness.service.attachmentChunkV4({ ...upload, chunkIndex, dataBase64: bytes.toString("base64") });
    const { ref } = await harness.service.attachmentCommitV4(upload);
    const attachment = { ref, fileName: params.fileName, mime: params.mime, bytes: params.totalBytes };
    const ready = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<string>();
    harness.engine.run.mockImplementation(({ signal }) => {
      signal.addEventListener("abort", () => pending.reject(signal.reason), { once: true });
      ready.resolve();
      return pending.promise;
    });
    const send = (commandId: string) => harness.send(harness.envelope({
      type: "sendText", sessionId, commandId, payload: { text: "附文", attachments: [attachment] },
    }));
    expect(await send("primary")).toMatchObject({ status: "accepted" });
    await ready.promise;
    await harness.service.attachmentAbortV4(upload);
    await harness.service.stop();
    harness.reopen();
    expect(harness.runtime.sessions.get(sessionId)?.returnedInputs?.get(harness.actor()))
      .toEqual([{ sourceCommandId: "primary", text: "附文", attachments: [attachment] }]);
    harness.engine.run.mockImplementationOnce(async (turn) => {
      turn.onInputDelivered?.();
      return "已处理";
    });
    expect(await send("retry")).toMatchObject({ status: "accepted" });
    await harness.service.stop();
  });

  it("rejects oversized chunks and detects size or checksum mismatches at commit", async () => {
    const sessionId = await createDraftSession(harness, "sess-att-mismatch", "cmd-att-mismatch-1");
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

describe("restart recovery", () => {
  it("restores sessions, receipts, partial uploads and queued inputs as returned drafts", async () => {
    const sessionId = await createDraftSession(harness, "sess-recover", "cmd-recover-create");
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
    expect(restored.phase).toBe("completedInterrupted");
    expect(restored.queuedInputs).toEqual([]);
    expect(restored.returnedInputs?.get(harness.actor())?.map((input) => input.text)).toEqual([
      "重启后应退回的后续",
    ]);

    // Receipts survive: querying returns the original ack instead of "unknown".
    const query = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [{ sessionId, commandId: "cmd-recover-queue" }],
    });
    expect(query.results[0]?.result).toEqual(queued);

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
