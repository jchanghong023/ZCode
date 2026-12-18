using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public sealed class AireqWindowsService : ServiceBase
{
    private const int StartupTimeoutMs = 25000;
    private const int StopTimeoutMs = 15000;
    private const int ShutdownTimeoutMs = 4000;
    private const int KillTimeoutMs = 4000;
    private const int DrainTimeoutMs = 1000;
    private const int ErrorExceptionInService = 1064;

    private readonly string executable;
    private readonly string payload;
    private readonly string expectedSid;
    private readonly string readyToken = Guid.NewGuid().ToString("N");
    private readonly ManualResetEvent ready = new ManualResetEvent(false);
    private readonly ManualResetEvent exited = new ManualResetEvent(false);
    private readonly ManualResetEvent stdoutClosed = new ManualResetEvent(false);
    private readonly ManualResetEvent stderrClosed = new ManualResetEvent(false);
    private readonly object lifetime = new object();
    private readonly object logLock = new object();
    private Process worker;
    private StreamWriter startupLog;
    private bool running;

    private AireqWindowsService(string name, string payload, string argument, string executable)
    {
        ServiceName = name;
        this.executable = executable;
        CanStop = true;
        CanShutdown = true;
        AutoLog = false;
        this.payload = payload;
        expectedSid = argument;
    }

    public static int RunHost(string executable, string[] args)
    {
        if (args.Length != 4 || (args[0] != "aireq-yellow" && args[0] != "aireq-red") ||
            args[1] != "--managed-run" || !Regex.IsMatch(args[2], @"\A[A-Za-z0-9_-]+\z") ||
            !Regex.IsMatch(args[3], @"\AS-1-5-21(?:-\d+){4}\z"))
        {
            Console.Error.WriteLine("Invalid AIReq Windows service launch arguments.");
            return 2;
        }

        using (var service = new AireqWindowsService(args[0], args[2], args[3], executable))
        {
            Run(service);
            return service.ExitCode == 0 ? 0 : 1;
        }
    }

    private static StreamWriter OpenLog(string path)
    {
        return new StreamWriter(path, true, new UTF8Encoding(false)) { AutoFlush = true };
    }

    protected override void OnStart(string[] args)
    {
        try
        {
            RequestAdditionalTime(StartupTimeoutMs + KillTimeoutMs + DrainTimeoutMs + 1000);
            var control = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                ServiceName == "aireq-yellow" ? "AIReq-yellow" : "AIReq-red");
            startupLog = OpenLog(Path.Combine(control, "startup.log"));
            using (var identity = WindowsIdentity.GetCurrent())
            {
                if (!String.Equals(identity.User.Value, expectedSid, StringComparison.Ordinal))
                    throw new InvalidOperationException("SCM started AIReq under a different account from the registered SID.");
            }
            File.Delete(Path.Combine(control, "runtime.json"));
            WriteLog("AIReq service starting at " + DateTimeOffset.Now.ToString("o"));
            var directory = Path.GetDirectoryName(executable);
            var info = new ProcessStartInfo
            {
                FileName = executable,
                Arguments = "--managed-run " + payload,
                WorkingDirectory = directory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables["AIREQ_SCM_READY_TOKEN"] = readyToken;
            info.EnvironmentVariables["AIREQ_SCM_HOST_PID"] = Process.GetCurrentProcess().Id.ToString(System.Globalization.CultureInfo.InvariantCulture);
            var child = new Process { StartInfo = info };
            child.OutputDataReceived += OnWorkerOutput;
            child.ErrorDataReceived += OnWorkerError;
            child.Exited += OnWorkerExit;
            if (!child.Start()) throw new InvalidOperationException("Could not launch aireq.exe.");
            worker = child;
            child.EnableRaisingEvents = true;
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();

            int signal = WaitHandle.WaitAny(new WaitHandle[] { ready, exited }, StartupTimeoutMs);
            lock (lifetime)
            {
                if (child.HasExited)
                    throw new InvalidOperationException("aireq.exe exited before reporting readiness (exit code " + child.ExitCode + ").");
                if (signal != 0)
                    throw new System.TimeoutException("aireq.exe did not report readiness within 25 seconds.");
                WriteLog("AIReq service ready.");
                running = true;
            }
        }
        catch (Exception error)
        {
            ExitCode = ErrorExceptionInService;
            WriteLog("AIReq service startup failed: " + error.Message);
            try { EndWorker(0); }
            finally { CloseLog(); }
            throw;
        }
    }

    protected override void OnStop()
    {
        RequestAdditionalTime(StopTimeoutMs + KillTimeoutMs + DrainTimeoutMs + 1000);
        StopWorker(StopTimeoutMs);
    }

    protected override void OnShutdown()
    {
        StopWorker(ShutdownTimeoutMs);
    }

    private void StopWorker(int graceMs)
    {
        lock (lifetime) { running = false; }
        try { EndWorker(graceMs); }
        catch (Exception error)
        {
            WriteLog("AIReq service shutdown failed: " + error.Message);
            throw;
        }
        finally { CloseLog(); }
    }

    private void EndWorker(int graceMs)
    {
        if (worker == null) return;
        if (!worker.HasExited && graceMs > 0)
        {
            try
            {
                Stream input = worker.StandardInput.BaseStream;
                input.WriteByte((byte)'\n');
                input.Flush();
            }
            catch (IOException) { /* The worker already closed its input. */ }
            catch (InvalidOperationException) { /* The worker has already exited. */ }
            worker.WaitForExit(graceMs);
        }
        if (!worker.HasExited)
        {
            WriteLog("Terminating aireq.exe after it did not exit on its own.");
            try { worker.Kill(); }
            catch (System.ComponentModel.Win32Exception) { if (!worker.HasExited) throw; }
            if (!worker.WaitForExit(KillTimeoutMs)) throw new System.TimeoutException("Could not terminate aireq.exe.");
        }
        DrainOutput();
    }

    private void OnWorkerOutput(object sender, DataReceivedEventArgs args)
    {
        if (args.Data == null) stdoutClosed.Set();
        else if (String.Equals(args.Data, readyToken, StringComparison.Ordinal)) ready.Set();
        else if (!ready.WaitOne(0)) WriteLog(args.Data);
    }

    private void OnWorkerError(object sender, DataReceivedEventArgs args)
    {
        if (args.Data == null) stderrClosed.Set();
        else if (!ready.WaitOne(0)) WriteLog(args.Data);
    }

    private void OnWorkerExit(object sender, EventArgs args)
    {
        exited.Set();
        lock (lifetime)
        {
            if (!running) return;
            running = false;
        }
        var child = (Process)sender;
        DrainOutput();
        WriteLog("aireq.exe exited unexpectedly (exit code " + child.ExitCode + ").");
        CloseLog();
        // Exiting without reporting a clean STOPPED status lets SCM record the worker death as a failure.
        Environment.Exit(1);
    }

    private void DrainOutput()
    {
        WaitHandle.WaitAll(new WaitHandle[] { stdoutClosed, stderrClosed }, DrainTimeoutMs);
    }

    private void WriteLog(string line)
    {
        lock (logLock)
        {
            try { if (startupLog != null) startupLog.WriteLine(line); }
            catch (IOException) { /* A log write failure must not strand the worker. */ }
        }
    }

    private void CloseLog()
    {
        lock (logLock)
        {
            try { if (startupLog != null) startupLog.Dispose(); }
            catch (IOException) { /* AutoFlush already wrote all deliverable lines. */ }
            finally { startupLog = null; }
        }
    }
}
