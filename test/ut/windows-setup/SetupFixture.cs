using System;
using System.IO;
using System.Linq;
using System.Reflection;

internal static class SetupFixture
{
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--licenses") { Console.WriteLine("Fixture license notice"); return 0; }
        if (args.Length == 1 && args[0] == "--check-embedded-sdk")
        {
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "sdk-check-output.txt"), "temporary analysis");
            return Path.GetDirectoryName(Environment.GetEnvironmentVariable("OMP_CONFIG_ROOT")) == Environment.CurrentDirectory ? 0 : 1;
        }
        if (args.Length < 3 || args[1] != "--root" || !args.Contains("--json")) return 2;
        var root = args[2];
        var payload = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        var version = File.ReadAllText(Path.Combine(payload, "behavior.txt"));
        var home = args.Contains("home");
        var target = Array.IndexOf(args, "--zone");
        var zones = target >= 0 ? new[] { args[target + 1] } : home ? new[] { "yellow", "red" } : new[] { "yellow" };
        var states = zones.Select(zone => Path.Combine(root, "state-" + zone)).ToArray();
        switch (args[0])
        {
            case "status":
                Console.WriteLine("{\"ok\":true,\"running\":" + (states.Any(File.Exists) ? "true" : "false") + "}");
                return 0;
            case "start":
                Directory.CreateDirectory(root);
                var config = Path.Combine(root, "aireq.yaml");
                foreach (var state in states)
                {
                    File.WriteAllText(state, version);
                    if (version == "partial-failure")
                    {
                        File.WriteAllText(config, "changed by failed candidate");
                        Console.WriteLine("{\"error\":{\"message\":\"test candidate could not start red\"},\"instances\":[{\"zone\":\"red\",\"exitCode\":1}]}");
                        return 1;
                    }
                }
                if (!File.Exists(config)) File.WriteAllText(config, "product: aireq\nmode: " + (home ? "home" : "company") + "\n");
                break;
            case "stop":
                if (File.Exists(Path.Combine(root, "busy")) && !args.Contains("--force") && !args.Contains("--wait"))
                {
                    Console.WriteLine("{\"error\":{\"message\":\"active tasks\"}}");
                    return 3;
                }
                if (home && File.Exists(Path.Combine(root, "busy-red")) && !args.Contains("--force") && !args.Contains("--wait"))
                {
                    File.Delete(states[0]);
                    Console.WriteLine("{\"error\":{\"message\":\"active tasks in red\"},\"instances\":[{\"zone\":\"yellow\",\"exitCode\":0},{\"zone\":\"red\",\"exitCode\":3}]}");
                    return 3;
                }
                foreach (var state in states) File.Delete(state);
                break;
            case "exit":
                if (states.Any(File.Exists)) return 3;
                break;
            default: return 2;
        }
        Console.WriteLine("{\"ok\":true,\"running\":" + (args[0] == "start" ? "true" : "false") + "}");
        return 0;
    }
}
