import { diagnosticError } from "@zcode/services/logger";
import { assertStartupSafe } from "../maintenance/index.js";
import { prepareDirectories, type Deployment } from "../options.js";
import type { StartupStage } from "../startup-diagnostics.js";
import { acquireWriter, pollMs } from "./runtime.js";
import { CommandError, commandFailure, instance, type CommandFailure, type Instance, type StartHost, type Status, type StopPolicy, type Target, type Host } from "./shared.js";

export type WorkerRequest =
  | { operation: "boot"; deployment: Deployment; target: Target }
  | { id: number; operation: "status" | "stop"; policy?: StopPolicy };
export type WorkerMessage =
  | { event: "ready"; startedAt: string }
  | { event: "failure"; failure: CommandFailure }
  | { event: "stopping"; managed: boolean; interrupted: boolean }
  | { id: number; status?: Pick<Status, "activeTasks" | "handoff" | "addresses" | "memoryBytes" | "modelProbe">; failure?: CommandFailure };

function send(message: WorkerMessage) {
  if (process.connected) process.send?.(message);
}

// prepareWorkingDirectory wraps the fs error in a plain Error. Preserve its
// controlled OS classification without carrying its path or raw message forward.
function directoryFailure(error: unknown): unknown {
  const detail = diagnosticError(error);
  return detail.reason === "unclassified" && detail.causeCode && detail.causeReason
    ? Object.assign(new Error("启动目录不可用。"), { code: detail.causeCode })
    : error;
}

export async function runWorker(start: StartHost) {
  if (!process.send) throw new CommandError(2, "worker-not-managed", "工作进程必须由产品监督进程启动。");
  const boot = Promise.withResolvers<{ deployment: Deployment; target: Instance } | undefined>();
  const shutdown = Promise.withResolvers<StopPolicy>();
  let policy: StopPolicy | undefined;
  let server: Host | undefined;
  // 管理请求的应答可能超时；仅实际接纳的管理停机阻止监督进程重启，外部信号不作回执。
  const stop = (requested: StopPolicy, managed = true) => {
    if (policy && requested !== "force") return;
    const active = server?.activeTasks?.() ?? 0;
    if (requested === "idle" && active) {
      throw new CommandError(3, "tasks-active", `仍有 ${active} 项任务运行，请使用 --wait 或 --force。`);
    }
    if (!policy) server?.beginDrain?.();
    policy = requested;
    send({ event: "stopping", managed, interrupted: requested === "force" && active > 0 });
    shutdown.resolve(requested);
  };
  const terminate = () => {
    boot.resolve(undefined);
    stop("force", false);
  };
  let orphaned = false;
  const disconnect = () => {
    orphaned = true;
    setTimeout(() => {
      if (process.platform === "linux") process.kill(-process.pid, "SIGKILL");
      else process.exit(1);
    }, 5000).unref();
    terminate();
  };
  const command = (message: WorkerRequest) => {
    if (message.operation === "boot") {
      boot.resolve({ deployment: message.deployment, target: instance(message.target) });
      return;
    }
    try {
      if (message.operation === "stop") stop(message.policy!);
      send({ id: message.id, status: {
        activeTasks: server?.activeTasks?.() ?? 0,
        handoff: server?.handoff?.(),
        modelProbe: server?.modelProbe?.(),
        addresses: server?.addresses,
        memoryBytes: process.platform === "win32" ? undefined : process.memoryUsage().rss,
      } });
    } catch (error) {
      send({ id: message.id, failure: commandFailure(error) });
    }
  };
  process.on("message", command);
  process.once("disconnect", disconnect);
  process.once("SIGINT", terminate);
  process.once("SIGTERM", terminate);
  let stage: StartupStage = "config";
  try {
    const input = await boot.promise;
    if (!input || policy) return;
    const { deployment, target } = input;
    stage = "conflict";
    const release = await acquireWriter(target);
    try {
      if (policy) return;
      stage = "config";
      await assertStartupSafe(target);
      if (policy) return;
      stage = "dirs";
      await prepareDirectories(deployment).catch((error: unknown) => { throw directoryFailure(error); });
      if (policy) return;
      await Promise.resolve(process.chdir(deployment.workspace)).catch((error: unknown) => { throw directoryFailure(error); });
      stage = "listen";
      server = await start(deployment);
      if (!server) throw new Error("服务启动未返回可用监听实例。");
      try {
        if (!policy) send({ event: "ready", startedAt: new Date().toISOString() });
        await shutdown.promise;
        while (policy === "wait" && (server.activeTasks?.() ?? 0) > 0) await Bun.sleep(pollMs);
      } finally {
        await server.stop();
      }
    } finally { await release(); }
  } catch (error) {
    send({ event: "failure", failure: commandFailure(error, stage) });
    throw error;
  } finally {
    process.off("message", command);
    process.off("disconnect", disconnect);
    process.off("SIGINT", terminate);
    process.off("SIGTERM", terminate);
    if (orphaned && process.platform === "linux") process.kill(-process.pid, "SIGKILL");
    if (process.connected) process.disconnect?.();
  }
}
