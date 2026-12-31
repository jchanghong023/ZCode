using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class SetupFiles
{
    internal static bool SamePath(string first, string second) { return String.Equals(first, second, StringComparison.OrdinalIgnoreCase); }

    internal static bool Contains(string parent, string child)
    {
        return SamePath(parent, child) || child.StartsWith(parent.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
    }

    internal static bool Overlaps(string first, string second) { return Contains(first, second) || Contains(second, first); }

    internal static string Absolute(string value)
    {
        if (!Path.IsPathRooted(value) || (value.StartsWith("\\\\", StringComparison.Ordinal) ?
            value.StartsWith("\\\\?\\", StringComparison.Ordinal) || value.StartsWith("\\\\.\\", StringComparison.Ordinal) :
            value.Length < 3 || value[1] != ':' || (value[2] != '\\' && value[2] != '/')))
            throw SetupRequest.Input("请指定完整的数据目录路径：" + value);
        string full;
        try { full = Path.GetFullPath(value); }
        catch (ArgumentException) { throw SetupRequest.Input("数据目录路径无效：" + value); }
        catch (NotSupportedException) { throw SetupRequest.Input("数据目录路径无效：" + value); }
        catch (PathTooLongException) { throw SetupRequest.Input("数据目录路径太长：" + value); }
        var root = Path.GetPathRoot(full);
        if (SamePath(root.TrimEnd('\\'), full.TrimEnd('\\')))
            throw SetupRequest.Input("数据目录不能是卷或网络共享的根目录。");
        return full.TrimEnd('\\');
    }

    internal static bool IsDeviceName(string segment)
    {
        var dot = segment.IndexOf('.');
        var name = (dot < 0 ? segment : segment.Substring(0, dot)).TrimEnd(' ').ToUpperInvariant();
        return name == "CON" || name == "PRN" || name == "AUX" || name == "NUL" || name == "CONIN$" || name == "CONOUT$" ||
            (name.Length == 4 && (name.StartsWith("COM", StringComparison.Ordinal) || name.StartsWith("LPT", StringComparison.Ordinal)) &&
            "123456789¹²³".IndexOf(name[3]) >= 0);
    }

    private static FileAttributes? Attributes(string path)
    {
        try { return File.GetAttributes(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    internal static void RequireNoLinks(string path)
    {
        for (var cursor = path; cursor != null; cursor = Path.GetDirectoryName(cursor))
        {
            var attributes = Attributes(cursor);
            if (attributes.HasValue && (attributes.Value & FileAttributes.ReparsePoint) != 0)
                throw new SetupError(3, "linked-path", "安装或清理不能通过目录链接：" + cursor);
        }
    }

    internal static FileStream Acquire(string path)
    {
        try { return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.DeleteOnClose); }
        catch (IOException error)
        {
            var code = error.HResult & 0xffff;
            if (code == 32 || code == 33 || code == 5 && File.Exists(path))
                throw new SetupError(3, "setup-busy", "已有安装或维护操作正在进行，请等待完成后重试。");
            throw;
        }
    }

    internal static string CreateTemp(string parent, string id)
    {
        var path = Path.Combine(parent, "." + id + "-setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(path);
        return path;
    }

    internal static void CopyTree(string source, string target)
    {
        Directory.CreateDirectory(target);
        foreach (var file in Directory.EnumerateFiles(source)) File.Copy(file, Path.Combine(target, Path.GetFileName(file)));
        foreach (var directory in Directory.EnumerateDirectories(source)) CopyTree(directory, Path.Combine(target, Path.GetFileName(directory)));
    }

    internal static void DeleteTree(string path)
    {
        // Windows 在自检子进程退出后会短暂保留可执行映像（实测约 5 秒，杀毒扫描会延长），
        // 而 verify 与切换事务都需要立即清理刚执行过的载荷；对共享冲突做有限重试，其余错误照常抛出。
        for (var attempt = 0; ; attempt++)
        {
            try { DeleteEntry(path, false); return; }
            catch (IOException)
            {
                if (attempt >= 50) throw;
            }
            catch (UnauthorizedAccessException)
            {
                if (attempt >= 50) throw;
            }
            Thread.Sleep(200);
        }
    }

    private static void DeleteEntry(string path, bool retainLinks)
    {
        var attributes = Attributes(path);
        if (!attributes.HasValue) return;
        var linked = (attributes.Value & FileAttributes.ReparsePoint) != 0;
        if (linked && retainLinks) return;
        if ((attributes.Value & FileAttributes.Directory) == 0)
        {
            if (!linked && (attributes.Value & FileAttributes.ReadOnly) != 0)
                File.SetAttributes(path, attributes.Value & ~FileAttributes.ReadOnly);
            File.Delete(path);
            return;
        }
        if (!linked)
        {
            foreach (var child in Directory.EnumerateFileSystemEntries(path).ToArray()) DeleteEntry(child, retainLinks);
            if (retainLinks && Directory.EnumerateFileSystemEntries(path).Any()) return;
        }
        Directory.Delete(path);
    }

    internal static void CleanupRetired(string transaction, string package)
    {
        var retired = Path.Combine(transaction, "retired");
        var host = Path.Combine(retired, SetupEngine.MaintenanceHost);
        if (!SamePath(Path.GetFileName(package), SetupEngine.MaintenanceHost) || !File.Exists(host))
        {
            DeleteTree(transaction);
            return;
        }
        foreach (var child in Directory.EnumerateFileSystemEntries(retired).ToArray())
            if (!SamePath(child, host)) DeleteTree(child);
        try { File.Delete(host); }
        catch (UnauthorizedAccessException) { FinishSelfRemoval(host); return; }
        catch (IOException) { FinishSelfRemoval(host); return; }
        DeleteTree(transaction);
    }

    private static void FinishSelfRemoval(string host)
    {
        // Windows may retain the loaded uninstall image until this process returns.
        var process = new ProcessStartInfo {
            FileName = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe"),
            Arguments = "-NoLogo -NoProfile -NonInteractive -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(
                "$p = Get-Process -Id ([int]$env:PRODUCT_SETUP_PID) -ErrorAction SilentlyContinue; if ($p) { $p.WaitForExit() }; " +
                "[IO.File]::Delete($env:PRODUCT_SETUP_RETIRED); $d = [IO.Path]::GetDirectoryName($env:PRODUCT_SETUP_RETIRED); " +
                "[IO.Directory]::Delete($d); [IO.Directory]::Delete([IO.Path]::GetDirectoryName($d))")),
            CreateNoWindow = true, UseShellExecute = false,
        };
        using (var current = Process.GetCurrentProcess()) process.EnvironmentVariables["PRODUCT_SETUP_PID"] = current.Id.ToString();
        process.EnvironmentVariables["PRODUCT_SETUP_RETIRED"] = host;
        using (Process.Start(process)) { }
    }

    private static readonly string[] PurgeDirectories = { "handoff-outgoing", "omp-sessions", "files", "published-files", "discussion", "logs" };

    private static IEnumerable<string> DatabaseFiles(string name)
    {
        foreach (var suffix in new[] { "", "-journal", "-wal", "-shm" }) yield return name + ".sqlite" + suffix;
    }

    private static IEnumerable<string> PurgeFiles()
    {
        foreach (var name in new[] { "aireq", "clouddragon" })
            foreach (var file in DatabaseFiles(name)) yield return file;
        yield return "aireq-transfer-accepted.json";
        yield return "aireq-transfer-pending.json";
    }

    internal static void CheckProtectedPaths(string root, SetupProcesses.Paths paths)
    {
        // 独占根只说明初装前为空，不能证明如今的清理目标中没有用户配置的工作资料。
        if (paths == null || String.IsNullOrWhiteSpace(paths.workspace) || String.IsNullOrWhiteSpace(paths.exchange))
            throw new SetupError(3, "unowned-data-root", "无法核实工作目录和交换目录，不能自动清理。");
        foreach (var value in new[] { paths.workspace, paths.exchange })
        {
            var path = Absolute(value);
            RequireNoLinks(path);
            foreach (var zone in new[] { "yellow", "red" })
            {
                var region = Path.Combine(root, zone);
                if (Contains(path, region) || PurgeDirectories.Concat(PurgeFiles()).Any(name => Overlaps(path, Path.Combine(region, name))))
                    throw new SetupError(3, "unowned-data-root", "工作目录或交换目录与待清理数据重叠。请保留数据卸载。");
            }
        }
    }

    internal static void PurgeKnownData(string root, FileStream configGuard)
    {
        foreach (var zone in new[] { "yellow", "red" })
        {
            var region = Path.Combine(root, zone);
            if (!IsOrdinaryDirectory(region)) continue;
            foreach (var name in PurgeFiles()) DeleteFile(region, name);
            DeleteDirectories(region, PurgeDirectories);
            if (!Directory.EnumerateFileSystemEntries(region).Any()) Directory.Delete(region);
        }
        // 家庭两区在产品根共用目录声明索引；只删除索引本身，不访问索引记录中的项目路径。
        foreach (var file in DatabaseFiles("project-directories")) DeleteFile(root, file);
        configGuard.Dispose();
        DeleteFile(root, SetupBuild.Product + ".yaml");
        if (Directory.Exists(root) && !Directory.EnumerateFileSystemEntries(root).Any()) Directory.Delete(root);
    }

    private static bool IsOrdinaryDirectory(string path)
    {
        var value = Attributes(path);
        return value.HasValue && (value.Value & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == FileAttributes.Directory;
    }

    private static void DeleteDirectories(string root, params string[] names)
    {
        foreach (var name in names)
        {
            var path = Path.Combine(root, name);
            if (IsOrdinaryDirectory(path)) DeleteEntry(path, true);
        }
    }

    private static void DeleteFile(string root, string name)
    {
        var path = Path.Combine(root, name);
        var attributes = Attributes(path);
        if (attributes.HasValue && (attributes.Value & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == 0)
            DeleteEntry(path, true);
    }
}

internal static class SetupProcesses
{
    internal sealed class ProcessReply
    {
        internal int ExitCode;
        internal string Output, Error;
    }

    internal sealed class Paths
    {
        public string workspace { get; set; }
        public string exchange { get; set; }
    }

    internal sealed class CommandReply
    {
        public bool ok { get; set; }
        public bool? running { get; set; }
        public int? supervisorPid { get; set; }
        internal bool Active { get { return running == true || supervisorPid.HasValue; } }
        public string zone { get; set; }
        public string mode { get; set; }
        public string configuredMode { get; set; }
        public Dictionary<string, object> configured { get; set; }
        public bool? pendingRestart { get; set; }
        public bool started { get; set; }
        public string generation { get; set; }
        public Paths runtime { get; set; }
        public Paths effective { get; set; }
        public bool valid { get; set; }
        public CommandReply[] instances { get; set; }
        internal IEnumerable<CommandReply> Zones { get { return instances ?? new[] { this }; } }
    }

    internal static string Quote(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return value;
        var result = new StringBuilder("\"");
        var slashes = 0;
        foreach (var character in value)
        {
            if (character == '\\') { slashes++; continue; }
            result.Append('\\', character == '"' ? slashes * 2 + 1 : slashes);
            slashes = 0;
            result.Append(character);
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    private static ProcessReply Run(string file, IEnumerable<string> args, string workingDir, bool isolated)
    {
        var info = new ProcessStartInfo { FileName = file, Arguments = String.Join(" ", args.Select(Quote)), WorkingDirectory = workingDir,
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = SetupEngine.Utf8, StandardErrorEncoding = SetupEngine.Utf8 };
        if (isolated)
        {
            info.EnvironmentVariables["HOME"] = workingDir;
            info.EnvironmentVariables["USERPROFILE"] = workingDir;
            info.EnvironmentVariables["OMP_CONFIG_ROOT"] = Path.Combine(workingDir, "omp");
            info.EnvironmentVariables["OMP_DAEMON_DIR"] = Path.Combine(workingDir, "daemon");
            foreach (var name in new[] { "OMP_DAEMON_TCP", "OMP_PROFILE", "AIREQ_CONFIG_ROOT" })
                info.EnvironmentVariables.Remove(name);
        }
        using (var child = Process.Start(info))
        {
            var stdout = child.StandardOutput.ReadToEndAsync();
            var stderr = child.StandardError.ReadToEndAsync();
            if (isolated && !child.WaitForExit(30000))
            {
                child.Kill();
                throw new SetupError(1, "sdk-check-timeout", "内置 OMP SDK 自检未在 30 秒内完成。");
            }
            child.WaitForExit();
            return new ProcessReply { ExitCode = child.ExitCode, Output = stdout.GetAwaiter().GetResult(), Error = stderr.GetAwaiter().GetResult() };
        }
    }

    internal static void CheckSdk(string executable, string workingDir)
    {
        ProcessReply reply;
        try { reply = Run(executable, new[] { "--check-embedded-sdk" }, workingDir, true); }
        catch (Win32Exception error) { throw new SetupError(1, "sdk-check-failed", "无法启动内置 SDK 宿主：" + error.Message, cause: error); }
        if (reply.ExitCode != 0)
            throw new SetupError(1, "sdk-check-failed", "内置 OMP SDK 自检失败：" + reply.Error.Trim(), new { exitCode = reply.ExitCode });
    }

    internal static List<string> ManagerArguments(SetupRecord record, string verb = null)
    {
        var args = new List<string>();
        if (verb != null) args.Add(verb);
        // 初装模式仅用于创建配置。快捷方式、自启和维护都必须跟随之后保存的配置。
        args.AddRange(new[] { "--root", record.root });
        return args;
    }

    internal static string SavedMode(string directory, SetupRecord record, CommandReply current)
    {
        if (current.configuredMode == "home" || current.configuredMode == "company") return current.configuredMode;
        // 旧版 status 的 mode 可能只是运行值；以旧版 config show 解析后的原配置为准。
        var config = Manager(directory, record, "config", "yellow");
        if (config.configuredMode == "home" || config.configuredMode == "company") return config.configuredMode;
        object mode;
        if (config.configured != null)
        {
            if (!config.configured.TryGetValue("mode", out mode)) return "company";
            if (Object.Equals(mode, "home") || Object.Equals(mode, "company")) return (string)mode;
        }
        throw new SetupError(3, "unknown-mode", "无法从部署配置确认已保存的环境，未执行维护。");
    }

    internal static CommandReply Manager(string directory, SetupRecord record, string command, string zone = null, string option = null,
        string initialMode = null, List<CommandReply> launched = null, string generation = null)
    {
        var business = command == "config" || generation != null;
        var args = ManagerArguments(record, command);
        if (command == "config") args.Insert(1, "show");
        if (initialMode != null) args.AddRange(new[] { "--mode", initialMode });
        if (zone != null) args.AddRange(new[] { "--zone", zone });
        if (generation != null) args.AddRange(new[] { "--if-generation", generation });
        if (option != null) args.Add(option);
        args.Add("--json");
        ProcessReply reply;
        try { reply = Run(Path.Combine(directory, SetupBuild.Product + (business ? ".exe" : "-manager.exe")), args, directory, false); }
        catch (Win32Exception error)
        {
            throw new SetupError(1, "manager-not-started", "无法运行管理命令 " + command + "：" + error.Message, cause: error);
        }
        var serializer = new JavaScriptSerializer();
        CommandReply result = null;
        try { result = serializer.Deserialize<CommandReply>(reply.Output); }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        // 双区启动或托盘失败时，仍须从原始回执取出本次实际新启的代次。
        if (launched != null && result != null)
            launched.AddRange(result.Zones.Where(item => item != null && item.started &&
                (item.zone == "yellow" || item.zone == "red") && !String.IsNullOrWhiteSpace(item.generation)));
        if (reply.ExitCode != 0)
        {
            var details = result == null ? null : serializer.Deserialize<Dictionary<string, object>>(reply.Output);
            object error, text;
            var structured = details != null && details.TryGetValue("error", out error) ? error as Dictionary<string, object> : null;
            var message = structured != null && structured.TryGetValue("message", out text) ? Convert.ToString(text) : reply.Error.Trim();
            throw new SetupError(reply.ExitCode == 3 ? 3 : 1, command + (reply.ExitCode == 3 ? "-conflict" : "-failed"),
                "管理命令 " + command + " 未完成。" + message, new { exitCode = reply.ExitCode, result = details });
        }
        if (result == null || !result.ok || !result.running.HasValue ||
            (command == "config" && !result.valid) ||
            (command != "status" && command != "config" && result.running != (command == "start")) ||
            (command != "exit" && (!result.Zones.Any() || result.Zones.Any(item => item == null || !item.ok ||
                !item.running.HasValue || (item.zone != "yellow" && item.zone != "red") ||
                (command == "start" && item.running != true) || (command == "stop" && item.Active)))))
            throw new SetupError(1, "manager-protocol", "管理程序没有确认操作后的运行状态：" + command);
        return result;
    }
}

internal sealed class SetupRegistration : ISetupRegistration
{
    private const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Approved = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    private static readonly string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + SetupBuild.Product;
    private static readonly string Name = SetupEngine.DisplayName;
    private readonly string app, shortcut;

    internal SetupRegistration(string program, string programsMenu)
    {
        app = Path.Combine(program, "app");
        shortcut = Path.Combine(programsMenu, Name + ".lnk");
    }

    public Action Snapshot()
    {
        SetupFiles.RequireNoLinks(shortcut);
        var link = File.Exists(shortcut) ? File.ReadAllBytes(shortcut) : null;
        var run = ReadValue(Run, Name);
        var approved = ReadValue(Approved, Name);
        var uninstall = new Dictionary<string, SavedValue>();
        bool wasRegistered;
        using (var key = Registry.CurrentUser.OpenSubKey(UninstallKey))
        {
            wasRegistered = key != null;
            if (wasRegistered)
                foreach (var value in key.GetValueNames()) uninstall.Add(value, ReadValue(key, value));
        }
        return delegate
        {
            RestoreValue(Run, Name, run);
            RestoreValue(Approved, Name, approved);
            Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
            if (wasRegistered)
                using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey))
                    foreach (var value in uninstall) key.SetValue(value.Key, value.Value.Data, value.Value.Kind);
            if (link == null) File.Delete(shortcut);
            else File.WriteAllBytes(shortcut, link);
        };
    }

    public void Set(SetupRecord record, bool firstInstall)
    {
        var manager = Path.Combine(app, SetupBuild.Product + "-manager.exe");
        var maintenance = Path.Combine(app, SetupEngine.MaintenanceHost);
        var start = SetupProcesses.ManagerArguments(record, "start");
        start.Add("--json");
        var run = SetupProcesses.Quote(manager) + " " + String.Join(" ", start.Select(SetupProcesses.Quote));
        var writeRun = firstInstall || ReadValue(Run, Name) != null;
        if (writeRun && run.Length > 260)
            throw SetupRequest.Input("数据目录太长，无法登记 Windows 登录启动。请改用较短的路径。");
        SetupFiles.RequireNoLinks(shortcut);
        Directory.CreateDirectory(Path.GetDirectoryName(shortcut));
        var shellLink = (IShellLinkW)new ShellLink();
        try
        {
            shellLink.SetPath(manager);
            shellLink.SetWorkingDirectory(app);
            shellLink.SetDescription("打开 " + Name + " 管理窗口");
            shellLink.SetArguments(String.Join(" ", SetupProcesses.ManagerArguments(record).Select(SetupProcesses.Quote)));
            ((IPersistFile)shellLink).Save(shortcut, true);
        }
        finally { Marshal.FinalReleaseComObject(shellLink); }
        using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", Name);
            key.SetValue("DisplayVersion", record.version);
            key.SetValue("DisplayIcon", SetupProcesses.Quote(manager) + ",0");
            key.SetValue("InstallLocation", app);
            key.SetValue("UninstallString", SetupProcesses.Quote(maintenance));
            key.SetValue("QuietUninstallString", SetupProcesses.Quote(maintenance) + " uninstall --json");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        // 旧安装的 Run 可能固化了模式；更新命令但不重置系统禁用位，也不重建已删除的启动项。
        if (firstInstall) RestoreValue(Approved, Name, null);
        if (writeRun)
            using (var key = Registry.CurrentUser.CreateSubKey(Run)) key.SetValue(Name, run);
    }

    public void Remove()
    {
        SetupFiles.RequireNoLinks(shortcut);
        File.Delete(shortcut);
        RestoreValue(Run, Name, null);
        RestoreValue(Approved, Name, null);
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
    }

    private sealed class SavedValue
    {
        internal object Data;
        internal RegistryValueKind Kind;
    }

    private static SavedValue ReadValue(RegistryKey key, string name)
    {
        var data = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
        return data == null ? null : new SavedValue { Data = data, Kind = key.GetValueKind(name) };
    }

    private static SavedValue ReadValue(string path, string name)
    {
        using (var key = Registry.CurrentUser.OpenSubKey(path)) return key == null ? null : ReadValue(key, name);
    }

    private static void RestoreValue(string path, string name, SavedValue value)
    {
        if (value == null)
        {
            using (var key = Registry.CurrentUser.OpenSubKey(path, true))
                if (key != null) key.DeleteValue(name, false);
        }
        else using (var key = Registry.CurrentUser.CreateSubKey(path)) key.SetValue(name, value.Data, value.Kind);
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW
    {
        void GetPath(IntPtr file, int count, IntPtr data, uint flags);
        void GetIDList(out IntPtr id);
        void SetIDList(IntPtr id);
        void GetDescription(IntPtr buffer, int count);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory(IntPtr buffer, int count);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string directory);
        void GetArguments(IntPtr buffer, int count);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
        void GetHotkey(out short hotkey);
        void SetHotkey(short hotkey);
        void GetShowCmd(out int value);
        void SetShowCmd(int value);
        void GetIconLocation(IntPtr path, int count, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }
}

internal static class SetupProgram
{
    [DllImport("kernel32.dll")] private static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")] private static extern IntPtr GetStdHandle(int number);
    [DllImport("kernel32.dll")] private static extern bool GetConsoleMode(IntPtr handle, out uint mode);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool WriteConsoleW(IntPtr handle, string text, int count, out int written, IntPtr reserved);
    [DllImport("kernel32.dll")] private static extern uint SetErrorMode(uint mode);

    private static void WriteStandard(string value, bool error = false)
    {
        var handle = GetStdHandle(error ? -12 : -11);
        uint mode;
        if (GetConsoleMode(handle, out mode))
        {
            var line = value + Environment.NewLine;
            int written;
            WriteConsoleW(handle, line, line.Length, out written, IntPtr.Zero);
            return;
        }
        // A GUI-subsystem process can inherit pipes but has no console code page to set.
        using (var writer = new StreamWriter(error ? Console.OpenStandardError() : Console.OpenStandardOutput(), SetupEngine.Utf8, 1024, true))
            writer.WriteLine(value);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        SetErrorMode(0x0001 | 0x0002 | 0x8000);
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var program = Path.Combine(local, "Programs", SetupBuild.Product);
        var package = Assembly.GetExecutingAssembly().Location;
        var log = Path.Combine(local, SetupBuild.Product, "setup.log");
        var engine = new SetupEngine(package, program, home, log,
            new SetupRegistration(program, Environment.GetFolderPath(Environment.SpecialFolder.Programs)));
        if (args.Length == 0)
        {
            System.Windows.Forms.Application.EnableVisualStyles();
            System.Windows.Forms.Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                bool available;
                using (var payload = new SetupPayload(package)) available = payload.Available;
                var installedHost = SetupFiles.SamePath(package, Path.Combine(program, "app", SetupEngine.MaintenanceHost));
                if (!available && !installedHost) throw new SetupError(1, "missing-payload", "安装文件不完整，请重新获取完整离线安装包。");
                using (var window = new SetupForm(engine, available)) System.Windows.Forms.Application.Run(window);
                return 0;
            }
            catch (Exception error)
            {
                var failure = engine.Failure("gui", error);
                System.Windows.Forms.MessageBox.Show(failure.message + "\n\n诊断日志：" + log, SetupEngine.DisplayName + " 安装程序",
                    System.Windows.Forms.MessageBoxButtons.OK, System.Windows.Forms.MessageBoxIcon.Error);
                return error is SetupError ? ((SetupError)error).ExitCode : 1;
            }
        }
        var handle = GetStdHandle(-11);
        if (handle == IntPtr.Zero || handle == new IntPtr(-1)) AttachConsole(UInt32.MaxValue);
        var command = args[0];
        try
        {
            var request = SetupRequest.Parse(args);
            command = request.Command;
            WriteStandard(new JavaScriptSerializer().Serialize(engine.Execute(request)));
            return 0;
        }
        catch (Exception error)
        {
            var failure = engine.Failure(command, error);
            WriteStandard(new JavaScriptSerializer().Serialize(failure));
            WriteStandard(SetupEngine.DisplayName + " " + failure.code + ": " + failure.message, true);
            return error is SetupError ? ((SetupError)error).ExitCode : 1;
        }
    }
}
