import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { buildWindowsManager } from "../../../scripts/windows/manager.js";

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("Windows management executable", () => {
  let directory: string;
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "windows-manager-test-"));
    await buildWindowsManager({
      version: "0.0.0-test",
      output: join(directory, "aireq-manager.exe"),
    });
  });
  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    const result = spawnSync(join(directory, "aireq-manager.exe"), [...args, "--json"], {
      windowsHide: true, encoding: "utf8", timeout: 4000,
    });
    if (result.error) throw result.error;
    return { status: result.status, body: JSON.parse(result.stdout) };
  }

  it("reports an invalid explicit root through redirected UTF-8 output without opening a window", () => {
    const result = run("status", "--root", "relative data");
    expect(result).toMatchObject({ status: 2, body: { ok: false, error: { code: "invalid-arguments", message: expect.stringContaining("绝对路径") } } });
  });

  it("rejects unsupported zone targets before contacting the backend", () => {
    const result = run("status", "--root", join(directory, "family data"), "--zone", "unknown");
    expect(result).toMatchObject({ status: 2, body: { ok: false, error: { code: "invalid-arguments", message: expect.stringContaining("yellow 或 red") } } });
  });

  it("does not report that either family server is ready when the business executable is missing", () => {
    const result = run("status", "--root", join(directory, "family data"), "--mode", "home");
    expect(result).toMatchObject({ status: 1, body: { ok: false, running: false, instances: [
      { zone: "yellow", running: false, error: { code: "backend-unavailable" } },
      { zone: "red", running: false, error: { code: "backend-unavailable" } },
    ] } });
  });

  it("round-trips tray, startup and explicit zone commands without opening the tray or writing the registry", async () => {
    const source = join(directory, "command-probe.cs");
    const probe = join(directory, "command-probe.exe");
    const manager = join(await realpath(directory), "aireq-manager.exe");
    const root = join(await realpath(directory), "家庭 data");
    await writeFile(source, String.raw`
using System;
using System.Reflection;
using System.Text;

internal static class CommandProbe
{
    private static void Main(string[] args)
    {
        var manager = Assembly.LoadFrom(args[0]).GetType("Manager", true);
        const BindingFlags hidden = BindingFlags.NonPublic;
        var instanceType = manager.GetNestedType("Instance", hidden);
        var optionsType = manager.GetNestedType("Options", hidden);
        var options = optionsType.GetMethod("Parse", hidden | BindingFlags.Static).Invoke(null,
            new object[] { new[] { "start", "--root", args[1], "--mode", "home" }, "start" });
        var instance = Activator.CreateInstance(instanceType, hidden | BindingFlags.Instance,
            null, new[] { options }, null);
        var command = instanceType.GetMethod("CommandArguments", hidden | BindingFlags.Instance);
        var parse = manager.GetMethod("ReadArguments", hidden | BindingFlags.Static);
        Console.OutputEncoding = new UTF8Encoding(false);
        Action<string[], string> print = (verb, zone) => {
            var line = command.Invoke(instance, new object[] { verb, zone });
            Console.WriteLine(string.Join("\t", (string[])parse.Invoke(null, new[] { line })));
        };
        print(new[] { "tray" }, null);
        print(new[] { args[0], "start" }, null);
        print(new[] { "status" }, "red");
    }
}
`);
    const compiler = join(process.env.SystemRoot!, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const compiled = spawnSync(compiler, ["/nologo", "/target:exe", "/platform:x64", `/out:${probe}`, source], {
      windowsHide: true, encoding: "utf8", timeout: 4000,
    });
    if (compiled.error) throw compiled.error;
    if (compiled.status !== 0) throw new Error(compiled.stdout + compiled.stderr);
    const result = spawnSync(probe, [manager, root], { windowsHide: true, encoding: "utf8", timeout: 4000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr);
    const target = ["--root", root, "--mode", "home"];
    expect(result.stdout.trimEnd().split(/\r?\n/).map((line) => line.split("\t"))).toEqual([
      ["tray", ...target],
      [manager, "start", ...target],
      ["status", ...target, "--zone", "red"],
    ]);
  }, 10_000);

  it("reports unavailable memory rather than zero when no process owns the supplied PID", () => {
    const result = run("memory", "--root", join(directory, "aireq data"), "--pids", "2147483647");
    expect(result).toEqual({ status: 0, body: { ok: true, memoryBytes: null } });
  });
});
