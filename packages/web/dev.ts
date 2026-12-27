import { createServer, request, type IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";
import homepage from "./aireq/index.html";
import { repoRoot } from "./bundle.js";

const args = Bun.argv.slice(2);
function flag(name: string, fallback?: string, whenBare?: string) {
  const index = args.findLastIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (index < 0) return fallback;
  const arg = args[index]!;
  if (arg !== name) return arg.slice(name.length + 1);
  const next = args[index + 1];
  return next && !next.startsWith("--") ? next : whenBare;
}

const bindAddress = process.env.ZCODE_INTERNAL_WEB_HOST ?? "0.0.0.0";
const hostname = flag("--host", bindAddress, "0.0.0.0")!;
const port = Number(flag("--port", process.env.ZCODE_INTERNAL_WEB_PORT ?? "9332"));
const backendPort = Number(process.env.ZCODE_INTERNAL_WEB_API_PORT ?? 9334);
const proxyToken = process.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN;
const backendHost = bindAddress === "0.0.0.0" ? "127.0.0.1" : bindAddress === "::" ? "::1" : bindAddress;
const mode = flag("--mode", process.env.AIREQ_WEB_MODE ?? "development");
process.env.AIREQ_WEB_MODE = mode;
// The dev server only watches files inside its project directory, including workspace dependencies.
process.chdir(repoRoot);

const frontend = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  development: mode === "production" ? false : { hmr: true, allowedHosts: true },
  routes: { "/": homepage, "/index.html": homepage },
  fetch: () => new Response("Not Found", { status: 404 }),
});

function upstreamOptions(req: IncomingMessage, backend: boolean) {
  // Only the web listener can assert the client address; never relay a browser-provided claim.
  const headers = { ...req.headers };
  delete headers["x-zcode-proxy-peer"];
  delete headers["x-zcode-proxy-token"];
  return {
    headers,
    hostname: backend ? backendHost : "127.0.0.1",
    port: backend ? backendPort : frontend.port!,
    method: req.method,
    path: req.url,
  };
}

// Proxy upgrades as streams instead of re-performing the WebSocket handshake as a client.
// This retains the backend's status, selected subprotocol, compression, and close frames.
const server = createServer((req, res) => {
  const url = req.url ?? "/";
  const upstream = request(upstreamOptions(req, url.startsWith("/api") || /^\/ws(?:\?|$)/.test(url)), (response) => {
    res.writeHead(response.statusCode!, response.rawHeaders);
    response.pipe(res);
    response.on("error", () => res.destroy());
  });
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end("Bad Gateway");
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
});
server.on("upgrade", (req, socket, head) => {
  const backend = /^\/ws(?:\?|$)/.test(req.url ?? "");
  const options = upstreamOptions(req, backend);
  const peer = req.socket.remoteAddress;
  if (backend && proxyToken && peer) {
    options.headers["x-zcode-proxy-peer"] = peer;
    options.headers["x-zcode-proxy-token"] = proxyToken;
  }
  const writeHead = (response: IncomingMessage, target: Duplex, upgraded: boolean) => {
    // Bun's node:http has already de-chunked non-upgrade response bodies.
    let headers = `HTTP/${response.httpVersion} ${response.statusCode} ${response.statusMessage}\r\n`;
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      const name = response.rawHeaders[i]!;
      if (!upgraded && /^(?:connection|transfer-encoding)$/i.test(name)) continue;
      headers += `${name}: ${response.rawHeaders[i + 1]}\r\n`;
    }
    target.write(headers + (upgraded ? "\r\n" : "Connection: close\r\n\r\n"));
  };
  const upstream = request(options);
  upstream.once("upgrade", (response, peerSocket, peerHead) => {
    writeHead(response, socket, true);
    if (peerHead.length) socket.write(peerHead);
    if (head.length) peerSocket.write(head);
    peerSocket.on("error", () => socket.destroy());
    socket.on("error", () => peerSocket.destroy());
    socket.once("close", () => peerSocket.destroy());
    peerSocket.once("close", () => socket.destroy());
    socket.pipe(peerSocket).pipe(socket);
  });
  upstream.once("response", (response) => {
    writeHead(response, socket, false);
    response.pipe(socket);
    response.on("error", () => socket.destroy());
  });
  upstream.on("error", () => socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
  socket.once("error", () => upstream.destroy());
  socket.once("close", () => upstream.destroy());
  upstream.end();
});
server.on("error", (error) => {
  frontend.stop(true);
  console.error(error.message);
  process.exitCode = 1;
});
server.listen(port, hostname, () => {
  const address = server.address();
  if (!address || typeof address === "string") return;
  const url = (host: string) => `http://${host.includes(":") ? `[${host}]` : host}:${address.port}/`;
  const wildcard = hostname === "0.0.0.0" || hostname === "::";
  if (!wildcard) {
    console.log(`  ➜  ${/^(?:localhost|127\.|::1$)/.test(hostname) ? "Local" : "Network"}:   ${url(hostname)}`);
    return;
  }
  console.log(`  ➜  Local:   ${url("localhost")}`);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const info of addresses ?? []) {
      if (!info.internal && info.family === "IPv4") console.log(`  ➜  Network: ${url(info.address)}`);
    }
  }
});
