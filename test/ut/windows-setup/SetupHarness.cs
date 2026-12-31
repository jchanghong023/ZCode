using System;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;

internal static class SetupHarness
{
    private static int Main(string[] args)
    {
        Console.OutputEncoding = SetupEngine.Utf8;
        var sandbox = args[0];
        var command = args[2];
        var engine = new SetupEngine(args[1], Path.Combine(sandbox, "Programs", SetupBuild.Product),
            Path.Combine(sandbox, "home"), Path.Combine(sandbox, "setup.log"), new FileRegistration(sandbox));
        try
        {
            Console.WriteLine(new JavaScriptSerializer().Serialize(engine.Execute(SetupRequest.Parse(args.Skip(2).ToArray()))));
            return 0;
        }
        catch (Exception error)
        {
            Console.WriteLine(new JavaScriptSerializer().Serialize(engine.Failure(command, error)));
            return error is SetupError ? ((SetupError)error).ExitCode : 1;
        }
    }

    private sealed class FileRegistration : ISetupRegistration
    {
        private readonly string path;
        internal FileRegistration(string sandbox) { path = Path.Combine(sandbox, "registered-setup-version"); }
        public Action Snapshot()
        {
            var old = File.Exists(path) ? File.ReadAllText(path) : null;
            return delegate { if (old == null) File.Delete(path); else File.WriteAllText(path, old); };
        }
        public void Set(SetupRecord record, bool firstInstall)
        {
            var ready = File.Exists(Path.Combine(record.root, "state-yellow")) &&
                (record.mode != "home" || File.Exists(Path.Combine(record.root, "state-red")));
            if (!ready) throw new InvalidOperationException("Registration attempted before readiness");
            File.WriteAllText(path, record.version);
        }
        public void Remove()
        {
            if (File.Exists(Path.Combine(Path.GetDirectoryName(path), "block-uninstall")))
                throw new IOException("Registration in use");
            File.Delete(path);
        }
    }
}
