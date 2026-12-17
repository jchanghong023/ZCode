import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { physicalPath, type Deployment } from "../options.js";
import { linuxManager, notifyLinuxReady } from "./linux.js";
import {
  assertNoConflict,
  publishRuntime,
  serviceDeployment,
  verifyLinuxConfigAccess,
} from "./runtime.js";
import { decodeConfig, peerZone, windowsLogPath } from "./shared.js";
import { windowsManager } from "./windows.js";

export async function runManagedService(
  payload: string,
  start: (deployment: Deployment) => Promise<{ stop(): Promise<void> } | undefined>,
): Promise<void> {
  const config = decodeConfig(payload);
  const windows = process.platform === "win32";
  const manager = windows ? windowsManager : linuxManager;
  const token = process.env.AIREQ_SCM_READY_TOKEN;
  if (windows ? !token || process.stdin.isTTY : !process.env.NOTIFY_SOCKET) {
    throw new Error("此入口必须由系统服务管理器启动。");
  }
  const pid = windows ? Number(process.env.AIREQ_SCM_HOST_PID) : process.pid;
  delete process.env.AIREQ_SCM_READY_TOKEN;
  delete process.env.AIREQ_SCM_HOST_PID;

  const stopped = new AbortController();
  const stop = () => stopped.abort();
  const { promise: shutdown, resolve: signalShutdown } = Promise.withResolvers<void>();
  stopped.signal.addEventListener("abort", () => signalShutdown(), { once: true });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (windows) {
    // SCM 的控制消息不能直接发送给 Bun，原生宿主通过私有管道传递停止请求。
    process.stdin.once("data", stop).once("end", stop).resume();
  }

  try {
    if (config.configPath !== undefined) {
      if (windows) {
        if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("缺少有效的 SCM 宿主进程 ID。");
      } else {
        await verifyLinuxConfigAccess(config);
      }
    }
    const base = dirname(process.execPath);
    const deployment = await serviceDeployment(config, base);
    if (config.configPath !== undefined) {
      await publishRuntime(config, pid, {
        ...deployment,
        root: await physicalPath(deployment.root),
      });
    }
    await assertNoConflict(config, deployment, await manager.inspect(peerZone(config.zone)), base);
    if (stopped.signal.aborted) return;
    if (windows && config.configPath !== undefined) {
      const log = Buffer.from(windowsLogPath(deployment.root)).toString("base64");
      process.stdout.write(`${token}:log:${log}\n`);
    }
    process.chdir(deployment.workspace);
    const server = await start(deployment);
    if (!server) throw new Error("受管服务未启动。");
    try {
      if (!stopped.signal.aborted) {
        if (config.configPath !== undefined) {
          await publishRuntime(config, pid, {
            ...deployment,
            root: await realpath(deployment.root),
            workspace: await realpath(deployment.workspace),
            discussionDirectory: await realpath(deployment.discussionDirectory),
          });
        }
        if (windows) process.stdout.write(`${token}\n`);
        else await notifyLinuxReady(config.zone);
        await shutdown;
      }
    } finally {
      await server.stop();
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (windows) process.stdin.off("data", stop).off("end", stop).pause();
  }
}
