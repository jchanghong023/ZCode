import { readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { loadDeployment, physicalPath, type Deployment } from "../options.js";
import {
  samePath,
  windowsControlDirectory,
  type ManagedConfig,
  type RuntimeValues,
  type ServiceBinding,
  type ServiceRegistration,
} from "./shared.js";

export async function serviceDeployment(config: ManagedConfig, base: string): Promise<Deployment> {
  if (config.configPath !== undefined) {
    const deployment = await loadDeployment(config.configPath, "offline", base);
    const windows = process.platform === "win32";
    const account = windows ? deployment.account?.toLowerCase() : deployment.account;
    const registered = windows ? config.account.toLowerCase() : config.account;
    if (deployment.zone !== config.zone || account !== registered) {
      throw new Error(
        `${config.configPath}: zone 或 account 与服务登记不符；更改身份须先卸载再安装。`,
      );
    }
    return deployment;
  }
  return {
    configPath: "",
    account: config.account,
    zone: config.zone,
    root: config.dataDir,
    workspace: config.workspace,
    discussionDirectory: config.workspace,
    profile: config.profile,
    host: config.host,
    port: config.apiPort,
    webPort: config.apiPort,
    exchange:
      config.exchangeDir ?? join(config.dataDir, config.zone === "red" ? "inbox" : "outbox"),
    ompConfigRoot: config.ompConfigRoot,
    cloud: config.zone === "red" ? "disabled" : config.useClouddragon ? "real" : "mock",
    localTuiHistory: config.zone === "yellow",
    appendAdmins: [],
    computer: false,
  };
}

async function sameFile(first: string, second: string): Promise<boolean> {
  if (samePath(first, second)) return true;
  const [a, b] = await Promise.all(
    [first, second].map((path) =>
      stat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes(error.code ?? "")) return undefined;
        throw error;
      }),
    ),
  );
  return !!a && !!b && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

export async function assertNoConflict(
  config: ManagedConfig,
  values: RuntimeValues,
  peer: ServiceRegistration | undefined,
  base: string,
): Promise<void> {
  if (!peer) return;
  if (
    config.configPath !== undefined &&
    peer.config.configPath !== undefined &&
    (await sameFile(config.configPath, peer.config.configPath))
  ) {
    throw new Error("红区和黄区不能登记同一个配置文件（configPath）。");
  }
  // At startup both workers publish their validated candidate before this check.
  // Once either worker is running, comparing its edited YAML would miss conflicts.
  const active = peer.state === "running" || peer.state === "starting" || peer.state === "stopping";
  const actual = active ? peer.runtime : undefined;
  if (peer.config.configPath !== undefined && peer.state === "running" && !actual) {
    throw new Error("无法读取另一区正在运行的服务配置，不能确认两区隔离。");
  }
  const other =
    actual ??
    (await serviceDeployment(peer.config, base).catch((error: unknown) => {
      // A broken or unreadable peer file cannot start. Its worker will perform
      // the same check using our published values if that file is repaired.
      if (peer.config.configPath === undefined) throw error;
      return undefined;
    }));
  if (other) {
    const [selfRoot, peerRoot] = await Promise.all([
      physicalPath(values.root),
      actual
        ? actual.root
        : physicalPath(other.root).catch((error: NodeJS.ErrnoException) => {
            if (["EACCES", "EPERM"].includes(error.code ?? "")) return other.root;
            throw error;
          }),
    ]);
    if (await sameFile(selfRoot, peerRoot)) {
      throw new Error("红区和黄区须使用独立的数据目录（dataDir）。");
    }
  }
  if (other?.port === values.port) throw new Error("红区和黄区须使用不同的监听端口（apiPort）。");
}

const runtimeSchema = z.strictObject({
  pid: z.number().int().positive(),
  configPath: z.string(),
  values: z.strictObject({
    host: z.string(),
    port: z.number().int().min(1).max(65535),
    root: z.string(),
    workspace: z.string(),
    discussionDirectory: z.string(),
  }),
});

function runtimePath(config: ServiceBinding): string {
  return process.platform === "win32"
    ? join(windowsControlDirectory(config.zone), "runtime.json")
    : `/run/aireq-${config.zone}/runtime.json`;
}

export async function readRuntime(
  config: ServiceBinding,
  pid: number,
): Promise<RuntimeValues | undefined> {
  try {
    const report = runtimeSchema.safeParse(JSON.parse(await readFile(runtimePath(config), "utf8")));
    if (!report.success || report.data.configPath !== config.configPath) return undefined;
    if (report.data.pid === pid) return report.data.values;
    if (pid === 0) {
      // Windows SCM may not return a PID during Start Pending. A live candidate
      // is still relevant for cross-zone checks, but never reported as running.
      try {
        process.kill(report.data.pid, 0);
      } catch (error) {
        if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? ""))
          return undefined;
      }
      return report.data.values;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error as NodeJS.ErrnoException).code) throw error;
  }
}

export async function publishRuntime(
  config: ServiceBinding,
  pid: number,
  values: RuntimeValues,
): Promise<void> {
  const path = runtimePath(config);
  const temporary = `${path}.${process.pid}`;
  const { host, port, root, workspace, discussionDirectory } = values;
  await writeFile(
    temporary,
    JSON.stringify({
      pid,
      configPath: config.configPath,
      values: { host, port, root, workspace, discussionDirectory },
    }),
    { flag: "wx", mode: 0o644 },
  );
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function verifyLinuxConfigAccess(config: ServiceBinding): Promise<void> {
  const absolute = await realpath(config.configPath);
  if (!samePath(absolute, config.configPath)) {
    throw new Error(`${config.configPath}: 服务配置及其父目录不得使用符号链接。`);
  }
  for (let path = absolute; ; path = dirname(path)) {
    const file = await stat(path);
    if (file.uid !== 0 || (file.mode & 0o022) !== 0) {
      throw new Error(`${path}: 服务配置及其父目录须由 root 所有，且其他用户不可写。`);
    }
    if (path === "/") break;
  }
}
