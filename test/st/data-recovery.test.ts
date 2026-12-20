import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { backupInstance, restoreInstance } from "../../packages/server/src/production/maintenance/index.js";
import { connectChatST, unique, waitUntil } from "./client.js";
import { filePlainReply, finishedFileTurn, firstFileTurn, sdkFixture } from "./chat-file-fixture.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { initializeNative, openNativeSession, requireAccepted } from "./native.js";

async function startChat(root: string, port: number, staticRoot: string, sdkEnv: NodeJS.ProcessEnv) {
  const args = JSON.stringify(["--root", root]);
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    import { startChatProduction } from "./packages/server/src/production/chat-host.ts";
    import { loadOmpSdk } from "./packages/server/src/production/load-sdk.ts";
    const host = await startChatProduction({ args: ${args}, staticRoot: ${JSON.stringify(staticRoot)},
      singlePort: true, sdk: loadOmpSdk });
    if (!host) throw new Error("Missing Chat host");
    await Bun.stdin.text();
    await host.stop();
    // The SDK lease daemon belongs to the shared ST fixture, not to this stopped host.
    process.exit(0);
  `], { env: sdkEnv, stdin: "pipe", stdout: "ignore", stderr: "pipe" });
  const stderr = new Response(child.stderr).text();
  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitUntil("isolated OMP Chat listens", async () => {
      if (child.exitCode !== null) throw new Error(`OMP Chat exited ${child.exitCode}: ${await stderr}`);
      return fetch(`${origin}/api/v1/client/configs`).then((reply) => reply.ok, () => false);
    }, Boolean, 20_000);
  } catch (error) {
    child.kill();
    await child.exited;
    throw error;
  }
  return {
    origin,
    async stop() {
      child.stdin.end();
      const timeout = AbortSignal.timeout(8_000);
      const terminate = () => child.kill();
      timeout.addEventListener("abort", terminate, { once: true });
      try {
        const code = await child.exited;
        if (code !== 0) throw new Error(`OMP Chat did not stop cleanly (${code}): ${await stderr}`);
      } finally { timeout.removeEventListener("abort", terminate); }
    },
  };
}

it("reopens Chat history and attachments after moving and restoring only its product data", async () => {
  await withManagedStSessionHost("omp-chat", sdkFixture, async ({ root, workspace, sdkEnv }) => {
    const source = join(root, "personal");
    const moved = join(root, "moved");
    const restored = join(root, "restored");
    const web = join(root, "offline-web");
    const externalHistoryRoot = sdkEnv.OMP_CONFIG_ROOT!;
    const externalMarker = join(externalHistoryRoot, "entire-omp-root-must-not-be-copied.txt");
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = listener.port;
    listener.stop();
    await mkdir(source);
    await mkdir(web);
    await writeFile(join(web, "index.html"), "<!doctype html><title>Data recovery ST</title>");
    await writeFile(externalMarker, "OMP environment outside the product root");
    await writeFile(join(source, "omp-chat.yaml"), `product: omp-chat\nhost: 127.0.0.1\napiPort: ${port}\nprofile: glm\nworkspace: ${JSON.stringify(workspace)}\n`);
    const payload = Buffer.from("维护验收附件：中文与真实字节。", "utf8");
    const fileName = "recovery.md";
    const text = "Chat file plain text";
    const logPath = (path: string) => join(path, "logs", "info_omp-chat.log");
    const original = await startChat(source, port, web, sdkEnv);
    let saved: { sessionId: string; workspacePath: string; workspaceIdentity?: string; ref: string; clientId: string };
    try {
      const client = await connectChatST(undefined, original.origin);
      try {
        const { zcodeAgentService: agent } = client.services;
        const { target, commandId } = await firstFileTurn(agent, client.clientId, workspace, text);
        const native = await openNativeSession(agent, client.clientId, target.sessionId, target);
        try {
          await finishedFileTurn(native, commandId, filePlainReply);
          const uploadId = unique("recovery-attachment");
          const upload = { ...native.workspace, sessionId: target.sessionId, uploadId };
          await agent.attachmentBeginV4({ ...upload, fileName, mime: "text/markdown",
            totalBytes: payload.length, totalChunks: 1,
            checksum: `sha256:${createHash("sha256").update(payload).digest("hex")}` });
          await agent.attachmentChunkV4({ ...upload, chunkIndex: 0, dataBase64: payload.toString("base64") });
          const { ref } = await agent.attachmentCommitV4(upload);
          const ack = await native.send("sendText", {
            text, attachments: [{ ref, fileName, mime: "text/markdown", bytes: payload.length }],
          });
          requireAccepted(ack);
          await waitUntil("attachment adopted and turn ends", native.snapshot, ({ rows }) => rows.window.some(
            (row) => row.kind === "turnHeader" && row.sourceCommandId === ack.commandId && row.state === "completedSuccess",
          ));
          saved = { ...target, ref, clientId: client.clientId };
        } finally { await native.close(); }
      } finally { await client.close(); }
    } finally { await original.stop(); }

    await expect(lstat(join(source, "backups"))).rejects.toMatchObject({ code: "ENOENT" });
    const { path: snapshot } = await backupInstance({ product: "omp-chat", productRoot: source }, { output: join(root, "explicit-backup") });
    const inventory = await readFile(join(snapshot, "manifest.json"), "utf8");
    expect(inventory).toContain("omp-chat.sqlite");
    expect(inventory).not.toMatch(/entire-omp-root|omp-sessions|info_omp-chat/);
    const initialLog = await stat(logPath(source));
    await cp(source, moved, { recursive: true });
    const retired = join(root, "retired-original");
    await rename(source, retired);

    async function verify(productRoot: string) {
      const host = await startChat(productRoot, port, web, sdkEnv);
      try {
        const client = await connectChatST(saved.clientId, host.origin);
        try {
          const { zcodeAgentService: agent } = client.services;
          await initializeNative(agent, client.clientId);
          const history = await openNativeSession(agent, client.clientId, saved.sessionId, saved);
          try {
            const { rows } = await history.snapshot();
            expect(rows.window.filter((row) => row.kind === "userInput")).toEqual([
              expect.objectContaining({ text }),
              expect.objectContaining({ text, attachments: [expect.objectContaining({ ref: saved.ref, fileName })] }),
            ]);
            expect(rows.window.filter((row) => row.kind === "turnHeader")).toHaveLength(2);
            const result = await agent.attachmentReadV4({ ...history.workspace,
              sessionId: saved.sessionId, ref: saved.ref, offset: 0, limit: payload.length });
            expect(Buffer.from(result.dataBase64, "base64")).toEqual(payload);
          } finally { await history.close(); }
        } finally { await client.close(); }
      } finally { await host.stop(); }
    }

    await verify(moved);
    expect((await stat(logPath(moved))).size).toBeGreaterThan(initialLog.size);
    expect((await stat(logPath(retired))).size).toBe(initialLog.size);
    await restoreInstance({ product: "omp-chat", productRoot: restored }, { input: snapshot, confirm: false });
    await verify(restored);
    expect(await readFile(logPath(restored), "utf8")).toContain("Web 服务已启动");
    expect(await readFile(externalMarker, "utf8")).toBe("OMP environment outside the product root");
  });
});
