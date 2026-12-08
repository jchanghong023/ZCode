import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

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
if (output === archivePath) throw new Error("The output path must differ from the SDK ZIP");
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
  await cp(web, join(release, "web"), {
    recursive: true,
    filter: (file) => !file.endsWith(".map"),
  });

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
  await Bun.write(join(release, "LICENSES.txt"), notices.join("\n\n"));
  await Bun.write(
    entrypoint,
    `
import { dirname, resolve } from "node:path";
const installDir = dirname(process.execPath);
const args = process.argv.slice(2);
if (args[0] === "clouddragon") {
  process.argv.splice(2, 1);
  process.env.ZCODE_CLOUDDRAGON_MOCK_DB ??= resolve(process.env.ZCODE_DATA_DIR || ".zcode-runtime/yellow", "clouddragon.sqlite");
  await import(${JSON.stringify(offlineCli)});
} else if (args[0] === "--version") {
  process.stdout.write(${JSON.stringify(releaseVersion + "\n")});
} else if (args[0] === "--licenses") {
  process.stdout.write(await Bun.file(resolve(installDir, "LICENSES.txt")).text());
} else {
  const {runServiceCommand, serviceHelp} = await import(${JSON.stringify(managementCli)});
  if (!await runServiceCommand(args, process.execPath)) {
    if (args.includes("--help") || args.includes("-h")) process.stdout.write(serviceHelp + "\\n");
    process.env.ZCODE_EMBEDDED_CLOUDDRAGON = "1";
    const {startProduction} = await import(${JSON.stringify(productionServer)});
    const start = (args: string[]) => startProduction({
      async sdk() {
        const {getSessionsDir, normalizeProfileName} = await import("@oh-my-pi/pi-utils/dirs");
        if (process.env.OMP_PROFILE !== undefined) normalizeProfileName(process.env.OMP_PROFILE);
        const {createAgentSession, AgentRegistry} = await import("@oh-my-pi/pi-coding-agent/sdk");
        const {SessionManager} = await import("@oh-my-pi/pi-coding-agent/session/session-manager");
        const {runSubprocess} = await import("@oh-my-pi/pi-coding-agent/task/executor");
        const {createPersistedSubagentReviverFactory} = await import("@oh-my-pi/pi-coding-agent/task/persisted-revive");
        const {vibeParentSession} = await import("@oh-my-pi/pi-coding-agent/vibe/mode");
        const {VibeSessionRegistry} = await import("@oh-my-pi/pi-coding-agent/vibe/runtime");
        const {parseWorkModeId} = await import("@oh-my-pi/pi-coding-agent/work-modes/definitions");
        const {Settings} = await import("@oh-my-pi/pi-coding-agent/config/settings");
        const {EventBus} = await import("@oh-my-pi/pi-coding-agent/utils/event-bus");
        const {calculateTokensPerSecond} = await import("@oh-my-pi/pi-coding-agent/utils/token-rate");
        const {getSupportedEfforts} = await import("@oh-my-pi/pi-catalog/model-thinking");
        return {
          createAgentSession, AgentRegistry, SessionManager,
          getSupportedEfforts, getSessionsDir, runSubprocess, EventBus,
          createPersistedSubagentReviverFactory, vibeParentSession, VibeSessionRegistry,
          parseWorkModeId,
          calculateTokensPerSecond,
          isolatedSettings: (overrides) => Settings.isolated(overrides),
        };
      },
      staticRoot: resolve(installDir, "web"),
      args,
    });
    if (args[0] === "--managed-run") {
      const {runManagedService} = await import(${JSON.stringify(managedWorker)});
      if (args.length !== 2) throw new Error("Expected one managed service configuration");
      await runManagedService(args[1]!, start);
      process.exit(0);
    } else {
      await start(args);
    }
  }
}
`,
  );
  const executable = join(release, windows ? "aireq.exe" : "aireq");
  if (windows) {
    const compileHost = `
$ErrorActionPreference = 'Stop'
Add-Type -Path $env:AIREQ_HOST_SOURCE -OutputAssembly $env:AIREQ_HOST_OUTPUT -OutputType ConsoleApplication -ReferencedAssemblies System.dll,System.ServiceProcess.dll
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
          AIREQ_HOST_OUTPUT: join(release, "aireq-service.exe"),
        },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if ((await compiler.exited) !== 0) throw new Error("Windows service host compilation failed");
  }
  await run(
    root,
    process.execPath,
    join(sdkRoot, "scripts/compile-sdk-host.ts"),
    entrypoint,
    executable,
  );
  const zip = join(stage, "release.zip");
  if (windows) await run(release, "tar.exe", "-a", "-cf", zip, ".");
  else await run(release, "zip", "-q", "-r", zip, ".");
  await rename(zip, output);
  console.log(output);
} finally {
  await rm(stage, { recursive: true, force: true });
  await rm(sdkRoot, { recursive: true, force: true });
}
