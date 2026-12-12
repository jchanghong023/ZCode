#!/usr/bin/env bun

import { existsSync, readFileSync } from "node:fs";
import { access, readFile, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import {
  pinnedPnpmVersion,
  pnpmArgs,
  runCommand,
  runCommandAndReadStdout,
} from "./spawn-command.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
// 显式选择 pnpm 包并强制用 Bun 执行，绕开系统 Corepack / pnpm shim。
const bunCommand = "bun";
const packageJsonPath = resolve(rootDir, "package.json");
const expectedArtifacts = [
  "packages/server/dist/production.js",
  "packages/web/dist/index.html",
  "packages/web/dist/chat/index.html",
];

function readPinnedToolVersions() {
  const miseConfigPath = resolve(rootDir, "mise.toml");
  if (!existsSync(miseConfigPath)) {
    return {};
  }

  const miseConfig = readFileSync(miseConfigPath, "utf8");
  // Bun 固定版本从 mise.toml 读取；pnpm 固定版本归 packageManager 所有。
  const bun = miseConfig.match(/^\s*bun\s*=\s*"([^"]+)"/m)?.[1]?.trim();
  return { bun };
}

function assertToolchain() {
  const pinned = readPinnedToolVersions();
  const expectedBun = pinned.bun;
  if (!expectedBun) {
    throw new Error("mise.toml 缺少固定 Bun 版本；请恢复 [tools] bun 配置后重试。");
  }
  const bunInstallHint = `请运行 mise install，或按 https://bun.sh/docs/installation 安装 Bun ${expectedBun} 并加入 PATH。`;
  if (!process.versions.bun) {
    throw new Error(
      `bootstrap 必须由 Bun ${expectedBun} 执行：bun scripts/bootstrap.mjs。${bunInstallHint}`,
    );
  }
  let actualBun;
  try {
    actualBun = runCommandAndReadStdout(bunCommand, ["--version"], {
      cwd: rootDir,
      env: process.env,
    }).trim();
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

  // spawn-command 在入口加载时已校验声明格式；此处只核对实际运行的版本。
  const actualPnpm = readPnpmVersion();
  if (actualPnpm !== pinnedPnpmVersion) {
    throw new Error(
      `需要 pnpm ${pinnedPnpmVersion}（package.json packageManager），当前 ${actualPnpm}。` +
        `请检查 Bun 包缓存与 registry，并重试 bun x --bun --package pnpm@${pinnedPnpmVersion} pnpm --version。`,
    );
  }
}

function readPnpmVersion() {
  try {
    return runCommandAndReadStdout(bunCommand, pnpmArgs(["--version"]), {
      cwd: rootDir,
      env: process.env,
    }).trim();
  } catch (error) {
    // 不尝试全局 pnpm shim；缓存缺失或 registry 不可达时明确失败。
    throw new Error(
      `无法通过 Bun 获取或运行 pnpm ${pinnedPnpmVersion}：${error instanceof Error ? error.message : String(error)}。` +
        `请检查 registry 网络与 Bun 缓存，重试 bun x --bun --package pnpm@${pinnedPnpmVersion} pnpm --version。`,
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

function resolvePatchedDependencyPackageName(key) {
  const value = key.trim();
  const match = value.startsWith("@")
    ? value.match(/^(@[^/]+\/[^@]+)@/u)
    : value.match(/^([^@]+)@/u);
  if (!match?.[1]) {
    throw new Error(`Invalid patched dependency key: ${key}`);
  }
  return match[1];
}

async function pathExists(path) {
  return await access(path).then(
    () => true,
    () => false,
  );
}

async function clearHoistedPatchedDependencyTargets({ rootDir, packageJsonPath }) {
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const patchedDependencies = packageJson.pnpm?.patchedDependencies ?? {};
  const packageNames = Object.keys(patchedDependencies).map(resolvePatchedDependencyPackageName);
  const removed = [];
  for (const packageName of packageNames) {
    const target = join(rootDir, "node_modules", ...packageName.split("/"));
    if (!(await pathExists(target))) continue;
    // Bug 原因：pnpm 10 + node-linker=hoisted 会把 patch 直接应用到目标目录；下一次
    // install 再对已 patch 内容应用同一 diff 并稳定失败。这里只清理可重建的依赖目标，
    // 不碰 store 或用户文件，让 pnpm 从原包重新应用一次 patch。
    await rm(target, { recursive: true, force: true });
    removed.push(packageName);
  }
  return removed;
}

async function main() {
  assertToolchain();

  const clearedPatchedDependencies = await clearHoistedPatchedDependencyTargets({
    rootDir,
    packageJsonPath,
  });
  if (clearedPatchedDependencies.length > 0) {
    // pnpm 10 + hoisted node-linker 会把 patch 直接应用到目标目录，重复 install 会再次
    // 应用同一 diff 并稳定失败；这里只清理可重建的依赖目标，让本次 install 重新打 patch。
    console.log(
      `[bootstrap] refreshed hoisted patched dependencies: ${clearedPatchedDependencies.join(", ")}`,
    );
  }

  const installArgs = pnpmArgs(["install"]);
  console.log(`[bootstrap] 安装 workspace 依赖：${bunCommand} ${installArgs.join(" ")}`);
  runCommand(bunCommand, installArgs, { cwd: rootDir, env: process.env });

  console.log("[bootstrap] 构建后端与 Web：bun run build");
  runCommand(bunCommand, ["run", "build"], { cwd: rootDir, env: process.env });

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
  await main();
} catch (error) {
  console.error(`[bootstrap] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
