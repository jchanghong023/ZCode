import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";

const logger = createServiceLogger("chat-discovery");
const discoveryPort = 39635;
const query = /^OMP_CHAT_DISCOVER_V1 ([0-9a-f]{32})$/;

function ipv4Bits(address: string): number {
  return address.split(".").reduce((bits, octet) => (bits << 8) | Number(octet), 0);
}

export function startChatDiscovery(host: string, webPort: number, dataRoot: string) {
  if ((!isIPv4(host) && host !== "::") || host.startsWith("127.")) return;

  const name = hostname();
  // 与当前 IP、代理和 Web 端口无关；不下发服务器目录。
  const id = createHash("sha256")
    .update(JSON.stringify([name, dataRoot]))
    .digest("hex")
    .slice(0, 32);
  const socket = createSocket("udp4");
  let closing: Promise<void> | undefined;
  const stop = () => {
    if (closing) return closing;
    const { promise, resolve } = Promise.withResolvers<void>();
    closing = promise;
    socket.close(resolve);
    return closing;
  };

  socket.on("message", (payload, peer) => {
    if (closing || payload.length !== 53) return;
    const nonce = query.exec(payload.toString("ascii"))?.[1];
    if (!nonce) return;
    const peerBits = ipv4Bits(peer.address);
    const onServingLink = Object.values(networkInterfaces()).some((interfaces) =>
      interfaces?.some((info) => {
        if (info.family !== "IPv4" || info.internal) return false;
        if (host !== "0.0.0.0" && host !== "::" && info.address !== host) return false;
        const mask = ipv4Bits(info.netmask);
        return (peerBits & mask) === (ipv4Bits(info.address) & mask);
      }),
    );
    if (!onServingLink) return;
    socket.send(
      JSON.stringify({ nonce, id, name: name.slice(0, 63), port: webPort }),
      peer.port,
      peer.address,
    );
  });
  let bound = false;
  socket.once("listening", () => {
    bound = true;
  });
  socket.on("error", (error) => {
    logger.warn(undefined, "局域网发现不可用，仍可手动连接", {
      operation: "advertise-chat",
      stage: bound ? "operate-socket" : "bind-socket",
      error: diagnosticError(error),
    });
    void stop();
  });
  socket.bind(discoveryPort).unref();
  return stop;
}
