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
    expect(result).toMatchObject({ status: 1, body: { ok: false, running: false, error: { code: "backend-unavailable" } } });
    expect(result.body.instances).toBeUndefined();
    for (const zone of ["yellow", "red"]) {
      expect(run("status", "--root", join(directory, "family data"), "--mode", "home", "--zone", zone))
        .toMatchObject({ status: 1, body: { ok: false, running: false, error: { code: "backend-unavailable" } } });
    }
  });

  async function probeManager(body: string, ...args: string[]) {
    const source = join(directory, "command-probe.cs");
    const probe = join(directory, "command-probe.exe");
    const manager = join(await realpath(directory), "aireq-manager.exe");
    await writeFile(source, String.raw`
using System;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

internal static class CommandProbe
{
    [STAThread]
    private static void Main(string[] args)
    {
        var manager = Assembly.LoadFrom(args[0]).GetType("Manager", true);
        const BindingFlags hidden = BindingFlags.NonPublic;
        Console.OutputEncoding = new UTF8Encoding(false);
        ${body}
    }
}
`);
    const compiler = join(process.env.SystemRoot!, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const compiled = spawnSync(compiler, ["/nologo", "/target:exe", "/platform:x64", "/reference:System.Windows.Forms.dll", `/out:${probe}`, source], {
      windowsHide: true, encoding: "utf8", timeout: 4000,
    });
    if (compiled.error) throw compiled.error;
    if (compiled.status !== 0) throw new Error(compiled.stdout + compiled.stderr);
    const result = spawnSync(probe, [manager, ...args], { windowsHide: true, encoding: "utf8", timeout: 4000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trimEnd().split(/\r?\n/);
  }

  it("keeps the selected mode on the current command but not tray or future logins", async () => {
    const root = join(await realpath(directory), "家庭 data");
    const lines = await probeManager(String.raw`
        var instanceType = manager.GetNestedType("Instance", hidden);
        var optionsType = manager.GetNestedType("Options", hidden);
        var options = optionsType.GetMethod("Parse", hidden | BindingFlags.Static).Invoke(null,
            new object[] { new[] { "start", "--root", args[1], "--mode", "home" }, "start" });
        var instance = Activator.CreateInstance(instanceType, hidden | BindingFlags.Instance,
            null, new[] { options }, null);
        var command = instanceType.GetMethod("CommandArguments", hidden | BindingFlags.Instance);
        var parse = manager.GetMethod("ReadArguments", hidden | BindingFlags.Static);
        Action<string[], string> print = (verb, zone) => {
            var line = command.Invoke(instance, new object[] { verb, zone });
            Console.WriteLine(string.Join("\t", (string[])parse.Invoke(null, new[] { line })));
        };
        print(new[] { "tray" }, null);
        var executable = (string)instanceType.GetField("executable", hidden | BindingFlags.Instance).GetValue(instance);
        print(new[] { executable, "start" }, null);
        print(new[] { "status" }, "red");
    `, root);
    expect(lines.map((line) => line.split("\t"))).toEqual([
      ["tray", "--root", root],
      [join(await realpath(directory), "command-probe.exe"), "start", "--root", root],
      ["status", "--root", root, "--mode", "home", "--zone", "red"],
    ]);
  }, 10_000);

  it("switches the settings form in both directions without carrying over incompatible paths or losing shared fields", async () => {
    const shared = { zone: "yellow", profile: "example", apiPort: 9341, workspace: "yellow-work" };
    const company = { ...shared, mode: "company", useClouddragon: true, exchange: "company-outbox" };
    const home = { ...shared, mode: "home", redApiPort: 9456, redWorkspace: "red-work", exchange: "home-exchange" };
    const lines = await probeManager(`
        var settings = manager.Assembly.GetType("ManagerSettings");
        for (int i = 1; i < args.Length; i++) {
            var data = manager.GetMethod("Decode", hidden | BindingFlags.Static).Invoke(null, new object[] { args[i] });
            using (var dialog = (Form)Activator.CreateInstance(settings, hidden | BindingFlags.Instance, null,
                new object[] { null, "yellow", "aireq.yaml", data, null, "revision", "", false, false }, null)) {
                var mode = (ComboBox)settings.GetField("mode", hidden | BindingFlags.Instance).GetValue(dialog);
                for (int j = 0; j < 2; j++) {
                    mode.SelectedIndex = 1 - mode.SelectedIndex;
                    var next = settings.GetMethod("Candidate", hidden | BindingFlags.Instance).Invoke(dialog, null);
                    Console.WriteLine(manager.GetMethod("Encode", hidden | BindingFlags.Static).Invoke(null, new[] { next }));
                }
            }
        }
    `, JSON.stringify(company), JSON.stringify(home));
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { ...shared, mode: "home" }, company, { ...shared, mode: "company" }, home,
    ]);
  }, 10_000);

  it("tracks the old red process until company restart stops it and starts only yellow", async () => {
    const states = (yellow: boolean, red: boolean) => JSON.stringify({
      mode: "company", configuredMode: "company", ok: true, running: false,
      instances: [{ zone: "yellow", running: yellow, ok: true }, { zone: "red", running: red, ok: true }],
    });
    const lines = await probeManager(`
        var type = manager.GetNestedType("Result", hidden);
        var lifecycle = manager.GetNestedType("Instance", hidden).GetMethod("LifecycleResult", hidden | BindingFlags.Static);
        for (int i = 1; i < args.Length; i++) {
            var value = manager.GetMethod("Decode", hidden | BindingFlags.Static).Invoke(null, new object[] { args[i] });
            var result = Activator.CreateInstance(type, hidden | BindingFlags.Instance, null, new object[] { 0, value }, null);
            var outcome = lifecycle.Invoke(null, new object[] { i == 1 ? "status" : "restart", result });
            var data = type.GetField("Value", hidden | BindingFlags.Instance).GetValue(outcome);
            Console.WriteLine(manager.GetMethod("Encode", hidden | BindingFlags.Static).Invoke(null, new[] { data }));
        }
    `, states(false, true), states(true, false), states(true, true), states(false, false));
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { ok: true, running: true, instances: [{ running: false }, { running: true }] },
      { ok: true, running: true, instances: [{ running: true }, { running: false }] },
      { ok: false, error: { code: "backend-protocol" } },
      { ok: false, error: { code: "backend-protocol" } },
    ]);
  }, 10_000);

  it("keeps the accepted watermark, later failure, basis conflict and pending delivery distinct", async () => {
    const lines = await probeManager(`
        var data = manager.GetMethod("Decode", hidden | BindingFlags.Static).Invoke(null, new object[] { args[1] });
        var describe = manager.Assembly.GetType("ManagerWindow").GetMethod("HandoffDescription", hidden | BindingFlags.Static);
        Console.WriteLine(describe.Invoke(null, new[] { data }));
    `, JSON.stringify({
      zone: "red", status: "failed", sequence: 9, reason: "摘要不符", acceptedSequence: 7,
      pendingProjects: ["A"], pendingProjectReasons: { A: "目录只读" },
      basisConflicts: [{ projectId: "B", irId: "IR3", acceptedVersion: 4, incomingVersion: 2 }],
    }));
    expect(lines.map((line) => line.trim())).toEqual([
      "最后接纳 #7", "最近失败 · #9 · 摘要不符", "正式依据冲突：B / IR3，保留第 4 版，收到第 2 版。", "待投递：A  目录只读",
    ]);
  }, 10_000);

  it("reports unavailable memory rather than zero when no process owns the supplied PID", () => {
    const result = run("memory", "--root", join(directory, "aireq data"), "--pids", "2147483647");
    expect(result).toEqual({ status: 0, body: { ok: true, memoryBytes: null } });
  });
});
