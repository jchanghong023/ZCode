import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { E2EPorts } from "./runtime.ts";
import { developmentPaths } from "../../scripts/start-production.ts";
import { seedAnonymousAllowlist } from "../anonymous-allowlist.ts";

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
  const zone = (host: string) => ({ host, backend: pick(host), web: pick(host) });
  try {
    const yellow = zone("127.0.0.1");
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

let runner: { kill(): void; exited: Promise<number> } | null = null;

// 原因：默认信号处理会立刻终止进程，跳过下面的 finally，Ctrl+C 或 CI 取消后整个
// aireq-e2e-* 隔离根（工作区/种子/会话）残留在临时目录；先结束子进程再走同一套清理。
const abort = async (signal: NodeJS.Signals) => {
  try {
    runner?.kill();
  } catch {
    // 子进程已经自行退出时无需处理。
  }
  await runner?.exited.catch(() => {});
  await removeRoot();
  process.exit(128 + (signal === "SIGINT" ? 2 : 15));
};
process.once("SIGINT", () => void abort("SIGINT"));
process.once("SIGTERM", () => void abort("SIGTERM"));

try {
  seedAnonymousAllowlist(developmentPaths(root, "yellow").data);
  seedAnonymousAllowlist(developmentPaths(root, "red").data);
  const args = process.argv.slice(2);
  const hasConfig = args.some((arg) => /^(?:-c|--config)(?:=|$)/.test(arg));
  runner = Bun.spawn(
    [
      process.execPath,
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
        ZCODE_E2E_ROOT: await realpath(root),
        ZCODE_E2E_PORTS: JSON.stringify(allocatePorts()),
      },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  process.exitCode = await runner.exited;
} finally {
  if (!(await removeRoot()) && !process.exitCode) process.exitCode = 1;
}
