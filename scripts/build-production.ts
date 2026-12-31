import { statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AIREQ_CONTRACT_VERSION } from "@zcode/services/aireq";
import { V4_WIRE_PROTOCOL_VERSION } from "@zcode/shared/zcode-protocol-v4";
import { DATA_FORMAT_VERSION } from "../packages/server/src/production/maintenance/backup.js";
import { optionalSdkModuleAvailable } from "../packages/server/src/production/sdk-modules.js";
import {
  CHECK_EMBEDDED_SDK,
  fileSha256,
  readWebAssets,
  renderSdkHost,
} from "./build-production-entry.js";

// Windows 在 --check-embedded-sdk 子进程退出后会短暂锁定刚执行的映像，而构建必须立即清理
// stage；对共享冲突做有限重试，其余错误照常抛出。
async function removeTree(path: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 50 || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) throw error;
      await Bun.sleep(200);
    }
  }
}

const root = resolve(import.meta.dir, "..");
const { positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
});
const [archiveArg, expectedHash, outputArg] = positionals;
const platform = process.platform;
const windows = platform === "win32";
if (
  (!windows && platform !== "linux") ||
  process.arch !== "x64" ||
  !archiveArg ||
  !expectedHash ||
  !/^[\da-f]{64}$/i.test(expectedHash) ||
  positionals.length > 3
) {
  throw new Error(
    "Usage on Windows/Linux x64: bun run build:prod <omp-sdk.zip> <sha256> [output]",
  );
}

const { version } = (await Bun.file(join(root, "package.json")).json()) as { version?: string };
if (typeof version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/.test(version)) {
  throw new Error("Missing or invalid package.json version");
}
const suffix = windows ? ".exe" : ".zip";
const target = windows ? "windows-x64-setup" : "linux-x64-red";
const output = resolve(outputArg ?? join(root, "dist", `aireq-${version}-${target}${suffix}`));
const archivePath = resolve(archiveArg);
// Compare file identity to cover hard links, Windows casing and directory junctions.
const existingOutput = statSync(output, { bigint: true, throwIfNoEntry: false });
if (existingOutput) {
  const input = statSync(archivePath, { bigint: true });
  if (input.dev === existingOutput.dev && input.ino === existingOutput.ino) {
    throw new Error("The output path must differ from the SDK ZIP");
  }
}
if (!output.toLowerCase().endsWith(suffix)) throw new Error(`The output path must end in ${suffix}`);
const sdkSha256 = await fileSha256(archivePath);
if (sdkSha256 !== expectedHash.toLowerCase()) throw new Error("OMP SDK ZIP SHA-256 mismatch");

async function run(cwd: string, args: string[], env?: Record<string, string | undefined>) {
  const child = Bun.spawn(args, { cwd, env, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`${args.join(" ")} failed`);
}

const revision = Bun.spawn(["git", "rev-parse", "--verify", "HEAD"], { cwd: root });
const commit = (await new Response(revision.stdout).text()).trim();
if ((await revision.exited) !== 0 || !/^(?:[\da-f]{40}|[\da-f]{64})$/.test(commit)) {
  throw new Error("Cannot determine the source commit for release.json");
}

await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(join(dirname(output), ".aireq-build-"));
let sdkRoot: string | undefined;
try {
  sdkRoot = await mkdtemp(join(tmpdir(), "omp-sdk-"));
  await run(root, windows
    ? ["tar.exe", "-xf", archivePath, "-C", sdkRoot]
    : ["unzip", "-q", archivePath, "-d", sdkRoot],
  );
  const sdk = (await Bun.file(join(sdkRoot, "omp-sdk.json")).json()) as {
    format: number;
    version: string;
    bun: string;
    platform: string;
    arch: string;
  };
  if (
    sdk.format !== 1 ||
    sdk.bun !== Bun.version ||
    sdk.platform !== platform ||
    sdk.arch !== "x64" ||
    typeof sdk.version !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/.test(sdk.version)
  ) {
    throw new Error(
      `Incompatible OMP SDK: ${sdk.version}, format ${sdk.format}, Bun ${sdk.bun}, ${sdk.platform}-${sdk.arch}`,
    );
  }

  const sdkHostCompiler = join(sdkRoot, "scripts/compile-sdk-host.ts");
  if (windows) {
    // Enable AOT only in the extracted copy; the same SDK ZIP is usable for source development.
    const wrapper = await Bun.file(sdkHostCompiler).text();
    const marker = "await compileCodingAgent({";
    const sdkCompiler = await Bun.file(join(sdkRoot, "packages/coding-agent/scripts/compile-binary.ts")).text();
    if (
      !wrapper.includes(marker) ||
      wrapper.indexOf(marker) !== wrapper.lastIndexOf(marker) ||
      !sdkCompiler.includes("aot: true, aotAllowCodeFromDisk: true")
    ) {
      throw new Error("OMP SDK host compiler does not support the Windows AOT build");
    }
    await Bun.write(sdkHostCompiler, wrapper.replace(marker, marker + "\n\t\taot: true,"));
  }

  const release = join(stage, "release");
  await mkdir(release);
  await run(root, [process.execPath, "run", "build:web"], { ...process.env, ZCODE_COMMIT: commit });
  const web = await readWebAssets(join(root, "packages/web/dist/aireq"));

  const licenses = [
    ["Application LICENSE", join(root, "LICENSE")],
    ["Application NOTICE", join(root, "NOTICE.md")],
    ["Application third-party notices", join(root, "THIRD-PARTY-NOTICES.md")],
    ["OMP LICENSE", join(sdkRoot, "LICENSE")],
    ["OMP third-party notices", join(sdkRoot, "packages/coding-agent/THIRD-PARTY-NOTICES.txt")],
    ["OMP native notices", join(sdkRoot, "packages/natives/THIRD-PARTY-NOTICES.txt")],
  ] as const;
  const notices = await Promise.all(
    licenses.map(async ([label, path]) => `--- ${label} ---\n${await Bun.file(path).text()}`),
  );
  await Bun.write(join(sdkRoot, "notices.bin"), notices.join("\n\n"));

  const manifest = JSON.stringify({
    product: "aireq",
    version,
    target,
    commit,
    bun: Bun.version,
    sdk: { version: sdk.version, sha256: sdkSha256 },
    sessionWireVersion: V4_WIRE_PROTOCOL_VERSION,
    aiReqContractVersion: AIREQ_CONTRACT_VERSION,
    dataFormatVersion: DATA_FORMAT_VERSION,
    webSha256: web.sha256,
  }, null, 2) + "\n";
  await Promise.all([
    Bun.write(join(release, "release.json"), manifest),
    Bun.write(join(sdkRoot, "release.json"), manifest),
  ]);
  const entrypoint = join(sdkRoot, "aireq-entry.ts");
  await Bun.write(entrypoint, renderSdkHost({
    root,
    version,
    sdkVersion: sdk.version,
    windows,
    includePrediction: optionalSdkModuleAvailable(join(sdkRoot, "packages/coding-agent")),
    assets: web.assets,
  }));
  const executableName = windows ? "aireq.exe" : "aireq";
  const executable = join(release, executableName);
  await run(root, [process.execPath, sdkHostCompiler, entrypoint, executable]);
  const checkEnv = {
    ...process.env,
    OMP_CONFIG_ROOT: join(stage, "omp"),
    OMP_DAEMON_DIR: join(stage, "daemon"),
    OMP_DAEMON_TCP: undefined,
    OMP_PROFILE: undefined,
    ZCODE_OMP_COMPUTER: windows ? "1" : "0",
  };
  await run(stage, [executable, CHECK_EMBEDDED_SDK], checkEnv);
  // 租约仅覆盖线程入口；另用真实独立进程验证编译后的 SDK 能接收并执行 shell 命令。
  const shell = Bun.spawn([executable, "__omp_worker_shell_process", "--", "printf aireq-sdk-shell"], {
    cwd: stage,
    env: checkEnv,
    stdout: "pipe",
    stderr: "inherit",
  });
  const [shellStatus, shellOutput] = await Promise.all([shell.exited, new Response(shell.stdout).text()]);
  if (shellStatus !== 0 || shellOutput !== "aireq-sdk-shell") {
    throw new Error(
      `Embedded OMP SDK ${sdk.version} shell worker check failed (exit ${shellStatus}, stdout ${shellOutput.length} chars)`,
    );
  }

  const artifact = join(stage, `release${suffix}`);
  if (windows) {
    const { buildWindowsManager } = await import("./windows/manager.js");
    const { buildWindowsInstaller } = await import("./windows/setup.js");
    await buildWindowsManager({ version, output: join(release, "aireq-manager.exe") });
    await buildWindowsInstaller({ version, sourceDir: release, output: artifact });
  } else {
    await run(release, ["zip", "-q", artifact, executableName, "release.json"]);
  }
  await rename(artifact, output);
  console.log(output);
} finally {
  await Promise.all([
    removeTree(stage),
    sdkRoot && removeTree(sdkRoot),
  ]);
}
