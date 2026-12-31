import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { productConfigPath, validatePaths, type Deployment } from "../options.js";
import { projectStartupFailure, StartupDiagnostics, StartupError } from "../startup-diagnostics.js";
import { pollMs, readStatus, recordFailure, serveManager } from "./runtime.js";
import { CommandError, commandFailure, errorCode, runtimeValues, type CommandFailure, type Instance, type Mode, type RuntimeValues, type StartupFailureReport, type Status, type StopPolicy, type Target } from "./shared.js";
import { bindWindowsWorker } from "./windows.js";
import type { WorkerMessage, WorkerRequest } from "./worker.js";

export function executableArgs(args: string[]) {
  return /^bun(?:\.exe)?$/i.test(basename(process.execPath)) ? [process.argv[1]!, ...args] : args;
}

export async function startBackground(target: Instance, args: string[], mode?: Mode, resume?: RuntimeValues) {
  const ready = (status: Status, launchedPid?: number) => {
    if (mode && status.mode && status.mode !== mode) {
      throw new CommandError(3, "mode-conflict", `目标当前以 ${status.mode} 运行，请先停止后再切换模式。`);
    }
    // 并发启动可能由另一条命令取得管理权；回滚只能停止本次实际启动的实例。
    return { status, started: launchedPid !== undefined && status.supervisorPid === launchedPid };
  };
  const initial = await readStatus(target);
  if (initial.state === "running") return ready(initial);
  const launched = Date.now();
  const child = initial.supervisorPid ? undefined : spawn(process.execPath, executableArgs(["__supervise", ...args]), {
    detached: true, stdio: resume ? ["ignore", "ignore", "ignore", "ipc"] : "ignore", windowsHide: true,
  });
  let launchError: Error | undefined;
  if (child && resume) {
    child.once("message", () => {
      child.send({ runtime: resume, mode }, (error) => { if (error) launchError = error; });
    });
  }
  let competingUntil: number | undefined;
  child?.once("error", (error) => { launchError = error; });
  child?.unref();
  const deadline = launched + 45_000;
  while (Date.now() < deadline) {
    const status = await readStatus(target);
    if (status.state === "running") return ready(status, child?.pid);
    if (launchError) throw launchError;
    if (status.state === "failed" && (status.failedAt ?? 0) >= launched) {
      throw new CommandError(status.failureExit ?? 1, status.failureCode ?? "start-failed",
        status.lastFailure ?? "后台监督进程启动失败。", { startup: status.failureStartup });
    }
    if (!status.supervisorPid && child && (child.exitCode !== null || child.signalCode !== null)) {
      if (child.exitCode === 3) competingUntil ??= Date.now() + 1000;
      if (!competingUntil || Date.now() >= competingUntil) {
        throw new CommandError(child.exitCode === 3 ? 3 : 1, "start-failed", "后台监督进程在就绪前退出。");
      }
    }
    if (status.state === "draining") throw new CommandError(3, "instance-draining", "目标正在排空，请在停止后启动。");
    await Bun.sleep(pollMs);
  }
  throw new CommandError(1, "start-timeout", "后台服务未在等待期限内报告就绪；请查询 status 或 doctor。");
}

function launchWorker(
  target: Target,
  deployment: Deployment,
  foreground: boolean,
  onReady: () => void,
  onInterrupted: () => void,
): Worker {
  const linux = process.platform === "linux";
  const child = spawn(process.execPath, executableArgs(["__worker"]), {
    detached: linux,
    stdio: foreground ? ["ignore", 2, 2, "ipc"] : ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  });
  const done = Promise.withResolvers<CommandFailure | undefined>();
  const pending = new Map<number, (answer: Extract<WorkerMessage, { id: number }> | undefined) => void>();
  let requestId = 0;
  let failure: CommandFailure | undefined;
  let stopping = false;
  let startedAt: string | undefined;
  child.on("message", (message: WorkerMessage) => {
    if ("id" in message) pending.get(message.id)?.(message);
    else if (message.event === "ready") {
      startedAt = message.startedAt;
      onReady();
    } else if (message.event === "stopping") {
      stopping ||= message.managed;
      if (message.interrupted) onInterrupted();
    } else failure = message.failure;
  });
  child.once("error", (error) => {
    failure ??= commandFailure(error);
    if (!child.pid) done.resolve(failure);
  });
  let releaseJob: (() => void) | undefined;
  child.once("close", (code, signal) => {
    releaseJob?.();
    if (linux && child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); }
      catch (error) { if (errorCode(error) !== "ESRCH") failure ??= commandFailure(error); }
    }
    done.resolve(failure ?? (code === 0 ? undefined
      : { exit: 1, code: "worker-exit", message: `工作进程退出（${signal ?? code}）。` }));
  });
  try {
    if (process.platform === "win32" && child.pid) releaseJob = bindWindowsWorker(child.pid);
    child.send({ operation: "boot", deployment, target } satisfies WorkerRequest, (error) => {
      if (error) {
        failure ??= commandFailure(error);
        child.kill();
      }
    });
  } catch (error) {
    failure = commandFailure(error);
    child.kill();
  }
  return {
    child, done: done.promise, generation: randomUUID(), get startedAt() { return startedAt; },
    get stopping() { return stopping; },
    query: async (operation: "status" | "stop", policy?: StopPolicy) => {
      if (!child.connected) return;
      const id = ++requestId;
      const answer = Promise.withResolvers<Extract<WorkerMessage, { id: number }> | undefined>();
      pending.set(id, answer.resolve);
      const timer = setTimeout(() => answer.resolve(undefined), 1100);
      child.send({ id, operation, policy } satisfies WorkerRequest, (error) => {
        if (error) answer.resolve(undefined);
      });
      try {
        const result = await Promise.race([answer.promise, done.promise.then(() => undefined)]);
        if (result?.failure) throw new CommandError(result.failure.exit, result.failure.code, result.failure.message);
        return result?.status;
      } finally {
        clearTimeout(timer);
        pending.delete(id);
      }
    },
  };
}

interface Worker {
  child: ChildProcess;
  done: Promise<CommandFailure | undefined>;
  generation: string;
  readonly startedAt?: string;
  readonly stopping: boolean;
  query(operation: "status" | "stop", policy?: StopPolicy): Promise<Pick<Status, "activeTasks" | "handoff" | "addresses" | "memoryBytes" | "modelProbe"> | undefined>;
}

export async function supervise(target: Instance, version: string, load: () => Promise<Deployment>, foreground: boolean, onReady?: (status: Status) => void) {
  const generation = randomUUID();
  const startup = new StartupDiagnostics("managed-cli", version, target);
  let state: Status["state"] = "starting";
  let lastFailure: string | undefined;
  let deployment: Deployment | undefined;
  let worker: Worker | undefined;
  let requested: StopPolicy | undefined;
  let killedForStop = false;
  let announced = false;
  const wakeup = Promise.withResolvers<void>();
  const logInterruption = () => {
    startup.operation = "stop";
    startup.write("shutdown", new StartupError("forced-task-interruption", "强制停止已中断在途任务，未决状态不记为成功。"));
  };
  const requestStop = async (policy: StopPolicy) => {
    if (requested && (policy !== "force" || requested === "force")) return;
    const current = worker;
    const accepted = await current?.query("stop", policy);
    if (current && !accepted && !current.stopping && policy !== "force") {
      throw new CommandError(3, "worker-unresponsive", "工作进程未确认停止请求；请重新查询，或明确使用 --force。");
    }
    requested = policy;
    wakeup.resolve();
    if (current && policy === "force") {
      const kill = () => {
        if (current.child.exitCode !== null || current.child.signalCode !== null) return;
        killedForStop = current.child.kill("SIGKILL");
        if (killedForStop) logInterruption();
      };
      if (!accepted) kill();
      else {
        const timeout = setTimeout(kill, 5000);
        void current.done.then(() => clearTimeout(timeout));
      }
    }
  };
  const status = async (observe = true): Promise<Status> => {
    const current = worker;
    const observation = observe && current?.startedAt ? await current.query("status") : undefined;
    const currentState = requested || current?.stopping ? "draining"
      : current?.startedAt && observation ? "running" : state;
    const startedAt = current?.startedAt;
    const memoryBytes = observation?.memoryBytes;
    return {
      state: currentState, running: currentState === "running", version, generation,
      supervisorPid: process.pid, pid: current?.child.pid, workerGeneration: current?.generation,
      startedAt, uptimeMs: startedAt ? Date.now() - Date.parse(startedAt) : undefined,
      ...observation, memoryBytes: memoryBytes == null ? null : memoryBytes + process.memoryUsage().rss,
      mode: deployment?.mode, runtime: deployment && runtimeValues(deployment), lastFailure,
    };
  };
  const release = await serveManager(target, generation, async (request) => {
    if (request.operation === "stop") await requestStop(request.policy!);
    return status(request.operation === "status");
  });
  const stop = () => { void requestStop("force").catch(() => worker?.child.kill()); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    startup.stage = "config";
    if (!foreground && process.connected && process.send) {
      // 保存配置可能尚未生效，甚至与原运行模式不兼容。只从父进程私有通道恢复原值。
      const snapshot = Promise.withResolvers<{ runtime: RuntimeValues; mode: Mode }>();
      process.once("message", (message) => snapshot.resolve(message as { runtime: RuntimeValues; mode: Mode }));
      process.once("disconnect", () => snapshot.reject(new Error("恢复运行参数前管理命令已断开。")));
      process.send("resume");
      const { runtime, mode } = await snapshot.promise;
      process.disconnect?.();
      const { product, productRoot, zone } = target;
      if (!mode || !zone || runtime.root !== join(productRoot, zone) || runtime.discussionDirectory !== join(runtime.root, "discussion")) {
        throw new CommandError(3, "resume-mismatch", "原运行参数与恢复目标不匹配。");
      }
      deployment = {
        ...runtime, product, productRoot, zone, mode, configPath: productConfigPath(productRoot), webPort: runtime.port,
      };
      await validatePaths(deployment, "offline", dirname(process.execPath));
    } else {
      deployment = await load();
    }
    const failures: number[] = [];
    while (!requested) {
      startup.stage = "listen";
      worker = launchWorker(target, deployment, foreground, () => {
        if (onReady && !announced) {
          void status().then((current) => {
            if (current.running && !announced) { announced = true; onReady(current); }
          });
        }
      }, logInterruption);
      const failure = await worker.done;
      const hadStarted = Boolean(worker.startedAt);
      // 请求超时只结束本次等待；同一工作进程稍后仍可能受理停止，不能当作崩溃重启。
      const stopped = requested || worker.stopping;
      worker = undefined;
      if (stopped) {
        startup.stage = "shutdown";
        if (failure && !killedForStop) throw new CommandError(failure.exit, failure.code, failure.message);
        break;
      }
      lastFailure = failure?.message ?? "工作进程未收到停止请求即退出。";
      if (!hadStarted && failures.length === 0) {
        throw new CommandError(failure?.exit ?? 1, failure?.code ?? "worker-exit", lastFailure, {
          startup: failure?.startup,
        });
      }
      if (failure?.startup) {
        if (!failure.startup.reported)
          startup.writeProjected(failure.startup.stage, failure.startup.detail);
      } else {
        startup.write("listen", new Error(lastFailure));
      }
      const now = Date.now();
      while (failures.length && now - failures[0]! > 300_000) failures.shift();
      if (failures.length >= 3) {
        throw new CommandError(1, failure?.code ?? "service-not-ready",
          `五分钟内已达到三次自动重启上限：${lastFailure}`, {
            startup: failure?.startup && { ...failure.startup, reported: true },
          });
      }
      failures.push(now);
      state = "recovering";
      await Promise.race([Bun.sleep(pollMs * 4), wakeup.promise]);
    }
  } catch (error) {
    const failure = commandFailure(error);
    const { message, code, exit } = failure;
    if (failure.startup) {
      if (!failure.startup.reported)
        startup.writeProjected(failure.startup.stage, failure.startup.detail);
    } else {
      startup.failure(error);
    }
    const failureStartup: StartupFailureReport = {
      stage: failure.startup?.stage ?? startup.stage,
      detail: failure.startup?.detail ?? projectStartupFailure(error),
      reported: true,
    };
    await recordFailure(target, {
      state: "failed", running: false, generation, version, mode: deployment?.mode,
      lastFailure: message, failureExit: exit, failureCode: code, failureStartup,
    });
    throw error;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await release();
  }
}
