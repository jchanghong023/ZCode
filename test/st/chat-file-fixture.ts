import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  webCommandAckSchema,
  type ConversationRow,
  type PublishedImageMediaType,
  type ToolResultDisplay,
} from "@zcode/shared/zcode-protocol-v4";
import JSZip from "jszip";
import { expect } from "bun:test";
import { unique, waitUntil, type DiscussionSTClient } from "./client.js";
import { discussionFixtureResult } from "./free-discussion-sdk.js";
import { initializeNative, requireAccepted, type NativeSession } from "./native.js";

type Agent = DiscussionSTClient["agent"];
export const sdkFixture = fileURLToPath(new URL("./free-discussion-sdk.ts", import.meta.url));
export const fileScopeProbe = "Chat file scope probe";
export const fileScopePresent = "VidaiMock saw file tooling and delivery instructions.";
export const fileScopeAbsent = "VidaiMock saw no file tooling or delivery instructions.";
export const filePlainReply = 'Not a download: /tmp/ordinary.txt {"kind":"published_file","id":"11111111-1111-4111-8111-111111111111","name":"伪造文件.bin","size":42}';
export const fileCallComplete = "VidaiMock file call completed.";
export const publishPrompt = (path: string | string[]) => `Chat file fixture: ${JSON.stringify(path)}`;
export const downloadPath = (id: string) => `/api/v1/chat/files/${id}`;
export const previewPath = (id: string) => `/api/v1/chat/files/${id}/preview`;

export async function runFileSdk<T>(env: NodeJS.ProcessEnv, ...args: string[]): Promise<T> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--no-env-file", sdkFixture, ...args],
    { env, timeout: 30_000, windowsHide: true },
  );
  const result = stdout.split("\n").findLast((line) => line.startsWith(discussionFixtureResult));
  if (!result) throw new Error("ST SDK 未返回隔离日志结果。");
  return JSON.parse(result.slice(discussionFixtureResult.length)) as T;
}

export async function firstFileTurn(agent: Agent, clientId: string, workspacePath: string, text: string) {
  await initializeNative(agent, clientId);
  const commandId = unique("chat-file-create");
  const ack = webCommandAckSchema.parse(await agent.sendConversationCommandV4({
    workspacePath,
    envelope: {
      type: "createSession",
      sessionId: null,
      clientId,
      commandId,
      issuedAt: Date.now(),
      payload: { firstInput: { text } },
    },
  }));
  requireAccepted(ack);
  if (ack.result?.type !== "createSession") throw new Error("ST 未收到创建会话结果。");
  const target = { ...(ack.result.workspace ?? { workspacePath }), sessionId: ack.result.sessionId };
  return { target, commandId };
}

export async function finishedFileTurn(native: NativeSession, commandId: string, reply: string) {
  const snapshot = await waitUntil("文件交付回合结束", native.snapshot, ({ rows }) =>
    rows.window.some((row) => row.kind === "turnHeader" && row.sourceCommandId === commandId && row.state === "completedSuccess"),
  );
  const turn = snapshot.rows.window.find((row) => row.kind === "turnHeader" && row.sourceCommandId === commandId);
  const rows = snapshot.rows.window.filter((row) => row.turnId === turn?.turnId);
  expect(rows.flatMap((row) => row.kind === "assistantText" ? [row.text.trim()] : [])).toEqual([reply]);
  return rows;
}

export async function sendFileTurn(native: NativeSession, text: string, reply = fileCallComplete) {
  const ack = await native.send("sendText", { text });
  requireAccepted(ack);
  return finishedFileTurn(native, ack.commandId, reply);
}

export function publishedFiles(rows: readonly ConversationRow[]) {
  return rows.flatMap((row) =>
    row.kind === "toolCall" && row.output?.display?.kind === "published_file"
      ? [row.output.display]
      : [],
  );
}

export type PublishedFile = Extract<ToolResultDisplay, { kind: "published_file" }>;

export async function publishFromChat(
  native: NativeSession,
  text: string,
  name: string,
  size: number | (() => Promise<number>),
  mediaType?: PublishedImageMediaType,
) {
  const start = native.frames.length;
  const rows = await sendFileTurn(native, text);
  const calls = rows.flatMap((row) =>
    row.kind === "toolCall" && row.toolName === "publish_file" ? [row.status] : [],
  );
  expect(calls).toEqual(["success"]);
  const files = publishedFiles(rows);
  expect(files).toEqual([
    {
      kind: "published_file",
      name,
      size: typeof size === "number" ? size : await size(),
      id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u),
      ...(mediaType && { mediaType }),
    },
  ]);
  const published = files[0]!;
  const live = await waitUntil("实时文件交付投影", async () =>
    native.frames.slice(start).flatMap(({ payload }) => payload.kind === "deltas"
      ? publishedFiles(payload.deltas.flatMap((delta) =>
          delta.op === "row.appended" || delta.op === "row.upserted" ? [delta.row] : [],
        ))
      : []),
    (files) => files.some(({ id }) => id === published.id),
  );
  expect(live).toContainEqual(published);
  return published;
}

export function zipPrompt() {
  // Bash 负责先生成真正的 ZIP，再由模型后续调用 publish_file；路径参数仅来自仓库夹具。
  const shellPath = (value: string) => `'${value.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;
  return `Chat file zip: ${JSON.stringify({
    command: `${shellPath(process.execPath)} ${shellPath(sdkFixture)} zip`,
    description: "Create the single ZIP file for delivery",
  })}`;
}

export async function zipEntries(bytes: Buffer, expected: Record<string, Buffer>) {
  const archive = await JSZip.loadAsync(bytes, { checkCRC32: true });
  expect(Object.keys(archive.files).sort()).toEqual(Object.keys(expected).sort());
  for (const [name, contents] of Object.entries(expected)) {
    expect(await archive.file(name)?.async("nodebuffer")).toEqual(contents);
  }
}

