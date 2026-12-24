import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export async function buildWindowsManager({ version, output }: {
  version: string;
  output: string;
}): Promise<void> {
  if (process.platform !== "win32" || !process.env.SystemRoot) {
    throw new Error("The Windows manager requires Windows and the .NET Framework C# compiler.");
  }
  const csc = join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
  const trayIcon = join(import.meta.dir, "..", "..", "packages", "ui", "src", "assets", "aireq-mark.png");
  const scratch = await mkdtemp(join(tmpdir(), "aireq-manager-"));
  try {
    const build = join(scratch, "ManagerBuild.cs");
    await writeFile(build, `[assembly: System.Reflection.AssemblyInformationalVersion(${JSON.stringify(version)})]\ninternal static class ManagerBuild { internal const string Product = "aireq"; internal const string Version = ${JSON.stringify(version)}; }\n`);
    await mkdir(dirname(resolve(output)), { recursive: true });
    const child = Bun.spawn([
      csc, "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
      "/reference:System.Drawing.dll", "/reference:System.Management.dll",
      "/reference:System.Windows.Forms.dll", "/reference:System.Web.Extensions.dll",
      `/resource:${trayIcon},AIReq.TrayIcon.png`,
      `/out:${resolve(output)}`,
      ...["Manager.cs", "ManagerWindow.cs", "ManagerMemory.cs"].map((source) => join(import.meta.dir, source)),
      build,
    ], { stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    if (code !== 0) throw new Error(`Windows manager compilation failed (${code}):\n${stdout}${stderr}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
