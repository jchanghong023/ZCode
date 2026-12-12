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
try {
  seedAnonymousAllowlist(developmentPaths(root, "yellow").data);
  seedAnonymousAllowlist(developmentPaths(root, "red").data);
  const args = process.argv.slice(2);
  const hasConfig = args.some((arg) => /^(?:-c|--config)(?:=|$)/.test(arg));
  const runner = Bun.spawn(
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
  try {
    await rm(root, { recursive: true, force: true });
  } catch (error) {
    console.error(`Failed to remove the E2E temporary root (${root}):`, error);
    if (!process.exitCode) process.exitCode = 1;
  }
}
