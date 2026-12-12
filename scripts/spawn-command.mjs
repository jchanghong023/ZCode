import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

if (!process.versions.bun)
  throw new Error("工程脚本须使用 mise.toml 固定的 Bun，请先执行 mise install。");

const { packageManager } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
if (!/^pnpm@\d+\.\d+\.\d+$/.test(packageManager ?? "")) {
  throw new Error("package.json must pin pnpm in packageManager");
}

export const pinnedPnpmVersion = packageManager.slice("pnpm@".length);

// 由当前 Bun 执行固定版本的 pnpm，绕开系统 shim。
export function pnpmArgs(args) {
  return ["x", "--bun", "--package", packageManager, "pnpm", ...args];
}

function checkedSpawn(command, args, options) {
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal ?? result.status})`);
  }
  return result;
}

export function runCommand(command, args, options = {}) {
  return checkedSpawn(command, args, { stdio: "inherit", ...options });
}

export function runCommandAndReadStdout(command, args, options = {}) {
  // 版本探测只消费标准输出；将错误直接传给终端，避免非零退出时吞掉失败原因。
  return checkedSpawn(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  }).stdout;
}

if (import.meta.main) runCommand(process.execPath, pnpmArgs(process.argv.slice(2)));
