import { expect, it, onTestFinished } from "bun:test";
import { resolve } from "node:path";
import manifest from "../../../package.json" with { type: "json" };
import { buildWeb } from "../../../packages/web/build.js";

async function startWeb(env?: Record<string, string>) {
  const child = Bun.spawn([process.execPath, "--no-env-file", "dev.ts", "--host", "127.0.0.1", "--port", "0"], {
    cwd: resolve(import.meta.dir, "../../../packages/web"),
    env: { ...process.env, ZCODE_INTERNAL_WEB_HOST: "127.0.0.1", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const diagnostics = new Response(child.stderr).text();
  onTestFinished(async () => {
    child.kill();
    await child.exited;
    await diagnostics;
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`Bun Web 未监听 TCP 端口：${await diagnostics}`);
    output += decoder.decode(value, { stream: true });
    const origin = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    if (origin) {
      reader.releaseLock();
      return origin;
    }
  }
}

it("AIReq 在根路径提供版本信息，旧网址不提供页面", async () => {
  const origin = await startWeb();
  const home = await fetch(origin, { headers: { accept: "text/html" } });
  expect(home.status).toBe(200);
  const html = await home.text();
  expect(html).toContain("<title>AIReq</title>");
  expect(html).toContain(`name="application-version" content="${manifest.version}"`);
  const entryPath = html.match(/<script\b[^>]*\bsrc="([^"]+\.js)"/)?.[1];
  if (!entryPath) throw new Error("首页没有浏览器入口脚本。");
  const entry = await fetch(new URL(entryPath, origin));
  expect(entry.headers.get("content-type")).toContain("javascript");
  const wasmPath = (await entry.text()).match(/\/_bun\/asset\/[a-z0-9]+\.wasm/)?.[0];
  if (!wasmPath) throw new Error("开发脚本没有同源高亮 WASM 地址。");
  await WebAssembly.compileStreaming(fetch(new URL(wasmPath, origin)));

  const pages = [
    "/chat", "/chat/", "/chat?session=old", "/chat/index.html", "/aireq/", "/omp-chat/",
    "/src/chat/main.tsx",
  ];
  const responses = await Promise.all(
    pages.map((path) => fetch(new URL(path, origin), { headers: { accept: "text/html" }, redirect: "manual" })),
  );
  expect(responses.map((response) => response.status)).toEqual(pages.map(() => 404));
});

it("开发代理保留 API 响应和 WebSocket 子协议，只信任监听端口取得的对端地址", async () => {
  const backend = Bun.serve<{ peer: string | null; token: string | null }>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (path === "/api/example") return new Response(await req.text(), { status: 201 });
      if (path === "/ws" && server.upgrade(req, {
        data: { peer: req.headers.get("x-zcode-proxy-peer"), token: req.headers.get("x-zcode-proxy-token") },
        headers: { "Sec-WebSocket-Protocol": "test-protocol" },
      })) return;
      return new Response("unsupported", { status: 403 });
    },
    websocket: {
      open(socket) { socket.send(JSON.stringify(socket.data)); },
      message() {},
    },
  });
  onTestFinished(() => backend.stop(true));
  const origin = await startWeb({
    ZCODE_INTERNAL_WEB_API_PORT: String(backend.port),
    ZCODE_INTERNAL_WEB_PROXY_TOKEN: "test-token",
  });
  const api = await fetch(new URL("/api/example", origin), { method: "POST", body: "content" });
  expect(api.status).toBe(201);
  expect(await api.text()).toBe("content");

  const wsUrl = new URL("/ws?probe=1", origin);
  wsUrl.protocol = "ws:";
  const BunWebSocket = WebSocket as unknown as new (url: URL, options: Bun.WebSocketOptions) => WebSocket;
  const ws = new BunWebSocket(wsUrl, {
    protocols: ["test-protocol"],
    headers: { "x-zcode-proxy-peer": "192.0.2.1", "x-zcode-proxy-token": "spoofed" },
  });
  onTestFinished(() => ws.close());
  const { promise, resolve: receive, reject } = Promise.withResolvers<string>();
  ws.addEventListener("error", reject, { once: true });
  ws.addEventListener("message", ({ data }) => receive(data as string), { once: true });
  const frame = await promise;
  expect(ws.protocol).toBe("test-protocol");
  expect(JSON.parse(frame)).toEqual({ peer: "127.0.0.1", token: "test-token" });
});

it("AIReq 的 Bun 构建只输出一个带当前版本的首页", async () => {
  const outputs = await buildWeb({ write: false });
  const pages = outputs.filter((output) => output.path.endsWith(".html"));
  expect(pages.map(({ path }) => path.split(/[\\/]/).at(-1))).toEqual(["index.html"]);
  const html = await pages[0]!.text();
  expect(html).toContain("<title>AIReq</title>");
  expect(html).toContain(`name="application-version" content="${manifest.version}"`);
  const wasm = outputs.find(({ path }) => path.endsWith(".wasm"));
  if (!wasm) throw new Error("缺少 Oniguruma 二进制资产。");
  await WebAssembly.compile(await wasm.arrayBuffer());
});
