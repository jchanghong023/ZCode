using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

internal static class Manager
{
    internal const string Name = "AIReq";
    internal const string ManagerWindowTitle = "ProductManager/";
    internal const string Help = "start|status|stop|restart|exit [--zone yellow|red] [--wait|--force]\n" +
        "autostart status|enable|disable\n" +
        "所有命令支持 --root <绝对路径>、--json、--mode company|home。\n" +
        "不指定命令时打开管理窗口。配置、日志、备份、恢复和诊断见业务程序 --help。";

    [DllImport("kernel32.dll")] private static extern bool AttachConsole(uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CommandLineToArgvW(string command, out int argc);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, uint sharing, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint size, uint flags);

    [STAThread]
    private static int Main(string[] args)
    {
        string verb = args.Length > 0 && !args[0].StartsWith("--", StringComparison.Ordinal) ? args[0] : null;
        bool command = verb != null || args.Contains("--json") || args.Contains("--help");
        if (command)
        {
            // A GUI-subsystem executable may have inherited pipes but no console code page.
            var stdout = Console.OpenStandardOutput();
            var stderr = Console.OpenStandardError();
            if (stdout == Stream.Null && AttachConsole(uint.MaxValue)) stdout = Console.OpenStandardOutput();
            if (stderr == Stream.Null) stderr = Console.OpenStandardError();
            Console.SetOut(new StreamWriter(stdout, new UTF8Encoding(false)) { AutoFlush = true });
            Console.SetError(new StreamWriter(stderr, new UTF8Encoding(false)) { AutoFlush = true });
        }
        Options options = null;
        try
        {
            options = Options.Parse(args, verb);
            if (options.Help) return Write(options.Json, Result.Good("help", Help));
            if (verb == "tray" || verb == null || verb == "exit") options.Mode = null;
            var instance = new Instance(options);
            if (verb == "memory") return Write(options.Json, Result.Good("memoryBytes", ManagerMemory.Read(options.Pids, instance.TrayPid())));
            if (verb == "tray" || verb == null)
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                return instance.Tray(verb == null);
            }
            if (verb == "autostart")
            {
                if (options.Action != "status") instance.SetAutostart(options.Action == "enable");
                return Write(options.Json, Result.Good("enabled", instance.AutostartEnabled()));
            }
            if (verb == "exit")
            {
                var status = instance.Invoke("status", null, null);
                if (status.Code != 0) return Write(options.Json, status);
                if (status.Running || Field(status.Value, "supervisorPid") != null)
                    return Write(options.Json, Result.Fail(3, "busy", "请先停止所有实例，再退出托盘。", true));
                instance.ExitTray();
                return Write(options.Json, status);
            }
            var result = instance.Invoke(verb, options.Zone, options.Policy);
            if (verb == "start")
            {
                try { instance.EnsureTray(); }
                catch (Exception error)
                {
                    if (result.Code == 0)
                    {
                        var failure = Result.Fail(1, "tray-unavailable", "后台已启动，但未能打开托盘：" + error.Message, result.Running);
                        result.Value["ok"] = false;
                        result.Value["error"] = Field(failure.Value, "error");
                        result = new Result(1, result.Value);
                    }
                }
            }
            return Write(options.Json, result);
        }
        catch (ArgumentException error)
        {
            return Report(command, options == null ? args.Contains("--json") : options.Json, Result.Fail(2, "invalid-arguments", error.Message));
        }
        catch (Exception error)
        {
            return Report(command, options == null ? args.Contains("--json") : options.Json, Result.Fail(1, "manager-failed", error.Message));
        }
    }

    private static int Report(bool command, bool json, Result result)
    {
        if (command) return Write(json, result);
        MessageBox.Show(result.Error, Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
        return result.Code;
    }

    private static int Write(bool json, Result result)
    {
        if (json) Console.WriteLine(Encode(result.Value));
        else if (result.Code == 0) Console.WriteLine(Field(result.Value, "help") ?? Encode(result.Value));
        else Console.Error.WriteLine(result.Error);
        return result.Code;
    }

    internal static string Encode(object value) { return new JavaScriptSerializer().Serialize(value); }
    internal static Dictionary<string, object> Decode(string value) { return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(value); }
    internal static object Field(Dictionary<string, object> map, string key)
    {
        object result;
        return map != null && map.TryGetValue(key, out result) ? result : null;
    }
    internal static Dictionary<string, object> Map(Dictionary<string, object> map, string key) { return Field(map, key) as Dictionary<string, object>; }
    internal static string Text(Dictionary<string, object> map, string key) { return Convert.ToString(Field(map, key), CultureInfo.InvariantCulture); }
    internal static bool True(Dictionary<string, object> map, string key) { return object.Equals(Field(map, key), true); }
    internal static string ZoneName(string zone) { return zone == "red" ? "红区" : zone == "yellow" ? "黄区" : ""; }

    internal static string Quote(string value)
    {
        // CommandLineToArgvW doubles backslashes immediately before quotes, including the closing quote.
        var quoted = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in value)
        {
            if (ch == '\\') { slashes++; continue; }
            quoted.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes).Append(ch);
            slashes = 0;
        }
        return quoted.Append('\\', slashes * 2).Append('"').ToString();
    }

    private static string[] ReadArguments(string command)
    {
        int count;
        IntPtr pointer = CommandLineToArgvW(command, out count);
        if (pointer == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        try
        {
            var args = new string[count];
            for (int i = 0; i < count; i++) args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer, i * IntPtr.Size));
            return args;
        }
        finally { LocalFree(pointer); }
    }

    private static string CanonicalRoot(string path)
    {
        path = Path.GetFullPath(path);
        // Use the same filesystem identity as the hosted CLI, including a junction in an existing parent.
        var missing = new Stack<string>();
        var existing = path;
        while (!Directory.Exists(existing))
        {
            var parent = Path.GetDirectoryName(existing);
            if (string.IsNullOrEmpty(parent)) return path;
            missing.Push(Path.GetFileName(existing));
            existing = parent;
        }
        using (var handle = CreateFile(existing, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
        {
            if (handle.IsInvalid) return path; // Let the deployment CLI diagnose inaccessible paths.
            var buffer = new StringBuilder(512);
            uint length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
            if (length >= buffer.Capacity)
            {
                buffer.EnsureCapacity((int)length + 1);
                length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
            }
            if (length == 0 || length >= buffer.Capacity) return path;
            existing = buffer.ToString();
        }
        if (existing.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) existing = @"\\" + existing.Substring(8);
        else if (existing.StartsWith(@"\\?\", StringComparison.Ordinal)) existing = existing.Substring(4);
        foreach (var part in missing) existing = Path.Combine(existing, part);
        return existing;
    }

    internal sealed class Options
    {
        internal string Root, Mode, Zone, Policy, Action;
        internal int[] Pids;
        internal bool Json, Help;

        internal static Options Parse(string[] args, string verb)
        {
            var value = new Options();
            int i = verb == null ? 0 : 1;
            if (verb == "autostart" && i < args.Length && !args[i].StartsWith("--", StringComparison.Ordinal)) value.Action = args[i++];
            var seen = new HashSet<string>();
            for (; i < args.Length; i++)
            {
                string flag = args[i];
                if (!seen.Add(flag)) throw new ArgumentException("参数重复：" + flag);
                switch (flag)
                {
                    case "--root": value.Root = Next(args, ref i); break;
                    case "--mode": value.Mode = Next(args, ref i); break;
                    case "--zone": value.Zone = Next(args, ref i); break;
                    case "--json": value.Json = true; break;
                    case "--help": value.Help = true; break;
                    case "--force": case "--wait":
                        if (value.Policy != null) throw new ArgumentException("只能选择 --wait 或 --force。");
                        value.Policy = flag; break;
                    case "--pids":
                        value.Pids = Next(args, ref i).Split(',').Select(part => {
                            int pid;
                            if (!int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid <= 0)
                                throw new ArgumentException("--pids 需要逗号分隔的进程号。");
                            return pid;
                        }).Distinct().ToArray();
                        break;
                    default: throw new ArgumentException("未知参数：" + flag);
                }
            }
            if (value.Help) return value;
            if (verb != null && !new[] { "tray", "start", "status", "stop", "restart", "exit", "autostart", "memory" }.Contains(verb))
                throw new ArgumentException("未知命令：" + verb);
            if (value.Json && (verb == null || verb == "tray")) throw new ArgumentException("--json 需要管理命令。");
            if (value.Mode != null && value.Mode != "company" && value.Mode != "home")
                throw new ArgumentException("--mode 仅允许 company 或 home。");
            if (value.Zone != null && (!new[] { "start", "status", "stop", "restart" }.Contains(verb) ||
                (value.Zone != "yellow" && value.Zone != "red"))) throw new ArgumentException("--zone 仅适用于分区启停和状态，允许 yellow 或 red。");
            if (value.Policy != null && verb != "stop" && verb != "restart") throw new ArgumentException("--wait/--force 仅适用于 stop 和 restart。");
            if ((verb == "memory") != (value.Pids != null)) throw new ArgumentException("memory 需要 --pids。");
            if (verb == "autostart" && !new[] { "status", "enable", "disable" }.Contains(value.Action))
                throw new ArgumentException("autostart 需要 status、enable 或 disable。");
            return value;
        }

        private static string Next(string[] args, ref int i)
        {
            if (++i == args.Length || string.IsNullOrWhiteSpace(args[i]) || args[i].StartsWith("--", StringComparison.Ordinal))
                throw new ArgumentException(args[i - 1] + " 缺少值。");
            return args[i];
        }
    }

    internal sealed class Result
    {
        internal readonly Dictionary<string, object> Value;
        internal readonly int Code;
        internal Result(int code, Dictionary<string, object> value) { Code = code; Value = value; }
        internal bool Running { get { return True(Value, "running"); } }
        internal Result[] Instances()
        {
            var rows = Field(Value, "instances") as System.Collections.IEnumerable;
            if (rows == null) return new[] { this };
            return rows.Cast<Dictionary<string, object>>().Select(item => new Result(True(item, "ok") ? 0 : Code, item)).ToArray();
        }
        internal string Error { get { return Text(Map(Value, "error"), "message"); } }
        internal static Result Good(string key, object value)
        {
            return new Result(0, new Dictionary<string, object> { { "ok", true }, { key, value } });
        }
        internal static Result Fail(int code, string kind, string message, bool running = false)
        {
            return new Result(code, new Dictionary<string, object> {
                { "ok", false }, { "running", running }, { "error", new Dictionary<string, object> { { "code", kind }, { "message", message } } }
            });
        }
    }

    internal sealed class Instance
    {
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string ApprovedKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
        private readonly string executable = Application.ExecutablePath;
        private readonly string identity;
        internal readonly string Root;
        private readonly string explicitMode;
        internal Instance(Options options)
        {
            string root = options.Root ?? Environment.GetEnvironmentVariable("AIREQ_CONFIG_ROOT");
            if (root == null) root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "." + ManagerBuild.Product);
            if (root.Length < 3 || (!root.StartsWith(@"\\", StringComparison.Ordinal) &&
                (root[1] != ':' || (root[2] != '\\' && root[2] != '/')))) throw new ArgumentException("数据根必须是绝对路径。");
            Root = CanonicalRoot(root);
            if (!string.Equals(Root, Path.GetPathRoot(Root), StringComparison.OrdinalIgnoreCase)) Root = Root.TrimEnd('\\', '/');
            explicitMode = options.Mode;
            string user;
            using (var current = WindowsIdentity.GetCurrent()) user = current.User.Value;
            using (var hash = SHA256.Create())
                identity = Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(user + "/" + ManagerBuild.Product + "/" + Root.ToUpperInvariant()))).Replace('/', '_');
        }
        private IEnumerable<string> Target(string zone, bool persistent)
        {
            yield return "--root"; yield return Root;
            // 安装时指定的模式只用于本次命令，托盘和自启必须重新读取根目录的有效配置。
            if (!persistent && explicitMode != null) { yield return "--mode"; yield return explicitMode; }
            // 托盘和登录自启面向整个部署；家庭模式不指定区才会启动两区。
            if (zone != null) { yield return "--zone"; yield return zone; }
        }

        private string CommandArguments(string[] command, string zone = null)
        {
            bool persistent = command[0] == "tray" || string.Equals(command[0], executable, StringComparison.OrdinalIgnoreCase);
            return string.Join(" ", command.Concat(Target(zone, persistent)).Select(Quote));
        }

        internal Result Call(string zone, params string[] command)
        {
            string app = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ManagerBuild.Product + ".exe");
            try
            {
                using (var process = Process.Start(new ProcessStartInfo(app, CommandArguments(command, zone) + " --json") {
                    WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
                    UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
                }))
                {
                    var stdout = process.StandardOutput.ReadToEndAsync();
                    var stderr = process.StandardError.ReadToEndAsync();
                    process.WaitForExit();
                    var code = process.ExitCode;
                    try
                    {
                        var data = Decode(stdout.Result);
                        if (data != null && Field(data, "ok") is bool)
                        {
                            if (code == 0 && !True(data, "ok")) code = 1;
                            return new Result(code, data);
                        }
                    }
                    catch (ArgumentException) { }
                    catch (InvalidOperationException) { }
                    string details = stderr.Result.Trim();
                    return Result.Fail(code == 0 ? 1 : code, "backend-protocol", details.Length > 0 ? details : "业务程序未返回有效的管理结果。");
                }
            }
            catch (System.ComponentModel.Win32Exception error)
            {
                return Result.Fail(1, "backend-unavailable", "无法启动业务程序：" + error.Message);
            }
        }

        internal Result Invoke(string verb, string zone, string policy)
        {
            // 未选区时由业务端一次解析配置和仍存活的旧区，不能按管理窗口打开时的模式拆命令。
            var result = policy == null ? Call(zone, verb) : Call(zone, verb, policy);
            return LifecycleResult(verb, result);
        }

        private static Result LifecycleResult(string verb, Result result)
        {
            var instances = result.Instances();
            bool running = instances.Any(item => item.Running || Field(item.Value, "supervisorPid") != null);
            if (Field(result.Value, "instances") != null)
            {
                // 管理程序的 running 表示仍有实例，不能因其中一区停止就允许退出托盘。
                result.Value["running"] = running;
                var failed = instances.FirstOrDefault(item => {
                    string code = Text(Map(item.Value, "error"), "code");
                    return code == "tasks-active" || code == "worker-unresponsive";
                }) ?? instances.FirstOrDefault(item => item.Code != 0);
                if (failed != null && Field(result.Value, "error") == null) result.Value["error"] = Field(failed.Value, "error");
            }
            if (result.Code == 0)
            {
                // 双区切回公司时，整组重启的目标是黄区运行、旧红区停止。
                bool retiringRed = verb == "restart" && instances.Length == 2 && Text(result.Value, "mode") == "company";
                if (instances.Length == 0 || instances.Any(item => !(Field(item.Value, "running") is bool) ||
                    (verb != "status" && item.Running != (verb != "stop" && !(retiringRed && Text(item.Value, "zone") == "red")))))
                    return Result.Fail(1, "backend-protocol", "业务程序未确认目标运行状态。", running);
            }
            return result;
        }

        private string Key(string name) { return @"Local\" + ManagerBuild.Product + "-manager-" + identity + "-" + name; }
        private EventWaitHandle Signal(string name, EventResetMode mode = EventResetMode.AutoReset) { return new EventWaitHandle(false, mode, Key(name)); }
        private bool TrayOwnsMutex()
        {
            using (var mutex = new Mutex(false, Key("lock")))
            {
                try { if (!mutex.WaitOne(0)) return true; }
                catch (AbandonedMutexException) { }
                mutex.ReleaseMutex();
                return false;
            }
        }
        internal int TrayPid()
        {
            int pid;
            var handle = FindWindow(null, ManagerWindowTitle + identity);
            if (handle == IntPtr.Zero) return 0;
            GetWindowThreadProcessId(handle, out pid);
            return pid;
        }
        internal int Tray(bool open)
        {
            using (var show = Signal("show"))
            using (var exit = Signal("exit"))
            using (var ready = Signal("ready", EventResetMode.ManualReset))
            using (var mutex = new Mutex(false, Key("lock")))
            {
                bool owns = true;
                try { owns = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { }
                if (!owns)
                {
                    if (open) show.Set();
                    return 0;
                }
                try
                {
                    using (var tray = new ManagerTray(this, ManagerWindowTitle + identity, show, exit))
                    {
                        ready.Set();
                        if (open) tray.ShowWindow();
                        Application.Run(tray);
                    }
                    return 0;
                }
                finally { ready.Reset(); mutex.ReleaseMutex(); }
            }
        }
        internal void EnsureTray()
        {
            using (var ready = Signal("ready", EventResetMode.ManualReset))
            {
                if (!TrayOwnsMutex())
                {
                    // Shell execution keeps the long-lived GUI from inheriting the CLI caller's pipes.
                    using (Process.Start(new ProcessStartInfo(executable, CommandArguments(new[] { "tray" })) {
                        UseShellExecute = true, WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory
                    })) { }
                }
                if (!ready.WaitOne(6000)) throw new InvalidOperationException("托盘启动超时。");
            }
        }
        internal void ExitTray()
        {
            using (var exit = Signal("exit"))
            using (var mutex = new Mutex(false, Key("lock")))
            {
                int pid = TrayPid();
                Process tray = null;
                try { if (pid != 0) tray = Process.GetProcessById(pid); }
                catch (ArgumentException) { }
                using (tray)
                {
                    if (tray != null) { var handle = tray.Handle; }
                    exit.Set();
                    try { if (!mutex.WaitOne(10000)) throw new InvalidOperationException("托盘未退出。"); }
                    catch (AbandonedMutexException) { }
                    mutex.ReleaseMutex();
                    if (tray != null && !tray.WaitForExit(10000)) throw new InvalidOperationException("托盘进程尚未释放。");
                }
            }
        }

        private bool MatchesStartup(RegistryKey run)
        {
            var command = run == null ? null : run.GetValue(Name) as string;
            if (string.IsNullOrWhiteSpace(command)) return false;
            var args = ReadArguments(command);
            if (args.Length < 4 || !string.Equals(args[0], executable, StringComparison.OrdinalIgnoreCase) || args[1] != "start") return false;
            int rootIndex = Array.IndexOf(args, "--root");
            if (rootIndex < 0 || rootIndex >= args.Length - 1) return false;
            try { return string.Equals(CanonicalRoot(args[rootIndex + 1]).TrimEnd('\\', '/'), Root.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase); }
            catch (ArgumentException) { return false; }
            catch (NotSupportedException) { return false; }
        }
        internal bool AutostartEnabled()
        {
            using (var run = Registry.CurrentUser.OpenSubKey(RunKey))
            using (var approved = Registry.CurrentUser.OpenSubKey(ApprovedKey))
            {
                if (!MatchesStartup(run)) return false;
                var data = approved == null ? null : approved.GetValue(Name) as byte[];
                // Explorer uses an even first byte for approved entries, odd for disabled entries.
                return data == null || data.Length == 0 || (data[0] & 1) == 0;
            }
        }
        internal void SetAutostart(bool enabled)
        {
            using (var run = Registry.CurrentUser.CreateSubKey(RunKey))
            using (var approved = Registry.CurrentUser.CreateSubKey(ApprovedKey))
            {
                if (!enabled && !MatchesStartup(run)) return;
                if (enabled) run.SetValue(Name, CommandArguments(new[] { executable, "start" }), RegistryValueKind.String);
                var data = new byte[12];
                data[0] = enabled ? (byte)2 : (byte)3;
                if (!enabled) Array.Copy(BitConverter.GetBytes(DateTime.UtcNow.ToFileTimeUtc()), 0, data, 4, 8);
                approved.SetValue(Name, data, RegistryValueKind.Binary);
            }
        }
    }
}
