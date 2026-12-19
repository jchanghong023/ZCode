import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { prepareDirectories, physicalPath, type Deployment } from "../options.js";
import { type StartupDiagnostics, StartupError } from "../startup-diagnostics.js";
import { linuxManager, notifyLinuxReady } from "./linux.js";
import {
  assertNoConflict,
  publishRuntime,
  serviceDeployment,
  verifyLinuxConfigAccess,
} from "./runtime.js";
import { decodeConfig, peerZone } from "./shared.js";

export async function runManagedService(
  payload: string,
  start: (deployment: Deployment) => Promise<{ stop(): Promise<void> } | undefined>,
  startup: StartupDiagnostics,
): Promise<void> {
  startup.stage = "config";
  const config = decodeConfig(payload);
  if (!process.env.NOTIFY_SOCKET) {
    startup.stage = "notify";
    throw new StartupError("service-manager-required", "此入口必须由系统服务管理器启动。");
  }
  const pid = process.pid;

  const stopped = new AbortController();
  const stop = () => stopped.abort();
  const { promise: shutdown, resolve: signalShutdown } = Promise.withResolvers<void>();
  stopped.signal.addEventListener("abort", () => signalShutdown(), { once: true });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await verifyLinuxConfigAccess(config);
    const base = dirname(process.execPath);
    const deployment = await serviceDeployment(config, base);
    startup.stage = "runtime-state";
    await publishRuntime(config, pid, {
      ...deployment,
      root: await physicalPath(deployment.root),
    });
    startup.stage = "conflict";
    await assertNoConflict(
      config,
      deployment,
      await linuxManager.inspect(peerZone(config.zone)),
      base,
    );
    if (stopped.signal.aborted) return;
    startup.stage = "dirs";
    await prepareDirectories(deployment);
    process.chdir(deployment.workspace);
    const server = await start(deployment);
    if (!server) throw new StartupError("service-not-ready", "受管服务未启动。");
    try {
      if (!stopped.signal.aborted) {
        startup.stage = "runtime-state";
        await publishRuntime(config, pid, {
          ...deployment,
          root: await realpath(deployment.root),
          workspace: await realpath(deployment.workspace),
          discussionDirectory: await realpath(deployment.discussionDirectory),
        });
        startup.stage = "notify";
        await notifyLinuxReady(config.zone);
        await shutdown;
      }
    } catch (error) {
      // 停机清理可能另有故障；保留触发清理的首个启动错误和原阶段。
      startup.failure(error);
      throw error;
    } finally {
      startup.stage = "shutdown";
      await server.stop();
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
