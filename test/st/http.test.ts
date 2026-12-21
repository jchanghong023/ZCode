import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { Database } from "bun:sqlite";
import { v4ConversationRowsRangeResultSchema } from "@zcode/shared/zcode-protocol-v4";
import { describe, expect, it } from "vitest";
import { connectWebSocketChannel } from "@zcode/client";
import {
  IFileService,
  IModelSelectionService,
  IProjectService,
  IZCodeAgentService,
  ServiceCollection,
  type WebFileService,
  type WebProjectService,
} from "@zcode/services";
import type { WebModelSelectionService } from "@zcode/services/model-selection";
import { createAIReqHttpServer } from "../../packages/server/src/aireq/http.js";
import { createChatHttpServer } from "../../packages/server/src/chat/http.js";
import { startServiceLogs } from "../../packages/server/src/production/service-logs.js";
import {
  downloadPath,
  filePlainReply,
  fileScopePresent,
  fileScopeProbe,
  finishedFileTurn,
  firstFileTurn,
  previewPath,
  publishFromChat,
  publishPrompt,
  publishedFiles,
  runFileSdk,
  sdkFixture,
  sendFileTurn,
  zipEntries,
  zipPrompt,
  type PublishedFile,
} from "./chat-file-fixture.js";
import { connectChatST, connectDiscussionST, stFetch, unique, wsUrl } from "./client.js";
import { config, requireChatOrigin, requireRedOrigin } from "./config.js";
import { discussionFixtureResult, type DiscussionJournal } from "./free-discussion-sdk.js";
import { childExitCode, stopManagedChild, withManagedStSessionHost } from "./launcher/backend.js";
import { initializeNative, openNativeSession, requireAccepted, type NativeSession } from "./native.js";

const alternateHeaders = {
  Host: "chat-endpoint.example.invalid:9443",
  Origin: "https://chat-client.example.invalid:8443",
};
// ST 由 Bun 执行；DOM 类型只声明浏览器的 WebSocket 构造参数。
const BunWebSocket = WebSocket as typeof WebSocket & {
  new (url: URL, options: Bun.WebSocketOptions): WebSocket;
};

function expectSafeError(body: string): void {
  expect(body).not.toMatch(/\bat\s+\S+\s*\([^\n]+:\d+:\d+\)|"stack"\s*:/u);
  expect(body).not.toContain("node_modules/");
}

function fetchFile(origin: string, id: string) {
  return fetch(new URL(downloadPath(id), origin), {
    signal: AbortSignal.timeout(config.timeoutMs),
    redirect: "error",
  });
}

async function expectDownload(origin: string, file: PublishedFile, expected: Buffer) {
  const response = await fetchFile(origin, file.id);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("content-length")).toBe(String(expected.length));
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const disposition = response.headers.get("content-disposition");
  expect(disposition).toMatch(/^attachment;/u);
  const encoded = /filename\*=UTF-8''([^;]+)/iu.exec(disposition ?? "")?.[1];
  expect(decodeURIComponent(encoded ?? "")).toBe(file.name);
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(bytes).toEqual(expected);
  return bytes;
}

function fetchPreview(origin: string, id: string) {
  return fetch(new URL(previewPath(id), origin), {
    signal: AbortSignal.timeout(config.timeoutMs),
    redirect: "error",
  });
}

async function expectPreview(origin: string, file: PublishedFile, expected: Buffer) {
  const response = await fetchPreview(origin, file.id);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(file.mediaType);
  expect(response.headers.get("content-length")).toBe(String(expected.length));
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const disposition = response.headers.get("content-disposition");
  expect(disposition).toMatch(/^inline;/u);
  const encoded = /filename\*=UTF-8''([^;]+)/iu.exec(disposition ?? "")?.[1];
  expect(decodeURIComponent(encoded ?? "")).toBe(file.name);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(expected);
}

async function expectPreviewUnavailable(origin: string, id: string) {
  const response = await fetchPreview(origin, id);
  expect(response.status).toBe(404);
  expect(response.headers.get("content-disposition")).toBeNull();
  const body = await response.text();
  expect(body).toContain("文件不存在或已不可用");
  expect(body).not.toMatch(/<!doctype html|<html/iu);
}

async function expectUnavailable(origin: string, id: string, source: string, missing = true) {
  const response = await fetchFile(origin, id);
  if (missing) expect(response.status).toBe(404);
  else {
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  }
  expect(response.headers.get("content-disposition")).toBeNull();
  const body = await response.text();
  expect(body).not.toMatch(/<!doctype html|<html/iu);
  expect(body).not.toContain(source);
  if (missing) expect(body).toMatch(/不存在|不可用/u);
  expectSafeError(body);
}

async function expectPublishFailure(native: NativeSession, path: string | string[], reason: RegExp) {
  const rows = await sendFileTurn(native, publishPrompt(path));
  expect(publishedFiles(rows)).toEqual([]);
  expect(rows.filter((row) => row.kind === "toolCall" && row.toolName === "publish_file")).toEqual([
    expect.objectContaining({
      status: "error",
      error: expect.objectContaining({ message: expect.stringMatching(reason) }),
    }),
  ]);
}

async function withUnreadableFile(file: string, run: () => Promise<void>) {
  if (process.platform === "win32") {
    // chmod 不改变 Windows 的读取权限；只对本轮新建文件拒绝当前 SID 读取。
    const execute = promisify(execFile);
    const options = { timeout: 5_000, windowsHide: true };
    const { stdout } = await execute("whoami.exe", ["/user", "/fo", "csv", "/nh"], options);
    const sid = stdout.match(/S-1-(?:\d+-)*\d+/u)?.[0];
    if (!sid) throw new Error("ST 未能读取当前 Windows SID。");
    await execute("icacls.exe", [file, "/deny", `*${sid}:(R)`], options);
    try {
      await run();
    } finally {
      await execute("icacls.exe", [file, "/remove:d", `*${sid}`], options);
    }
  } else if (process.getuid?.() !== 0) {
    await chmod(file, 0);
    try {
      await run();
    } finally {
      await chmod(file, 0o600);
    }
  }
}

async function withTuiLease(
  env: NodeJS.ProcessEnv,
  workspace: string,
  journal: DiscussionJournal,
  run: () => Promise<void>,
) {
  const lease = spawn(process.execPath, [
    "--no-env-file", sdkFixture, "lease", workspace, journal.file, "终端继续写入普通内容",
  ], {
    env, detached: process.platform !== "win32", windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = childExitCode(lease);
  const lines = createInterface({ input: lease.stdout });
  const ready = Promise.withResolvers<void>();
  lines.on("line", (line) => {
    if (line.startsWith(discussionFixtureResult)) ready.resolve();
  });
  // 超时仅约束失败路径；正常路径由 SDK 实际获得租约的回执推进。
  const timer = setTimeout(() => ready.reject(new Error("ST TUI 未取得会话租约。")), 10_000);
  void exited.then(
    (code) => ready.reject(new Error(`ST TUI 未进入占用状态：${code}`)),
    ready.reject,
  );
  try {
    await ready.promise;
    await run();
    lease.stdin.end();
    expect(await exited).toBe(0);
  } finally {
    clearTimeout(timer);
    lines.close();
    await stopManagedChild(lease, exited);
  }
}

describe("ST public HTTP contract", () => {
  it("records transport failures through default service logs without changing public replies", async () => {
    const root = await mkdtemp(join(tmpdir(), "aireq-transport-"));
    const lifetime = new AbortController();
    const privatePath = "synthetic-private-rpc-path";
    const privateReason = "synthetic-private-close-reason";
    const privateTelemetry = "synthetic-private-telemetry";
    const unlisted = "q99999999";
    const clientId = crypto.randomUUID();
    const normalClientId = crypto.randomUUID();
    const pageId = crypto.randomUUID();
    let stopLogs = startServiceLogs(root);
    let stopServer: (() => Promise<void>) | undefined;
    try {
      const chat = new ServiceCollection()
        .register<Partial<IZCodeAgentService>>(IZCodeAgentService, {})
        .register<Partial<WebFileService>>(IFileService, {})
        .register<Partial<WebModelSelectionService>>(IModelSelectionService, {})
        .register<Pick<WebProjectService, "readTree">>(IProjectService, {
          async readTree() {
            await readFile(join(root, privatePath));
            return { projects: [], tasks: [] };
          },
        });
      const server = createAIReqHttpServer(new ServiceCollection(), {
        port: 0,
        discussionServices: new ServiceCollection(),
        discussionDirectory: root,
        downloadPublishedFile: async () => undefined,
        previewPublishedFile: async () => undefined,
      });
      stopServer = async () => { await server.stop(true); };
      const personal = createChatHttpServer(chat, {
        port: 0,
        downloadPublishedFile: async () => undefined,
        previewPublishedFile: async () => undefined,
      });
      stopServer = async () => { await Promise.all([server.stop(true), personal.stop(true)]); };
      const chatUrl = new URL(`/ws/chat?clientId=${clientId}`, personal.url);
      chatUrl.protocol = "ws:";
      const deniedUrl = new URL(`/ws?employeeId=${unlisted}&clientId=${clientId}&pageId=${pageId}`, server.url);
      const denied = await fetch(deniedUrl, {
        // 和 WebSocket 握手一样走准入；未升级时仍可断言原始 HTTP 回包。
        headers: { Upgrade: "websocket", Connection: "Upgrade" },
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({
        error: { code: "NOT_ALLOWLISTED", message: "当前账号未加入系统白名单。" },
      });

      const socketClose = (url: URL, onOpen?: (socket: WebSocket) => void) => {
        const { promise, resolve, reject } = Promise.withResolvers<CloseEvent>();
        const socket = new WebSocket(url);
        // 只为网络测试设置失败截止期，成功仍由真实的 close 事件推动。
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error("ST 连接关闭超时"));
        }, 4000);
        socket.addEventListener("open", () => onOpen?.(socket), { once: true });
        socket.addEventListener("close", (event) => {
          clearTimeout(timer);
          resolve(event);
        }, { once: true });
        return promise;
      };

      const setupUrl = new URL(wsUrl({ employeeId: "g00000000", clientId }, pageId, server.url.origin));
      expect((await socketClose(setupUrl)).code).toBe(1011);

      let openChatSocket: WebSocket | undefined;
      const channelClient = await connectWebSocketChannel(chatUrl.href, {
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(4000)]),
        onOpenSocket(socket) { openChatSocket = socket; },
      });
      const projects = channelClient.getChannel(IProjectService.channelName);
      await expect(projects.call("readTree")).rejects.toMatchObject({
        code: "ENOENT",
        message: "请求未能完成，请稍后重试。",
      });
      await expect(projects.call("resolveSessionDirectories", [{ workspacePath: ".", taskId: "test" }])).rejects.toMatchObject({
        code: "UNSUPPORTED_OPERATION",
        message: "此操作暂不可用。",
      });
      const rpcSocket = openChatSocket!;
      const closedChat = Promise.withResolvers<void>();
      rpcSocket.addEventListener("close", () => closedChat.resolve(), { once: true });
      rpcSocket.close(4001, privateReason);
      await closedChat.promise;

      // 真实二进制传输，完整外层帧携带不能解码的 RPC 类型标记。
      const malformed = new Uint8Array(14);
      malformed[0] = 1;
      malformed[12] = 1;
      malformed[13] = 0xff;
      await socketClose(chatUrl, (socket) => socket.send(malformed));
      const normalUrl = new URL(chatUrl);
      normalUrl.searchParams.set("clientId", normalClientId);
      expect((await socketClose(normalUrl, (socket) => socket.close(1000))).code).toBe(1000);
      await socketClose(normalUrl, (socket) => socket.close());

      const telemetry = (properties: Record<string, string>) =>
        fetch(new URL("/api/v1/telemetry/events", server.url), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "arms",
            payload: { name: "web_connection_diagnostic", group: "web", properties },
          }),
        });
      const diagnostic = { surface: "aireq", phase: "initial", status: "failed", pageId, clientId };
      for (const properties of [
        { ...diagnostic, version: "1.2.3", message: privateTelemetry },
        { ...diagnostic, version: "2.0.0" },
        { ...diagnostic, phase: "reconnect", status: privateTelemetry },
        { ...diagnostic, phase: "close", status: "abnormal", closeCode: "other", version: privateTelemetry },
      ]) {
        const response = await telemetry(properties);
        expect(response.status).toBe(202);
        expect(await response.text()).toBe("");
      }

      await stopServer();
      stopServer = undefined;
      stopLogs?.();
      stopLogs = undefined;
      const logs = join(root, "logs");
      const [warn, error, info] = await Promise.all([
        readFile(join(logs, "warn_aireq.log"), "utf8"),
        readFile(join(logs, "error_aireq.log"), "utf8"),
        readFile(join(logs, "info_aireq.log"), "utf8"),
      ]);
      const all = `${warn}\n${error}\n${info}`;
      expect(warn).toMatch(/stage: 'admission'.*reason: 'not_allowlisted'.*status: 403/);
      expect(error).toMatch(/stage: 'setup'.*reason: 'service_not_registered'/);
      const rpc = error.split("\n").find((line) => line.includes("member: 'readTree'"));
      expect(rpc).toContain(`clientId: '${clientId}'`);
      expect(rpc).toMatch(/connectionId: 'web-ws-[\da-f-]+'.*stage: 'call'.*requestId: \d+/);
      expect(rpc).toMatch(/code: 'ENOENT'.*reason: 'not-found'/);
      const connectionId = /connectionId: '([^']+)'/.exec(rpc ?? "")?.[1];
      expect(connectionId).toBeDefined();
      expect(warn.split("\n").find((line) => line.includes("closeCode: 4001"))).toContain(connectionId);
      expect(warn).toContain("invalid_rpc_frame");
      const reports = warn.split("\n").filter((line) => line.includes("Browser connection diagnostic"));
      expect(reports).toHaveLength(2);
      expect(reports[0]).toContain(`pageId: '${pageId}'`);
      expect(reports[0]).toContain("browserVersion: '1.2.3'");
      expect(reports[1]).toMatch(/phase: 'close'.*closeCode: 'other'/);
      for (const value of [privatePath, privateReason, privateTelemetry, unlisted, normalClientId, "UNSUPPORTED_OPERATION"])
        expect(all).not.toContain(value);
    } finally {
      lifetime.abort();
      try {
        await stopServer?.();
      } finally {
        stopLogs?.();
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("downloads immutable Chat releases through direct, proxied and offline HTTP, until deletion", async () => {
    await withManagedStSessionHost("omp-chat", sdkFixture, async ({ workspace, dataRoot, sdkEnv, stop, restart }) => {
      const name = "版本 data.bin";
      const source = join(workspace, name);
      const emptyName = "empty.txt";
      const empty = Buffer.alloc(0);
      const original = Buffer.from([0, 255, 10, 128, 0, 216]);
      const changed = Buffer.from("新版\n", "utf8");
      const imageName = "图表 预览.png";
      const imageBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      const storage = join(dataRoot, "published-files");
      const zipPath = join(workspace, "bundle.zip");
      const title = "Chat file plain text";
      const setup = {};

      await Promise.all([
        writeFile(source, original),
        writeFile(join(workspace, emptyName), empty),
        writeFile(join(workspace, imageName), imageBytes),
      ]);
      const [journal] = await runFileSdk<DiscussionJournal[]>(sdkEnv, "seed", workspace, title);
      const clients: { close(): Promise<void> }[] = [];
      const sessions: NativeSession[] = [];
      const close = async () => {
        try {
          await Promise.all(sessions.splice(0).map((native) => native.close()));
        } finally {
          await Promise.all(clients.splice(0).map((client) => client.close()));
        }
      };
      async function chatAt(origin: string) {
        const client = await connectChatST(undefined, origin);
        clients.push(client);
        const agent = client.services.zcodeAgentService;
        await initializeNative(agent, client.clientId);
        return { agent, clientId: client.clientId };
      }
      async function freeAt() {
        const client = await connectDiscussionST(config.baseUrl, "s00000001");
        clients.push(client);
        return client;
      }
      type Target = NativeSession["workspace"] & { sessionId: string };
      const open = async (
        { agent, clientId }: Awaited<ReturnType<typeof chatAt>>,
        target: Target,
      ) => {
        const session = await openNativeSession(agent, clientId, target.sessionId, target);
        sessions.push(session);
        return session;
      };
      try {
        const direct = (await restart(setup)).origin;
        const chat = await chatAt(direct);
        const target = (await chat.agent.listRecentChatSessions())
          .flatMap(({ sessions }) => sessions).find((session) => session.title === title);
        if (!target) throw new Error("ST 未找到旧 OMP TUI 会话。");
        const oldChat = await open(chat, target);
        const oldRows = (await oldChat.snapshot()).rows.window;
        expect(oldRows).toContainEqual(expect.objectContaining({ kind: "userInput", text: title }));
        expect(oldRows).toContainEqual(expect.objectContaining({
          kind: "assistantText",
          text: expect.stringContaining(filePlainReply),
        }));
        expect(publishedFiles(oldRows)).toEqual([]);
        expect(publishedFiles(await sendFileTurn(oldChat, fileScopeProbe, fileScopePresent))).toEqual([]);
        await writeFile(storage, "普通文件阻止创建发布目录");
        await expectPublishFailure(oldChat, name, /无法保存文件副本/u);
        await rm(storage);
        const first = await publishFromChat(oldChat, publishPrompt(name), name, original.length);
        const zero = await publishFromChat(oldChat, publishPrompt(emptyName), emptyName, 0);
        await writeFile(source, changed);
        const second = await publishFromChat(oldChat, publishPrompt(name), name, changed.length);
        expect(second.id).not.toBe(first.id);
        const bundle = await publishFromChat(oldChat, zipPrompt(), "bundle.zip", async () => (await stat(zipPath)).size);
        const zip = await readFile(zipPath);
        await zipEntries(await expectDownload(direct, bundle, zip), { [name]: changed, [emptyName]: empty });
        const chart = await publishFromChat(
          oldChat,
          publishPrompt(imageName),
          imageName,
          imageBytes.length,
          "image/png",
        );
        expect(chart.mediaType).toBe("image/png");
        await expectPreview(direct, chart, imageBytes);
        const textPreview = await fetchPreview(direct, first.id);
        expect(textPreview.status).toBe(415);
        expect(textPreview.headers.get("content-disposition")).toBeNull();
        expect(textPreview.headers.get("content-type")).toBe("text/plain; charset=utf-8");
        expect(await textPreview.text()).toBe("该文件不能作为图片预览，仍可下载原文件。");
        const invalidPreview = await fetch(new URL(`${previewPath(chart.id)}?x=1`, direct));
        expect(invalidPreview.status).toBe(400);
        expect(await invalidPreview.text()).toBe("预览地址无效。");

        const ownNew = await firstFileTurn(chat.agent, chat.clientId, workspace, fileScopeProbe);
        const keepChat = await open(chat, ownNew.target);
        await finishedFileTurn(keepChat, ownNew.commandId, fileScopePresent);
        const kept = await publishFromChat(keepChat, publishPrompt(name), name, changed.length);

        const free = await freeAt();
        const freeNew = await firstFileTurn(free.agent, free.clientId, ".", fileScopeProbe);
        const freeSession = await open(free, freeNew.target);
        await finishedFileTurn(freeSession, freeNew.commandId, fileScopePresent);

        const staged = crypto.randomUUID();
        const stagedDir = join(storage, staged);
        await mkdir(stagedDir);
        await writeFile(join(stagedDir, "pending"), original);
        await expectUnavailable(direct, staged, source);
        await writeFile(join(stagedDir, "content"), original);
        await expectUnavailable(direct, staged, source);
        await rm(stagedDir, { recursive: true });

        const removed = [first, zero, second, bundle, chart];
        const versions = [original, empty, changed, zip, imageBytes];
        const ids = removed.map(({ id }) => id);
        const allIds = [...ids, kept.id].sort();
        expect((await readdir(storage)).sort()).toEqual(allIds);

        await expectPublishFailure(oldChat, [name, emptyName], /只接受一个文件路径字符串/u);
        await expectPublishFailure(oldChat, " ", /空|请选择一个文件/u);
        await expectPublishFailure(oldChat, ".", /普通文件/u);
        await expectPublishFailure(oldChat, "no-such-file.bin", /不存在/u);
        const unreadable = "unreadable.bin";
        await writeFile(join(workspace, unreadable), original);
        await withUnreadableFile(join(workspace, unreadable), () =>
          expectPublishFailure(oldChat, unreadable, /无法读取文件/u),
        );
        expect((await readdir(storage)).sort()).toEqual(allIds);
        expect(publishedFiles(await sendFileTurn(oldChat, "Chat file plain text", filePlainReply))).toEqual([]);

        await rm(source);
        await expectDownload(direct, first, original);
        await expectDownload(direct, first, original);
        await expectDownload(direct, second, changed);
        await expectDownload(direct, zero, empty);
        await expectUnavailable(direct, crypto.randomUUID(), source);
        await expectUnavailable(direct, encodeURIComponent(source), source, false);
        await expectUnavailable(direct, `${first.id}%2fcontent`, source, false);
        await expectUnavailable(direct, `${first.id}?path=${encodeURIComponent(source)}`, source, false);
        await expectUnavailable(requireRedOrigin(), first.id, source);
        await expectPreviewUnavailable(requireRedOrigin(), chart.id);

        // 数据库中的发布记录仍在，但内容不存在；绝不能回读工作目录。
        await writeFile(source, changed);
        const firstCopy = join(storage, first.id, "content");
        await rm(firstCopy);
        await expectUnavailable(direct, first.id, source);
        await writeFile(firstCopy, original);

        // 只断开观察，不提交删除。下一台设备仍看到原来四个发布结果和原地址。
        await close();
        const peer = await chatAt(direct);
        const reopened = await open(peer, target);
        const current = (await reopened.snapshot()).rows.window;
        expect(publishedFiles(current)).toEqual(removed);
        const pageTarget = { ...reopened.workspace, sessionId: reopened.sessionId };
        const tail = v4ConversationRowsRangeResultSchema.parse(
          await peer.agent.conversationRowsRangeV4({ ...pageTarget, limit: 4 }),
        );
        expect(tail.hasMore).toBe(true);
        expect(publishedFiles(tail.rows)).toEqual([]);
        const earlier = v4ConversationRowsRangeResultSchema.parse(
          await peer.agent.conversationRowsRangeV4({
            ...pageTarget,
            beforeRowId: tail.rows[0]!.rowId,
            limit: 60,
          }),
        );
        expect(publishedFiles(earlier.rows)).toEqual(removed);
        const revision = (await reopened.snapshot()).revision;
        expect(await reopened.send("deleteSession", {}, { baseRevision: revision - 1 })).toMatchObject({
          status: "rejected", reasonCode: "proto.staleRevision",
        });
        await expectDownload(direct, first, original);

        // 实际的 SDK 原生租约让删除执行失败，且所有发布仍可下载。
        await withTuiLease(sdkEnv, workspace, journal!, async () => {
          const blocked = await reopened.send("deleteSession", {}, {
            baseRevision: (await reopened.snapshot()).revision,
          });
          expect(blocked).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
          expect(blocked.message).toMatch(/占用|不可写/u);
          await Promise.all(removed.map((file, index) => expectDownload(direct, file, versions[index]!)));
          await expectPreview(direct, chart, imageBytes);
        });

        await close();
        const proxy = (await restart(setup, "proxy")).origin;
        await expectDownload(proxy, first, original);
        const offline = (await restart(setup, "offline")).origin;
        expect(await (await fetch(new URL("/", offline))).text()).toContain("ST offline");
        await expectUnavailable(offline, crypto.randomUUID(), source);
        const after = await chatAt(offline);
        const recovered = await open(after, target);
        expect(publishedFiles((await recovered.snapshot()).rows.window)).toEqual(removed);
        const laterFree = await freeAt();
        const resumedFree = await open(laterFree, freeNew.target);
        await sendFileTurn(resumedFree, fileScopeProbe, fileScopePresent);
        await Promise.all(removed.map((file, index) => expectDownload(offline, file, versions[index]!)));
        await expectPreview(offline, chart, imageBytes);
        expect((await readdir(storage)).sort()).toEqual(allIds);

        requireAccepted(await recovered.send("deleteSession", {}, {
          baseRevision: (await recovered.snapshot()).revision,
        }));
        await Promise.all(ids.map((id) => expectUnavailable(offline, id, source)));
        await Promise.all(ids.map((id) => expectPreviewUnavailable(offline, id)));
        expect(await readdir(storage)).toEqual([kept.id]);
        await expectDownload(offline, kept, changed);
        expect(await readFile(source)).toEqual(changed);
        expect(await readFile(zipPath)).toEqual(zip);

        await close();
        await stop();
        const db = new Database(join(dataRoot, "omp-chat.sqlite"), { readonly: true });
        try {
          expect(db.query("SELECT id FROM published_files").all()).toEqual([{ id: kept.id }]);
        } finally {
          db.close();
        }
        const restarted = (await restart(setup)).origin;
        await Promise.all(ids.map((id) => expectUnavailable(restarted, id, source)));
        await Promise.all(ids.map((id) => expectPreviewUnavailable(restarted, id)));
        await expectDownload(restarted, kept, changed);
      } finally {
        await close();
      }
    });
  }, Math.max(120_000, config.timeoutMs));

  it(
    "serves structured non-cacheable configs with a different Host and Origin",
    async () => {
      const response = await stFetch("/api/v1/client/configs", { headers: alternateHeaders });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("cache-control")).toContain("no-store");
      const body = await response.json();
      expect(body).toMatchObject({ code: 0, data: { configs: expect.any(Object) } });
      const feedbackUrl: unknown = body.data.configs.feedbackUrl;
      // 兼容 HTTP 接口返回配置对象；实际反馈链接是其中的 feedback_url。
      expect(feedbackUrl).toEqual(expect.any(Object));
      expect(Array.isArray(feedbackUrl)).toBe(false);
      const helpConfig = feedbackUrl as Record<string, unknown>;
      if (helpConfig.feedback_url !== undefined)
        expect(typeof helpConfig.feedback_url).toBe("string");
      if (helpConfig.feedback_use_external_form !== undefined)
        expect(typeof helpConfig.feedback_use_external_form).toBe("boolean");
      if (helpConfig.community_urls !== undefined) {
        expect(helpConfig.community_urls).toEqual(expect.any(Object));
        expect(Array.isArray(helpConfig.community_urls)).toBe(false);
        const communities = helpConfig.community_urls as Record<string, unknown>;
        for (const locale of ["zh-CN", "en-US"] as const)
          if (communities[locale] !== undefined) expect(typeof communities[locale]).toBe("string");
      }
    },
    config.timeoutMs,
  );

  it.each(["ui", "arms"] as const)(
    "accepts a valid %s telemetry envelope as 202 with no response body",
    async (kind) => {
      const envelope =
        kind === "ui"
          ? {
              kind,
              payload: {
                elementName: "st-contract",
                eventRegion: "st",
                eventType: "validation",
                eventExtraDetail: { correlation: unique("telemetry") },
                context: {
                  uiMode: "unknown",
                  clientTimezone: "Asia/Shanghai",
                  clientLanguage: "zh-CN",
                  screenResolution: "0x0",
                },
              },
            }
          : {
              kind,
              payload: {
                name: unique("st-contract"),
                group: "st",
                value: 1,
                properties: { purpose: "contract-validation" },
              },
            };
      const response = await stFetch("/api/v1/telemetry/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(envelope),
      });
      expect(response.status).toBe(202);
      expect(await response.text()).toBe("");
    },
    config.timeoutMs,
  );

  it.each([
    "{",
    JSON.stringify({ kind: "unknown", payload: {} }),
    JSON.stringify({
      kind: "arms",
      payload: { name: "st-invalid", group: "st", extra: "not-public" },
    }),
    JSON.stringify({ kind: "arms", payload: { name: "st-invalid", group: "st" }, extra: true }),
  ])(
    "rejects malformed or non-contract telemetry without leaking server diagnostics",
    async (body) => {
      const response = await stFetch("/api/v1/telemetry/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(400);
      expectSafeError(await response.text());
    },
    config.timeoutMs,
  );

  it("独立实际端口拒绝旧页面与跨产品 WebSocket 握手", async () => {
    const chatOrigin = requireChatOrigin();
    for (const origin of [config.baseUrl, requireRedOrigin(), chatOrigin]) {
      for (const path of [
        "/chat",
        "/chat/",
        origin === chatOrigin ? `/ws?employeeId=${config.employeeId}` : "/ws/chat",
      ]) {
        const response = await fetch(new URL(path, origin), {
          redirect: "manual",
          headers: { Upgrade: "websocket", Connection: "Upgrade" },
        });
        expect(response.status).toBe(404);
      }
    }
    const invalid = await fetch(new URL("/ws/chat", chatOrigin));
    expect(invalid.status).toBe(400);
  });

  it.each(["/ws", "/ws/chat"] as const)(
    "%s accepts a different Host and Origin but still closes text frames with 1003",
    async (path) => {
      const url = path === "/ws"
        ? new URL(wsUrl({ employeeId: config.employeeId, clientId: unique("text-frame") }))
        : new URL(`/ws/chat?clientId=${crypto.randomUUID()}`, requireChatOrigin());
      url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
      const code = await new Promise<number>((resolve, reject) => {
        const socket = new BunWebSocket(url, { headers: alternateHeaders });
        const timer = setTimeout(
          () => {
            socket.close();
            reject(new Error("ST文本帧拒绝超时"));
          },
          Math.min(config.timeoutMs, 10_000),
        );
        socket.addEventListener("open", () => socket.send("st-text-is-not-binary-rpc"), {
          once: true,
        });
        socket.addEventListener(
          "close",
          (event) => {
            clearTimeout(timer);
            resolve(event.code);
          },
          { once: true },
        );
        socket.addEventListener(
          "error",
          () => {
            clearTimeout(timer);
            socket.close();
            reject(new Error("ST文本帧验证连接失败"));
          },
          { once: true },
        );
      });
      expect(code).toBe(1003);
    },
    config.timeoutMs,
  );
});
