using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Threading;

internal static class DesktopLauncher
{
    // 只接收后端明确声明且符合固定字段协议的记录；不把普通 stderr 保存到磁盘。
    private static readonly Regex BackendDiagnostic = new Regex(
        @"\AAIReq-DIAGNOSTIC/1\t\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z" +
        @"\tversion=aireq/[A-Za-z0-9._+-]{1,80} omp-sdk/[A-Za-z0-9._+-]{1,80}" +
        @"\torigin=offline\toperation=(?:start|write-log)" +
        @"\tstage=(?<stage>entry|config|dirs|log-init|log-flush|sdk|db|model|services|listen|notify)" +
        @"\tpid=[0-9]{1,10}\tkind=[A-Za-z][A-Za-z0-9]{0,49}\treason=[a-z0-9-]{1,60}" +
        @"(?:\tcode=[A-Za-z0-9._-]{1,60})?(?:\tcauseReason=[a-z0-9-]{1,60})?" +
        @"(?:\tcauseCode=[A-Za-z0-9._-]{1,60})?\z", RegexOptions.CultureInvariant);
    private static readonly object LogGate = new object();

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters { public ulong Reads, Writes, Other, BytesRead, BytesWritten, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int type, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static int Main()
    {
        string stage = "instance-lock";
        try
        {
            string app = AppDomain.CurrentDomain.BaseDirectory;
            string identity;
            using (var hash = SHA256.Create())
                identity = Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(app.ToUpperInvariant())))
                    .Replace('/', '_');

            // 登录触发与用户双击可能并发；同一桌面会话中的同一安装只起一份。
            bool first;
            using (var instance = new Mutex(true, @"Local\AIReqDesktop-" + identity, out first))
            {
                if (!first) return 0;
                try { return Run(app, ref stage); }
                finally { instance.ReleaseMutex(); }
            }
        }
        catch (Exception error)
        {
            var native = error as Win32Exception;
            int code = native == null ? error.HResult : native.NativeErrorCode;
            string reason;
            switch (native == null ? 0 : code)
            {
                case 2: case 3: reason = "not-found"; break;
                case 5: reason = "permission-denied"; break;
                case 87: reason = "invalid-argument"; break;
                case 193: case 216: reason = "invalid-executable"; break;
                default: reason = native == null ? "launcher-failed" : "win32-call-failed"; break;
            }
            RecordLauncherFailure(stage, reason, "\tcode=" + (native == null ? "HRESULT_" : "WIN32_") + code);
            return 1;
        }
    }

    private static void RecordStartupFailure(string line)
    {
        try
        {
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrEmpty(local) || !Path.IsPathRooted(local))
                local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local)) return;
            string directory = Path.Combine(local, "AIReq");
            lock (LogGate)
            {
                Directory.CreateDirectory(directory);
                File.AppendAllText(Path.Combine(directory, "desktop-startup.log"),
                    line + Environment.NewLine, new UTF8Encoding(false));
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (ArgumentException) { }
        catch (NotSupportedException) { }
    }

    private static void RecordLauncherFailure(string stage, string reason, string details)
    {
        RecordStartupFailure("AIReq-DIAGNOSTIC/1\t" + DateTimeOffset.UtcNow.ToString("o") +
            "\tversion=" + DesktopBuildVersion.Value + "\torigin=desktop-launcher\toperation=start" +
            "\tstage=" + stage + "\tpid=" + Process.GetCurrentProcess().Id +
            "\tkind=LauncherError\treason=" + reason + details);
    }

    private static int Run(string app, ref string stage)
    {
        const int ExtendedLimitInformation = 9;
        const uint KillOnJobClose = 0x2000;
        stage = "create-job";
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        try
        {
            var limits = new ExtendedLimits();
            limits.Basic.Flags = KillOnJobClose;
            stage = "configure-job";
            if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(limits)))
                throw new Win32Exception();
            stage = "start-backend";
            var start = new ProcessStartInfo(Path.Combine(app, "aireq.exe"), "--config \"" + Path.Combine(app, "aireq.yaml") + "\"")
            {
                WorkingDirectory = Environment.CurrentDirectory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            using (Process child = Process.Start(start))
            {
                stage = "assign-backend-job";
                if (!AssignProcessToJobObject(job, child.Handle))
                {
                    var error = new Win32Exception();
                    if (!child.HasExited) child.Kill();
                    throw error;
                }
                stage = "read-backend-pipes";
                bool fatal = false;
                // 标准输出由后端自己的日志设施处理。即使子进程一直运行，也要即时保存专用诊断。
                child.OutputDataReceived += delegate { };
                child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
                {
                    if (args.Data == null || args.Data.Length > 512) return;
                    Match match = BackendDiagnostic.Match(args.Data);
                    if (!match.Success) return;
                    string backendStage = match.Groups["stage"].Value;
                    if (backendStage != "log-init" && backendStage != "log-flush") fatal = true;
                    RecordStartupFailure(args.Data);
                };
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
                stage = "wait-backend";
                child.WaitForExit();
                if (child.ExitCode != 0 && !fatal)
                    RecordLauncherFailure("backend-exit", "unexpected-child-exit", "\texit=" + child.ExitCode);
                stage = "instance-unlock";
                return child.ExitCode;
            }
        }
        finally { CloseHandle(job); }
    }
}
