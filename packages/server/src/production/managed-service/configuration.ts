import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { productConfigPath, saveDeploymentConfig, validateDeploymentConfig, type Deployment } from "../options.js";
import { readConfigSource } from "../product-config.js";
import { StartupError } from "../startup-diagnostics.js";
import { readStatus, stopInstance, withConfiguration } from "./runtime.js";
import { CommandError, commandFailure, errorCode, instance, type Instance, type Status, type StopPolicy, type Zone } from "./shared.js";
import { startBackground } from "./supervisor.js";

async function checkPort({ host, port }: Deployment) {
  const probe = createServer();
  const listening = Promise.withResolvers<void>();
  probe.once("error", listening.reject);
  probe.listen({ host, port, exclusive: true }, listening.resolve);
  try {
    await listening.promise;
  } catch (error) {
    if (errorCode(error) === "EADDRINUSE") {
      throw new CommandError(3, "port-in-use", `地址 ${host}:${port} 已被占用，未保存配置。`);
    }
    if (errorCode(error) === "EADDRNOTAVAIL" || errorCode(error) === "ENOTFOUND") {
      throw new CommandError(2, "invalid-address", `无法在本机绑定地址 ${host}:${port}，未保存配置。`);
    }
    throw error;
  }
  const closed = Promise.withResolvers<void>();
  probe.close((error) => error ? closed.reject(error) : closed.resolve());
  await closed.promise;
}

export function configRevision(source: string | undefined) {
  return source === undefined ? "absent" : createHash("sha256").update(source).digest("hex");
}

async function checkRevision(path: string, expected: string) {
  const source = await readConfigSource(path, true).catch((error: unknown) => {
    if (error instanceof StartupError && error.reason === "config-unreadable" && errorCode(error.cause) === "ENOENT") return undefined;
    throw error;
  });
  if (configRevision(source) !== expected) {
    throw new CommandError(3, "config-changed", "配置已被修改，请重新读取后再保存。", {
      startup: { stage: "config", reported: false, detail: { kind: "CommandError", code: "CONFIG_CHANGED", reason: "config-changed", commandExit: 3 } },
    });
  }
}

interface SaveSettings {
  target: Instance;
  base: string;
  source: string;
  restart: boolean;
  policy: StopPolicy;
  expectedRevision?: string;
}

export async function saveSettings({ target, base, source, restart, policy, expectedRevision }: SaveSettings) {
  const { product, productRoot } = target;
  const rootArgs = ["--root", productRoot];
  const resolveCandidate = (candidateArgs: string[]) => validateDeploymentConfig(candidateArgs, "offline", base, source);
  return withConfiguration(instance({ product, productRoot }), async () => {
    // 读时版本必须在共享配置锁内比对，防止两个窗口先后覆盖彼此的修改。
    const path = productConfigPath(productRoot);
    if (expectedRevision !== undefined) await checkRevision(path, expectedRevision);
    const saved = await resolveCandidate(rootArgs);
    const nextZones: Zone[] = saved.mode === "home" ? ["yellow", "red"] : [saved.zone];
    const zones: Zone[] = process.platform === "win32" ? ["yellow", "red"] : ["red"];
    const observations = await Promise.all(zones.map(async (zone) => {
      const current = instance({ product, productRoot, zone });
      return { current, status: await readStatus(current) };
    }));
    const next = await Promise.all(nextZones.map(async (zone) => {
      const candidateArgs = [...rootArgs, "--zone", zone];
      const effective = zone !== saved.zone ? await resolveCandidate(candidateArgs) : saved;
      const old = observations.find((one) => one.current.zone === zone)?.status;
      // This is only a preflight; the actual worker still has to bind the port.
      if (!old?.running || old.runtime?.host !== effective.host || old.runtime.port !== effective.port) await checkPort(effective);
      return { target: instance({ product, productRoot, zone }), args: candidateArgs, effective };
    }));
    const selected = next.find((one) => one.target.key === target.key)?.effective ?? saved;
    const commit = async () => {
      await saveDeploymentConfig(rootArgs, "offline", base, source);
      return selected;
    };
    const active = observations.filter(({ status }) => status.supervisorPid);
    if (!restart || !active.length) return commit();
    if (active.some(({ status }) => !status.running || !status.runtime || !status.generation)) {
      throw new CommandError(3, "instance-transition", "实例正在启动、恢复或排空，请稍后重试保存并重启。");
    }
    if (policy === "idle" && active.some(({ status }) => (status.activeTasks ?? 0) > 0)) {
      throw new CommandError(3, "tasks-active", "仍有任务运行，请使用 --wait 或 --force 保存并重启。");
    }
    const original = await readConfigSource(path, true);
    await validateDeploymentConfig(rootArgs, "offline", base, original);
    const rollbackDirectory = await mkdtemp(join(productRoot, ".config-rollback-"));
    const rollbackPath = join(rollbackDirectory, `${product}.yaml`);
    const stopped: typeof active = [];
    const resumed: { target: Instance; status: Status }[] = [];
    let committed = false;
    let retainOriginal = false;
    try {
      await writeFile(rollbackPath, original, { flag: "wx", mode: 0o600, flush: true });
      for (const one of active) {
        await stopInstance(one.current, policy, one.status.generation);
        stopped.push(one);
      }
      const result = await commit();
      committed = true;
      const switchedMode = active.some(({ status }) => status.mode !== saved.mode);
      for (const one of next) {
        if (!switchedMode && !active.some(({ current }) => current.key === one.target.key)) continue;
        const { status, started } = await startBackground(one.target, one.args, one.effective.mode);
        if (!started) throw new CommandError(3, "generation-changed", "其他实例已启动，无法确认新配置生效。");
        resumed.push({ target: one.target, status });
      }
      return result;
    } catch (error) {
      const rollback: string[] = [];
      let blockedByTasks = false;
      for (const one of resumed) {
        try {
          // 新实例可能已经接纳任务；回退不能继承对旧实例的强停授权。
          await stopInstance(one.target, policy === "wait" ? "wait" : "idle", one.status.generation);
        } catch (cause) {
          const failure = commandFailure(cause);
          blockedByTasks ||= failure.code === "tasks-active";
          rollback.push(failure.message);
        }
      }
      if (committed) {
        try { await saveDeploymentConfig(rootArgs, "offline", base, original); }
        catch (cause) {
          retainOriginal = true;
          rollback.push(`${commandFailure(cause).message} 原配置保留在 ${rollbackPath}。`);
        }
      }
      if (!rollback.length) {
        for (const { current, status } of stopped) {
          const originalArgs = [...rootArgs, "--zone", current.zone,
            ...(status.mode ? ["--mode", status.mode] : [])];
          try {
            // 保存文件可能含尚未生效的改动。只用实际运行快照重建旧进程，不把待生效值提前应用。
            const restored = await startBackground(current, originalArgs, status.mode, status.runtime);
            if (!restored.started) throw new CommandError(3, "generation-changed", "其他实例已启动，无法恢复原运行状态。");
          }
          catch (cause) { rollback.push(commandFailure(cause).message); }
        }
      }
      if (rollback.length) {
        const reason = blockedByTasks ? "tasks-active" : retainOriginal ? "config-restore-failed" : "instance-restore-failed";
        throw new CommandError(1, "config-rollback-failed", `${commandFailure(error).message} 恢复原运行状态失败：${rollback.join("；")}`, {
          startup: { stage: "config", reported: false, detail: {
            kind: "CommandError", code: "CONFIG_ROLLBACK_FAILED", reason: "config-rollback-failed", cause: { reason }, commandExit: 1,
          } },
        });
      }
      throw error;
    } finally {
      if (!retainOriginal) await rm(rollbackDirectory, { recursive: true, force: true });
    }
  });
}
