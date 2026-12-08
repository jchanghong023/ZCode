import { resolve } from "node:path";
import { parseArgs } from "node:util";

const VIDAI_MOCK_PORT = 9337;
const deploymentFlags =
  "[--zone yellow|red] [--webPort <port>] [--apiPort <port>] [--use-clouddragon]";

function isTcpPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

export function deploymentOptions(args: string[], { env = process.env, development = false } = {}) {
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      zone: { type: "string" },
      webPort: { type: "string" },
      apiPort: { type: "string" },
      "use-clouddragon": { type: "boolean" },
      profile: { type: "string", short: "P" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (development && values.profile !== undefined)
    throw new Error("-P 仅支持 prod 启动；dev 使用隔离的 OMP 配置。");
  if (values.profile === "") throw new Error("-P 需要 OMP profile 名称。");
  const zone = values.zone ?? env["ZCODE_ZONE"] ?? "yellow";
  if (zone !== "yellow" && zone !== "red") throw new Error("--zone 应为 yellow 或 red。");
  if (zone === "red" && values["use-clouddragon"]) throw new Error("红区只通过文件导入目录。");
  const local = zone === "yellow";
  const host = env["ZCODE_SERVER_HOST"]?.trim() || "0.0.0.0";
  const publicOrigin = env["ZCODE_PUBLIC_ORIGIN"]?.trim() || undefined;
  const trustedProxyIPs = (env["ZCODE_TRUSTED_PROXY_IPS"] ?? "")
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);
  const root = resolve(env["ZCODE_DATA_DIR"] || `.zcode-runtime/${zone}`);
  const port = Number(values.apiPort ?? env["PORT"] ?? (development ? 9334 : 9336));
  const webPort = Number(values.webPort ?? env["ZCODE_WEB_PORT"] ?? (development ? 9332 : 9335));
  if (port === VIDAI_MOCK_PORT || webPort === VIDAI_MOCK_PORT)
    throw new Error(`端口 ${VIDAI_MOCK_PORT} 保留给 VidaiMock。`);
  if (!isTcpPort(port) || !isTcpPort(webPort) || port === webPort)
    throw new Error("请为前后端指定不同且有效的监听端口。");
  return {
    zone: zone as "yellow" | "red",
    root,
    port,
    webPort,
    help: values.help,
    profile: values.profile,
    host,
    publicOrigin,
    trustedProxyIPs,
    localTuiHistory: local && !publicOrigin && trustedProxyIPs.length === 0,
    exchange: resolve(env["ZCODE_EXCHANGE_DIR"] || resolve(root, local ? "outbox" : "inbox")),
    workspace: resolve(env["ZCODE_SERVER_WORKSPACE"] || process.cwd()),
    cloud:
      zone === "red"
        ? "disabled"
        : values["use-clouddragon"] || env["ZCODE_CLOUDDRAGON_MODE"] === "real"
          ? "real"
          : "mock",
  };
}
export const productionHelp = `prod ${deploymentFlags} [-P <profile>]`;
export const developmentHelp = `dev ${deploymentFlags}`;
