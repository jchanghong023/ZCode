import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { deploymentOptions } from "../options.js";
import { linuxManager } from "./linux.js";
import { parseManagedConfig, serviceName, windowsLogPath, type ServiceRegistration } from "./shared.js";
import { windowsManager } from "./windows.js";

export const serviceHelp = `aireq install [--zone yellow|red] --account <账号> --data-dir <绝对路径> --workspace <绝对路径> -P <profile>
              [--host <监听地址>] [--apiPort <端口>] [--webPort <端口>] [--use-clouddragon]
              [--omp-config-root <绝对路径>] [--exchange-dir <绝对路径>]
aireq start|status|stop|uninstall [--zone yellow|red]`;

const installOptions = {
  account: { type: "string" },
  "data-dir": { type: "string" },
  workspace: { type: "string" },
  profile: { type: "string", short: "P" },
  host: { type: "string" },
  apiPort: { type: "string" },
  webPort: { type: "string" },
  "use-clouddragon": { type: "boolean" },
  "omp-config-root": { type: "string" },
  "exchange-dir": { type: "string" },
} as const;
const windows = process.platform === "win32";

async function directory(path: string): Promise<string> {
  const absolute = await realpath(path);
  if (!(await stat(absolute)).isDirectory()) throw new Error(`不是目录：${absolute}`);
  return absolute;
}

function status(name: string, registration?: ServiceRegistration): void {
  if (!registration) {
    process.stdout.write(`${name}: 未安装\n`);
    return;
  }
  const { config, state, enabled } = registration;
  const host = config.host.includes(":") ? `[${config.host}]` : config.host;
  const url = state === "running" ? `\n监听: http://${host}:${config.apiPort}` : "";
  const log = windows ? windowsLogPath(config.dataDir) : `journalctl -u ${name}.service`;
  process.stdout.write(`${name}: ${state}\n开机启动: ${enabled ? "是" : "否"}\n账号: ${config.account}${url}\n日志: ${log}\n`);
}

export async function runServiceCommand(args: string[], executable: string): Promise<boolean> {
  const [command, ...flags] = args;
  if (
    command !== "install" &&
    command !== "start" &&
    command !== "status" &&
    command !== "stop" &&
    command !== "uninstall"
  ) return false;
  const install = command === "install";
  const { values } = parseArgs({
    args: flags,
    options: {
      zone: { type: "string" },
      help: { type: "boolean", short: "h" },
      ...installOptions,
    },
  });
  if (!install) {
    for (const key in values) {
      if (Object.hasOwn(installOptions, key)) throw new Error(`--${key} 只能用于 install。`);
    }
  }
  if (values.help) {
    process.stdout.write(`${serviceHelp}\n`);
    return true;
  }
  const zone = values.zone ?? "yellow";
  if (zone !== "yellow" && zone !== "red") throw new Error("--zone 必须是 yellow 或 red。");
  const name = serviceName(zone);
  const manager = windows ? windowsManager : linuxManager;

  if (install) {
    const deployArgs = ["--zone", zone];
    for (const key of ["apiPort", "webPort"] as const) {
      if (values[key] !== undefined) deployArgs.push(`--${key}`, values[key]);
    }
    if (values["use-clouddragon"]) deployArgs.push("--use-clouddragon");
    const env = process.env;
    if (!values.account || !values["data-dir"] || !values.workspace || !values.profile) {
      throw new Error("install 必须指定 --account、--data-dir、--workspace 和 -P <profile>。");
    }
    const deployment = deploymentOptions(deployArgs, {
      env: { ...env, ZCODE_SERVER_HOST: values.host ?? env.ZCODE_SERVER_HOST },
    });
    const config = parseManagedConfig({
      zone,
      account: values.account,
      dataDir: values["data-dir"],
      workspace: values.workspace,
      profile: values.profile,
      host: deployment.host,
      apiPort: deployment.port,
      webPort: deployment.webPort,
      useClouddragon: deployment.cloud === "real",
      ompConfigRoot: (values["omp-config-root"] ?? env.OMP_CONFIG_ROOT) || undefined,
      exchangeDir: (values["exchange-dir"] ?? env.ZCODE_EXCHANGE_DIR) || undefined,
      publicOrigin: deployment.publicOrigin,
      trustedProxyIPs: deployment.trustedProxyIPs.join(",") || undefined,
    });
    config.dataDir = await directory(config.dataDir);
    config.workspace = await directory(config.workspace);
    const program = await realpath(executable);
    const fromProgram = relative(dirname(program), config.dataDir);
    if (!fromProgram || (fromProgram !== ".." && !fromProgram.startsWith(`..${sep}`) && !isAbsolute(fromProgram))) {
      throw new Error("数据目录须与离线包分开放置，不能放在程序目录下。");
    }
    if (await manager.inspect(zone)) throw new Error(`${name} 已安装；如需修改配置，先卸载。`);
    const other = await manager.inspect(zone === "yellow" ? "red" : "yellow");
    if (other) {
      const sameDir = windows ? other.config.dataDir.toLowerCase() === config.dataDir.toLowerCase() : other.config.dataDir === config.dataDir;
      if (sameDir || other.config.apiPort === config.apiPort) throw new Error("红区和黄区须使用独立的数据目录和监听端口。");
    }
    await manager.install(config, program);
    const registered = await manager.inspect(zone);
    if (!registered?.enabled) throw new Error(`${name} 未成功注册为开机自启服务。`);
    status(name, registered);
    return true;
  }

  const current = await manager.inspect(zone);
  if (command === "status") {
    status(name, current);
  } else if (!current) {
    if (command === "start") throw new Error(`${name} 未安装；请先运行 install。`);
    status(name);
  } else {
    const perform = current.state !== "running" || command !== "start";
    try {
      if (perform) await manager[command](zone);
    } catch (cause) {
      const log = windows ? windowsLogPath(current.config.dataDir) : `journalctl -u ${name}.service`;
      throw new Error(`${name} ${command} 失败：${String(cause)}\n日志: ${log}`, { cause });
    }
    const updated = await manager.inspect(zone);
    if (command === "start" && updated?.state !== "running") throw new Error(`${name} 未就绪。`);
    if (command === "stop" && updated?.state !== "stopped" && updated?.state !== "failed") {
      throw new Error(`${name} 未停止。`);
    }
    if (command === "uninstall" && updated) throw new Error(`${name} 仍已注册。`);
    status(name, updated);
  }
  return true;
}
