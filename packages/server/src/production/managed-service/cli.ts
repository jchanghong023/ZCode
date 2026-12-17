import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { loadDeployment, parseDeploymentArgs, resolveConfigPath } from "../options.js";
import { linuxManager } from "./linux.js";
import { assertNoConflict, serviceDeployment } from "./runtime.js";
import {
  peerZone,
  samePath,
  serviceName,
  windowsLogPath,
  windowsStartupLog,
  type ServiceRegistration,
} from "./shared.js";
import { windowsManager } from "./windows.js";

export const serviceHelp = `aireq install|start|status|stop|uninstall [--config <路径>]
默认使用程序旁的 aireq.yaml；服务管理优先按已登记的配置路径定位。
安装需在配置中填写 account、workspace 和 dataDir。网页、HTTP API 和 WebSocket 共用 apiPort。`;

const windows = process.platform === "win32";
const manager = windows ? windowsManager : linuxManager;

function logLocation({ config, runtime, state }: ServiceRegistration): string {
  if (!windows) return `journalctl -u ${serviceName(config.zone)}.service`;
  if (config.configPath === undefined) return windowsLogPath(config.dataDir);
  const startup = windowsStartupLog(config.zone);
  return state === "running" && runtime
    ? `${windowsLogPath(runtime.root)}\n启动诊断: ${startup}`
    : startup;
}

function status(path: string, registration?: ServiceRegistration): void {
  if (!registration) {
    process.stdout.write(`${path}: 未安装\n`);
    return;
  }
  const { config, state, enabled } = registration;
  let details = "";
  if (state === "running") {
    const runtime =
      registration.runtime ??
      (config.configPath === undefined && {
        host: config.host,
        port: config.apiPort,
        root: config.dataDir,
        workspace: config.workspace,
        discussionDirectory: config.workspace,
      });
    if (runtime) {
      const host =
        runtime.host.includes(":") && !runtime.host.startsWith("[")
          ? `[${runtime.host}]`
          : runtime.host;
      details = `\n监听: http://${host}:${runtime.port}\n数据目录: ${runtime.root}\n工作目录: ${runtime.workspace}\n自由讨论目录: ${runtime.discussionDirectory}`;
    } else {
      details = "\n实际运行配置: 不可用";
    }
  }
  process.stdout.write(
    `${serviceName(config.zone)}: ${state}\n开机启动: ${enabled ? "是" : "否"}\n账号: ${config.account}\n配置: ${config.configPath ?? "旧快照模式（未绑定文件）"}${details}\n日志: ${logLocation(registration)}\n`,
  );
}

export async function runServiceCommand(args: string[], executable: string): Promise<boolean> {
  const [command, ...flags] = args;
  if (
    command !== "install" &&
    command !== "start" &&
    command !== "status" &&
    command !== "stop" &&
    command !== "uninstall"
  )
    return false;
  const parsed = parseDeploymentArgs(flags);
  if (parsed.help) {
    process.stdout.write(`${serviceHelp}\n`);
    return true;
  }

  const base = dirname(executable);
  const path = resolveConfigPath(parsed.config, base);
  if (command === "install") {
    const deployment = await loadDeployment(path, "offline", base);
    if (!deployment.account) throw new Error(`${path}: 安装服务必须填写 account。`);
    const zone = deployment.zone;
    const program = await realpath(executable);
    if (await manager.inspect(zone))
      throw new Error(`${serviceName(zone)} 已安装；如需更改注册身份，先卸载。`);
    const config = { zone, account: deployment.account, configPath: path };
    await assertNoConflict(config, deployment, await manager.inspect(peerZone(zone)), base);
    await manager.install(config, program, deployment);
    const registered = await manager.inspect(zone);
    if (!registered?.enabled) throw new Error(`${serviceName(zone)} 未成功注册为开机自启服务。`);
    status(path, registered);
    return true;
  }

  const registrations = await Promise.all([manager.inspect("yellow"), manager.inspect("red")]);
  let current = registrations.find(
    (item) => item?.config.configPath !== undefined && samePath(item.config.configPath, path),
  );
  if (!current && registrations.some((item) => item && item.config.configPath === undefined)) {
    // A valid YAML selects a legacy registration only by zone, never by settings.
    const { zone } = await loadDeployment(path, "offline", base);
    current = registrations.find(
      (item) => item?.config.zone === zone && item.config.configPath === undefined,
    );
  }
  if (command === "status" || !current) {
    if (!current && command === "start") throw new Error(`${path}: 未安装；请先运行 install。`);
    status(path, current);
    return true;
  }

  const { config, state } = current;
  const { zone } = config;
  if (command === "start" && state === "running") {
    status(path, current);
    return true;
  }
  try {
    if (command === "start" && state !== "starting") {
      const deployment = await serviceDeployment(config, base);
      const peer = registrations.find((item) => item?.config.zone === peerZone(zone));
      await assertNoConflict(config, deployment, peer, base);
    }
    await manager[command](zone);
  } catch (cause) {
    throw new Error(
      `${serviceName(zone)} ${command} 失败：${String(cause)}\n日志: ${logLocation(current)}`,
      { cause },
    );
  }
  const updated = await manager.inspect(zone);
  if (command === "start" && updated?.state !== "running")
    throw new Error(`${serviceName(zone)} 未就绪。`);
  if (command === "stop" && updated?.state !== "stopped" && updated?.state !== "failed") {
    throw new Error(`${serviceName(zone)} 未停止。`);
  }
  if (command === "uninstall" && updated) throw new Error(`${serviceName(zone)} 仍已注册。`);
  status(path, updated);
  return true;
}
