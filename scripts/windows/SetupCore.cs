using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

internal sealed class SetupError : Exception
{
    internal readonly int ExitCode;
    internal readonly string Code;
    internal readonly object Details;

    internal SetupError(int exitCode, string code, string message, object details = null, Exception cause = null) : base(message, cause)
    {
        ExitCode = exitCode;
        Code = code;
        Details = details;
    }
}

internal sealed class SetupRequest
{
    internal const string Help = "install [--root <绝对路径>] [--mode company|home] | upgrade | repair | uninstall [--purge-data] | status | verify | licenses | --help\n维护命令可加 --root <已登记的绝对路径>；升级、修复、卸载可加 --wait 或 --force；命令始终输出 JSON（也接受 --json）。";
    internal string Command, Root, Mode, StopOption;
    internal bool Purge;

    internal static SetupRequest Parse(string[] args)
    {
        var command = args[0] == "--help" ? "help" : args[0];
        var request = new SetupRequest { Command = command };
        var maintenance = command == "upgrade" || command == "repair" || command == "uninstall";
        if (!maintenance && command != "install" && command != "status" && command != "verify" && command != "help" && command != "licenses")
            throw Input("未知命令：" + args[0]);
        var seen = new HashSet<string>();
        for (var i = 1; i < args.Length; i++)
        {
            var option = args[i];
            if (!seen.Add(option)) throw Input("参数不能重复：" + option);
            switch (option)
            {
                case "--json": break;
                case "--root":
                    if (!maintenance && command != "install" && command != "status") throw Input("此命令不接受 " + option);
                    request.Root = ReadValue(args, ref i, option);
                    break;
                case "--mode":
                    if (command != "install" || SetupBuild.Product != "aireq") throw Input("仅 AIReq 首次安装接受 " + option);
                    request.Mode = ReadValue(args, ref i, option);
                    if (request.Mode != "home" && request.Mode != "company") throw Input("--mode 仅接受 company 或 home。");
                    break;
                case "--wait":
                case "--force":
                    if (!maintenance || request.StopOption != null) throw Input("--wait 和 --force 仅用于维护且不能同时指定。");
                    request.StopOption = option;
                    break;
                case "--purge-data":
                    if (command != "uninstall") throw Input("--purge-data 仅用于卸载。");
                    request.Purge = true;
                    break;
                default: throw Input("未知参数：" + option);
            }
        }
        return request;
    }

    private static string ReadValue(string[] args, ref int index, string option)
    {
        if (++index == args.Length || String.IsNullOrWhiteSpace(args[index]) || args[index].StartsWith("--", StringComparison.Ordinal))
            throw Input("缺少 " + option + " 的值。");
        return args[index];
    }

    internal static SetupError Input(string message) { return new SetupError(2, "invalid-input", message); }
}

internal sealed class SetupOutcome
{
    public bool ok { get; set; }
    public string command { get; set; }
    public string product { get; set; }
    public string version { get; set; }
    public string code { get; set; }
    public string message { get; set; }
    public bool? installed { get; set; }
    public string installedVersion { get; set; }
    public string root { get; set; }
    public string mode { get; set; }
    public string programDir { get; set; }
    public string diagnosticLog { get; set; }
    public string stage { get; set; }
    public string target { get; set; }
    public string hresult { get; set; }
    public string retainedDataRoot { get; set; }
    public object details { get; set; }
}

internal sealed class SetupRecord
{
    public string product { get; set; }
    public string version { get; set; }
    public string root { get; set; }
    public string mode { get; set; }
    public bool dedicatedRoot { get; set; }
    public int? dataFormatVersion { get; set; }
}

internal sealed class SetupRelease
{
    public string product { get; set; }
    public string version { get; set; }
    public int? dataFormatVersion { get; set; }
}

internal interface ISetupRegistration
{
    Action Snapshot();
    void Set(SetupRecord record, bool firstInstall);
    void Remove();
}

internal sealed class SetupEngine
{
    internal const string MaintenanceHost = ".setup-maintenance.exe";
    private const string InstallRecord = ".setup-install.json";
    internal static readonly string DisplayName = SetupBuild.Product == "aireq" ? "AIReq" : "OMP Chat";
    internal static readonly bool IsAIReq = SetupBuild.Product == "aireq";
    internal static readonly Encoding Utf8 = new UTF8Encoding(false);
    private readonly string package, program, app, home;
    private readonly ISetupRegistration registration;
    internal readonly string DiagnosticLog;

    internal SetupEngine(string package, string program, string home, string diagnosticLog, ISetupRegistration registration)
    {
        this.package = package;
        this.program = program;
        this.home = home;
        app = Path.Combine(program, "app");
        DiagnosticLog = diagnosticLog;
        this.registration = registration;
    }

    internal static string Licenses()
    {
        using (var stream = typeof(SetupEngine).Assembly.GetManifestResourceStream("SetupLicenses.txt"))
        using (var reader = new StreamReader(stream, Utf8)) return reader.ReadToEnd();
    }

    internal string DefaultDataRoot()
    {
        var configured = Environment.GetEnvironmentVariable(IsAIReq ? "AIREQ_CONFIG_ROOT" : "OMP_CHAT_CONFIG_ROOT");
        return String.IsNullOrWhiteSpace(configured) ? Path.Combine(home, "." + SetupBuild.Product) : configured;
    }

    internal SetupRecord ReadInstallation()
    {
        RequireUserProfile();
        SetupFiles.RequireNoLinks(app);
        if (!Directory.Exists(app)) return null;
        var marker = Path.Combine(app, InstallRecord);
        if (!File.Exists(marker))
            throw new SetupError(3, "unregistered-program", "程序目录已有未登记的内容，未做覆盖：" + app);
        SetupFiles.RequireNoLinks(marker);
        var record = new JavaScriptSerializer().Deserialize<SetupRecord>(File.ReadAllText(marker));
        if (record == null || record.product != SetupBuild.Product || String.IsNullOrWhiteSpace(record.version) ||
            String.IsNullOrWhiteSpace(record.root) || (IsAIReq ? record.mode != "company" && record.mode != "home" : record.mode != null))
            throw new SetupError(3, "invalid-installation", "程序目录中的安装登记不匹配，未做覆盖：" + app);
        return record;
    }

    internal SetupOutcome Execute(SetupRequest request)
    {
        switch (request.Command)
        {
            case "help": return Result(request, null, "help", SetupRequest.Help, new { usage = SetupRequest.Help });
            case "licenses": return Result(request, null, "licenses", null, new { licenses = Licenses() });
            case "verify":
                using (var payload = At("open-payload", package, () => new SetupPayload(package)))
                {
                    var stage = SetupFiles.CreateTemp(Path.GetTempPath(), SetupBuild.Product);
                    try { Prepare(payload, stage, false); }
                    finally { SetupFiles.DeleteTree(stage); }
                }
                return Result(request, null, "verified", "离线载荷及内置 OMP SDK 自检已通过。");
            case "status":
                var record = ReadInstallation();
                MatchRoot(request, record);
                return Result(request, record, record == null ? "not-installed" : "installed", null);
        }
        RequireUserProfile();
        var parent = Path.GetDirectoryName(program);
        SetupFiles.RequireNoLinks(parent);
        Directory.CreateDirectory(parent);
        var lockPath = Path.Combine(parent, "." + SetupBuild.Product + "-setup.lock");
        SetupFiles.RequireNoLinks(lockPath);
        using (SetupFiles.Acquire(lockPath))
        {
            var old = ReadInstallation();
            if (request.Command == "install" && old != null)
                throw new SetupError(3, "already-installed", "已安装，请改用升级、修复或卸载。", old);
            if (request.Command != "install" && old == null)
                throw new SetupError(3, "not-installed", "当前用户未安装本产品。");
            MatchRoot(request, old);
            if (request.Command == "uninstall") return Uninstall(request, old, parent);
            if (old != null && (request.Command == "repair") != (old.version == SetupBuild.Version))
                throw new SetupError(3, "version-conflict", request.Command == "repair" ? "请使用已安装版本的离线包修复。" : "此版本已经安装；如需重装同一版本，请使用修复。", old);
            return Deploy(request, old, parent);
        }
    }

    internal SetupOutcome Failure(string command, Exception exception)
    {
        var failure = exception as SetupError;
        var code = failure == null ? "execution-failed" : failure.Code;
        var stage = exception.Data["setup-stage"] as string ?? command;
        var target = exception.Data["setup-target"] as string;
        var hresult = HResult(exception);
        var retainedData = exception.Data["setup-retained-data"] as string;
        var message = retainedData == null ? exception.Message : exception.Message + " 初装生成的数据已保留在：" + retainedData;
        if (Path.IsPathRooted(DiagnosticLog) &&
            (command == "install" || command == "upgrade" || command == "repair" || command == "uninstall" || command == "gui") &&
            (failure == null || failure.ExitCode != 2))
        {
            try
            {
                SetupFiles.RequireNoLinks(DiagnosticLog);
                Directory.CreateDirectory(Path.GetDirectoryName(DiagnosticLog));
                File.AppendAllText(DiagnosticLog, String.Format("{0:O} {1} {2} {3} stage={4} hresult={5} target={6}: {7}\r\n", DateTime.UtcNow,
                    SetupBuild.Version, command, code, stage, hresult ?? "-", target ?? "-", message), Utf8);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (SetupError) { }
        }
        return new SetupOutcome { ok = false, command = command, product = SetupBuild.Product, version = SetupBuild.Version,
            code = code, message = message, details = failure == null ? null : failure.Details,
            programDir = app, diagnosticLog = DiagnosticLog, stage = stage, target = target, hresult = hresult, retainedDataRoot = retainedData };
    }

    private static string HResult(Exception error)
    {
        if (error.InnerException != null) return HResult(error.InnerException);
        return error is SetupError ? null : "0x" + error.HResult.ToString("X8");
    }

    private static T At<T>(string stage, string target, Func<T> action)
    {
        try { return action(); }
        catch (Exception error) { Annotate(error, stage, target); throw; }
    }

    private static void At(string stage, string target, Action action)
    {
        try { action(); }
        catch (Exception error) { Annotate(error, stage, target); throw; }
    }

    private static void Annotate(Exception error, string stage, string target)
    {
        if (!error.Data.Contains("setup-stage")) error.Data["setup-stage"] = stage;
        if (!error.Data.Contains("setup-target")) error.Data["setup-target"] = target;
    }

    private SetupOutcome Result(SetupRequest request, SetupRecord record, string code, string message, object details = null)
    {
        return new SetupOutcome { ok = true, command = request.Command, product = SetupBuild.Product, version = SetupBuild.Version,
            code = code, message = message, installed = record != null || request.Command == "status" || request.Command == "uninstall" ? (bool?)(record != null) : null,
            installedVersion = record == null ? null : record.version, root = record == null ? null : record.root,
            mode = record == null ? null : record.mode, programDir = app, diagnosticLog = DiagnosticLog, details = details };
    }

    private void RequireUserProfile()
    {
        if (!Path.IsPathRooted(program) || !Path.IsPathRooted(home))
            throw new SetupError(1, "missing-user-profile", "无法定位当前用户的安装目录或用户主目录。");
    }

    private static void MatchRoot(SetupRequest request, SetupRecord registration)
    {
        if (request.Root == null) return;
        var root = SetupFiles.Absolute(request.Root);
        if (registration != null && !SetupFiles.SamePath(root, registration.root))
            throw new SetupError(3, "root-conflict", "指定位置与已登记的数据目录不符。", registration);
    }

    private string CheckDataRoot(string value)
    {
        var root = SetupFiles.Absolute(value);
        var usersOmp = Environment.GetEnvironmentVariable("OMP_CONFIG_ROOT");
        var otherProduct = IsAIReq ? "omp-chat" : "aireq";
        var otherRoot = Environment.GetEnvironmentVariable(IsAIReq ? "OMP_CHAT_CONFIG_ROOT" : "AIREQ_CONFIG_ROOT");
        var otherRecordPath = Path.Combine(Path.GetDirectoryName(program), otherProduct, "app", InstallRecord);
        if (SetupFiles.Contains(root, home) || SetupFiles.Overlaps(root, program) ||
            SetupFiles.Overlaps(root, Path.Combine(home, ".omp")) ||
            (!String.IsNullOrWhiteSpace(usersOmp) && SetupFiles.Overlaps(root, Path.GetFullPath(usersOmp))) ||
            SetupFiles.Overlaps(root, Path.Combine(home, "." + otherProduct)) ||
            (!String.IsNullOrWhiteSpace(otherRoot) && SetupFiles.Overlaps(root, Path.GetFullPath(otherRoot))))
            throw SetupRequest.Input("数据目录必须与程序、用户主目录、另一个产品和原生 OMP 数据分开。");
        if (File.Exists(otherRecordPath))
        {
            SetupFiles.RequireNoLinks(otherRecordPath);
            var other = new JavaScriptSerializer().Deserialize<SetupRecord>(File.ReadAllText(otherRecordPath));
            if (other != null && other.product == otherProduct && SetupFiles.Overlaps(root, other.root))
                throw new SetupError(3, "root-conflict", "数据目录与另一产品的安装登记重叠。");
        }
        SetupFiles.RequireNoLinks(root);
        if (File.Exists(root)) throw SetupRequest.Input("数据目录是文件：" + root);
        return root;
    }

    private sealed class StagedPayload
    {
        internal string Candidate, Tools;
        internal int? DataFormatVersion;
    }

    private StagedPayload Prepare(SetupPayload payload, string transaction, bool publish)
    {
        var candidate = Path.Combine(transaction, "candidate");
        At("extract-payload", candidate, delegate {
            Directory.CreateDirectory(candidate);
            payload.Extract(candidate, SetupBuild.Product);
        });
        var probe = publish ? Path.Combine(transaction, "probe") : candidate;
        var format = At("validate-release", Path.Combine(candidate, "release.json"), () => DataFormat(candidate));
        if (publish)
        {
            // 内置 SDK 自检退出后 Windows 仍可能拒绝重命名执行过的映像所在目录。
            // 从不在要切换的候选目录执行程序，也不把它作为子进程工作目录。
            At("copy-probe", probe, () => SetupFiles.CopyTree(candidate, probe));
        }
        var check = Path.Combine(transaction, "sdk-check");
        var executable = Path.Combine(probe, SetupBuild.Product + ".exe");
        At("check-embedded-sdk", executable, delegate {
            Directory.CreateDirectory(check);
            SetupProcesses.CheckSdk(executable, check);
        });
        if (publish)
        {
            var maintenance = Path.Combine(candidate, MaintenanceHost);
            At("write-maintenance-host", maintenance, () => payload.WriteMaintenanceHost(maintenance));
        }
        return new StagedPayload { Candidate = candidate, Tools = probe, DataFormatVersion = format };
    }

    private static int? DataFormat(string files)
    {
        var manifest = Path.Combine(files, "release.json");
        if (!File.Exists(manifest)) return null;
        var release = new JavaScriptSerializer().Deserialize<SetupRelease>(File.ReadAllText(manifest));
        if (release == null || release.product != SetupBuild.Product || release.version != SetupBuild.Version ||
            !release.dataFormatVersion.HasValue || release.dataFormatVersion.Value <= 0)
            throw new SetupError(1, "release-mismatch", "离线载荷的发布清单与安装程序不匹配。");
        return release.dataFormatVersion;
    }

    private SetupOutcome Deploy(SetupRequest request, SetupRecord old, string parent)
    {
        var root = CheckDataRoot(old == null ? request.Root ?? DefaultDataRoot() : old.root);
        var record = new SetupRecord { product = SetupBuild.Product, version = SetupBuild.Version, root = root,
            mode = old == null ? (IsAIReq ? request.Mode ?? "company" : null) : old.mode,
            dedicatedRoot = old == null ? (!Directory.Exists(root) || !Directory.EnumerateFileSystemEntries(root).Any()) : old.dedicatedRoot };
        var transaction = At("create-staging", parent, () => SetupFiles.CreateTemp(parent, SetupBuild.Product));
        var previous = Path.Combine(transaction, "previous");
        var configPath = Path.Combine(root, SetupBuild.Product + ".yaml");
        var wasRunning = new List<string>();
        byte[] oldConfig = null;
        Action restoreRegistration = null;
        var oldMoved = false;
        var newMoved = false;
        var startAttempted = false;
        var programCreated = false;
        var newDataRoot = old == null && !Directory.Exists(root);
        try
        {
            StagedPayload stage;
            using (var payload = At("open-payload", package, () => new SetupPayload(package)))
                stage = Prepare(payload, transaction, true);
            var candidate = stage.Candidate;
            record.dataFormatVersion = stage.DataFormatVersion;
            if (old != null && old.dataFormatVersion != record.dataFormatVersion)
                throw new SetupError(3, "data-format-conflict", "数据格式不兼容。为避免不可逆修改，未停止现有安装。", old);
            SetupFiles.RequireNoLinks(configPath);
            if (old != null)
            {
                var maintenance = request.Command == "repair" ? stage.Tools : app;
                At("stop-current-installation", maintenance, () => StopForMaintenance(old, request.StopOption, wasRunning, maintenance));
            }
            else if (At("probe-data-root", record.root, () => SetupProcesses.Manager(stage.Tools, record, "status")).Running)
                throw new SetupError(3, "root-in-use", "此数据目录已有运行中的实例，未替换。");
            oldConfig = At("snapshot-config", configPath, () => File.Exists(configPath) ? File.ReadAllBytes(configPath) : null);
            var priorRegistration = At<Action>("snapshot-registration", app, registration.Snapshot);
            if (!Directory.Exists(program))
            {
                At("create-program-directory", program, () => Directory.CreateDirectory(program));
                programCreated = true;
            }
            var marker = Path.Combine(candidate, InstallRecord);
            At("write-install-record", marker, () => File.WriteAllText(marker, new JavaScriptSerializer().Serialize(record), Utf8));
            if (old != null) { At("retire-current-installation", app, () => Directory.Move(app, previous)); oldMoved = true; }
            At("publish-candidate", candidate, () => Directory.Move(candidate, app));
            newMoved = true;
            restoreRegistration = priorRegistration;
            At("register-current-user", app, () => registration.Set(record, old == null));
            startAttempted = true;
            try { At("start-installed-product", app, () => SetupProcesses.Manager(app, record, "start")); }
            catch (SetupError error)
            {
                if (error.Code == "manager-not-started") startAttempted = false;
                throw;
            }
        }
        catch (Exception error)
        {
            try
            {
                if (startAttempted)
                {
                    At("stop-failed-candidate", app, () => SetupProcesses.Manager(app, record, "stop", option: "--force"));
                    At("exit-failed-candidate", app, () => SetupProcesses.Manager(app, record, "exit"));
                    // 已存在的用户根不重命名，也不自动删除。
                    if (old != null || oldConfig != null)
                    {
                        SetupFiles.RequireNoLinks(configPath);
                        if (oldConfig != null) File.WriteAllBytes(configPath, oldConfig);
                        else if (File.Exists(configPath)) File.Delete(configPath);
                    }
                }
                if (newMoved) At("remove-failed-candidate", app, () => SetupFiles.DeleteTree(app));
                if (oldMoved) At("restore-old-program", previous, () => Directory.Move(previous, app));
                if (restoreRegistration != null) At("restore-registration", app, restoreRegistration);
                At("restart-prior-instances", app, () => RestartPrior(old, wasRunning));
                if (programCreated) At("remove-empty-program-directory", program, () => Directory.Delete(program));
                if (startAttempted && newDataRoot && Directory.Exists(root))
                {
                    // 首装失败时保留可能已写入的数据，但不要占用用户的正常安装位置。
                    var retainedData = root + ".failed-install-" + Guid.NewGuid().ToString("N");
                    At("retain-failed-install-data", root, delegate {
                        SetupFiles.RequireNoLinks(root);
                        Directory.Move(root, retainedData);
                    });
                    error.Data["setup-retained-data"] = retainedData;
                }
            }
            catch (Exception rollback)
            {
                throw RollbackFailure(error, rollback, transaction);
            }
            try { At("clean-failed-staging", transaction, () => SetupFiles.CleanupRetired(transaction, package)); }
            catch (Exception cleanup) { throw RollbackFailure(error, cleanup, transaction); }
            throw;
        }
        At("clean-staging", transaction, () => SetupFiles.CleanupRetired(transaction, package));
        return Result(request, record, request.Command == "install" ? "installed" : request.Command == "upgrade" ? "upgraded" : "repaired",
            "程序已安装并就绪。", new { ready = true });
    }

    private SetupOutcome Uninstall(SetupRequest request, SetupRecord old, string parent)
    {
        if (request.Purge)
        {
            CheckDataRoot(old.root);
            if (!old.dedicatedRoot)
                throw new SetupError(3, "unowned-data-root", "该数据目录安装前已有内容，未认定为产品独占目录，不能自动清理。可取消清理并保留数据。", old);
        }
        var transaction = At("create-staging", parent, () => SetupFiles.CreateTemp(parent, SetupBuild.Product));
        var retired = Path.Combine(transaction, "retired");
        var wasRunning = new List<string>();
        Action restoreRegistration = null;
        var moved = false;
        try
        {
            At("stop-current-installation", app, () => StopForMaintenance(old, request.StopOption, wasRunning, app));
            restoreRegistration = At<Action>("snapshot-registration", app, registration.Snapshot);
            At("remove-registration", app, registration.Remove);
            At("retire-current-installation", app, () => Directory.Move(app, retired));
            moved = true;
            if (!Directory.EnumerateFileSystemEntries(program).Any()) Directory.Delete(program);
        }
        catch (Exception error)
        {
            try
            {
                if (moved) Directory.Move(retired, app);
                if (restoreRegistration != null) restoreRegistration();
                RestartPrior(old, wasRunning);
                SetupFiles.DeleteTree(transaction);
            }
            catch (Exception rollback) { throw RollbackFailure(error, rollback, transaction); }
            throw;
        }
        SetupFiles.CleanupRetired(transaction, package);
        if (request.Purge)
        {
            try { SetupFiles.PurgeKnownData(old.root); }
            catch (IOException error) { throw DataCleanupFailure(old.root, error); }
            catch (UnauthorizedAccessException error) { throw DataCleanupFailure(old.root, error); }
        }
        return Result(request, null, "uninstalled", request.Purge ? "程序已卸载，已清理本产品的数据；未知文件和工作目录保留。" : "程序已卸载，数据已保留。",
            new { dataRoot = old.root, dataPurged = request.Purge });
    }

    private static SetupError DataCleanupFailure(string root, Exception error)
    {
        return new SetupError(1, "data-cleanup-failed", "程序已卸载，但部分数据无法清理：" + error.Message,
            new { installed = false, dataRoot = root });
    }

    private static void StopForMaintenance(SetupRecord record, string option, List<string> wasRunning, string tools)
    {
        var zones = record.mode == "home" ? new[] { "yellow", "red" } : new string[] { null };
        foreach (var zone in zones)
            if (SetupProcesses.Manager(tools, record, "status", zone).Running) wasRunning.Add(zone);
        SetupProcesses.Manager(tools, record, "stop", option: option);
        SetupProcesses.Manager(tools, record, "exit");
    }

    private void RestartPrior(SetupRecord record, List<string> zones)
    {
        foreach (var zone in zones)
            if (!SetupProcesses.Manager(app, record, "status", zone).Running)
                SetupProcesses.Manager(app, record, "start", zone);
    }

    private static SetupError RollbackFailure(Exception original, Exception rollback, string retained)
    {
        var error = new SetupError(1, "rollback-failed", "操作失败且未能完成回退。暂存目录：" + retained + "。" + original.Message + "；回退：" + rollback.Message,
            new { transaction = retained, rollbackStage = rollback.Data["setup-stage"], rollbackTarget = rollback.Data["setup-target"],
                rollbackHresult = HResult(rollback) }, original);
        Annotate(error, original.Data["setup-stage"] as string ?? "rollback", original.Data["setup-target"] as string ?? retained);
        if (original.Data.Contains("setup-retained-data")) error.Data["setup-retained-data"] = original.Data["setup-retained-data"];
        return error;
    }
}
