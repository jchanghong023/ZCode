import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN } from "@zcode/services/aireq";
import { access, constants, mkdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const VIDAI_MOCK_PORT = 9337;
const singlePortFlags =
  "[--zone yellow|red] [--apiPort <port>] [--use-clouddragon] [--append-admin <公司账号>] [--pwd <目录>]";
const proxyFlags = `${singlePortFlags} [--webPort <port>]`;

function isTcpPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

export function parseDeploymentArgs(args: string[], singlePort = false, prodLauncher = false) {
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      zone: { type: "string" },
      ...(prodLauncher && { computer: { type: "boolean" } as const }),
      "append-admin": { type: "string", multiple: true },
      ...(!singlePort && { webPort: { type: "string" } as const }),
      apiPort: { type: "string" },
      "use-clouddragon": { type: "boolean" },
      pwd: { type: "string" },
      profile: { type: "string", short: "P" },
      help: { type: "boolean", short: "h" },
    },
  });
  return values;
}

export function deploymentOptions(
  values: ReturnType<typeof parseDeploymentArgs>,
  { env = process.env, development = false, singlePort = false } = {},
) {
  if (development && values.profile !== undefined)
    throw new Error("-P 仅支持 prod 启动；dev 使用隔离的 OMP 配置。");
  if (values.profile === "") throw new Error("-P 需要 OMP profile 名称。");
  if (values.pwd === "") throw new Error("--pwd 需要自由讨论的工作目录。");
  // 环境变量留空表示未配置；显式传入空 --zone 仍然是无效参数。
  const zone = values.zone ?? (env["ZCODE_ZONE"] || "yellow");
  if (zone !== "yellow" && zone !== "red") throw new Error("--zone 应为 yellow 或 red。");
  if (zone === "red" && values["use-clouddragon"]) throw new Error("红区只通过文件导入目录。");
  const local = zone === "yellow";
  const host = env["ZCODE_SERVER_HOST"]?.trim() || "0.0.0.0";
  const root = resolve(env["ZCODE_DATA_DIR"] || `.zcode-runtime/${zone}`);
  // 环境变量留空表示未配置：部署模板常注入空 PORT，按 `??` 会得到 0 并拒绝启动；显式空 --apiPort 仍无效。
  const port = Number(values.apiPort ?? (env["PORT"] || (development ? 9334 : 9336)));
  const webPort = singlePort
    ? port
    : Number(values.webPort ?? (env["ZCODE_WEB_PORT"] || (development ? 9332 : 9335)));
  if (port === VIDAI_MOCK_PORT || webPort === VIDAI_MOCK_PORT)
    throw new Error(`端口 ${VIDAI_MOCK_PORT} 保留给 VidaiMock。`);
  if (!isTcpPort(port) || (!singlePort && (!isTcpPort(webPort) || port === webPort)))
    throw new Error(
      singlePort ? "请用 --apiPort 指定有效的监听端口。" : "请为前后端指定不同且有效的监听端口。",
    );
  const appendAdmins = [
    ...new Set(
      (values["append-admin"] ?? []).map((value) => {
        const account = value.trim().toLowerCase();
        if (!AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(account))
          throw new Error(
            "--append-admin 需要有效公司账号：1 个英文字母加完整工号，或 9 位纯数字。",
          );
        return account;
      }),
    ),
  ];
  return {
    appendAdmins,
    zone: zone as "yellow" | "red",
    root,
    port,
    webPort,
    profile: values.profile,
    host,
    localTuiHistory: local,
    exchange: resolve(env["ZCODE_EXCHANGE_DIR"] || resolve(root, local ? "outbox" : "inbox")),
    workspace: resolve(env["ZCODE_SERVER_WORKSPACE"] || process.cwd()),
    discussionDirectory: resolve(values.pwd ?? "."),
    cloud:
      zone === "red"
        ? "disabled"
        : values["use-clouddragon"] || env["ZCODE_CLOUDDRAGON_MODE"] === "real"
          ? "real"
          : "mock",
  };
}

export async function prepareDiscussionDirectory(path: string): Promise<string> {
  try {
    await mkdir(path, { recursive: true });
    const directory = await realpath(path);
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    return directory;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`自由讨论工作目录不可用（--pwd）：${path}。${detail}`, { cause });
  }
}

export const productionHelp = `prod ${proxyFlags} [-P <profile>] [--computer]
  --computer  同时开启 OMP 浏览器操作和计算机操作（默认均关闭）`;
export const developmentHelp = `dev ${proxyFlags}`;
export const offlineHelp = `aireq ${singlePortFlags} [-P <profile>]`;
