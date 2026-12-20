import { randomUUID } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { constants, homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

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
  // 持有回环监听直到端口全部分配完毕；启动后端前统一释放。
  const reservations: { stop(): void }[] = [];
  const pick = () => {
    while (true) {
      const listener = Bun.listen({ hostname: host, port: 0, socket: { data() {} } });
      reservations.push(listener);
      if (listener.port < 9332 || listener.port > 9337) return listener.port;
    }
  };
  try {
    const instance = () => ({ api: pick(), web: pick() });
    return { yellow: instance(), red: instance(), chat: instance() };
  } finally {
    for (const listener of reservations) listener.stop();
  }
}

type Instance = "yellow" | "red" | "chat";

type ZoneDirectories = {
  dataDir: string;
  workspace: string;
};

type ZoneStartup = {
  dataDir?: string;
  computer?: boolean;
  appendAdmins?: string[];
};

type AutoRequirement = { projectId: string; irId: string; releaseId: string };
type AutoCatalogue = {
  projects: { id: string }[];
  issues: { projectId: string; record: { businessNo: string; pi?: string | null } }[];
};

async function readAutoCatalogue(): Promise<AutoCatalogue> {
  // 纯数据生成器没有独立类型声明；以绝对 URL 动态导入，不依赖相对解析。
  const specifier = new URL("../../../scripts/mock-clouddragon/catalogue.mjs", import.meta.url)
    .href;
  const module = (await import(specifier)) as { initialCatalogue(): AutoCatalogue };
  return module.initialCatalogue();
}

/** proposal-agents 的原生写入场景只挂载这套离线种子；自动夹具不得占用。 */
const reservedAutoRequirements = new Set(["IR20990101000011", "IR20990101000012"]);

function autoBusinessFixtures(catalogue: AutoCatalogue) {
  const firstPerRelease = new Map<string, AutoRequirement>();
  const remaining: AutoRequirement[] = [];
  for (const { projectId, record } of catalogue.issues) {
    const releaseId = record.pi?.trim();
    if (!releaseId || reservedAutoRequirements.has(record.businessNo)) continue;
    const row = { projectId, irId: record.businessNo, releaseId };
    const group = JSON.stringify([projectId, releaseId]);
    if (firstPerRelease.has(group)) remaining.push(row);
    else firstPerRelease.set(group, row);
  }
  if (!catalogue.issues.some(({ record }) => reservedAutoRequirements.has(record.businessNo)))
    throw new Error("ST 自动前置：离线云龙缺少 proposal-agents 的固定种子 IR");
  const usedProjects = new Set(
    [...firstPerRelease.values(), ...remaining].map(({ projectId }) => projectId),
  );
  // 固定 IR 仍不占用，但同项目的其他 IR 可能被用例选中，故所有需求目标都要声明为专用项目。
  const dedicated = catalogue.projects.filter(({ id }) => usedProjects.has(id)).map(({ id }) => id);
  if (dedicated.length < 2) throw new Error("ST 自动前置：离线云龙缺少两个可配置专用项目");
  return {
    // 每个 Release 先给一条独立 IR，其余同版本 IR 排在后面补足容量；固定种子完全留给 proposal-agents。
    requirements: [...firstPerRelease.values(), ...remaining],
    // 首个项目预置工作目录；第二个保持未配置，专供 projections 的目录迁移；其余也完整声明。
    projects: dedicated.map((projectId, index) => ({
      projectId,
      ...(index === 1 ? { allowUnconfigured: true } : {}),
    })),
  };
}

/** Managed mode has no external fixture file: prepare read-only files under the yellow data root. */
async function prepareAutoFileFixtures(data: string, root: string, workRoot: string) {
  const name = `st-auto-${randomUUID()}`;
  const directory = join(data, "files", name);
  await mkdir(directory, { recursive: true });
  const text = Buffer.from("ST：需求验收。\noffsets are bytes, not characters.\n", "utf8");
  const image = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#369"/></svg>\n',
  );
  await Promise.all([
    writeFile(join(directory, "multibyte.txt"), text, { flag: "wx" }),
    writeFile(join(directory, "acceptance.svg"), image, { flag: "wx" }),
  ]);
  // 自动模式也要有可检索的已发布技能，供调用验收使用。
  const skillDirectory = join(data, "skills", "shared", "st-auto-skill");
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    "---\nname: st-auto-skill\ndescription: Auto-prepared published skill for ST.\n---\nSummarize the acceptance criteria.\n",
    { flag: "wx" },
  );
  const logical = "/" + name;
  const fixturesFile = join(root, "st-auto-fixtures.json");
  const business = autoBusinessFixtures(await readAutoCatalogue());
  await writeFile(
    fixturesFile,
    `${JSON.stringify({
      media: [
        {
          path: `${logical}/acceptance.svg`,
          mediaType: "image/svg+xml",
          bytesBase64: image.toString("base64"),
        },
      ],
      ...business,
    })}\n`,
    { flag: "wx" },
  );
  // 红区项目配置要求可校验的 Git 远程仓库；本轮只使用临时根下的真实隔离裸仓库。
  const repository = join(root, "st-auto-repository");
  await mkdir(repository, { recursive: true });
  await execute("git", ["-C", repository, "init", "--bare"], {
    timeout: 10_000,
    windowsHide: true,
  });
  const verified = await execute("git", ["-C", repository, "rev-parse", "--is-bare-repository"], {
    timeout: 10_000,
    windowsHide: true,
  });
  if (String(verified.stdout).trim() !== "true")
    throw new Error("ST 自动前置：托管 Git 仓库不是可用的裸仓库");
  return {
    ST_FILE_JSON: JSON.stringify({
      workspacePath: "/",
      path: `${logical}/multibyte.txt`,
      directoryPath: logical,
      missingPath: `${logical}/absent.txt`,
      bytesBase64: text.toString("base64"),
    }),
    ST_FIXTURES_FILE: fixturesFile,
    ST_REPOSITORY_URL: `git@localhost:${repository.replaceAll("\\", "/").replaceAll(" ", "%20")}`,
    ST_REPOSITORY_BRANCH: "main",
    ST_WORK_DIRECTORY_ROOT: workRoot,
  };
}

async function prepareZone(root: string, zone: Instance, env: NodeJS.ProcessEnv, profile?: string) {
  // 测试进程复用启动器，但仅原生 Bun 启动路径才能加载依赖 import.meta.dir 的配置生成器。
  const [{ developmentPaths }, { prepareVidaiMockOmpProfile }, { seedAnonymousAllowlist }] =
    await Promise.all([
      import("../../../scripts/start-production.js"),
      import("../../../scripts/vidaimock.js"),
      import("../../anonymous-allowlist.js"),
    ]);
  const { data, home, workspace, configRoot, sandbox } = developmentPaths(root, zone);
  const roaming = join(home, "AppData", "Roaming");
  const local = join(home, "AppData", "Local");
  const temporary = join(sandbox, "tmp");
  const directories = [data, workspace, roaming, local, temporary];
  // 个人工作区起初为空；只为本轮个人目录验收准备可观察的目录和普通文件。
  if (zone === "chat") {
    for (const name of [
      "docs",
      "packages",
      "test",
      "scripts",
      "patches",
      "config",
      "assets",
      "examples",
      "tools",
      "lib",
      "src",
    ])
      directories.push(join(workspace, name));
  }
  const prepared = await Promise.allSettled([
    ...directories.map((dir) => mkdir(dir, { recursive: true })),
    prepareVidaiMockOmpProfile(profile ? join(configRoot, "profiles", profile) : configRoot),
  ]);
  for (const result of prepared) if (result.status === "rejected") throw result.reason;
  if (zone !== "chat") seedAnonymousAllowlist(data);
  // 文件必须实际存在，才能验证拒绝的是普通文件而非不存在的路径。
  if (zone === "chat") await writeFile(join(workspace, "package.json"), "{}\n", { flag: "wx" });
  return {
    directories: {
      dataDir: data,
      workspace,
    },
    env: {
      ...platformEnv(env),
      OMP_CONFIG_ROOT: configRoot,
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
      BUN_INSTALL_CACHE_DIR:
        env.BUN_INSTALL_CACHE_DIR || join(homedir(), ".bun", "install", "cache"),
      OMP_SDK_ZIP: env.OMP_SDK_ZIP,
      OMP_SDK_SHA256: env.OMP_SDK_SHA256,
    },
  };
}

async function writeZoneConfig(
  configPath: string,
  zone: Instance,
  directories: ZoneDirectories,
  { api, web }: { api: number; web?: number },
  startup?: ZoneStartup & { profile: string },
) {
  // JSON is valid YAML; quoted Windows paths, spaces and account strings survive unchanged.
  await writeFile(
    configPath,
    JSON.stringify({
      ...(zone === "chat" ? { product: "omp-chat" } : { product: "aireq", zone }),
      host,
      apiPort: api,
      webPort: web,
      computer: false,
      ...directories,
      ...startup,
    }),
    "utf8",
  );
}

interface StBackend {
  child: ChildProcess;
  exited: Promise<number>;
  url: string;
  isBound(): boolean;
  startupOutput(): string;
}

function startBackend(
  env: NodeJS.ProcessEnv,
  configPath: string,
  port: number,
  entry: string[],
): StBackend {
  const child = spawn(process.execPath, ["--no-env-file", ...entry, "--config", configPath], {
    cwd: repo,
    env,
    stdio: ["ignore", "pipe", "inherit"],
    detached: !windows,
    windowsHide: true,
  });

  // A different listener could claim the port after release. Probe only after this
  // child reports that its own production server has bound successfully.
  const startupMessage = "Web 服务已启动";
  let output = "";
  let bound = false;
  const checkBound = (chunk: string) => {
    output = (output + chunk).slice(-8192);
    if (output.includes(startupMessage)) {
      bound = true;
      child.stdout.off("data", checkBound);
    }
  };
  child.stdout.setEncoding("utf8").on("data", checkBound);
  child.stdout.pipe(process.stdout, { end: false });
  return {
    child,
    exited: childExitCode(child),
    url: `http://${host}:${port}`,
    isBound: () => bound,
    startupOutput: () => output,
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

/** Use Vite's real product proxy without replacing the backend's isolated OMP profile. */
export async function startStWebProxy(
  product: "aireq" | "omp-chat",
  { api, web }: { api: number; web: number },
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const child = spawn(process.execPath, ["--no-env-file", "--bun", "run", "vite"], {
    cwd: join(repo, "packages", "web"),
    env: {
      ...env,
      // Vite 启动器开关同时关闭项目 .env 装载，测试只传入隔离环境。
      ZCODE_INTERNAL_WEB_PROXY_TOKEN: randomUUID(),
      ZCODE_INTERNAL_PRODUCT: product,
      ZCODE_INTERNAL_WEB_HOST: host,
      ZCODE_INTERNAL_WEB_PORT: String(web),
      ZCODE_INTERNAL_WEB_API_PORT: String(api),
    },
    stdio: "inherit",
    detached: !windows,
    windowsHide: true,
  });
  const exited = childExitCode(child);
  const stopped = new AbortController();
  void exited.then(
    (code) => stopped.abort(new Error(`ST ${product} 网页代理意外退出（退出码 ${code}）。`)),
    (error: unknown) => stopped.abort(error),
  );
  const bounded = AbortSignal.any([signal, stopped.signal, AbortSignal.timeout(20_000)]);
  const url = `http://${host}:${web}`;
  try {
    while (!(await configsRespond(url, bounded))) await sleep(100, undefined, { signal: bounded });
    return { url, stop: () => stopManagedChild(child, exited) };
  } catch (error) {
    await stopManagedChild(child, exited);
    bounded.throwIfAborted();
    throw error;
  }
}

async function waitForBackend(
  zone: Instance,
  { url, isBound }: StBackend,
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

// TUI 的守护进程会在最后一个客户端退出后继续持有 SQLite；由验收进程持有并回收，避免 Windows 目录清理与空闲退出竞争。
export async function startLeaseDaemon(
  sdkFixture: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const child = spawn(process.execPath, ["--no-env-file", sdkFixture, "daemon"], {
    cwd: repo,
    env,
    detached: !windows,
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = childExitCode(child);
  const lines = createInterface({ input: child.stdout });
  const ready = Promise.withResolvers<void>();
  let phase = "OMP SDK 归档准备";
  // 冷缓存下，归档安装和生成器不能消耗守护进程握手的 20 秒。
  let timer = setTimeout(() => ready.reject(new Error(`${phase}超时。`)), 300_000);
  let starting = false;
  lines.on("line", (line) => {
    if (line === "daemon-starting" && !starting) {
      starting = true;
      phase = "OMP 租约守护进程握手";
      clearTimeout(timer);
      timer = setTimeout(() => ready.reject(new Error(`${phase}超时。`)), 20_000);
    } else if (line === "daemon-ready" && starting) {
      clearTimeout(timer);
      ready.resolve();
    }
  });
  const abort = () => ready.reject(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  void exited.then(
    (status) => ready.reject(new Error(`${phase}失败：子进程退出（${status}）。`)),
    (cause: unknown) => ready.reject(new Error(`${phase}失败：无法启动子进程。`, { cause })),
  );
  try {
    await ready.promise;
    signal?.throwIfAborted();
    return () => stopManagedChild(child, exited);
  } catch (error) {
    await stopManagedChild(child, exited);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    lines.close();
    child.stdout.resume();
  }
}

/** Restart a dedicated service without changing its SDK configuration or journals. */
export async function withManagedStSessionHost<T>(
  target: "aireq" | "red" | "omp-chat",
  sdkFixture: string,
  run: (fixture: {
    root: string;
    dataRoot: string;
    workspace: string;
    sdkEnv: NodeJS.ProcessEnv;
    stop(): Promise<void>;
    restart(
      startup: ZoneStartup,
      topology?: "direct" | "proxy" | "offline",
    ): Promise<{ origin: string; output: string }>;
  }) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  await ensureSharedModel(process.env);
  signal?.throwIfAborted();
  const temporary = await mkdtemp(join(tmpdir(), `zcode-st-${target}-`));
  const product = target === "omp-chat" ? "omp-chat" : "aireq";
  const zone = target === "omp-chat" ? "chat" : target === "red" ? "red" : "yellow";
  let backend: StBackend | undefined;
  let stopProxy: (() => Promise<void>) | undefined;
  let stopDaemon: (() => Promise<void>) | undefined;
  try {
    const root = await realpath(temporary);
    await mkdir(join(root, "exchange"));
    // 配置生成器依赖 Bun 的原生 import.meta.dir，不经 Vitest 转译。
    const { stdout } = await execute(
      process.execPath,
      ["--no-env-file", fileURLToPath(import.meta.url), "--prepare-session-host", zone, root],
      { cwd: repo, timeout: 30_000, windowsHide: true, signal },
    );
    const prepared = JSON.parse(stdout) as { env: NodeJS.ProcessEnv; directories: ZoneDirectories };
    const backendEnv = {
      ...prepared.env,
      OMP_DAEMON_DIR: join(root, "omp-daemon"),
      OMP_DAEMON_IDLE_GRACE_MS: "180000",
    };
    const sdkEnv = {
      ...backendEnv,
      OMP_PROFILE: "glm",
    };
    stopDaemon = await startLeaseDaemon(sdkFixture, sdkEnv, signal);
    const configPath = join(root, `${zone}.yaml`);
    const stop = async () => {
      const prior = backend;
      backend = undefined;
      const proxy = stopProxy;
      stopProxy = undefined;
      await Promise.all([proxy?.(), prior && stopManagedChild(prior.child, prior.exited)]);
    };
    const restart = async (startup: ZoneStartup, topology = "direct") => {
      signal?.throwIfAborted();
      await stop();
      const ports = allocatePorts()[zone];
      await writeZoneConfig(
        configPath,
        zone,
        prepared.directories,
        topology === "offline" ? { api: ports.api } : ports,
        { ...startup, profile: "glm" },
      );
      const entry =
        topology === "offline"
          ? [sdkFixture, "offline"]
          : [`packages/server/src/production/entry-${product}.ts`];
      const next = (backend = startBackend(backendEnv, configPath, ports.api, entry));
      const stopped = new AbortController();
      void next.exited.then(
        (code) => stopped.abort(new Error(`ST ${product} 后端意外退出（退出码 ${code}）。`)),
        (error: unknown) => stopped.abort(error),
      );
      const starting = signal ? AbortSignal.any([signal, stopped.signal]) : stopped.signal;
      await waitForBackend(zone, next, starting);
      if (topology === "proxy") {
        const proxy = await startStWebProxy(product, ports, backendEnv, starting);
        stopProxy = proxy.stop;
        return { origin: proxy.url, output: next.startupOutput() };
      }
      return { origin: next.url, output: next.startupOutput() };
    };
    return await run({
      root,
      dataRoot: prepared.directories.dataDir,
      workspace: prepared.directories.workspace,
      sdkEnv,
      stop,
      restart,
    });
  } finally {
    try {
      await Promise.all([stopProxy?.(), backend && stopManagedChild(backend.child, backend.exited)]);
    } finally {
      await stopDaemon?.();
      await rm(temporary, { recursive: true, force: true });
    }
  }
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
  const backends: StBackend[] = [];
  let status: number;
  let cleanupFailure: { error: unknown } | undefined;
  try {
    const root = await realpath(temporary);
    const workRoot = join(root, "projects");
    await mkdir(join(root, "exchange"));
    await mkdir(workRoot);
    // Wait for each zone's writes before proceeding or removing the tree after a setup error.
    const yellowZone = await prepareZone(root, "yellow", env);
    const redZone = await prepareZone(root, "red", env);
    const chatZone = await prepareZone(root, "chat", env);
    // 在隔离环境挂载同一交接目录，应用仍使用生产的固定收发路径。
    await symlink(
      join(root, "exchange"),
      join(yellowZone.directories.dataDir, "outbox"),
      "junction",
    );
    await symlink(join(root, "exchange"), join(redZone.directories.dataDir, "inbox"), "junction");
    lifetime.throwIfAborted();
    const autoFixtures =
      env.ST_FILE_JSON === undefined && env.ST_FIXTURES_FILE === undefined
        ? await prepareAutoFileFixtures(yellowZone.directories.dataDir, root, workRoot)
        : undefined;

    const ports = allocatePorts();
    const configs = {
      yellow: join(root, "yellow.yaml"),
      red: join(root, "red.yaml"),
      chat: join(root, "chat.yaml"),
    };
    await writeZoneConfig(configs.yellow, "yellow", yellowZone.directories, ports.yellow);
    await writeZoneConfig(configs.red, "red", redZone.directories, ports.red);
    await writeZoneConfig(configs.chat, "chat", chatZone.directories, ports.chat);
    lifetime.throwIfAborted();
    function launch(zone: Instance, zoneEnv: NodeJS.ProcessEnv) {
      const product = zone === "chat" ? "omp-chat" : "aireq";
      const backend = startBackend(zoneEnv, configs[zone], ports[zone].api, [
        `packages/server/src/production/entry-${product}.ts`,
      ]);
      backends.push(backend);
      void backend.exited.then(
        (code) => failed.abort(new Error(`ST ${zone} 后端意外退出（退出码 ${code}）。`)),
        (error: unknown) => failed.abort(new Error(`无法启动 ST ${zone} 后端。`, { cause: error })),
      );
      return backend;
    }
    const yellow = launch("yellow", yellowZone.env);
    const red = launch("red", redZone.env);
    const chat = launch("chat", chatZone.env);
    await Promise.all([
      waitForBackend("yellow", yellow, lifetime),
      waitForBackend("red", red, lifetime),
      waitForBackend("chat", chat, lifetime),
    ]);
    lifetime.throwIfAborted();
    const result = await run(
      {
        ...env,
        ST_BASE_URL: yellow.url,
        ST_RED_BASE_URL: red.url,
        ST_CHAT_BASE_URL: chat.url,
        ST_CHAT_WORKSPACE: chatZone.directories.workspace,
        ST_ISOLATED_CHAT: "1",
        ST_RESOURCES_FILE: join(root, "st-resources.jsonl"),
        ST_ISOLATED_RED_ZONE_SYNC: "1",
        ST_WORK_DIRECTORY_ROOT: workRoot,
        ST_SERVER_WORKSPACE: yellowZone.directories.workspace,
        ...autoFixtures,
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

if (import.meta.main) {
  const [action, zone, root] = process.argv.slice(2);
  if (action !== "--prepare-session-host" || (zone !== "yellow" && zone !== "red" && zone !== "chat") || !root)
    throw new Error("ST 会话宿主缺少隔离实例或目录。");
  const prepared = await prepareZone(root, zone, process.env, "glm");
  process.stdout.write(JSON.stringify(prepared));
}
