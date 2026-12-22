#!/usr/bin/env bun

import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import { runCommand, runCommandAndReadStdout } from "./spawn-command.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const expectedArtifacts = ["packages/server/dist/aireq.js", "packages/web/dist/aireq/index.html"];

function readPinnedBunVersion() {
  const miseConfigPath = resolve(rootDir, "mise.toml");
  if (!existsSync(miseConfigPath)) return undefined;

  const { tools } = Bun.TOML.parse(readFileSync(miseConfigPath, "utf8"));
  const platform = process.platform === "win32" ? "windows" : "unix";
  return tools?.bun?.find(({ os }) => os.includes(platform))?.version;
}

function assertToolchain() {
  if (!process.versions.bun) {
    throw new Error("工程脚本须使用 mise.toml 固定的 Bun，请先执行 mise install。");
  }
  const expectedBun = readPinnedBunVersion();
  if (!expectedBun) {
    throw new Error("mise.toml 缺少固定 Bun 版本；请恢复 [tools] bun 配置后重试。");
  }
  const bunInstallHint = `请运行 mise install，或按 https://bun.sh/docs/installation 安装 Bun ${expectedBun} 并加入 PATH。`;
  let actualBun;
  try {
    actualBun = runCommandAndReadStdout("bun", ["--version"], { cwd: rootDir }).trim();
  } catch (error) {
    throw new Error(
      `无法运行 Bun（需要 ${expectedBun}）：${error instanceof Error ? error.message : String(error)}。${bunInstallHint}`,
    );
  }
  if (actualBun !== expectedBun || process.versions.bun !== expectedBun) {
    throw new Error(
      `需要 Bun ${expectedBun}（mise.toml），当前进程 ${process.versions.bun}，PATH 中 ${actualBun}。${bunInstallHint}`,
    );
  }
}

function assertExpectedArtifacts() {
  const missing = expectedArtifacts.filter((artifact) => !existsSync(resolve(rootDir, artifact)));
  if (missing.length > 0) {
    const relativePaths = missing.map((artifact) => relative(rootDir, resolve(rootDir, artifact)));
    throw new Error(`构建结束但产物缺失：${relativePaths.join(", ")}`);
  }
}

function main() {
  assertToolchain();

  console.log("[bootstrap] 安装 workspace 依赖：bun install --frozen-lockfile");
  runCommand(process.execPath, ["install", "--frozen-lockfile"], { cwd: rootDir });

  console.log("[bootstrap] 构建后端与 Web：bun run build");
  runCommand(process.execPath, ["run", "build"], { cwd: rootDir });

  assertExpectedArtifacts();
  console.log("[bootstrap] 完成：packages/server/dist 与 packages/web/dist 已就绪。");
}

const unsupportedArgs = process.argv.slice(2);
if (unsupportedArgs.length > 0) {
  console.error(
    `[bootstrap] 不支持的参数：${unsupportedArgs.join(" ")}\n` +
      "bootstrap 只安装依赖并构建后端与 Web。",
  );
  process.exit(1);
}

try {
  main();
} catch (error) {
  console.error(`[bootstrap] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
