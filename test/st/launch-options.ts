function parseOrigin(value: string, label: string) {
  // URL.port drops explicit default ports, which still count when comparing the zones.
  const portText = /^https?:\/\/[^/\\?#@\s]+:([0-9]+)\/?$/i.exec(value)?.[1];
  const port = Number(portText);
  if (portText && port >= 1 && port <= 65535 && (port < 9332 || port > 9337)) {
    const url = URL.parse(value);
    if (url) return { url, port };
  }
  throw new Error(
    `ST 配置错误：${label} 必须是无凭据的 HTTP(S) origin，且显式指定 9332–9337 以外的端口。`,
  );
}

export function parseStBaseOrigin(value: string) {
  return parseOrigin(value, "ST_BASE_URL");
}

export function parseStRedOrigin(value: string, basePort: number): string {
  const { url: red, port } = parseOrigin(value, "ST_RED_BASE_URL");
  if (port === basePort) {
    throw new Error("ST_RED_BASE_URL 与 ST_BASE_URL 必须使用不同端口。");
  }
  if (red.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(red.hostname)) {
    throw new Error("ST_RED_BASE_URL 必须是独立红区测试服务的本机 HTTP origin。");
  }
  return red.origin;
}

export function parseStChatOrigin(value: string, otherPorts: readonly (number | undefined)[]) {
  const { url, port } = parseOrigin(value, "ST_CHAT_BASE_URL");
  if (otherPorts.includes(port))
    throw new Error("ST_CHAT_BASE_URL 必须与 AIReq 实例使用不同端口。");
  return url.origin;
}

export function selectStLaunchMode(env: NodeJS.ProcessEnv): "managed" | "external" {
  const { ST_BASE_URL: base, ST_RED_BASE_URL: red, ST_CHAT_BASE_URL: chat } = env;
  if (!base && red)
    throw new Error("ST 配置错误：指定 ST_RED_BASE_URL 时必须同时指定 ST_BASE_URL。");
  const basePort = base ? parseStBaseOrigin(base).port : undefined;
  if (red && basePort !== undefined) parseStRedOrigin(red, basePort);
  if (chat) parseStChatOrigin(chat, [basePort, red ? parseOrigin(red, "ST_RED_BASE_URL").port : undefined]);
  return base || chat ? "external" : "managed";
}
