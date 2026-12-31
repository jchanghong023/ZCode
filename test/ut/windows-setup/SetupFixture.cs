using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Web.Script.Serialization;

internal static class SetupFixture
{
    private static int Write(object data, int code = 0)
    {
        Console.WriteLine(new JavaScriptSerializer().Serialize(data));
        return code;
    }

    private static void AttemptConfigSave(string root, string config, string phase)
    {
        if (!File.Exists(Path.Combine(root, "concurrent-save"))) return;
        var candidate = Path.Combine(root, "next.yaml");
        File.WriteAllText(candidate, "mode: company\nprofile: unexpected\n");
        try { File.Replace(candidate, config, null); }
        catch (IOException)
        {
            File.Delete(candidate);
            File.AppendAllText(Path.Combine(root, "blocked-saves"), phase + "\n");
        }
    }

    private static int Main(string[] args)
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        if (args.Length == 1 && args[0] == "--licenses") { Console.WriteLine("Fixture license notice"); return 0; }
        if (args.Length == 1 && args[0] == "--check-embedded-sdk")
        {
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "sdk-check-output.txt"), "temporary analysis");
            return Path.GetDirectoryName(Environment.GetEnvironmentVariable("OMP_CONFIG_ROOT")) == Environment.CurrentDirectory ? 0 : 1;
        }
        var index = Array.IndexOf(args, "--root");
        if (index < 0 || !args.Contains("--json")) return 2;
        var root = args[index + 1];
        var payload = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        var version = File.ReadAllText(Path.Combine(payload, "behavior.txt"));
        var config = Path.Combine(root, "aireq.yaml");
        var text = File.Exists(config) ? File.ReadAllText(config) : "";
        var home = args.Contains("--mode") ? args.Contains("home") : text.Contains("mode: home");
        var mode = home ? "home" : "company";
        var target = Array.IndexOf(args, "--zone");
        var redRunning = File.Exists(Path.Combine(root, "state-red"));
        var both = home || (redRunning && args[0] != "start" && !args.Contains("--mode"));
        var zones = target >= 0 ? new[] { args[target + 1] } : both ? new[] { "yellow", "red" } : new[] { "yellow" };
        var states = zones.Select(zone => Path.Combine(root, "state-" + zone)).ToArray();
        var generation = Array.IndexOf(args, "--if-generation");
        var exchange = Path.Combine(root, "exchange");
        var legacy = File.Exists(Path.Combine(root, "legacy"));
        var configuredMode = legacy ? null : mode;
        var runningMode = Path.Combine(root, "running-mode");
        var actual = File.Exists(runningMode) ? File.ReadAllText(runningMode) : mode;
        if (args[0] == "config" && args[1] == "show")
        {
            if (text.Contains("invalid")) return Write(new { error = new { message = "invalid workspace" } }, 2);
            var key = zones[0] == "yellow" ? "workspace: " : "redWorkspace: ";
            var setting = text.Split('\n').FirstOrDefault(line => line.StartsWith(key));
            var workspace = setting == null ? Path.Combine(root, zones[0], "workspace") : Path.Combine(root, setting.Substring(key.Length));
            var pendingRestart = File.Exists(states[0]) && (mode != actual || text.Contains("profile: pending"));
            return Write(new { ok = true, running = File.Exists(states[0]), zone = zones[0], valid = true,
                configured = new { mode }, pendingRestart, runtime = new { workspace, exchange }, effective = new { workspace, exchange } });
        }
        switch (args[0])
        {
            case "status": break;
            case "start":
                Directory.CreateDirectory(root);
                if (!File.Exists(config)) File.WriteAllText(config, "product: aireq\nmode: " + mode + "\n");
                AttemptConfigSave(root, config, "start-" + version);
                File.WriteAllText(runningMode, mode);
                if (version == "partial-failure")
                {
                    var scenario = Path.Combine(root, "scenario");
                    var failure = File.Exists(scenario) ? File.ReadAllText(scenario) : "normal";
                    File.WriteAllText(states[0], failure == "replaced" || failure == "foreign" ? "another-generation" : version);
                    if (failure == "busy") File.WriteAllText(Path.Combine(root, "busy"), "new task");
                    if (failure == "normal" && text.Length == 0) File.WriteAllText(config, "changed by failed candidate");
                    return Write(new { error = new { message = "test candidate could not start red" }, instances = new object[] {
                        new { zone = "yellow", ok = true, running = true, started = failure != "foreign", generation = File.ReadAllText(states[0]) == version || failure == "replaced" ? version : "another-generation" },
                        new { zone = "red", exitCode = 1 }
                    } }, 1);
                }
                foreach (var state in states) File.WriteAllText(state, version);
                break;
            case "stop":
                if (args.Contains("--wait")) AttemptConfigSave(root, config, "wait");
                if (generation >= 0 && (states.Length != 1 || File.ReadAllText(states[0]) != args[generation + 1]))
                    return Write(new { error = new { message = "generation changed" } }, 3);
                if (File.Exists(Path.Combine(root, "busy")) && !args.Contains("--force") && !args.Contains("--wait"))
                    return Write(new { error = new { message = "active tasks" } }, 3);
                if (both && File.Exists(Path.Combine(root, "busy-red")) && !args.Contains("--force") && !args.Contains("--wait"))
                {
                    File.Delete(states[0]);
                    return Write(new { error = new { message = "active tasks in red" }, instances = new[] {
                        new { zone = "yellow", exitCode = 0 }, new { zone = "red", exitCode = 3 }
                    } }, 3);
                }
                foreach (var state in states) File.Delete(state);
                break;
            case "exit":
                if (states.Any(File.Exists)) return Write(new { error = new { message = "still running" } }, 3);
                break;
            default: return 2;
        }
        var instances = zones.Select((zone, i) => {
            var runtimePath = Path.Combine(root, "runtime-" + zone);
            var workspace = File.Exists(runtimePath) ? File.ReadAllText(runtimePath) : Path.Combine(root, zone, "workspace");
            return new { ok = true, zone, running = File.Exists(states[i]), started = args[0] == "start", generation = version,
                configuredMode, mode = File.Exists(states[i]) ? actual : mode, runtime = new { workspace, exchange } };
        }).ToArray();
        if (instances.Length == 1) return Write(instances[0]);
        return Write(new { ok = true, running = states.All(File.Exists), configuredMode, instances });
    }
}
