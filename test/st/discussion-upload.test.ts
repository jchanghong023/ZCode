import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { filePlainReply, finishedFileTurn, firstFileTurn, sdkFixture } from "./chat-file-fixture.js";
import { connectDiscussionST, unique, waitUntil } from "./client.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { openNativeSession } from "./native.js";

const it = test.extend({});
it("默认日志关联自由讨论上传的一致性故障，不记录附件内容", async ({ signal }) => {
  await withManagedStSessionHost("yellow", sdkFixture, async ({ dataRoot, restart }) => {
    const { origin } = await restart({});
    const client = await connectDiscussionST(origin, "s00000001");
    try {
      const { agent } = client;
      const { target, commandId } = await firstFileTurn(agent, client.clientId, ".", "Chat file plain text");
      const native = await openNativeSession(agent, client.clientId, target.sessionId, target);
      try {
        await finishedFileTurn(native, commandId, filePlainReply);
        const { workspace, sessionId } = native;
        const uploadId = unique("upload-secret");
        const fileName = unique("filename-secret");
        const bytes = Buffer.from(unique("attachment-secret"));
        const checksum = `sha256:${"0".repeat(64)}`;
        const terminal = { ...workspace, sessionId, uploadId };
        const upload = { ...terminal, fileName, mime: "text/plain", totalBytes: bytes.length, checksum };
        const many = { ...upload, uploadId: unique("chunk-limit"), totalBytes: 8192 };
        await expect(agent.attachmentBeginV4({ ...many, totalChunks: 4097 })).rejects.toThrow();
        expect(await agent.attachmentBeginV4({ ...many, totalChunks: 4096 })).toEqual({
          state: "staging", nextChunkIndex: 0,
        });
        await agent.attachmentAbortV4({ ...terminal, uploadId: many.uploadId });
        const request = { ...upload, totalChunks: 1 };
        expect(await agent.attachmentBeginV4(request)).toEqual({ state: "staging", nextChunkIndex: 0 });
        await expect(agent.attachmentBeginV4({ ...request, fileName: `${fileName}.changed` }))
          .rejects.toThrow("请求未能完成，请稍后重试。");
        await agent.attachmentChunkV4({ ...terminal, chunkIndex: 0, dataBase64: bytes.toString("base64") });
        await expect(agent.attachmentChunkV4({
          ...terminal, chunkIndex: 0, dataBase64: Buffer.from("different bytes").toString("base64"),
        })).rejects.toThrow("请求未能完成，请稍后重试。");
        await expect(agent.attachmentCommitV4(terminal)).rejects.toThrow("请求未能完成，请稍后重试。");

        const log = await waitUntil(
          "上传故障落入默认 warn 日志",
          () => readFile(join(dataRoot, "logs", "warn_aireq.log"), "utf8"),
          (text) => text.includes("attachment-checksum-mismatch"), 5_000,
        );
        const fingerprint = `id-${createHash("sha256").update(uploadId).digest("hex").slice(0, 24)}`;
        const uploads = log.split("\n").filter((line) => line.includes(`uploadId: '${fingerprint}'`));
        expect(uploads).toHaveLength(3);
        expect(uploads[0]).toMatch(/operation: 'begin'.*validate-consistency.*upload-metadata-conflict/u);
        expect(uploads[1]).toMatch(/operation: 'chunk'.*validate-consistency.*chunk-replay-mismatch/u);
        expect(uploads[2]).toMatch(/operation: 'commit'.*validate-consistency.*attachment-checksum-mismatch/u);
        const diagnostics = uploads.join("\n");
        expect(diagnostics).toMatch(/\[version:[^\]\r\n]+\]/u);
        for (const secret of [uploadId, fileName, bytes.toString(), bytes.toString("base64"), checksum])
          expect(diagnostics).not.toContain(secret);
      } finally {
        await native.close();
      }
    } finally {
      await client.close();
    }
  }, signal);
});
