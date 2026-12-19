import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadDeployment, parseDeploymentArgs, resolveConfigPath } from "../options.js";
import { type StartupDiagnostics, StartupError } from "../startup-diagnostics.js";
import { linuxManager } from "./linux.js";
import { assertNoConflict, serviceDeployment } from "./runtime.js";
import { peerZone, samePath, serviceName, type ServiceRegistration } from "./shared.js";

export const serviceHelp = `aireq install|start|status|stop|uninstall [--config <路径>]
默认使用程序旁的 aireq.yaml；服务管理优先按已登记的配置路径定位。
Linux 安装绑定 sudo 发起的普通用户。需填写 dataDir。网页、HTTP API 和 WebSocket 共用 apiPort。`;

const manager = linuxManager;

function logLocation({ config, runtime, state }: ServiceRegistration): string {
  const startup = `journalctl -u ${serviceName(config.zone)}.service`;
  return state === "running" && runtime
    ? `${join(runtime.root, "logs")}\n启动诊断: ${startup}`
    : startup;
}

function status(path: string, registration?: ServiceRegistration): void {
  if (!registration) {
    process.stdout.write(`${path}: 未安装\n`);
    return;
  }
  const { config, state, enabled, termination } = registration;
  let details = "";
  if (state === "running") {
    const { runtime } = registration;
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
  const exited = termination
    ? `\n退出分类: ${termination.result}${termination.code !== undefined ? ` (${termination.kind}=${termination.code})` : ""}`
    : "";
  process.stdout.write(
    `${serviceName(config.zone)}: ${state}\n开机启动: ${enabled ? "是" : "否"}\n账号: ${config.runAs}\n配置: ${config.configPath}${details}${exited}\n日志: ${logLocation(registration)}\n`,
  );
}

export async function runServiceCommand(
  args: string[],
  executable: string,
  startup?: StartupDiagnostics,
): Promise<boolean> {
  const [command, ...flags] = args;
  if (
    command !== "install" &&
    command !== "start" &&
    command !== "status" &&
    command !== "stop" &&
    command !== "uninstall"
  )
    return false;
  if (startup) {
    startup.origin = "managed-cli";
    startup.operation = command;
    startup.stage = "config";
  }
  const parsed = parseDeploymentArgs(flags);
  if (parsed.help) {
    process.stdout.write(`${serviceHelp}\n`);
    return true;
  }

  const base = dirname(executable);
  const path = resolveConfigPath(parsed.config, base);
  if (command === "install") {
    const deployment = await loadDeployment(path, "offline", base);
    const zone = deployment.zone;
    if (startup) startup.stage = "manager";
    const program = await realpath(executable);
    if (await manager.inspect(zone))
      throw new StartupError(
        "service-already-installed",
        `${serviceName(zone)} 已安装；如需更改注册身份，先卸载。`,
      );
    const config = { zone, runAs: await manager.currentUser(zone), configPath: path };
    const peer = await manager.inspect(peerZone(zone));
    if (startup) startup.stage = "conflict";
    await assertNoConflict(config, deployment, peer, base);
    if (startup) startup.stage = "manager";
    await manager.install(config, program, deployment);
    const registered = await manager.inspect(zone);
    if (!registered?.enabled)
      throw new StartupError("service-not-ready", `${serviceName(zone)} 未成功注册为开机自启服务。`);
    status(path, registered);
    return true;
  }

  if (startup) startup.stage = "manager";
  const registrations = await Promise.all([manager.inspect("yellow"), manager.inspect("red")]);
  const current = registrations.find((item) => item && samePath(item.config.configPath, path));
  if (command === "status" || !current) {
    if (!current && command === "start")
      throw new StartupError("service-not-installed", `${path}: 未安装；请先运行 install。`);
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
      if (startup) startup.stage = "config";
      const deployment = await serviceDeployment(config, base);
      const peer = registrations.find((item) => item?.config.zone === peerZone(zone));
      if (startup) startup.stage = "conflict";
      await assertNoConflict(config, deployment, peer, base);
    }
    if (startup) startup.stage = "manager";
    await manager[command](zone);
  } catch (cause) {
    throw new Error(
      `${serviceName(zone)} ${command} 失败：${String(cause)}\n日志: ${logLocation(current)}`,
      { cause },
    );
  }
  const updated = await manager.inspect(zone);
  if (command === "start" && updated?.state !== "running")
    throw new StartupError("service-not-ready", `${serviceName(zone)} 未就绪。`);
  if (command === "stop" && updated?.state !== "stopped" && updated?.state !== "failed") {
    throw new Error(`${serviceName(zone)} 未停止。`);
  }
  if (command === "uninstall" && updated) throw new Error(`${serviceName(zone)} 仍已注册。`);
  status(path, updated);
  return true;
}
