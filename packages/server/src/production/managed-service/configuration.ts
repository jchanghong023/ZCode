import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { productConfigPath, saveDeploymentConfig, validateDeploymentConfig, type Deployment } from "../options.js";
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

interface SaveSettings {
  target: Instance;
  base: string;
  source: string;
  restart: boolean;
  policy: StopPolicy;
}

export async function saveSettings({ target, base, source, restart, policy }: SaveSettings) {
  const { product, productRoot } = target;
  const rootArgs = ["--root", productRoot];
  const resolveCandidate = (candidateArgs: string[]) => validateDeploymentConfig(candidateArgs, "offline", base, source, product);
  return withConfiguration(instance({ product, productRoot }), async () => {
    const saved = await resolveCandidate(rootArgs);
    const nextZones: (Zone | undefined)[] = product === "omp-chat" ? [undefined]
      : saved.mode === "home" ? ["yellow", "red"] : [saved.zone];
    if (process.platform === "win32" && saved.mode === "company" && saved.zone !== "yellow") {
      throw new CommandError(2, "invalid-zone", "Windows 公司环境仅支持黄区。");
    }
    const zones: (Zone | undefined)[] = product === "omp-chat" ? [undefined]
      : process.platform === "win32" ? ["yellow", "red"] : ["red"];
    const observations = await Promise.all(zones.map(async (zone) => {
      const current = instance({ product, productRoot, zone });
      return { current, status: await readStatus(current) };
    }));
    const next = await Promise.all(nextZones.map(async (zone) => {
      const candidateArgs = zone ? [...rootArgs, "--zone", zone] : rootArgs;
      const effective = zone && zone !== saved.zone ? await resolveCandidate(candidateArgs) : saved;
      const old = observations.find((one) => one.current.zone === zone)?.status;
      // This is only a preflight; the actual worker still has to bind the port.
      if (!old?.running || old.runtime?.host !== effective.host || old.runtime.port !== effective.port) await checkPort(effective);
      return { target: instance({ product, productRoot, zone }), args: candidateArgs, effective };
    }));
    const selected = next.find((one) => one.target.key === target.key)?.effective ?? saved;
    const commit = async () => {
      await saveDeploymentConfig(rootArgs, "offline", base, source, product);
      return selected;
    };
    const active = observations.filter(({ status }) => status.supervisorPid);
    if (!restart || !active.length) return commit();
    if (active.some(({ status }) => !status.running)) {
      throw new CommandError(3, "instance-transition", "实例正在启动、恢复或排空，请稍后重试保存并重启。");
    }
    if (policy === "idle" && active.some(({ status }) => (status.activeTasks ?? 0) > 0)) {
      throw new CommandError(3, "tasks-active", "仍有任务运行，请使用 --wait 或 --force 保存并重启。");
    }
    const original = await readFile(productConfigPath(productRoot, product), "utf8");
    await validateDeploymentConfig(rootArgs, "offline", base, original, product);
    const rollbackDirectory = await mkdtemp(join(productRoot, ".config-rollback-"));
    const rollbackPath = join(rollbackDirectory, `${product}.yaml`);
    const stopped: typeof active = [];
    const resumed: { target: Instance; status: Status }[] = [];
    let committed = false;
    let retainOriginal = false;
    try {
      await writeFile(rollbackPath, original, { flag: "wx", mode: 0o600, flush: true });
      for (const one of active) {
        stopped.push(one);
        await stopInstance(one.current, policy);
      }
      const result = await commit();
      committed = true;
      const switchedMode = active.some(({ status }) => status.mode !== saved.mode);
      for (const one of next) {
        if (!switchedMode && !active.some(({ current }) => current.key === one.target.key)) continue;
        resumed.push({ target: one.target, status: await startBackground(one.target, one.args, one.effective.mode) });
      }
      return result;
    } catch (error) {
      const rollback: string[] = [];
      for (const one of resumed) {
        try {
          if ((await readStatus(one.target)).generation === one.status.generation) await stopInstance(one.target, "force");
        } catch (cause) { rollback.push(commandFailure(cause).message); }
      }
      if (committed) {
        try { await saveDeploymentConfig(rootArgs, "offline", base, original, product); }
        catch (cause) {
          retainOriginal = true;
          rollback.push(`${commandFailure(cause).message} 原配置保留在 ${rollbackPath}。`);
        }
      }
      if (!rollback.length) {
        for (const { current, status } of stopped) {
          const originalArgs = [...rootArgs, ...(current.zone ? ["--zone", current.zone] : []),
            ...(status.mode ? ["--mode", status.mode] : [])];
          try { await startBackground(current, originalArgs, status.mode); }
          catch (cause) { rollback.push(commandFailure(cause).message); }
        }
      }
      if (rollback.length) throw new CommandError(1, "config-rollback-failed", `${commandFailure(error).message} 恢复原运行状态失败：${rollback.join("；")}`);
      throw error;
    } finally {
      if (!retainOriginal) await rm(rollbackDirectory, { recursive: true, force: true });
    }
  });
}
