import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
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
  // Windows 释放 port:0 后可能立即将同一临时端口分配给探测 HTTP 请求，导致还未启动的 Vite 绑定失败。
  // 测试监听在常用系统临时端口区间之外取随机可用端口，确定全部目标后再释放监听。
  const reservations: { stop(): void }[] = [];
  const picked = new Set<number>();
  const pick = (hostname: string) => {
    for (let attempt = 0; attempt < 32; attempt++) {
      const port = randomInt(20_000, 30_000);
      if (picked.has(port)) continue;
      try {
        reservations.push(Bun.listen({ hostname, port, socket: { data() {} } }));
        picked.add(port);
        return port;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EADDRINUSE" && code !== "EACCES") throw error;
      }
    }
    throw new Error(`E2E 无法为 ${hostname} 分配空闲端口。`);
  };
  const zone = (host: string, bind = host) => ({ host, backend: pick(bind), web: pick(bind) });
  try {
    // 黄区和个人配置按默认全网卡绑定挑选端口，回环仍是测试的默认入口。
    const yellow = zone("127.0.0.1", "0.0.0.0");
    const chat = zone("127.0.0.1", "0.0.0.0");
    const originalImage = pick("127.0.0.1");
    try {
      // 红区使用另一回环 IP 验证 HTTP 和 WebSocket 代理，不依赖默认监听地址。
      return { yellow, red: zone("127.0.0.2"), chat, originalImage };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EADDRNOTAVAIL" && code !== "EAFNOSUPPORT") throw error;
      // 有些环境只配置了 127.0.0.1，保留基础回归而不声称覆盖非默认监听。
      process.stderr.write("当前环境无法绑定 127.0.0.2；红区使用 127.0.0.1，不验收非默认监听。\n");
      return { yellow, red: zone("127.0.0.1"), chat, originalImage };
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
const interruptSignal = new AbortController();
const stopDaemons: (() => Promise<void>)[] = [];
let stopping: Promise<void> | undefined;
let interrupted: number | undefined;
function interrupt(status: number) {
  if (interrupted !== undefined) return;
  interrupted = status;
  interruptSignal.abort(new Error("E2E 启动已中断。"));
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
  for (const zone of ["yellow", "red", "chat"] as const) {
    const { host, backend, web } = ports[zone];
    await writeFile(
      join(root, `${zone}.yaml`),
      JSON.stringify({
        ...(zone === "chat" ? { product: "omp-chat" } : { product: "aireq", zone }),
        apiPort: backend,
        webPort: web,
        ...(zone === "yellow" ? { appendAdmins: [appendedAdministrator] } : {}),
        ...(zone === "red" ? { host } : {}),
      }),
      "utf8",
    );
  }
  const canonicalRoot = await realpath(root);
  const args = process.argv.slice(2);
  if (process.platform === "win32" && interrupted === undefined && !args.includes("--list")) {
    // 原生守护进程可能在客户端退出后仍持有文件；只停止本轮隔离根的守护进程。
    for (const zone of ["yellow", "red", "chat"] as const) {
      if (interrupted !== undefined) break;
      const { home, configRoot } = developmentPaths(
        join(canonicalRoot, ".zcode-runtime/dev"),
        zone,
      );
      stopDaemons.push(await startLeaseDaemon(resolve("test/st/free-discussion-sdk.ts"), {
        ...env,
        HOME: home,
        USERPROFILE: home,
        OMP_CONFIG_ROOT: configRoot,
        OMP_DAEMON_DIR: join(configRoot, "run", "daemon"),
        OMP_DAEMON_IDLE_GRACE_MS: "3600000",
      }, interruptSignal.signal));
    }
  }
  if (interrupted === undefined) {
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
} catch (error) {
  if (error !== interruptSignal.signal.reason) throw error;
} finally {
  try {
    await stopping;
    await Promise.all(stopDaemons.map((stop) => stop()));
  } finally {
    if (interrupted !== undefined) process.exitCode = interrupted;
    if (!(await removeRoot()) && !process.exitCode) process.exitCode = 1;
    process.off("SIGINT", sigint);
    process.off("SIGTERM", sigterm);
  }
}
