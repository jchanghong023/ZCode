using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal sealed class AireqWindowsService : ServiceBase
{
    private const int StartupTimeoutMs = 25000;
    private const int StopTimeoutMs = 15000;
    private const int ShutdownTimeoutMs = 4000;
    private const int KillTimeoutMs = 4000;
    private const int DrainTimeoutMs = 1000;
    private const int ErrorExceptionInService = 1064;

    private readonly string payload;
    private readonly string logPath;
    private readonly string readyToken = Guid.NewGuid().ToString("N");
    private readonly ManualResetEvent ready = new ManualResetEvent(false);
    private readonly ManualResetEvent exited = new ManualResetEvent(false);
    private readonly ManualResetEvent stdoutClosed = new ManualResetEvent(false);
    private readonly ManualResetEvent stderrClosed = new ManualResetEvent(false);
    private readonly object lifetime = new object();
    private readonly object logLock = new object();
    private Process worker;
    private StreamWriter log;
    private bool running;

    private AireqWindowsService(string name, string payload, string logPath)
    {
        ServiceName = name;
        CanStop = true;
        CanShutdown = true;
        AutoLog = false;
        this.payload = payload;
        this.logPath = logPath;
    }

    public static int Main(string[] args)
    {
        if (args.Length != 4 || (args[0] != "aireq-yellow" && args[0] != "aireq-red") ||
            args[1] != "--managed-run" || !Regex.IsMatch(args[2], @"\A[A-Za-z0-9_-]+\z") ||
            !Path.IsPathRooted(args[3]) || !String.Equals(args[3], Path.GetFullPath(args[3]), StringComparison.OrdinalIgnoreCase) ||
            !String.Equals(Path.GetFileName(args[3]), "aireq-service.log", StringComparison.OrdinalIgnoreCase))
        {
            Console.Error.WriteLine("Invalid AIReq Windows service launch arguments.");
            return 2;
        }

        using (var service = new AireqWindowsService(args[0], args[2], args[3]))
        {
            Run(service);
            return service.ExitCode == 0 ? 0 : 1;
        }
    }

    protected override void OnStart(string[] args)
    {
        try
        {
            RequestAdditionalTime(StartupTimeoutMs + KillTimeoutMs + DrainTimeoutMs + 1000);
            Directory.CreateDirectory(Path.GetDirectoryName(logPath));
            log = new StreamWriter(logPath, true, new UTF8Encoding(false)) { AutoFlush = true };
            var directory = AppDomain.CurrentDomain.BaseDirectory;
            var info = new ProcessStartInfo
            {
                FileName = Path.Combine(directory, "aireq.exe"),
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
        else WriteLog(args.Data);
    }

    private void OnWorkerError(object sender, DataReceivedEventArgs args)
    {
        if (args.Data == null) stderrClosed.Set();
        else WriteLog(args.Data);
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
            if (log == null) return;
            try { log.WriteLine(line); }
            catch (IOException) { /* A log write failure must not strand the worker. */ }
        }
    }

    private void CloseLog()
    {
        lock (logLock)
        {
            if (log == null) return;
            try { log.Dispose(); }
            catch (IOException) { /* AutoFlush already wrote all deliverable lines. */ }
            finally { log = null; }
        }
    }
}
