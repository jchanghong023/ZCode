import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { constants, homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { developmentPaths } from "../../../scripts/start-production.ts";
import { prepareVidaiMockOmpProfile } from "../../../scripts/vidaimock.ts";
import { seedAnonymousAllowlist } from "../../anonymous-allowlist.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const host = "127.0.0.1";
const windows = process.platform === "win32";
const execute = promisify(execFile);
const platformKeys = new Set([
  "PATH",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
]);

function platformEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const selected: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const name = windows ? key.toUpperCase() : key;
    if (platformKeys.has(name)) selected[name] = value;
  }
  return selected;
}

export function childExitCode(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve(code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1));
    });
  });
}

export async function stopManagedChild(
  child: ChildProcess,
  exited: Promise<number>,
): Promise<void> {
  const pid = child.pid;
  if (pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // The managed children can fork (Vitest workers, SDK preparation). Never target a port,
    // process name, or the launcher's own process group, which may contain the shared model.
    if (windows) {
      const systemRoot = process.env.SYSTEMROOT ?? process.env.WINDIR ?? "C:\\Windows";
      const killed = await execute(
        join(systemRoot, "System32", "taskkill.exe"),
        ["/PID", String(pid), "/T", "/F"],
        { timeout: 5_000, windowsHide: true },
      ).then(
        () => true,
        () => false,
      );
      if (!killed && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }
  await exited.catch(() => undefined);
  child.stdout?.destroy();
}

async function ensureSharedModel(env: NodeJS.ProcessEnv): Promise<void> {
  // ensureVidaiMock launches a shared daemon with its own environment inherited from the
  // helper. Keep the caller's Vitest environment intact and never stop the shared daemon.
  const child = spawn(
    process.execPath,
    [
      "--no-env-file",
      "-e",
      'import { ensureVidaiMock } from "./scripts/vidaimock.ts"; await ensureVidaiMock(process.cwd());',
    ],
    {
      cwd: repo,
      env: { ...platformEnv(env), VIDAIMOCK_BIN: env.VIDAIMOCK_BIN },
      stdio: ["ignore", "inherit", "inherit"],
      windowsHide: true,
    },
  );
  const status = await childExitCode(child);
  if (status !== 0) throw new Error(`ST VidaiMock 准备失败（退出码 ${status}）。`);
}

function allocatePorts() {
  // Hold the loopback reservations concurrently so the OS picks distinct unused ports.
  // Production takes numeric ports, so release the reservations before spawning it.
  const reservations = [];
  const pick = () => {
    while (true) {
      const listener = Bun.listen({ hostname: host, port: 0, socket: { data() {} } });
      reservations.push(listener);
      if (listener.port < 9332 || listener.port > 9337) return listener.port;
    }
  };
  try {
    return { yellow: { api: pick(), web: pick() }, red: { api: pick(), web: pick() } };
  } finally {
    for (const listener of reservations) listener.stop();
  }
}

type Zone = "yellow" | "red";

async function prepareZone(
  root: string,
  zone: Zone,
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const { data, home, workspace, configRoot, exchange, sandbox } = developmentPaths(root, zone);
  const roaming = join(home, "AppData", "Roaming");
  const local = join(home, "AppData", "Local");
  const temporary = join(sandbox, "tmp");
  const directories = [data, workspace, roaming, local, temporary];
  // 自动启动的工作区起初为空；只在本轮独占的黄区补齐 Chat 用例需要的目录。
  if (zone === "yellow") {
    for (const name of ["docs", "packages", "test", "scripts", "patches", "config"])
      directories.push(join(workspace, name));
  }
  const prepared = await Promise.allSettled([
    ...directories.map((dir) => mkdir(dir, { recursive: true })),
    prepareVidaiMockOmpProfile(configRoot),
  ]);
  for (const result of prepared) if (result.status === "rejected") throw result.reason;
  seedAnonymousAllowlist(data);
  // 文件必须实际存在，才能验证拒绝的是普通文件而非不存在的路径。
  if (zone === "yellow") await writeFile(join(workspace, "package.json"), "{}\n", { flag: "wx" });
  return {
    ...platformEnv(env),
    HOME: home,
    USERPROFILE: home,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    TMP: temporary,
    TEMP: temporary,
    TMPDIR: temporary,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    BUN_INSTALL_CACHE_DIR: env.BUN_INSTALL_CACHE_DIR || join(homedir(), ".bun", "install", "cache"),
    OMP_SDK_ZIP: env.OMP_SDK_ZIP,
    OMP_SDK_SHA256: env.OMP_SDK_SHA256,
    OMP_CONFIG_ROOT: configRoot,
    ZCODE_DATA_DIR: data,
    ZCODE_EXCHANGE_DIR: exchange,
    ZCODE_SERVER_WORKSPACE: workspace,
    ZCODE_SERVER_HOST: host,
    ZCODE_ZONE: zone,
    ZCODE_CLOUDDRAGON_MODE: zone === "yellow" ? "mock" : "disabled",
  };
}

function startBackend(env: NodeJS.ProcessEnv, { api, web }: { api: number; web: number }) {
  const child = spawn(
    process.execPath,
    ["--no-env-file", "packages/server/src/production/entry.ts"],
    {
      cwd: repo,
      env: { ...env, PORT: String(api), ZCODE_WEB_PORT: String(web) },
      stdio: ["ignore", "pipe", "inherit"],
      detached: !windows,
      windowsHide: true,
    },
  );

  // A different listener could claim the port after release. Probe only after this
  // child reports that its own production server has bound successfully.
  const startupMessage = "Web 服务已启动";
  let tail = "";
  let bound = false;
  const checkBound = (chunk: string) => {
    const text = tail + chunk;
    if (text.includes(startupMessage)) {
      bound = true;
      child.stdout.off("data", checkBound);
      tail = "";
    } else {
      tail = text.slice(1 - startupMessage.length);
    }
  };
  child.stdout.setEncoding("utf8").on("data", checkBound);
  child.stdout.pipe(process.stdout, { end: false });
  return {
    child,
    exited: childExitCode(child),
    url: `http://${host}:${api}`,
    isBound: () => bound,
  };
}

function configsRespond(url: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const request = get(
      `${url}/api/v1/client/configs`,
      { agent: false, signal: AbortSignal.any([signal, AbortSignal.timeout(500)]) },
      (response) => {
        const ok =
          response.statusCode === 200 &&
          response.headers["content-type"]?.startsWith("application/json");
        response.destroy();
        resolve(Boolean(ok));
      },
    );
    request.on("error", () => resolve(false));
  });
}

async function waitForBackend(
  zone: Zone,
  { url, isBound }: ReturnType<typeof startBackend>,
  signal: AbortSignal,
): Promise<void> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  try {
    while (!bounded.aborted) {
      if (isBound() && (await configsRespond(url, bounded))) return;
      await sleep(100, undefined, { signal: bounded });
    }
  } catch (error) {
    if (!bounded.aborted) throw error;
  }
  signal.throwIfAborted();
  throw new Error(`ST ${zone} 后端启动超时：${url}/api/v1/client/configs。`);
}

export async function withManagedStBackends(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  run: (env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<number>,
): Promise<number> {
  signal.throwIfAborted();
  await ensureSharedModel(env);
  signal.throwIfAborted();

  const temporary = await mkdtemp(join(tmpdir(), "zcode-st-"));
  const failed = new AbortController();
  const lifetime = AbortSignal.any([signal, failed.signal]);
  const backends: ReturnType<typeof startBackend>[] = [];
  let status: number;
  let cleanupFailure: { error: unknown } | undefined;
  try {
    const root = await realpath(temporary);
    const workRoot = join(root, "projects");
    await mkdir(join(root, "exchange"));
    await mkdir(workRoot);
    // Wait for each zone's writes before proceeding or removing the tree after a setup error.
    const yellowEnv = await prepareZone(root, "yellow", env);
    const redEnv = await prepareZone(root, "red", env);
    lifetime.throwIfAborted();

    const ports = allocatePorts();
    function launch(zone: Zone, zoneEnv: NodeJS.ProcessEnv) {
      const backend = startBackend(zoneEnv, ports[zone]);
      backends.push(backend);
      void backend.exited.then(
        (code) => failed.abort(new Error(`ST ${zone} 后端意外退出（退出码 ${code}）。`)),
        (error: unknown) => failed.abort(new Error(`无法启动 ST ${zone} 后端。`, { cause: error })),
      );
      return backend;
    }
    const yellow = launch("yellow", yellowEnv);
    const red = launch("red", redEnv);
    await Promise.all([
      waitForBackend("yellow", yellow, lifetime),
      waitForBackend("red", red, lifetime),
    ]);
    lifetime.throwIfAborted();
    const result = await run(
      {
        ...env,
        ST_BASE_URL: yellow.url,
        ST_RED_BASE_URL: red.url,
        ST_ISOLATED_RED_ZONE_SYNC: "1",
        ST_WORK_DIRECTORY_ROOT: workRoot,
        ZCODE_SERVER_WORKSPACE: yellowEnv.ZCODE_SERVER_WORKSPACE,
      },
      lifetime,
    );
    lifetime.throwIfAborted();
    status = result;
  } finally {
    failed.abort();
    let cleanupAction = "停止 ST 后端";
    try {
      await Promise.all(backends.map(({ child, exited }) => stopManagedChild(child, exited)));
      cleanupAction = `移除 ST 临时目录 ${temporary}`;
      await rm(temporary, { recursive: true, force: true });
    } catch (error) {
      cleanupFailure = { error };
      console.error(`无法${cleanupAction}：`, error);
    }
  }
  if (status === 0 && cleanupFailure) throw cleanupFailure.error;
  return status;
}
