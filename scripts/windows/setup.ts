import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";

export interface WindowsInstallerOptions {
  product: "aireq" | "omp-chat";
  version: string;
  sourceDir: string;
  output: string;
}

async function run(command: string[], cwd: string, env = process.env): Promise<string> {
  const child = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${command[0]} exited ${code}: ${stderr || stdout}`);
  return stdout;
}

async function validateSource(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) await validateSource(path);
    else if (!entry.isFile()) throw new Error(`Installer payload must contain regular files: ${path}`);
  }
}

export async function buildWindowsInstaller(options: WindowsInstallerOptions): Promise<void> {
  const { product, version } = options;
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== "win32" || process.arch !== "x64" || !systemRoot)
    throw new Error("Windows x64 and SystemRoot are required to build the installer");
  if (product !== "aireq" && product !== "omp-chat") throw new Error("Unknown Windows product");
  if (!/^[A-Za-z0-9][A-Za-z0-9.+-]{0,127}$/.test(version)) throw new Error("Invalid release version");
  const output = resolve(options.output);
  if (!output.toLowerCase().endsWith(".exe")) throw new Error("Installer output must end in .exe");
  const source = await realpath(options.sourceDir);
  const executable = join(source, `${product}.exe`);
  for (const name of [executable, join(source, `${product}-manager.exe`)]) {
    if (!(await lstat(name)).isFile()) throw new Error(`Missing regular payload executable: ${name}`);
  }
  await validateSource(source);
  await mkdir(dirname(output), { recursive: true });
  const outputParent = await realpath(dirname(output));
  const toOutput = relative(source.toLowerCase(), outputParent.toLowerCase());
  if (!toOutput || (!isAbsolute(toOutput) && toOutput !== ".." && !toOutput.startsWith(`..${sep}`)))
    throw new Error("Installer output must be outside its payload directory");

  const stage = await mkdtemp(join(outputParent, ".setup-build-"));
  try {
    const env = {
      ...process.env,
      OMP_CONFIG_ROOT: join(stage, "omp"),
      OMP_DAEMON_DIR: join(stage, "daemon"),
      OMP_DAEMON_TCP: undefined,
    };
    const notices = await run([executable, "--licenses"], stage, env);
    if (!notices.trim()) throw new Error("The payload did not report license notices");
    const license = join(stage, "SetupLicenses.txt");
    const metadata = join(stage, "SetupBuild.cs");
    await Promise.all([
      Bun.write(license, notices),
      Bun.write(
        metadata,
        `using System.Reflection;\n[assembly: AssemblyProduct(${JSON.stringify(product === "aireq" ? "AIReq" : "OMP Chat")})]\n[assembly: AssemblyInformationalVersion(${JSON.stringify(version)})]\ninternal static class SetupBuild { internal const string Product = ${JSON.stringify(product)}; internal const string Version = ${JSON.stringify(version)}; }\n`,
      ),
    ]);
    const compiler = join(systemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const host = join(stage, "setup-host.exe");
    await run(
      [
        compiler,
        "/nologo",
        "/target:winexe",
        "/platform:x64",
        "/optimize+",
        "/utf8output",
        "/codepage:65001",
        `/out:${host}`,
        `/win32manifest:${join(import.meta.dir, "Setup.manifest")}`,
        `/resource:${license},SetupLicenses.txt`,
        ...["System.Drawing", "System.Windows.Forms", "System.IO.Compression", "System.Web.Extensions"].map(
          (reference) => `/reference:${reference}.dll`,
        ),
        ...["SetupCore.cs", "SetupPayload.cs", "SetupWindows.cs", "SetupForm.cs"].map((name) => join(import.meta.dir, name)),
        metadata,
      ],
      stage,
    );
    const archive = join(stage, "payload.zip");
    await run([join(systemRoot, "System32", "tar.exe"), "-a", "-cf", archive, "-C", source, "."], stage);
    const bundle = join(stage, "setup.exe");
    const hostSize = (await lstat(host)).size;
    const append = async function* () {
      yield* createReadStream(host);
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(archive)) {
        hash.update(bytes);
        yield bytes;
      }
      // The footer is an archive locator and corruption check, not an authenticity proof.
      const footer = Buffer.alloc(48);
      footer.writeBigUInt64LE(BigInt(hostSize));
      hash.digest().copy(footer, 8);
      footer.write("ZSETUP01", 40);
      yield footer;
    };
    await pipeline(append(), createWriteStream(bundle));
    await rename(bundle, output);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [product, version, sourceDir, output, ...extra] = process.argv.slice(2);
  if ((product !== "aireq" && product !== "omp-chat") || !version || !sourceDir || !output || extra.length)
    throw new Error(`Usage: ${process.execPath} scripts/windows/setup.ts <aireq|omp-chat> <version> <source-dir> <output.exe>`);
  await buildWindowsInstaller({ product, version, sourceDir, output });
}
