import { expect, it } from "vitest";
import type { ZCodeAgentAttachmentBeginParams } from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import {
  createDraftSession,
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  sha256Ref,
  userRow,
  type Harness,
} from "../server-native/helpers.js";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";

type Target = Harness["workspace"] & { sessionId: string };

function publishedTarget(harness: Harness): Target {
  const session = makeSession(harness.workspace);
  new NativeStorage(harness.store, "team").saveSession(session);
  harness.runtime.sessions.set(session.sessionId, session);
  return { ...harness.workspace, sessionId: session.sessionId };
}

function uploadParams(
  target: Target,
  uploadId: string,
  bytes: Buffer,
  fileName = `${uploadId}.md`,
  mime = "text/markdown",
) {
  return {
    ...target,
    uploadId,
    fileName,
    mime,
    totalBytes: bytes.length,
    totalChunks: bytes.length ? 1 : 0,
    checksum: sha256Ref(bytes),
  };
}

async function upload(harness: Harness, meta: ZCodeAgentAttachmentBeginParams, bytes: Buffer) {
  await harness.service.attachmentBeginV4(meta);
  if (bytes.length) {
    await harness.service.attachmentChunkV4({
      ...meta,
      chunkIndex: 0,
      dataBase64: bytes.toString("base64"),
    });
  }
  const { ref } = await harness.service.attachmentCommitV4(meta);
  return { ref, fileName: meta.fileName, mime: meta.mime, bytes: bytes.length };
}

function readParams(target: Target, ref: string) {
  return { ...target, ref, offset: 0, limit: 256 };
}

it("rejects another actor's or session's references and embedded NUL, but queues supported image bytes", async ({
  onTestFinished,
}) => {
  const h = createHarness();
  onTestFinished(h.cleanup);
  const sessionId = await createDraftSession(h);
  const otherId = await createDraftSession(h, "sess-other", "create-other");
  const target = { ...h.workspace, sessionId };
  const session = h.runtime.sessions.get(sessionId)!;
  session.activeTurn = makeActiveTurn();
  const nul = Buffer.from("valid UTF-8\0with a NUL");
  const hidden = await upload(h, uploadParams(target, "nul", nul), nul);
  const text = Buffer.from("private note");
  const privateFile = await upload(h, uploadParams(target, "private", text), text);
  const elsewhere = await upload(
    h,
    uploadParams({ ...target, sessionId: otherId }, "elsewhere", text),
    text,
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII=",
    "base64",
  );
  const image = await upload(h, uploadParams(target, "image", png, "dot.png", "image/png"), png);
  const send = (commandId: string, attachment: typeof privateFile) =>
    h.send(
      h.envelope({
        type: "sendText",
        sessionId,
        commandId,
        payload: {
          text: "See the attachment",
          streamingBehavior: "followUp",
          attachments: [attachment],
        },
      }),
    );

  const frames: ConversationTopicWireCandidate[] = [];
  const listener = h.service.onDynamicConversationFrame(h.workspace)((frame) => frames.push(frame));
  onTestFinished(() => listener.dispose());
  const {
    ack: { subscriptionId },
  } = await h.service.subscribeConversationV4(target);
  frames.length = 0;
  await expect(send("nul-input", hidden)).resolves.toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.invalidAttachment",
    message: "附件「nul.md」不是可读文本。",
  });
  await expect(send("cross-session-input", elsewhere)).resolves.toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.invalidAttachment",
  });
  h.setActor("other-actor");
  await expect(send("cross-actor-input", privateFile)).resolves.toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.invalidAttachment",
  });
  h.setActor("actor-1");
  expect(frames).toEqual([]);
  await expect(send("image-input", image)).resolves.toMatchObject({
    status: "accepted",
    result: { type: "inputAccepted", delivery: "queue" },
  });
  await h.service.resyncConversationV4({ ...h.workspace, subscriptionId, base: null });
  expect(logicalFrames(frames).at(-1)?.payload).toMatchObject({
    kind: "snapshot",
    snapshot: { queue: { items: [{ sourceCommandId: "image-input", attachments: [image] }] } },
  });
});

it("rolls back failed begin, chunk and commit writes without making their receipts visible", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const target = publishedTarget(h);
  const bytes = Buffer.from("retry the same bytes");
  const meta = uploadParams(target, "retry", bytes);
  const chunk = { ...meta, chunkIndex: 0, dataBase64: bytes.toString("base64") };

  h.store.db.exec(`CREATE TEMP TRIGGER block_begin BEFORE INSERT ON records
    WHEN NEW.name LIKE 'native:team:upload:%' BEGIN SELECT RAISE(ABORT, 'uploads temporarily unavailable'); END;`);
  await expect(h.service.attachmentBeginV4(meta)).rejects.toThrow(
    "uploads temporarily unavailable",
  );
  await expect(h.service.attachmentChunkV4(chunk)).rejects.toThrow(/附件上传不存在/);
  h.store.db.exec("DROP TRIGGER block_begin");
  await expect(h.service.attachmentBeginV4(meta)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 0,
  });

  h.store.db.exec(`CREATE TEMP TRIGGER block_chunk BEFORE INSERT ON native_bytes
    WHEN NEW.owner LIKE 'upload:%' BEGIN SELECT RAISE(ABORT, 'chunks temporarily unavailable'); END;`);
  await expect(h.service.attachmentChunkV4(chunk)).rejects.toThrow(
    "chunks temporarily unavailable",
  );
  await expect(h.service.attachmentBeginV4(meta)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 0,
  });
  h.store.db.exec("DROP TRIGGER block_chunk");
  await expect(h.service.attachmentChunkV4(chunk)).resolves.toEqual({ nextChunkIndex: 1 });

  h.store.db.exec(`CREATE TEMP TRIGGER block_commit BEFORE UPDATE ON records
    WHEN NEW.name LIKE 'native:team:upload:%' BEGIN SELECT RAISE(ABORT, 'receipt temporarily unavailable'); END;`);
  await expect(h.service.attachmentCommitV4(meta)).rejects.toThrow(
    "receipt temporarily unavailable",
  );
  h.reopen(); // Removes the temporary fault and checks persisted staging state, not only in-memory state.
  await expect(h.service.attachmentBeginV4(meta)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 1,
  });
  const { ref } = await h.service.attachmentCommitV4(meta);
  await expect(h.service.attachmentReadV4(readParams(target, ref))).resolves.toEqual({
    dataBase64: bytes.toString("base64"),
    mediaType: "text/markdown",
    totalBytes: bytes.length,
  });
  await expect(h.service.attachmentBeginV4(meta)).resolves.toEqual({ state: "committed", ref });
});

it("frees an unused committed upload atomically, including an empty file", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const target = publishedTarget(h);
  const bytes = Buffer.alloc(0);
  const meta = uploadParams(target, "empty", bytes);
  const { ref } = await upload(h, meta, bytes);
  const read = readParams(target, ref);
  const empty = { dataBase64: "", mediaType: "text/markdown", totalBytes: 0 };
  await expect(h.service.attachmentReadV4(read)).resolves.toEqual(empty);

  h.store.db.exec(`CREATE TEMP TRIGGER block_abort BEFORE DELETE ON records
    WHEN OLD.name LIKE 'native:team:attachment:%' BEGIN SELECT RAISE(ABORT, 'attachment removal unavailable'); END;`);
  await expect(h.service.attachmentAbortV4(meta)).rejects.toThrow("attachment removal unavailable");
  h.reopen();
  await expect(h.service.attachmentBeginV4(meta)).resolves.toEqual({ state: "committed", ref });
  await expect(h.service.attachmentReadV4(read)).resolves.toEqual(empty);
  await h.service.attachmentAbortV4(meta);
  await expect(h.service.attachmentReadV4(read)).rejects.toThrow("附件不存在。");
  h.reopen();
  await expect(h.service.attachmentReadV4(read)).rejects.toThrow("附件不存在。");
  await expect(h.service.attachmentBeginV4(meta)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 0,
  });
  expect((await h.service.attachmentCommitV4(meta)).ref).not.toBe(ref);
});

it("retains bytes of queued attachments after abort and of returned drafts after reconnect", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const target = publishedTarget(h);
  const first = Buffer.from("queued attachment");
  const second = Buffer.from("returned attachment");
  const firstMeta = uploadParams(target, "queued", first);
  const secondMeta = uploadParams(target, "returned", second);
  const one = await upload(h, firstMeta, first);
  const two = await upload(h, secondMeta, second);
  h.runtime.sessions.get(target.sessionId)!.activeTurn = makeActiveTurn();
  await expect(
    h.send(
      h.envelope({
        type: "sendText",
        sessionId: target.sessionId,
        commandId: "queued-with-files",
        payload: {
          text: "Resume after restart",
          streamingBehavior: "followUp",
          attachments: [one, two],
        },
      }),
    ),
  ).resolves.toMatchObject({ status: "accepted", result: { delivery: "queue" } });
  await h.service.attachmentAbortV4(firstMeta);
  const readOne = readParams(target, one.ref);
  const readTwo = readParams(target, two.ref);
  await expect(h.service.attachmentCommitV4(firstMeta)).rejects.toThrow(/附件上传不存在/);
  await expect(h.service.attachmentReadV4(readOne)).resolves.toMatchObject({
    dataBase64: first.toString("base64"),
  });

  h.reopen();
  await h.service.attachmentAbortV4(secondMeta);
  await expect(h.service.attachmentCommitV4(secondMeta)).rejects.toThrow(/附件上传不存在/);
  h.reopen();
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = h.service.onDynamicConversationFrame(h.workspace)((frame) => frames.push(frame));
  onTestFinished(() => listener.dispose());
  await h.service.subscribeConversationV4(target);
  expect(logicalFrames(frames).at(-1)?.payload).toMatchObject({
    kind: "snapshot",
    snapshot: {
      queue: {
        items: [],
        returnedInputs: [{ sourceCommandId: "queued-with-files", attachments: [one, two] }],
      },
    },
  });
  await expect(h.service.attachmentReadV4(readOne)).resolves.toMatchObject({
    dataBase64: first.toString("base64"),
  });
  await expect(h.service.attachmentReadV4(readTwo)).resolves.toMatchObject({
    dataBase64: second.toString("base64"),
  });
  await expect(
    h.service.attachmentReadV4({ ...readTwo, target: { rowId: 1, entityId: "entity-1" } }),
  ).rejects.toThrow(/不属于当前会话投影/);
  h.setActor("other-actor");
  await expect(h.service.attachmentReadV4(readOne)).rejects.toThrow(/不属于当前会话投影/);
});

it("reads private attachment ranges and shares adopted bytes only after publication", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const session = makeSession(h.workspace);
  h.runtime.sessions.set(session.sessionId, session);
  const target = { ...h.workspace, sessionId: session.sessionId };
  const bytes = Buffer.from("Discuss the attached report");
  const meta = uploadParams(target, "report", bytes);
  const file = await upload(h, meta, bytes);
  const draftRead = readParams(target, file.ref);
  await expect(h.service.attachmentReadV4({ ...draftRead, limit: 4 })).resolves.toEqual({
    dataBase64: bytes.subarray(0, 4).toString("base64"),
    mediaType: "text/markdown",
    totalBytes: bytes.length,
  });
  await expect(
    h.service.attachmentReadV4({ ...draftRead, offset: bytes.length - 2 }),
  ).resolves.toMatchObject({ dataBase64: bytes.subarray(-2).toString("base64") });
  await expect(
    h.service.attachmentReadV4({ ...draftRead, offset: bytes.length + 5 }),
  ).resolves.toMatchObject({ dataBase64: "" });
  for (const patch of [{ offset: -1 }, { limit: 0 }, { limit: 512 * 1024 + 1 }]) {
    await expect(h.service.attachmentReadV4({ ...draftRead, ...patch })).rejects.toThrow(
      /读取范围无效/,
    );
  }
  await expect(h.service.attachmentReadV4({ ...draftRead, ref: "att-missing" })).rejects.toThrow(
    /附件不存在/,
  );
  h.setActor("other-actor");
  await expect(h.service.attachmentReadV4(draftRead)).rejects.toThrow(/不属于当前会话投影/);
  h.setActor("actor-1");

  session.rows.push(userRow(3, "Attached report", { attachments: [file] }));
  await h.service.attachmentAbortV4(meta);
  await expect(h.service.attachmentCommitV4(meta)).rejects.toThrow(/附件上传不存在/);
  const read = {
    ...draftRead,
    target: { rowId: 3, entityId: "entity-3" },
    attachmentIndex: 0,
  };
  await expect(h.service.attachmentReadV4(read)).resolves.toMatchObject({
    dataBase64: bytes.toString("base64"),
  });
  const { business } = h.service as unknown as { business: AIReqNativeBridge };
  let published = false;
  business.isPublishedNativeSession = () => published;
  h.setActor("other-actor");
  await expect(h.service.attachmentReadV4(read)).rejects.toThrow(/不属于当前会话投影/);
  published = true;
  await expect(
    h.service.attachmentReadV4({ ...draftRead, offset: 4, limit: 4 }),
  ).resolves.toMatchObject({ dataBase64: bytes.subarray(4, 8).toString("base64") });
  for (const patch of [
    { target: { rowId: 3, entityId: "not-the-report" } },
    { target: { rowId: 999, entityId: "entity-3" } },
    { attachmentIndex: 3 },
  ]) {
    await expect(h.service.attachmentReadV4({ ...read, ...patch })).rejects.toThrow(
      /不属于当前会话投影/,
    );
  }
  await expect(h.service.attachmentReadV4(read)).resolves.toMatchObject({
    dataBase64: bytes.toString("base64"),
  });
  const other = makeSession(h.workspace, { sessionId: "other-session" });
  h.runtime.sessions.set(other.sessionId, other);
  await expect(
    h.service.attachmentReadV4({ ...draftRead, sessionId: other.sessionId }),
  ).rejects.toThrow(/不属于当前会话投影/);
});

it("only serves Markdown from the archived chat row whose native input proves adoption", async ({
  onTestFinished,
}) => {
  const h = createHarness();
  onTestFinished(h.cleanup);
  const target = { ...h.workspace, sessionId: await createDraftSession(h) };
  const bytes = Buffer.from("# Recorded Markdown");
  const markdownMeta = uploadParams(target, "markdown", bytes);
  const markdown = await upload(h, markdownMeta, bytes);
  const other = await upload(
    h,
    uploadParams(target, "text", bytes, "note.txt", "text/plain"),
    bytes,
  );
  const privateMarkdown = await upload(h, uploadParams(target, "unadopted", bytes), bytes);
  await expect(h.service.attachmentReadV4(readParams(target, markdown.ref))).rejects.toThrow(
    /Markdown 历史/,
  );

  // Restore an archived projection and its journal evidence without executing the historical turn.
  const session = h.runtime.sessions.get(target.sessionId)!;
  const archive = new NativeStorage(h.store, "chat");
  session.rows.push(
    userRow(1, "Recorded input", { attachments: [markdown, other] }),
    userRow(2, "Unrelated input", { attachments: [markdown, privateMarkdown] }),
  );
  archive.saveSession(session);
  for (const { ref } of [markdown, other]) {
    archive.bindChatAttachment(ref, {
      nativeId: "archived-chat",
      entryId: "entry-1",
      commandId: "cmd-row-1",
    });
  }
  h.reopen();
  await h.service.attachmentAbortV4(markdownMeta);
  h.setActor("other-actor");
  const read = readParams(target, markdown.ref);
  await expect(
    h.service.attachmentReadV4({
      ...read,
      target: { rowId: 1, entityId: "entity-1" },
      attachmentIndex: 0,
    }),
  ).resolves.toEqual({
    dataBase64: bytes.toString("base64"),
    mediaType: "text/markdown",
    totalBytes: bytes.length,
  });
  await expect(
    h.service.attachmentReadV4({ ...read, target: { rowId: 2, entityId: "entity-2" } }),
  ).rejects.toThrow(/Markdown 历史/);
  await expect(h.service.attachmentReadV4(readParams(target, other.ref))).rejects.toThrow(
    /Markdown 历史/,
  );
  await expect(h.service.attachmentReadV4(readParams(target, privateMarkdown.ref))).rejects.toThrow(
    /Markdown 历史/,
  );
});

it("deleting a chat removes all uploaders' blobs and receipts without touching a neighboring chat", async ({
  onTestFinished,
}) => {
  const h = createHarness();
  onTestFinished(h.cleanup);
  const target = { ...h.workspace, sessionId: await createDraftSession(h) };
  const neighbor = {
    ...h.workspace,
    sessionId: await createDraftSession(h, "neighbor", "create-neighbor"),
  };
  const bytes = Buffer.from("chat file");
  const first = uploadParams(target, "first", bytes);
  const secondBytes = Buffer.from("second uploader");
  const second = uploadParams(target, "first", secondBytes, "second.md");
  const untouched = uploadParams(neighbor, "untouched", bytes);
  const removed = await upload(h, first, bytes);
  h.setActor("other-actor");
  await expect(h.service.attachmentCommitV4(first)).rejects.toThrow(/附件上传不存在/);
  await h.service.attachmentAbortV4(first);
  await expect(h.service.attachmentBeginV4(second)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 0,
  });
  await h.service.attachmentChunkV4({
    ...second,
    chunkIndex: 0,
    dataBase64: secondBytes.toString("base64"),
  });
  const kept = await upload(h, untouched, bytes);
  h.setActor("actor-1");
  await expect(h.service.attachmentCommitV4(first)).resolves.toEqual({ ref: removed.ref });
  await expect(
    h.send(
      h.envelope({
        type: "deleteSession",
        sessionId: target.sessionId,
        commandId: "delete-with-uploads",
        baseRevision: 0,
        payload: {},
      }),
    ),
  ).resolves.toMatchObject({ status: "accepted" });
  h.reopen();
  await expect(h.service.attachmentBeginV4(first)).rejects.toThrow(/会话不存在/);
  await createDraftSession(h, target.sessionId, "create-replacement");
  await expect(h.service.attachmentReadV4(readParams(target, removed.ref))).rejects.toThrow(
    "附件不存在。",
  );
  await expect(h.service.attachmentBeginV4(first)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 0,
  });
  h.setActor("other-actor");
  await expect(h.service.attachmentBeginV4(second)).resolves.toEqual({
    state: "staging",
    nextChunkIndex: 0,
  });
  await expect(h.service.attachmentBeginV4(untouched)).resolves.toEqual({
    state: "committed",
    ref: kept.ref,
  });
});
