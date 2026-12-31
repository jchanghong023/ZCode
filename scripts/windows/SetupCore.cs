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
                    if (command != "install") throw Input("仅首次安装接受 " + option);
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
    public bool firstInstall { get; set; }
    internal bool Pending;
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
    private const string PendingRecord = ".setup-pending.json";
    internal const string DisplayName = "AIReq";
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
        var configured = Environment.GetEnvironmentVariable("AIREQ_CONFIG_ROOT");
        return String.IsNullOrWhiteSpace(configured) ? Path.Combine(home, "." + SetupBuild.Product) : configured;
    }

    internal SetupRecord ReadInstallation()
    {
        RequireUserProfile();
        SetupFiles.RequireNoLinks(app);
        if (!Directory.Exists(app)) return null;
        var marker = Path.Combine(app, InstallRecord);
        var pending = !File.Exists(marker);
        if (pending) marker = Path.Combine(app, PendingRecord);
        if (!File.Exists(marker))
            throw new SetupError(3, "unregistered-program", "程序目录已有未登记的内容，未做覆盖：" + app);
        SetupFiles.RequireNoLinks(marker);
        var record = new JavaScriptSerializer().Deserialize<SetupRecord>(File.ReadAllText(marker));
        if (record == null || record.product != SetupBuild.Product || String.IsNullOrWhiteSpace(record.version) ||
            String.IsNullOrWhiteSpace(record.root) || (record.mode != "company" && record.mode != "home"))
            throw new SetupError(3, "invalid-installation", "程序目录中的安装登记不匹配，未做覆盖：" + app);
        record.Pending = pending;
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
                if (record != null)
                {
                    if (record.Pending) throw IncompleteInstallation(record);
                    record.mode = SetupProcesses.SavedMode(app, record, SetupProcesses.Manager(app, record, "status"));
                }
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
            if (request.Command == "install" && old != null && old.Pending) throw IncompleteInstallation(old);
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

    private static SetupError IncompleteInstallation(SetupRecord record)
    {
        return new SetupError(3, "incomplete-installation", "上次安装未完成，程序和数据已保留。请在任务结束后使用同版安装包修复或卸载。", record);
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
        if (SetupFiles.Contains(root, home) || SetupFiles.Overlaps(root, program) ||
            SetupFiles.Overlaps(root, Path.Combine(home, ".omp")) ||
            (!String.IsNullOrWhiteSpace(usersOmp) && SetupFiles.Overlaps(root, Path.GetFullPath(usersOmp))))
            throw SetupRequest.Input("数据目录必须与程序、用户主目录和原生 OMP 数据分开。");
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
            payload.Extract(candidate);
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
        var configPath = Path.Combine(root, SetupBuild.Product + ".yaml");
        SetupFiles.RequireNoLinks(configPath);
        var newDataRoot = old == null && !Directory.Exists(root);
        var empty = old == null && (newDataRoot || !Directory.EnumerateFileSystemEntries(root).Any());
        if (old == null && !empty && !File.Exists(configPath))
            throw new SetupError(3, "unowned-data-root", "非空数据目录未找到 AIReq 配置。请选择空目录或已有的 AIReq 数据目录。");
        var record = new SetupRecord { product = SetupBuild.Product, version = SetupBuild.Version, root = root,
            mode = old == null ? request.Mode ?? "company" : old.mode,
            firstInstall = old == null || (old.Pending && old.firstInstall),
            dedicatedRoot = old == null ? empty : old.dedicatedRoot };
        var transaction = At("create-staging", parent, () => SetupFiles.CreateTemp(parent, SetupBuild.Product));
        var previous = Path.Combine(transaction, "previous");
        var wasRunning = new List<SetupProcesses.CommandReply>();
        FileStream configGuard = null;
        Action restoreRegistration = null;
        var oldMoved = false;
        var newMoved = false;
        var startAttempted = false;
        var launched = new List<SetupProcesses.CommandReply>();
        var programCreated = false;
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
            // 保存配置采用原子替换。保持原文件只读且不共享删除权，直到登记提交或回退重启结束。
            if (File.Exists(configPath)) configGuard = At("protect-config", configPath, () => ProtectConfig(configPath));
            if (old != null)
            {
                // 升级前的旧管理程序可能按初装模式选区，统一由已自检的新工具发现实际运行区。
                At("stop-current-installation", stage.Tools, () => StopForMaintenance(record, request.StopOption, wasRunning, stage.Tools, ref configGuard, replacing: true));
            }
            else
            {
                var current = At("probe-data-root", root, () => SetupProcesses.Manager(stage.Tools, record, "status"));
                if (current.Zones.Any(item => item.Active))
                    throw new SetupError(3, "root-in-use", "此数据目录已有运行中的实例，未替换。");
                if (!empty) record.mode = SetupProcesses.SavedMode(stage.Tools, record, current);
            }
            var priorRegistration = At<Action>("snapshot-registration", app, registration.Snapshot);
            if (!Directory.Exists(program))
            {
                At("create-program-directory", program, () => Directory.CreateDirectory(program));
                programCreated = true;
            }
            // 回退可能因新任务或代次变化而中止。候选随附独立的恢复记录，允许下次修复或卸载，但不算已安装。
            var pending = Path.Combine(candidate, PendingRecord);
            At("write-recovery-record", pending, () => File.WriteAllText(pending, new JavaScriptSerializer().Serialize(record), Utf8));
            if (old != null) { At("retire-current-installation", app, () => Directory.Move(app, previous)); oldMoved = true; }
            At("publish-candidate", candidate, () => Directory.Move(candidate, app));
            newMoved = true;
            startAttempted = true;
            try
            {
                At("start-installed-product", app, delegate {
                    var ready = SetupProcesses.Manager(app, record, "start", initialMode: empty ? record.mode : null, launched: launched);
                    if ((record.mode != "company" && record.mode != "home") || !ready.Zones.Any(item => item.zone == "yellow") ||
                        (record.mode == "home" && !ready.Zones.Any(item => item.zone == "red")))
                        throw new SetupError(1, "start-incomplete", "管理程序未确认所选环境的全部实例就绪。");
                });
            }
            catch (SetupError error)
            {
                if (error.Code == "manager-not-started") startAttempted = false;
                throw;
            }
            // 安装登记是就绪后的发布步骤，不能让自启、快捷方式或状态查询先看到半成品。
            restoreRegistration = priorRegistration;
            At("register-current-user", app, () => registration.Set(record, record.firstInstall));
            var marker = Path.Combine(app, InstallRecord);
            At("write-install-record", marker, () => File.Move(Path.Combine(app, PendingRecord), marker));
        }
        catch (Exception error)
        {
            try
            {
                if (startAttempted)
                {
                    // 启动期间可能已有其他入口启动实例，且新代次可能已接纳任务。
                    // 仅由业务程序原子核对本次新启代次；旧版维护的强停授权不能沿用于新任务。
                    foreach (var item in launched)
                        At("stop-failed-candidate", app, () => SetupProcesses.Manager(app, record, "stop", item.zone,
                            option: request.StopOption == "--wait" ? "--wait" : null, generation: item.generation));
                    At("exit-failed-candidate", app, () => SetupProcesses.Manager(app, record, "exit"));
                    // 已存在的用户根不重命名，也不自动删除。
                    if (old != null && configGuard == null)
                    {
                        SetupFiles.RequireNoLinks(configPath);
                        File.Delete(configPath);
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
        finally { if (configGuard != null) configGuard.Dispose(); }
        At("clean-staging", transaction, () => SetupFiles.CleanupRetired(transaction, package));
        return Result(request, record, request.Command == "install" ? "installed" : request.Command == "upgrade" ? "upgraded" : "repaired",
            "程序已安装并就绪。", new { ready = true });
    }

    private static FileStream ProtectConfig(string path)
    {
        SetupFiles.RequireNoLinks(path);
        try { return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); }
        catch (IOException error)
        {
            throw new SetupError(3, "config-conflict", "无法锁定部署配置，未停止实例：" + error.Message, cause: error);
        }
    }

    private SetupOutcome Uninstall(SetupRequest request, SetupRecord old, string parent)
    {
        if (request.Purge)
        {
            var root = CheckDataRoot(old.root);
            if (!old.dedicatedRoot)
                throw new SetupError(3, "unowned-data-root", "该数据目录安装前已有内容，未认定为产品独占目录，不能自动清理。可取消清理并保留数据。", old);
            if (Directory.Exists(root) && Directory.EnumerateFileSystemEntries(root).Any())
            {
                // 登记仍在不代表原数据目录未被移走；没有本产品配置时不清理当前位置。
                var configPath = Path.Combine(root, SetupBuild.Product + ".yaml");
                SetupFiles.RequireNoLinks(configPath);
                if (!File.Exists(configPath))
                    throw new SetupError(3, "unowned-data-root", "该数据目录已找不到 AIReq 配置，不能自动清理。可取消清理并保留数据。", old);
                // 检查和停止之间不可被配置保存换掉目录归属；清理完成前保持配置只读。
                using (var guard = ProtectConfig(configPath))
                    return RemoveInstallation(request, old, parent, guard);
            }
        }
        return RemoveInstallation(request, old, parent, null);
    }

    private SetupOutcome RemoveInstallation(SetupRequest request, SetupRecord old, string parent, FileStream purgeGuard)
    {
        var transaction = At("create-staging", parent, () => SetupFiles.CreateTemp(parent, SetupBuild.Product));
        var retired = Path.Combine(transaction, "retired");
        var wasRunning = new List<SetupProcesses.CommandReply>();
        Action restoreRegistration = null;
        var moved = false;
        FileStream configGuard = purgeGuard;
        try
        {
            At("stop-current-installation", app, () => StopForMaintenance(old, request.StopOption, wasRunning, app, ref configGuard, purgeGuard != null));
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
        finally
        {
            // 清理卸载由外层继续持有锁直至删除配置；普通卸载也须覆盖 --wait 及失败恢复。
            if (purgeGuard == null && configGuard != null) configGuard.Dispose();
        }
        SetupFiles.CleanupRetired(transaction, package);
        if (request.Purge)
        {
            try
            {
                if (purgeGuard != null) SetupFiles.PurgeKnownData(old.root, purgeGuard);
            }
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

    private static void StopForMaintenance(SetupRecord record, string option, List<SetupProcesses.CommandReply> wasRunning,
        string tools, ref FileStream configGuard, bool purge = false, bool replacing = false)
    {
        var current = SetupProcesses.Manager(tools, record, "status");
        var reported = current;
        // 旧管理程序按保存模式筛选实例，切回公司后仍可能有未停止的家庭红区。
        // 仅在旧协议下扩大查询和停止范围；启动时绝不借此强制转为家庭模式。
        var probeMode = current.configuredMode == null ? "home" : null;
        if (probeMode != null) current = SetupProcesses.Manager(tools, record, "status", initialMode: probeMode);
        var active = current.Zones.Where(item => item.Active).ToArray();
        if (active.Length != 0 && configGuard == null)
        {
            var configPath = Path.Combine(record.root, SetupBuild.Product + ".yaml");
            configGuard = At("protect-config", configPath, () => ProtectConfig(configPath));
            // 首次探测只用于确定是否需锁配置；锁定后重读，避免使用加锁前被替换的保存值。
            reported = SetupProcesses.Manager(tools, record, "status");
            current = probeMode == null ? reported : SetupProcesses.Manager(tools, record, "status", initialMode: probeMode);
            active = current.Zones.Where(item => item.Active).ToArray();
        }
        // 停机后保留数据卸载不依赖配置可读；其他情况须区分保存模式和旧版探测时强选的模式。
        if (replacing || purge || active.Length != 0) record.mode = SetupProcesses.SavedMode(tools, record, reported);
        var checkedZones = new Dictionary<string, SetupProcesses.CommandReply>();
        if (purge)
            At("check-purge-ownership", record.root, delegate {
                try
                {
                    if (record.mode != "company" && record.mode != "home")
                        throw new SetupError(3, "unknown-mode", "无法确定部署环境。");
                    foreach (var item in active)
                        SetupFiles.CheckProtectedPaths(record.root, item.runtime);
                    foreach (var zone in record.mode == "home" ? new[] { "yellow", "red" } : new[] { "yellow" })
                    {
                        var config = SetupProcesses.Manager(tools, record, "config", zone);
                        SetupFiles.CheckProtectedPaths(record.root, config.effective);
                        checkedZones.Add(zone, config);
                    }
                }
                catch (SetupError error)
                {
                    throw new SetupError(3, "unowned-data-root", "不能确认清理范围，请保留数据卸载。" + error.Message, cause: error);
                }
            });
        // 卸载也可能因程序占用而回退。旧版无法重建未写入配置的运行值，
        // 所有维护都必须在停任何一区前逐区核实，以免回退时提前启用待生效参数。
        foreach (var item in active)
        {
            SetupProcesses.CommandReply config;
            if (item.mode != record.mode || !item.running.GetValueOrDefault()) throw PendingRestart(item.zone);
            if (!checkedZones.TryGetValue(item.zone, out config))
                config = SetupProcesses.Manager(tools, record, "config", item.zone);
            if (config.runtime == null || config.pendingRestart != false) throw PendingRestart(item.zone);
        }
        wasRunning.AddRange(active);
        SetupProcesses.Manager(tools, record, "stop", option: option, initialMode: probeMode);
        SetupProcesses.Manager(tools, record, "exit", initialMode: probeMode);
    }

    private static SetupError PendingRestart(string zone)
    {
        return new SetupError(3, "pending-restart", "当前运行值与保存配置不一致或无法核实。请先重启使配置生效，或停止实例后再维护。", new { zone });
    }

    private void RestartPrior(SetupRecord record, List<SetupProcesses.CommandReply> zones)
    {
        foreach (var prior in zones)
            if (!SetupProcesses.Manager(app, record, "status", prior.zone, initialMode: prior.mode).Active)
                SetupProcesses.Manager(app, record, "start", prior.zone, initialMode: prior.mode);
    }

    private static SetupError RollbackFailure(Exception original, Exception rollback, string retained)
    {
        var error = new SetupError(1, "rollback-failed", "操作失败且未能完成回退。暂存目录：" + retained + "。" + original.Message +
            "；回退阶段 " + rollback.Data["setup-stage"] + "：" + rollback.Message,
            new { transaction = retained, rollbackStage = rollback.Data["setup-stage"], rollbackTarget = rollback.Data["setup-target"],
                rollbackHresult = HResult(rollback) }, original);
        Annotate(error, original.Data["setup-stage"] as string ?? "rollback", original.Data["setup-target"] as string ?? retained);
        if (original.Data.Contains("setup-retained-data")) error.Data["setup-retained-data"] = original.Data["setup-retained-data"];
        return error;
    }
}
