using System;
using System.Collections.Generic;
using System.Globalization;
using System.Management;

internal static class ManagerMemory
{
    private sealed class ProcessSample
    {
        internal int Id, Parent;
        internal string Name;
        internal long PrivateWorkingSet;
    }

    internal static long? Read(int[] appRoots, int managerPid)
    {
        try
        {
            var samples = new Dictionary<int, ProcessSample>();
            var children = new Dictionary<int, List<ProcessSample>>();
            // PERF_PROC supplies parent PID and private resident bytes in the same snapshot.
            using (var query = new ManagementObjectSearcher("SELECT IDProcess,CreatingProcessID,Name,WorkingSetPrivate FROM Win32_PerfFormattedData_PerfProc_Process"))
            using (var rows = query.Get())
                foreach (ManagementObject row in rows)
                    using (row)
                    {
                        int id = Convert.ToInt32(row["IDProcess"], CultureInfo.InvariantCulture);
                        if (id == 0) continue;
                        var sample = new ProcessSample {
                            Id = id, Parent = Convert.ToInt32(row["CreatingProcessID"], CultureInfo.InvariantCulture),
                            Name = Convert.ToString(row["Name"], CultureInfo.InvariantCulture),
                            PrivateWorkingSet = row["WorkingSetPrivate"] == null ? -1 : Convert.ToInt64(row["WorkingSetPrivate"], CultureInfo.InvariantCulture)
                        };
                        samples.Add(id, sample);
                        List<ProcessSample> siblings;
                        if (!children.TryGetValue(sample.Parent, out siblings)) children.Add(sample.Parent, siblings = new List<ProcessSample>());
                        siblings.Add(sample);
                    }

            long total = 0;
            var counted = new HashSet<int>();
            // Count only the manager itself, never its browser children or ephemeral CLI helpers.
            if (managerPid != 0)
            {
                ProcessSample manager;
                if (!samples.TryGetValue(managerPid, out manager) || manager.PrivateWorkingSet < 0) return null;
                total += manager.PrivateWorkingSet;
                counted.Add(managerPid);
            }
            var pending = new Stack<ProcessSample>();
            foreach (int pid in appRoots)
            {
                ProcessSample root;
                if (!samples.TryGetValue(pid, out root)) return null;
                pending.Push(root);
            }
            while (pending.Count != 0)
            {
                ProcessSample process = pending.Pop();
                if (!counted.Add(process.Id)) continue;
                if (process.PrivateWorkingSet < 0) return null;
                total += process.PrivateWorkingSet;
                List<ProcessSample> descendants;
                if (children.TryGetValue(process.Id, out descendants))
                    foreach (var child in descendants)
                        if (!External(child.Name)) pending.Push(child);
            }
            return total > 0 ? (long?)total : null;
        }
        catch (ManagementException) { return null; }
        catch (System.Runtime.InteropServices.COMException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    private static bool External(string name)
    {
        // PerfProc suffixes duplicate executable names with #<n> and may retain .exe.
        int suffix = name.IndexOf('#');
        if (suffix >= 0) name = name.Substring(0, suffix);
        if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
        switch (name.ToLowerInvariant())
        {
            case "chrome": case "chromium": case "msedge": case "firefox": case "brave": case "opera": case "vivaldi": case "iexplore":
                return true;
            default: return false;
        }
    }
}
