import { notifyLinuxReady } from "./linux.js";
import { decodeConfig } from "./shared.js";

export async function runManagedService(
  payload: string,
  start: (args: string[]) => Promise<{ stop(): Promise<void> } | undefined>,
): Promise<void> {
  const config = decodeConfig(payload);
  const windows = process.platform === "win32";
  const token = process.env.AIREQ_SCM_READY_TOKEN;
  if (windows ? !token || process.stdin.isTTY : !process.env.NOTIFY_SOCKET) {
    throw new Error("此入口必须由系统服务管理器启动。");
  }
  delete process.env.AIREQ_SCM_READY_TOKEN;
  process.chdir(config.workspace);
  const env: Record<string, string | undefined> = {
    OMP_CONFIG_ROOT: config.ompConfigRoot,
    ZCODE_DATA_DIR: config.dataDir,
    ZCODE_SERVER_WORKSPACE: config.workspace,
    ZCODE_EXCHANGE_DIR: config.exchangeDir,
    ZCODE_SERVER_HOST: config.host,
    ZCODE_PUBLIC_ORIGIN: config.publicOrigin,
    ZCODE_TRUSTED_PROXY_IPS: config.trustedProxyIPs,
    ZCODE_CLOUDDRAGON_MODE: config.useClouddragon ? "real" : undefined,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const stopped = new AbortController();
  const stop = () => stopped.abort();
  const shutdown = new Promise<void>((resolve) => stopped.signal.addEventListener("abort", () => resolve(), { once: true }));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (windows) {
    // SCM 的控制消息不能直接发送给 Bun，原生宿主通过私有管道传递停止请求。
    process.stdin.once("data", stop).once("end", stop).resume();
  }

  try {
    const args = ["--zone", config.zone, "--webPort", `${config.webPort}`, "--apiPort", `${config.apiPort}`, "-P", config.profile];
    if (config.useClouddragon) args.push("--use-clouddragon");
    const server = await start(args);
    if (!server) throw new Error("受管服务未启动。");
    try {
      if (!stopped.signal.aborted) {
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
