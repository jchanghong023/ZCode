import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ChannelClient, Emitter, SocketProtocol, VSBuffer } from "@zcode/rpc";
import {
  IBroadcastService,
  IFileService,
  IModelSelectionService,
  IProjectService,
  ISettingService,
  IZCodeAgentService,
  ServiceCollection,
  type SessionModelService,
} from "@zcode/services";
import { IAIReqService } from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it, onTestFinished } from "bun:test";
import { AIReqService, fileTransfer } from "../../../packages/server/src/aireq/contract.js";
import { readPublishedSkills } from "../../../packages/server/src/aireq/published-skills.js";
import { createAIReqHttpServer } from "../../../packages/server/src/aireq/http.js";
import { InMemoryBroadcastService } from "../../../packages/server/src/native/broadcast.js";
import { SessionRuntime } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { sessionModelService } from "../../../packages/server/src/production/model-selection.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";
import { registerProductionPlatformServices } from "../../../packages/server/src/production/platform-services.js";
import {
  publishedFilePreviewResponse,
  publishedFileResponse,
} from "../../../packages/server/src/production/published-files.js";
import {
  ADMIN,
  createHarness,
  PROJECT,
  PROJECT_NAME,
  type Harness,
} from "../server-workflow/harness.js";

// 只替换 Bun 的网络边界。两端用真实二进制协议和业务库，不执行模型，不绑定端口。
type Peer = {
  data: unknown;
  readyState: number;
  send(bytes: Uint8Array): number;
  close(code?: number): void;
};
interface Listener {
  fetch(request: Request, peer: unknown): Promise<Response>;
  websocket: {
    open(peer: Peer): void;
    message(peer: Peer, message: string | Uint8Array): void;
    close(peer: Peer, code: number): void;
  };
}
let listener: Listener;
let db: Harness;
let business: AIReqService;
let draining = false;
const services = new ServiceCollection();

beforeAll(async () => {
  db = await createHarness({ zone: "red" });
  const { store } = db;
  business = new AIReqService(fileTransfer(store));
  const runtime = new SessionRuntime();
  const sdk = new Proxy({} as SdkModules, {
    get() {
      throw new Error("工作台基础操作不应调用 SDK");
    },
  });
  const engine = new OmpEngine(sdk, store);
  const native = new NativeZCodeAgentService(runtime, business, undefined, { store, engine });
  services
    .register(IAIReqService, business.remote)
    .register(IZCodeAgentService, native)
    .register<SessionModelService>(IModelSelectionService, sessionModelService(engine, native))
    .register(IBroadcastService, new InMemoryBroadcastService());
  await registerProductionPlatformServices(services, runtime, store);
  const original = Bun.serve;
  try {
    Object.assign(Bun, {
      serve(options: Listener) {
        listener = options;
        return { port: 0 };
      },
    });
    createAIReqHttpServer(services, {
      discussionServices: new ServiceCollection(),
      discussionDirectory: db.workspace,
      webProxyToken: "test-only",
      isDraining: () => draining,
      downloadPublishedFile: (id) => publishedFileResponse(store, id),
      previewPublishedFile: (id) => publishedFilePreviewResponse(store, id),
    });
  } finally {
    Bun.serve = original;
  }
});
afterAll(async () => {
  await db?.cleanup();
});

async function openTab(token?: string) {
  const inbound = new Emitter<VSBuffer>();
  const closed = new Emitter<void>();
  const peer: Peer = {
    data: undefined,
    readyState: 1,
    send(bytes) {
      inbound.fire(VSBuffer.wrap(bytes));
      return bytes.byteLength;
    },
    close(code = 1000) {
      if (peer.readyState === 3) return;
      peer.readyState = 3;
      listener.websocket.close(peer, code);
      closed.fire();
    },
  };
  const url = new URL("http://localhost/ws");
  url.search = new URLSearchParams({ ...ADMIN, pageId: crypto.randomUUID() }).toString();
  await listener.fetch(
    new Request(url, {
      headers: {
        "x-zcode-proxy-token": token ?? "",
        "x-zcode-proxy-peer": "192.0.2.7",
      },
    }),
    {
      requestIP: () => ({ address: "::ffff:127.0.0.1" }),
      upgrade(_request: Request, { data }: { data: unknown }) {
        peer.data = data;
        return true;
      },
    },
  );
  const protocol = new SocketProtocol({
    onData: inbound.event,
    onClose: closed.event,
    onEnd: closed.event,
    write: (payload) => listener.websocket.message(peer, payload.buffer),
    end: () => peer.close(),
    dispose: () => peer.close(),
    async drain() {},
  });
  const client = new ChannelClient(protocol);
  onTestFinished(() => {
    peer.close();
    client.dispose();
    protocol.dispose();
    inbound.dispose();
    closed.dispose();
  });
  listener.websocket.open(peer);
  return { peer, client };
}

it("同客户端的两个标签页互相收到广播，不回送来源，拒绝伪造来源和多余参数", async () => {
  const a = await openTab();
  const b = await openTab();
  const source = a.client.getChannel(IBroadcastService.channelName);
  const other = b.client.getChannel(IBroadcastService.channelName);
  const first: unknown[] = [],
    second: unknown[] = [];
  source.listen("onMessage")((m) => first.push(m));
  other.listen("onMessage")((m) => second.push(m));
  const message = { channel: "state:theme", payload: { theme: "blue" } };
  await source.call("send", [message]);
  await expect(source.call("send", [{ ...message, sourceWindowId: 2 }])).rejects.toMatchObject({
    code: "INVALID_ARGUMENT",
  });
  await expect(source.call("send", [message, 2])).rejects.toMatchObject({
    code: "INVALID_ARGUMENT",
  });
  expect(first).toEqual([]);
  expect(second).toEqual([message]);
  b.peer.close();
  await source.call("send", [message]);
  expect(second).toEqual([message]);
  expect(business.presence.read().rows).toMatchObject([
    { employeeId: ADMIN.employeeId, ip: "127.0.0.1" },
  ]);
  a.peer.close();
  expect(business.presence.read().rows).toEqual([]);
});

it("只有可信转发才能改变在线来源，非二进制消息关闭对应连接并释放在线记录", async () => {
  const local = await openTab("bad-token");
  const remote = await openTab("test-only");
  expect(business.presence.read().rows.map((r) => r.ip)).toEqual(["127.0.0.1", "192.0.2.7"]);
  listener.websocket.message(remote.peer, "text");
  expect(business.presence.read().rows.map((r) => r.ip)).toEqual(["127.0.0.1"]);
  await expect(
    local.client.getChannel(IProjectService.channelName).call("readTree", []),
  ).resolves.toMatchObject({ projects: [{ id: PROJECT, name: PROJECT_NAME }], tasks: [] });
});

it("连接身份不可由请求替换，非法调用不能影响随后提交的有效设置", async () => {
  const { client } = await openTab();
  const businessChannel = client.getChannel(IAIReqService.channelName);
  await expect(
    businessChannel.call("bootstrap", [{ ...ADMIN, clientId: "other" }]),
  ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
  await expect(
    businessChannel.call("call", [ADMIN, "readWorkflow", [], "extra"]),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  const project = client.getChannel(IProjectService.channelName);
  await expect(project.call("readTree", ["extra"])).rejects.toMatchObject({
    code: "INVALID_ARGUMENT",
  });
  await expect(project.call("resolveSessionDirectories", [{}, true])).rejects.toMatchObject({
    code: "INVALID_ARGUMENT",
  });
  const settings = client.getChannel(ISettingService.channelName);
  await settings.call("update", [{ locale: "en-US" }]);
  await expect(settings.call("get", [])).resolves.toMatchObject({ locale: "en-US" });
  expect(db.store.get("web-settings")).toMatchObject({ locale: "en-US" });
});

it("维护排空后已连接的标签页仍可读取，但不能修改设置或发起交接", async () => {
  const { client } = await openTab();
  const settings = client.getChannel(ISettingService.channelName);
  const workflow = client.getChannel(IAIReqService.channelName);
  await settings.call("update", [{ locale: "en-US" }]);
  draining = true;
  try {
    await expect(settings.call("update", [{ locale: "zh-CN" }])).rejects.toMatchObject({
      code: "INSTANCE_DRAINING",
    });
    await expect(workflow.call("call", [ADMIN, "proposals.syncToRedZone", []])).rejects.toMatchObject({
      code: "INSTANCE_DRAINING",
    });
    await expect(workflow.call("call", [ADMIN, "projects.refreshSnapshot", [{}]])).rejects.toMatchObject({
      code: "INSTANCE_DRAINING",
    });
    await expect(workflow.call("call", [ADMIN, "readPresence", []])).resolves.toMatchObject({
      rows: [expect.objectContaining({ employeeId: ADMIN.employeeId })],
    });
    await expect(settings.call("get", [])).resolves.toMatchObject({ locale: "en-US" });
  } finally {
    draining = false;
  }
});

it("发布目录按逻辑路径搜索和读取，不暴露数据库、暂存目录或跨目录链接", async () => {
  const { client } = await openTab();
  const files = client.getChannel(IFileService.channelName);
  const dir = join(db.store.root, "files", "docs");
  await mkdir(join(dir, ".aireq-staging-tmp"), { recursive: true });
  await writeFile(join(dir, ".aireq-staging-tmp", "hidden.txt"), "staged");
  await writeFile(join(dir, "a.txt"), "012345");
  await writeFile(join(dir, "b.txt"), "not a picture");
  await writeFile(join(db.workspace, "private.txt"), "private");
  await symlink(db.workspace, join(dir, "alias"), "junction");
  const search = (query: string, limit?: number) =>
    files.call("searchWorkspaceFiles", [{ rootPath: "/docs", query, limit }]);
  await expect(search(" TXT ", 1)).resolves.toEqual([
    { path: "/docs/a.txt", relativePath: "a.txt" },
  ]);
  await expect(search("txt")).resolves.toEqual([
    { path: "/docs/a.txt", relativePath: "a.txt" },
    { path: "/docs/b.txt", relativePath: "b.txt" },
  ]);
  await expect(search(" ")).resolves.toEqual([]);
  await expect(search("txt", 0)).resolves.toEqual([]);
  await expect(
    files.call("checkFilesExist", [
      {
        paths: [
          "/docs",
          "docs/./a.txt",
          "../data",
          "//host/share",
          "docs/alias/private.txt",
          "/docs/.aireq-staging-tmp/hidden.txt",
        ],
      },
    ]),
  ).resolves.toEqual(["/docs", "docs/./a.txt"]);
  await expect(files.call("stat", [{ path: join(dir, "a.txt") }])).resolves.toMatchObject({
    type: "file",
    size: 6,
  });
  await expect(files.call("stat", [{ path: "docs/alias/private.txt" }])).rejects.toMatchObject({
    code: "INTERNAL_ERROR",
  });
  const read = (offset: number, length: number) =>
    files.call<Uint8Array>("readFileRange", [{ path: "docs/a.txt", offset, length }]);
  expect(Array.from(await read(2, 20))).toEqual([50, 51, 52, 53]);
  expect(Array.from(await read(8, 10))).toEqual([]);
  await expect(files.call("readMediaPreview", [{ path: "docs/b.txt" }])).rejects.toMatchObject({
    code: "INTERNAL_ERROR",
  });
  const pdf = Buffer.from("%PDF-1.7\n");
  await writeFile(join(dir, "preview.bin"), pdf);
  await expect(files.call("readMediaPreview", [{ path: "docs/preview.bin" }])).resolves.toEqual({
    mediaType: "application/pdf",
    dataBase64: pdf.toString("base64"),
  });
});

it("技能目录用发布路径而非宿主绝对路径，发现结果可直接读取，拒绝错名元数据", async () => {
  const skill = join(db.store.root, "skills", "shared", "triage");
  await mkdir(skill, { recursive: true });
  const content = "---\nname: triage\ndescription: '  分诊  '\n---\n按优先级排列。";
  await writeFile(join(skill, "SKILL.md"), content);
  const path = "/aireq-service/skills/shared/triage/SKILL.md";
  expect(readPublishedSkills(db.store)).toMatchObject([
    { name: "triage", description: "分诊", scope: "user", path },
  ]);
  const files = services.get(IFileService);
  await expect(files.stat({ path: "/aireq-service/skills" })).resolves.toEqual({
    type: "directory",
  });
  await expect(files.searchWorkspaceFiles({ rootPath: "/", query: "skill.md" })).resolves.toEqual([
    { path, relativePath: path.slice(1) },
  ]);
  expect(Buffer.from(await files.readFileRange({ path, offset: 0, length: 200 })).toString()).toBe(
    content,
  );
  await writeFile(join(skill, "SKILL.md"), content.replace("triage", "wrong"));
  expect(() => readPublishedSkills(db.store)).toThrow(/name/);
});
