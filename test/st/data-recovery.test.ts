import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandAck } from "@zcode/shared/zcode-protocol-v4";
import { expect, it } from "bun:test";
import { backupInstance, restoreInstance } from "../../packages/server/src/production/maintenance/index.js";
import { connectDiscussionST, unique, waitUntil } from "./client.js";
import { filePlainReply, finishedFileTurn, firstFileTurn, sdkFixture } from "./chat-file-fixture.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { initializeNative, openNativeSession, requireAccepted } from "./native.js";
import { seedAnonymousAllowlist } from "../anonymous-allowlist.js";

async function startWorkbench(root: string, port: number, staticRoot: string, sdkEnv: NodeJS.ProcessEnv) {
  const args = JSON.stringify(["--root", root]);
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    import { startAIReqProduction } from "./packages/server/src/production/aireq-host.ts";
    import { loadOmpSdk } from "./packages/server/src/production/load-sdk.ts";
    const host = await startAIReqProduction({ args: ${args}, staticRoot: ${JSON.stringify(staticRoot)},
      singlePort: true, sdk: loadOmpSdk });
    if (!host) throw new Error("Missing AIReq host");
    await Bun.stdin.text();
    await host.stop();
    // The SDK lease daemon belongs to the shared ST fixture, not to this stopped host.
    process.exit(0);
  `], { env: sdkEnv, stdin: "pipe", stdout: "ignore", stderr: "pipe" });
  const stderr = new Response(child.stderr).text();
  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitUntil("isolated AIReq listens", async () => {
      if (child.exitCode !== null) throw new Error(`AIReq exited ${child.exitCode}: ${await stderr}`);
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
        if (code !== 0) throw new Error(`AIReq did not stop cleanly (${code}): ${await stderr}`);
      } finally { timeout.removeEventListener("abort", terminate); }
    },
  };
}

it.each([
  "restore in place",
  "restore to another root",
  "move the stopped root",
] as const)("%s: reopens AIReq free discussion and attachments", async (operation) => {
  await withManagedStSessionHost("red", sdkFixture, async ({ root, workspace, sdkEnv }) => {
    const source = join(root, "aireq-source");
    const alternate = join(root, "aireq-alternate");
    const web = join(root, "offline-web");
    const externalHistoryRoot = sdkEnv.OMP_CONFIG_ROOT!;
    const externalMarker = join(externalHistoryRoot, "entire-omp-root-must-not-be-copied.txt");
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = listener.port;
    listener.stop();
    seedAnonymousAllowlist(join(source, "red"));
    await mkdir(web);
    await writeFile(join(web, "index.html"), "<!doctype html><title>Data recovery ST</title>");
    await writeFile(externalMarker, "OMP environment outside the product root");
    await writeFile(join(source, "aireq.yaml"), JSON.stringify({
      zone: "red",
      host: "127.0.0.1",
      // Windows 离线红区属于家庭部署，不能使用仅 Linux 支持的公司红区配置。
      ...(process.platform === "win32"
        ? { mode: "home", redApiPort: port, redWorkspace: workspace }
        : { mode: "company", apiPort: port, workspace }),
      profile: "glm",
      computer: false,
    }));
    const payload = Buffer.from("维护验收附件：中文与真实字节。", "utf8");
    const fileName = "recovery.md";
    const text = "Chat file plain text";
    const logPath = (path: string) => join(path, "red", "logs", "info_aireq.log");
    const original = await startWorkbench(source, port, web, sdkEnv);
    let saved: {
      target: { sessionId: string; workspacePath: string; workspaceIdentity?: string };
      ref: string;
      clientId: string;
      ack: CommandAck;
    };
    try {
      const client = await connectDiscussionST(original.origin, "s00000001");
      try {
        const { agent } = client;
        const { target, commandId } = await firstFileTurn(agent, client.clientId, ".", text);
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
          saved = { target, ref, clientId: client.clientId, ack };
        } finally { await native.close(); }
      } finally { await client.close(); }
    } finally { await original.stop(); }

    await expect(lstat(join(source, "backups"))).rejects.toMatchObject({ code: "ENOENT" });
    const { path: snapshot } = await backupInstance(
      { product: "aireq", zone: "red", productRoot: source },
      { output: join(root, "explicit-backup") },
    );
    const inventory = JSON.parse(await readFile(join(snapshot, "manifest.json"), "utf8")) as {
      files: { path: string }[];
    };
    const archived = inventory.files.map(({ path }) => path);
    expect(archived).toContain("red/aireq.sqlite");
    const journals = archived.filter((path) => /^red\/omp-sessions\/discussion\/[^/]+\.jsonl$/.test(path));
    expect(journals).toHaveLength(1);
    expect(archived).not.toContainEqual(expect.stringMatching(/entire-omp-root|info_aireq/));
    const initialLog = await stat(logPath(source));
    if (operation === "move the stopped root") await cp(source, alternate, { recursive: true });
    const retired = join(root, "retired-original");
    await rename(source, retired);

    async function verify(productRoot: string) {
      const host = await startWorkbench(productRoot, port, web, sdkEnv);
      try {
        const client = await connectDiscussionST(host.origin, "s00000001", saved.clientId);
        try {
          const { agent } = client;
          await initializeNative(agent, client.clientId);
          const current = (await agent.listRecentChatSessions()).flatMap(({ sessions }) => sessions)
            .find(({ sessionId }) => sessionId === saved.target.sessionId);
          if (!current) throw new Error("恢复后未找到原自由讨论会话");
          expect(current.workspacePath).toBe(join(productRoot, "red", "discussion"));
          if (productRoot !== source)
            await expect(agent.subscribeConversationV4(saved.target)).rejects.toThrow();
          const history = await openNativeSession(agent, client.clientId, current.sessionId, current);
          try {
            const { rows } = await history.snapshot();
            expect(rows.window.filter((row) => row.kind === "userInput")).toEqual([
              expect.objectContaining({ text }),
              expect.objectContaining({ text, attachments: [expect.objectContaining({ ref: saved.ref, fileName })] }),
            ]);
            expect(rows.window.filter((row) => row.kind === "turnHeader")).toHaveLength(2);
            const result = await agent.attachmentReadV4({ ...history.workspace,
              sessionId: current.sessionId, ref: saved.ref, offset: 0, limit: payload.length });
            expect(Buffer.from(result.dataBase64, "base64")).toEqual(payload);
            const key = { sessionId: current.sessionId, commandId: saved.ack.commandId };
            expect(await agent.queryConversationCommandsV4({ ...history.workspace, commands: [key] }))
              .toEqual({ results: [{ key, result: saved.ack }] });
            const journalPath = join(productRoot, journals[0]!);
            const before = await stat(journalPath);
            const continued = await history.send("sendText", { text });
            requireAccepted(continued);
            await finishedFileTurn(history, continued.commandId, filePlainReply);
            expect((await stat(journalPath)).size).toBeGreaterThan(before.size);
          } finally { await history.close(); }
        } finally { await client.close(); }
      } finally { await host.stop(); }
    }

    const destination = operation === "restore in place" ? source : alternate;
    if (operation !== "move the stopped root") {
      await restoreInstance(
        { product: "aireq", zone: "red", productRoot: destination },
        { input: snapshot, confirm: false },
      );
    }
    await verify(destination);
    if (operation === "move the stopped root")
      expect((await stat(logPath(destination))).size).toBeGreaterThan(initialLog.size);
    expect((await stat(logPath(retired))).size).toBe(initialLog.size);
    expect(await readFile(logPath(destination), "utf8")).toContain("Web 服务已启动");
    expect(await readFile(externalMarker, "utf8")).toBe("OMP environment outside the product root");
  });
});
