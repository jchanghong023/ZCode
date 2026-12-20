import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import { startChatDiscovery } from "../../../packages/server/src/production/chat-discovery.js";

const udp = vi.hoisted(() => vi.fn());
vi.mock("node:dgram", () => ({ createSocket: udp }));
vi.mock("node:os", () => ({
  hostname: () => "desktop",
  networkInterfaces: () => ({
    inactive: undefined,
    loopback: [{ family: "IPv4", internal: true, address: "127.0.0.1", netmask: "255.0.0.0" }],
    wifi: [
      { family: "IPv6", internal: false, address: "::1" },
      { family: "IPv4", internal: false, address: "192.0.2.30", netmask: "255.255.255.128" },
    ],
    lan: [{ family: "IPv4", internal: false, address: "198.51.100.25", netmask: "255.255.255.0" }],
  }),
}));

class Socket extends EventEmitter {
  close = vi.fn((callback: () => void) => callback());
  send = vi.fn<(message: string, port: number, address: string) => void>();
  bind = vi.fn(() => this);
  unref = vi.fn(() => this);
  query(address: string, text = query) {
    this.emit("message", Buffer.from(text), { address, port: 41000 });
  }
}
const nonce = "0123456789abcdef".repeat(2);
const query = `OMP_CHAT_DISCOVER_V1 ${nonce}`;
let socket: Socket;
beforeEach(() => {
  socket = new Socket();
  udp.mockReset().mockReturnValue(socket);
});
afterEach(() => setServiceLogWriter(undefined));

it.each(["127.10.20.1", "localhost", "::1", "invalid"])("%s 不在局域网发布服务", (host) => {
  expect(startChatDiscovery(host, 9335, "/private")).toBeUndefined();
  expect(udp).not.toHaveBeenCalled();
});

it("只向配置网卡同一子网内的合法请求回传地址，不泄漏数据目录", () => {
  const stop = startChatDiscovery("192.0.2.30", 9335, "/private");
  socket.query("192.0.2.128");
  socket.query("198.51.100.55");
  socket.query("127.0.0.1");
  socket.query("192.0.2.127", query + "\n");
  socket.query("192.0.2.127", query.replace("V1", "V2"));
  socket.query("192.0.2.127", query.replace(nonce, nonce.toUpperCase()));
  expect(socket.send).not.toHaveBeenCalled();
  socket.query("192.0.2.126");
  const [message, port, address] = socket.send.mock.calls[0]!;
  expect([address, port]).toEqual(["192.0.2.126", 41000]);
  expect(JSON.parse(message)).toEqual({
    name: "desktop",
    port: 9335,
    nonce,
    id: expect.stringMatching(/^[0-9a-f]{32}$/),
  });
  stop!();
  socket.query("192.0.2.126");
  expect(socket.send).toHaveBeenCalledOnce();
});

it("全网卡发现：更换 IP 和端口不改变已保存的电脑身份，切换数据根则不同", () => {
  function identity(host: string, port: number, root: string, address: string) {
    const target = new Socket();
    udp.mockReturnValueOnce(target);
    const stop = startChatDiscovery(host, port, root);
    target.query(address);
    stop!();
    return JSON.parse(target.send.mock.calls[0]![0]).id;
  }
  const original = identity("0.0.0.0", 9000, "/one", "192.0.2.50");
  expect(identity("::", 9010, "/one", "198.51.100.3")).toBe(original);
  expect(identity("::", 9010, "/two", "198.51.100.3")).not.toBe(original);
});

it.each(["bind-socket", "operate-socket"])("%s 出错后停止响应，保留真实阶段和错误码", (stage) => {
  const warnings: unknown[] = [];
  setServiceLogWriter((level, _prefix, args) => {
    if (level === "warn") warnings.push(args[1]);
  });
  const stop = startChatDiscovery("0.0.0.0", 9123, "/private");
  if (stage === "operate-socket") socket.emit("listening");
  socket.emit("error", Object.assign(new Error("socket unavailable"), { code: "EACCES" }));
  socket.query("198.51.100.3");
  stop!();
  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(warnings).toMatchObject([
    { operation: "advertise-chat", stage, error: { code: "EACCES" } },
  ]);
});
