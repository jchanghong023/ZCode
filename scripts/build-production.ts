import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { cp, readdir, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  OPTIONAL_SDK_MODULE_ID,
  SDK_MODULE_SPECS,
  optionalSdkModuleAvailable,
} from "../packages/server/src/production/sdk-modules.js";

const root = resolve(import.meta.dir, "..");
const { positionals: args, values } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { "web-dist": { type: "string" } },
});
const [archiveArg, expectedHash, outputArg] = args;
const windows = process.platform === "win32";
if (
  (!windows && process.platform !== "linux") ||
  process.arch !== "x64" ||
  !archiveArg ||
  !expectedHash ||
  !/^[\da-f]{64}$/i.test(expectedHash) ||
  args.length > 3
) {
  throw new Error(
    "Usage on Windows/Linux x64: bun run build:prod <omp-sdk.zip> <sha256> [output.zip] [--web-dist <directory>]",
  );
}
const { version } = (await Bun.file(join(root, "package.json")).json()) as { version: string };
const defaultName = `aireq-${version}-${process.platform}-x64.zip`;
const output = resolve(outputArg ?? join(root, "dist", defaultName));
if (!output.toLowerCase().endsWith(".zip")) throw new Error("The output path must end in .zip");
const archivePath = resolve(archiveArg);
// Windows 大小写别名、目录联接等可让不同路径指向同一归档，打包前按文件身份拦截。
const existingOutput = statSync(output, { bigint: true, throwIfNoEntry: false });
if (existingOutput) {
  const input = statSync(archivePath, { bigint: true });
  if (input.dev === existingOutput.dev && input.ino === existingOutput.ino)
    throw new Error("The output path must differ from the SDK ZIP");
}
const archive = Bun.file(archivePath);
const hash = createHash("sha256");
for await (const bytes of archive.stream()) hash.update(bytes);
if (hash.digest("hex") !== expectedHash.toLowerCase())
  throw new Error("OMP SDK ZIP SHA-256 mismatch");

async function run(cwd: string, command: string, ...args: string[]): Promise<void> {
  const child = Bun.spawn([command, ...args], { cwd, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

await mkdir(dirname(output), { recursive: true });
const stage = await mkdtemp(join(dirname(output), ".zcode-build-"));
const sdkRoot = await mkdtemp(join(tmpdir(), "zcode-sdk-"));
try {
  if (windows) await run(root, "tar.exe", "-xf", archivePath, "-C", sdkRoot);
  else await run(root, "unzip", "-q", archivePath, "-d", sdkRoot);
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
    sdk.platform !== process.platform ||
    sdk.arch !== "x64"
  ) {
    throw new Error(
      `Incompatible OMP SDK: format ${sdk.format}, Bun ${sdk.bun}, ${sdk.platform}-${sdk.arch}`,
    );
  }

  const web = resolve(values["web-dist"] ?? join(root, "packages/web/dist"));
  if (values["web-dist"] === undefined) await run(root, process.execPath, "run", "build:web");
  for (const page of ["index.html", "chat/index.html"]) {
    if (!(await Bun.file(join(web, page)).exists())) throw new Error(`Missing Web entry: ${page}`);
  }
  const release = join(stage, "release");
  await mkdir(release);

  await cp(join(root, "aireq.example.yaml"), join(release, "aireq.yaml"));
  // 只把网页列入公开索引；许可证和服务程序集不通过静态路由提供。
  const imports: string[] = [];
  const entries: string[] = [];
  for (const item of await readdir(web, { recursive: true, withFileTypes: true })) {
    if (item.isSymbolicLink()) throw new Error("Unexpected symlink in Web build: " + item.name);
    if (!item.isFile() || /(?:\.map$|^aireq(?:\.example)?\.yaml$)/i.test(item.name)) continue;
    const file = join(item.parentPath, item.name);
    const key = relative(web, file).replaceAll("\\", "/");
    const id = "asset" + entries.length;
    imports.push(
      "import " +
        id +
        " from " +
        JSON.stringify(file.replaceAll("\\", "/")) +
        ' with { type: "file" };',
    );
    entries.push("[" + JSON.stringify(key) + ", " + id + "]");
  }

  const licenses = [
    ["ZCode LICENSE", join(root, "LICENSE")],
    ["ZCode NOTICE", join(root, "NOTICE.md")],
    ["ZCode third-party notices", join(root, "THIRD-PARTY-NOTICES.md")],
    ["OMP LICENSE", join(sdkRoot, "LICENSE")],
    ["OMP third-party notices", join(sdkRoot, "packages/coding-agent/THIRD-PARTY-NOTICES.txt")],
    ["OMP native notices", join(sdkRoot, "packages/natives/THIRD-PARTY-NOTICES.txt")],
  ] as const;
  const notices = await Promise.all(
    licenses.map(async ([label, path]) => `--- ${label} ---\n${await Bun.file(path).text()}`),
  );
  const entrypoint = join(sdkRoot, "zcode-entry.ts");
  const productionServer = join(root, "packages/server/src/production/server.ts").replaceAll(
    "\\",
    "/",
  );
  const managementCli = join(
    root,
    "packages/server/src/production/managed-service/cli.ts",
  ).replaceAll("\\", "/");
  const managedWorker = join(
    root,
    "packages/server/src/production/managed-service/worker.ts",
  ).replaceAll("\\", "/");
  const offlineCli = join(root, "scripts/mock-clouddragon/cli.mjs").replaceAll("\\", "/");
  const releaseVersion = `aireq/${version} omp-sdk/${sdk.version}`;
  const sdkBindings = join(root, "packages/server/src/production/sdk-modules.ts").replaceAll(
    "\\",
    "/",
  );
  const checkEmbeddedSdk = "--check-embedded-sdk";
  // Bun 编译要求字面量 import；用源码启动共用的清单生成，不再手写另一份装载器。
  // 尚未执行归档安装，选配入口从 SDK 自己的 package.json 解析。
  const includePrediction = optionalSdkModuleAvailable(join(sdkRoot, "packages/coding-agent"));
  const sdkImports = Array.from(
    new Set(Object.values(SDK_MODULE_SPECS).map(({ id }) => id)),
    (id) =>
      `    case ${JSON.stringify(id)}: return ${
        id === OPTIONAL_SDK_MODULE_ID && !includePrediction
          ? "Promise.resolve(undefined)"
          : `import(${JSON.stringify(id)})`
      };`,
  ).join("\n");
  if (windows) {
    const compileHost = `
$ErrorActionPreference = 'Stop'
Add-Type -Path $env:AIREQ_HOST_SOURCE -OutputAssembly $env:AIREQ_HOST_OUTPUT -OutputType Library -ReferencedAssemblies System.dll,System.ServiceProcess.dll
`;
    const compiler = Bun.spawn(
      [
        "powershell.exe",
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(compileHost, "utf16le").toString("base64"),
      ],
      {
        env: {
          ...process.env,
          AIREQ_HOST_SOURCE: join(root, "scripts/aireq-windows-service.cs"),
          AIREQ_HOST_OUTPUT: join(sdkRoot, "scm-host.bin"),
        },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if ((await compiler.exited) !== 0) throw new Error("Windows service host compilation failed");
  }
  await Bun.write(join(sdkRoot, "notices.bin"), notices.join("\n\n"));
  const serviceArgument = windows
    ? `
  } else if (args[0] === "--scm-assembly") {
    process.stdout.write(Buffer.from(await Bun.file(serviceHost).arrayBuffer()).toString("base64"));
  `
    : "";

  await Bun.write(
    entrypoint,
    `
import { resolve } from "node:path";
import { declareWorkerHostEntry, isWorkerHostSelector } from "@oh-my-pi/pi-utils/worker-host";
import notices from "./notices.bin" with { type: "file" };
${windows ? 'import serviceHost from "./scm-host.bin" with { type: "file" };' : ""}
${imports.join("\n")}
import { loadSdkModules } from ${JSON.stringify(sdkBindings)};

const args = process.argv.slice(2);
function loadEmbeddedSdk(profile: string | undefined) {
  return loadSdkModules((id) => {
    switch (id) {
${sdkImports}
      default: throw new Error("Missing embedded OMP SDK module: " + id);
    }
  }, profile);
}
// 编译产物没有 SDK 源码旁的 lease-worker.ts。让线程重入同一 EXE，
// 同步交给 SDK 自己的入口接收首批消息，否则会话写入权申请会等满 10 秒。
declareWorkerHostEntry();
if (!Bun.isMainThread && isWorkerHostSelector(args[0])) {
  require("@oh-my-pi/pi-coding-agent/cli.js");
} else if (args[0] === ${JSON.stringify(checkEmbeddedSdk)}) {
  await loadEmbeddedSdk(undefined);
  // 仅检查导出无法发现编译后工作线程不可达；对临时会话实际申请并释放写入权。
  const {tryAcquireSessionLease} = await import("@oh-my-pi/pi-coding-agent/session/lease-client");
  const lease = tryAcquireSessionLease(crypto.randomUUID(), process.cwd());
  if (!lease) throw new Error("Embedded OMP session lease unavailable");
  lease.release();
  process.exit(0);
} else if (args[0] === "clouddragon") {
  process.argv.splice(2, 1);
  process.env.ZCODE_CLOUDDRAGON_MOCK_DB ??= resolve(process.env.ZCODE_DATA_DIR || ".zcode-runtime/yellow", "clouddragon.sqlite");
  await import(${JSON.stringify(offlineCli)});
} else if (args[0] === "--version") {
  process.stdout.write(${JSON.stringify(releaseVersion + "\n")});
} else if (args[0] === "--licenses") {
  process.stdout.write(await Bun.file(notices).text());
${serviceArgument}
} else {
  const {runServiceCommand, serviceHelp} = await import(${JSON.stringify(managementCli)});
  if (!await runServiceCommand(args, process.execPath)) {
    process.env.ZCODE_EMBEDDED_CLOUDDRAGON = "1";
    const {startProduction} = await import(${JSON.stringify(productionServer)});
    const production = {
      sdk: () => loadEmbeddedSdk(process.env.OMP_PROFILE),
      staticRoot: new Map([${entries.join(",\n")}]),
      singlePort: true,
    };
    if (args[0] === "--managed-run") {
      const {runManagedService} = await import(${JSON.stringify(managedWorker)});
      if (args.length !== 2) throw new Error("Expected one managed service configuration");
      await runManagedService(args[1]!, (deployment) => startProduction({...production, deployment}));
      process.exit(0);
    } else {
      await startProduction({...production, args, serviceHelp});
    }
  }
}
`,
  );
  const executable = join(release, windows ? "aireq.exe" : "aireq");
  await run(
    root,
    process.execPath,
    join(sdkRoot, "scripts/compile-sdk-host.ts"),
    entrypoint,
    executable,
  );
  // 校验已编译装载器实际返回的符号及 SDK 导出，再发布 ZIP。
  const check = Bun.spawn([executable, checkEmbeddedSdk], {
    cwd: stage,
    env: {
      ...process.env,
      OMP_CONFIG_ROOT: join(stage, "omp"),
      OMP_DAEMON_DIR: join(stage, "daemon"),
      OMP_DAEMON_TCP: undefined,
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await check.exited) !== 0) throw new Error("Embedded OMP SDK check failed");
  const zip = join(stage, "release.zip");
  const files = [windows ? "aireq.exe" : "aireq", "aireq.yaml"];
  if (windows) await run(release, "tar.exe", "-a", "-cf", zip, ...files);
  else await run(release, "zip", "-q", zip, ...files);
  await rename(zip, output);
  console.log(output);
} finally {
  await rm(stage, { recursive: true, force: true });
  await rm(sdkRoot, { recursive: true, force: true });
}
