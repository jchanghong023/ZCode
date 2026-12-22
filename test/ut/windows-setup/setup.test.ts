import { copyFile, mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "bun:test";
import { buildWindowsInstaller } from "../../../scripts/windows/setup.js";

const windows = process.platform === "win32" && process.arch === "x64";
const setup = resolve(import.meta.dir, "../../../scripts/windows");
const fixtureSource = join(import.meta.dir, "SetupFixture.cs");
const harnessSource = join(import.meta.dir, "SetupHarness.cs");
const suppressRealRoots = {
  ...process.env,
  AIREQ_CONFIG_ROOT: undefined,
  OMP_CONFIG_ROOT: undefined,
};

async function processResult(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, env: suppressRealRoots, stdout: "pipe", stderr: "pipe" });
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exit, stdout, stderr };
}

async function compile(directory: string, output: string, args: string[]) {
  const compiler = join(process.env.SystemRoot!, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const result = await processResult([compiler, "/nologo", "/target:exe", "/platform:x64", `/out:${output}`, ...args], directory);
  if (result.exit !== 0) throw new Error(result.stdout + result.stderr);
}

async function sdkFixture(directory: string) {
  const output = join(directory, "payload fixture.exe");
  await compile(directory, output, [fixtureSource]);
  return output;
}

async function bundle(
  sandbox: string,
  fixture: string,
  version: string,
  behavior = version,
) {
  const sourceDir = join(sandbox, "payload " + version);
  await mkdir(sourceDir);
  await Promise.all([
    copyFile(fixture, join(sourceDir, "aireq.exe")),
    copyFile(fixture, join(sourceDir, "aireq-manager.exe")),
    writeFile(join(sourceDir, "behavior.txt"), behavior),
    writeFile(join(sourceDir, "release.json"), JSON.stringify({ product: "aireq", version, dataFormatVersion: 1 })),
  ]);
  const output = join(sandbox, `aireq-${version}-setup.exe`);
  await buildWindowsInstaller({ version, sourceDir, output });
  return output;
}

async function invoke(sandbox: string, ...command: string[]) {
  const { exit, stdout, stderr } = await processResult(command, sandbox);
  if (!stdout.trim()) throw new Error(`Missing JSON, exit ${exit}: ${stderr}`);
  return { exit, stdout: JSON.parse(stdout) as Record<string, unknown>, stderr };
}

async function transactionHarness(sandbox: string, version: string) {
  const output = join(sandbox, `transaction-${version}.exe`);
  const metadata = join(sandbox, `build-${version}.cs`);
  await writeFile(metadata, `internal static class SetupBuild { internal const string Product = "aireq"; internal const string Version = ${JSON.stringify(version)}; }`);
  await compile(sandbox, output, [
    "/main:SetupHarness", "/codepage:65001",
    ...["System.Drawing", "System.Windows.Forms", "System.IO.Compression", "System.Web.Extensions"].map((name) => `/reference:${name}.dll`),
    ...["SetupCore.cs", "SetupPayload.cs", "SetupWindows.cs", "SetupForm.cs"].map((name) => join(setup, name)),
    metadata, harnessSource,
  ]);
  return { output, run: (packagePath: string, ...args: string[]) => invoke(sandbox, output, sandbox, packagePath, ...args) };
}

it.skipIf(!windows)("delivers one Windows GUI executable with a capturable CLI, licenses and a checked offline payload", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "aireq setup protocol "));
  try {
    const installer = await bundle(sandbox, await sdkFixture(sandbox), "1.0.0");
    expect(await invoke(sandbox, installer, "install", "--root")).toMatchObject({ exit: 2, stdout: { ok: false, code: "invalid-input" } });
    expect(await invoke(sandbox, installer, "install", "--mode", "invalid")).toMatchObject({ exit: 2, stdout: { code: "invalid-input" } });
    expect(await invoke(sandbox, installer, "verify")).toMatchObject({ exit: 0, stdout: { ok: true, code: "verified", product: "aireq", version: "1.0.0" } });
    expect(await invoke(sandbox, installer, "licenses")).toMatchObject({ exit: 0, stdout: { details: { licenses: expect.stringContaining("Fixture license notice") } } });
    const handle = await open(installer, "r+");
    try {
      const { size } = await handle.stat();
      const offset = Buffer.alloc(8);
      await handle.read(offset, 0, 8, size - 48);
      const payload = Number(offset.readBigInt64LE());
      const byte = Buffer.alloc(1);
      await handle.read(byte, 0, 1, payload);
      await handle.write(Buffer.from([byte[0]! ^ 1]), 0, 1, payload);
    } finally { await handle.close(); }
    expect(await invoke(sandbox, installer, "verify")).toMatchObject({ exit: 1, stdout: { ok: false, code: "invalid-payload" } });
  } finally { await rm(sandbox, { recursive: true, force: true }); }
}, 15_000);

it.skipIf(!windows)("protects active tasks and restores old programs, config and only previously active regions on upgrade failure", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "aireq setup transactions "));
  try {
    const fixture = await sdkFixture(sandbox);
    const install = await bundle(sandbox, fixture, "1.0.0");
    const bad = await bundle(sandbox, fixture, "1.1.0", "partial-failure");
    const newer = await bundle(sandbox, fixture, "1.2.0");
    const { run: first } = await transactionHarness(sandbox, "1.0.0");
    const { run: failure } = await transactionHarness(sandbox, "1.1.0");
    const { run: upgraded } = await transactionHarness(sandbox, "1.2.0");
    const root = join(sandbox, "product data");
    const config = join(root, "aireq.yaml");
    const userConfig = "product: aireq\nmode: home\n# user settings\n";
    const state = (zone: string) => join(root, `state-${zone}`);
    const app = join(sandbox, "Programs", "aireq", "app");
    const firstFailure = await failure(bad, "install", "--root", root, "--mode", "home");
    expect(firstFailure).toMatchObject({ exit: 1, stdout: { code: "start-failed", stage: "start-installed-product", target: app } });
    expect(await readdir(join(sandbox, "Programs"))).toEqual([]);
    await expect(readdir(root)).rejects.toMatchObject({ code: "ENOENT" });
    const retainedRoot = firstFailure.stdout.retainedDataRoot as string;
    expect(await readFile(join(retainedRoot, "aireq.yaml"), "utf8")).toBe("changed by failed candidate");
    expect(await first(install, "install", "--root", root, "--mode", "home")).toMatchObject({ exit: 0, stdout: { installedVersion: "1.0.0", root, mode: "home", details: { ready: true } } });
    await expect(readFile(join(app, "sdk-check-output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(state("red"), "utf8")).toBe("1.0.0");
    expect(await first(install, "install", "--root", root, "--mode", "home")).toMatchObject({ exit: 3, stdout: { code: "already-installed" } });
    await writeFile(config, userConfig);
    await writeFile(join(root, "busy"), "active tasks");
    expect(await upgraded(newer, "upgrade")).toMatchObject({ exit: 3, stdout: { code: "stop-conflict" } });
    expect(await readFile(state("red"), "utf8")).toBe("1.0.0");
    await rm(join(root, "busy"));
    await writeFile(join(root, "busy-red"), "red tasks");
    expect(await upgraded(newer, "upgrade")).toMatchObject({ exit: 3, stdout: { code: "stop-conflict", message: expect.stringContaining("active tasks in red") } });
    expect(await readFile(state("yellow"), "utf8")).toBe("1.0.0");
    expect(await readFile(state("red"), "utf8")).toBe("1.0.0");
    await rm(join(root, "busy-red"));
    await rm(state("red"));
    expect(await failure(bad, "upgrade")).toMatchObject({
      exit: 1, stdout: { code: "start-failed", stage: "start-installed-product", target: app, details: { result: { instances: [{ zone: "red", exitCode: 1 }] } } },
    });
    expect(await readFile(state("yellow"), "utf8")).toBe("1.0.0");
    await expect(readFile(state("red"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(config, "utf8")).toBe(userConfig);
    expect(await readFile(join(app, "behavior.txt"), "utf8")).toBe("1.0.0");
    expect(await upgraded(newer, "upgrade", "--wait")).toMatchObject({ exit: 0, stdout: { installedVersion: "1.2.0", code: "upgraded" } });
    await rm(join(app, "aireq-manager.exe"));
    expect(await upgraded(newer, "repair")).toMatchObject({ exit: 0, stdout: { installedVersion: "1.2.0", code: "repaired" } });
    expect(await readFile(state("red"), "utf8")).toBe("1.2.0");
    expect(await upgraded(newer, "uninstall")).toMatchObject({ exit: 0, stdout: { installed: false, details: { dataRoot: root, dataPurged: false } } });
    expect(await readFile(config, "utf8")).toBe(userConfig);
    await expect(readFile(join(app, "aireq.exe"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await upgraded(newer, "install", "--root", root, "--mode", "home")).toMatchObject({ exit: 0 });
    expect(await upgraded(newer, "uninstall", "--purge-data")).toMatchObject({ exit: 3, stdout: { code: "unowned-data-root" } });
    expect(await readFile(config, "utf8")).toBe(userConfig);
  } finally { await rm(sandbox, { recursive: true, force: true }); }
}, 20_000);

it.skipIf(!windows)("cleans known owned data without traversing a directory junction or deleting a workspace", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "aireq setup purge "));
  try {
    const installer = await bundle(sandbox, await sdkFixture(sandbox), "2.0.0");
    const { output, run } = await transactionHarness(sandbox, "2.0.0");
    const root = join(sandbox, "dedicated root");
    const external = join(sandbox, "external project");
    const workspace = join(root, "workspace");
    const logs = join(root, "yellow", "logs");
    const discussion = join(root, "yellow", "discussion");
    await mkdir(external);
    const history = join(external, "user session.jsonl");
    await writeFile(history, "native history");
    expect(await run(installer, "install", "--root", external)).toMatchObject({ exit: 3, stdout: { code: "unowned-data-root" } });
    expect(await readdir(external)).toEqual(["user session.jsonl"]);
    expect(await run(installer, "install", "--root", root)).toMatchObject({ exit: 0, stdout: { mode: "company" } });
    await Promise.all([mkdir(workspace), mkdir(logs, { recursive: true }), mkdir(discussion, { recursive: true })]);
    await Promise.all([
      writeFile(join(root, "yellow", "aireq.sqlite"), "product data"),
      writeFile(join(discussion, "team session.jsonl"), "discussion data"),
      writeFile(join(workspace, "user project.txt"), "mine"),
      writeFile(join(logs, "retired.log"), "product log"),
      symlink(external, join(logs, "external-link"), "junction"),
    ]);
    const config = join(root, "aireq.yaml");
    const configBytes = await readFile(config);
    await rm(config);
    expect(await run(installer, "uninstall", "--purge-data")).toMatchObject({ exit: 3, stdout: { code: "unowned-data-root" } });
    expect(await readFile(join(logs, "retired.log"), "utf8")).toBe("product log");
    await writeFile(config, configBytes);
    const programs = join(sandbox, "Programs");
    const maintenanceHost = join(programs, "aireq", "app", ".setup-maintenance.exe");
    await copyFile(output, maintenanceHost);
    expect(await invoke(sandbox, maintenanceHost, sandbox, maintenanceHost, "uninstall", "--purge-data")).toMatchObject({
      exit: 0, stdout: { installed: false, details: { dataPurged: true } },
    });
    await expect.poll(() => readdir(programs), { timeout: 3000 }).toEqual([]);
    for (const removed of [config, join(root, "yellow", "aireq.sqlite"), join(logs, "retired.log")])
      await expect(readFile(removed)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(discussion)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(workspace, "user project.txt"), "utf8")).toBe("mine");
    expect(await readFile(history, "utf8")).toBe("native history");
  } finally { await rm(sandbox, { recursive: true, force: true }); }
}, 15_000);
