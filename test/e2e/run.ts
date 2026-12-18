import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { appendedAdministrator, type E2EPorts } from "./runtime.ts";
import { developmentPaths } from "../../scripts/start-production.ts";
import { seedAnonymousAllowlist } from "../anonymous-allowlist.ts";
import { childExitCode, startLeaseDaemon, stopManagedChild } from "../st/launcher/backend.ts";

// Do not pass developer model credentials, OMP profiles, or application overrides to the E2E services.
const forwarded = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "XDG_CACHE_HOME",
  "CI",
  "PLAYWRIGHT_BROWSERS_PATH",
  "OMP_SDK_ZIP",
  "OMP_SDK_SHA256",
  "VIDAIMOCK_BIN",
  "OMP_ANDROID_E2E_SERIAL",
]);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => forwarded.has(key.toUpperCase())),
);

function allocatePorts(): E2EPorts {
  // Keep sockets bound until the app and fixture ports are picked so the kernel cannot reuse one.
  // The dev services take port numbers, not listeners; another process can bind after release.
  const reservations: { stop(): void }[] = [];
  const picked = new Set<number>();
  const pick = (hostname: string) => {
    while (true) {
      const listener = Bun.listen({
        hostname,
        port: 0,
        socket: { data() {} },
      });
      reservations.push(listener);
      if ((listener.port < 9332 || listener.port > 9337) && !picked.has(listener.port)) {
        picked.add(listener.port);
        return listener.port;
      }
    }
  };
  const zone = (host: string, bind = host) => ({ host, backend: pick(bind), web: pick(bind) });
  try {
    // 黄区配置不填写 host；按默认全网卡绑定为它挑选端口，回环仍是测试的默认入口。
    const yellow = zone("127.0.0.1", "0.0.0.0");
    const originalImage = pick("127.0.0.1");
    try {
      // 红区使用另一回环 IP 验证 HTTP 和 WebSocket 代理，不依赖默认监听地址。
      return { yellow, red: zone("127.0.0.2"), originalImage };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EADDRNOTAVAIL" && code !== "EAFNOSUPPORT") throw error;
      // 有些环境只配置了 127.0.0.1，保留基础回归而不声称覆盖非默认监听。
      process.stderr.write("当前环境无法绑定 127.0.0.2；红区使用 127.0.0.1，不验收非默认监听。\n");
      return { yellow, red: zone("127.0.0.1"), originalImage };
    }
  } finally {
    for (const listener of reservations) listener.stop();
  }
}

const root = await mkdtemp(join(resolve(tmpdir()), "aireq-e2e-"));

async function removeRoot(): Promise<boolean> {
  try {
    await rm(root, { recursive: true, force: true });
    return true;
  } catch (error) {
    console.error(`Failed to remove the E2E temporary root (${root}):`, error);
    return false;
  }
}

let stopRunner: (() => Promise<void>) | undefined;
let stopDaemon: (() => Promise<void>) | undefined;
let stopping: Promise<void> | undefined;
let interrupted: number | undefined;
function interrupt(status: number) {
  if (interrupted !== undefined) return;
  interrupted = status;
  stopping = stopRunner?.();
}
const sigint = () => interrupt(130);
const sigterm = () => interrupt(143);
process.on("SIGINT", sigint);
process.on("SIGTERM", sigterm);

try {
  const developmentRoot = join(root, ".zcode-runtime/dev");
  const yellowData = developmentPaths(developmentRoot, "yellow").data;
  seedAnonymousAllowlist(yellowData);
  seedAnonymousAllowlist(developmentPaths(developmentRoot, "red").data);
  // 有些用例在打开页面前写入离线云龙夹具；不能依赖前一个用例先访问项目列表。
  const catalogue = spawn(
    process.execPath,
    ["--no-env-file", "scripts/mock-clouddragon/cli.mjs", "project", "list"],
    {
      env: { ...env, ZCODE_CLOUDDRAGON_MOCK_DB: join(yellowData, "clouddragon.sqlite") },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  if ((await childExitCode(catalogue)) !== 0) throw new Error("初始化 E2E 离线云龙目录失败。");
  const ports = allocatePorts();
  for (const zone of ["yellow", "red"] as const) {
    const { host, backend, web } = ports[zone];
    await writeFile(
      join(root, `${zone}.yaml`),
      JSON.stringify({
        zone,
        apiPort: backend,
        webPort: web,
        ...(zone === "yellow" ? { appendAdmins: [appendedAdministrator] } : { host }),
      }),
      "utf8",
    );
  }
  const canonicalRoot = await realpath(root);
  if (process.platform === "win32" && interrupted === undefined) {
    // 黄区 TUI 和后端使用同一原生租约目录，必须在清理本轮临时目录之前等守护进程退出。
    const { home, configRoot } = developmentPaths(
      join(canonicalRoot, ".zcode-runtime/dev"),
      "yellow",
    );
    stopDaemon = await startLeaseDaemon(resolve("test/st/free-discussion-sdk.ts"), {
      ...env,
      HOME: home,
      USERPROFILE: home,
      OMP_CONFIG_ROOT: configRoot,
      OMP_DAEMON_DIR: join(configRoot, "run", "daemon"),
      OMP_DAEMON_IDLE_GRACE_MS: "3600000",
    });
  }
  if (interrupted === undefined) {
    const args = process.argv.slice(2);
    const hasConfig = args.some((arg) => /^(?:-c|--config)(?:=|$)/.test(arg));
    const child = spawn(
      process.execPath,
      [
        "--no-env-file",
        "node_modules/@playwright/test/cli.js",
        "test",
        ...(hasConfig ? [] : ["--config", "playwright.config.ts"]),
        ...args,
      ],
      {
        env: {
          ...env,
          BUN_INSTALL_CACHE_DIR:
            process.env.BUN_INSTALL_CACHE_DIR || join(homedir(), ".bun", "install", "cache"),
          ZCODE_E2E_ROOT: canonicalRoot,
          ZCODE_E2E_PORTS: JSON.stringify(ports),
        },
        stdio: "inherit",
      },
    );
    const exited = childExitCode(child);
    stopRunner = async () => {
      // Windows 不向子进程交付 SIGTERM；Unix 让 Playwright 清理各自的服务进程组。
      if (process.platform === "win32") await stopManagedChild(child, exited);
      else child.kill("SIGTERM");
    };
    process.exitCode = await exited;
  }
} finally {
  try {
    await stopping;
    await stopDaemon?.();
  } finally {
    if (interrupted !== undefined) process.exitCode = interrupted;
    if (!(await removeRoot()) && !process.exitCode) process.exitCode = 1;
    process.off("SIGINT", sigint);
    process.off("SIGTERM", sigterm);
  }
}
