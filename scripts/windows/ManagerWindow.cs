using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Instance = Manager.Instance;
using Result = Manager.Result;

internal sealed class ManagerTray : ApplicationContext
{
    private readonly Instance instance;
    private readonly SessionWindow dispatcher;
    private readonly NotifyIcon tray;
    private readonly Icon productIcon;
    private readonly ContextMenuStrip menu;
    private readonly ToolStripMenuItem redMenu, groupMenu;
    internal bool Home { get; private set; }
    private readonly System.Windows.Forms.Timer timer;
    private readonly RegisteredWaitHandle showRegistration, exitRegistration;
    private ManagerWindow window;
    private Result[] states;
    private bool refreshing, working, closing, editing;
    private long? familyMemory;
    private string feedback = "";

    internal ManagerTray(Instance instance, string title, EventWaitHandle show, EventWaitHandle exit)
    {
        this.instance = instance;
        dispatcher = new SessionWindow(title, EndSession);
        var handle = dispatcher.Handle;
        menu = new ContextMenuStrip();
        menu.Items.Add("打开管理窗口", null, (sender, args) => ShowWindow());
        menu.Items.Add(new ToolStripSeparator());
        var yellowMenu = new ToolStripMenuItem("黄区");
        redMenu = new ToolStripMenuItem("红区") { Available = false };
        groupMenu = new ToolStripMenuItem("整个部署") { Available = false };
        AddZoneMenu(yellowMenu.DropDownItems, "yellow", 0);
        AddZoneMenu(redMenu.DropDownItems, "red", 1);
        AddGroupMenu(groupMenu.DropDownItems);
        menu.Items.AddRange(new ToolStripItem[] { yellowMenu, redMenu, groupMenu });
        menu.Opening += async (sender, args) => await Refresh();
        productIcon = LoadProductIcon();
        tray = new NotifyIcon { Text = Manager.Name + " · 正在读取状态", Icon = productIcon, ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += (sender, args) => ShowWindow();
        showRegistration = ThreadPool.RegisterWaitForSingleObject(show, (state, timeout) => Post(ShowWindow), null, Timeout.Infinite, false);
        exitRegistration = ThreadPool.RegisterWaitForSingleObject(exit, (state, timeout) => Post(ExitThread), null, Timeout.Infinite, true);
        timer = new System.Windows.Forms.Timer { Interval = 30000, Enabled = true };
        timer.Tick += async (sender, args) => await Refresh();
        Post(async () => await Refresh());
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr handle);

    // 托盘以前用 SystemIcons.Application，看起来像没有本产品图标；改用构建时嵌入的品牌标记。
    private static Icon LoadProductIcon()
    {
        using (var stream = typeof(ManagerTray).Assembly.GetManifestResourceStream("AIReq.TrayIcon.png"))
        {
            // 兜底图标也要独占，托盘释放时才能无条件 Dispose，不影响 SystemIcons 的共享实例。
            if (stream == null) return (Icon)SystemIcons.Application.Clone();
            using (var source = new Bitmap(stream))
            using (var scaled = new Bitmap(source, new Size(32, 32)))
            {
                IntPtr handle = scaled.GetHicon();
                try { return (Icon)Icon.FromHandle(handle).Clone(); }
                finally { DestroyIcon(handle); }
            }
        }
    }

    private void AddZoneMenu(ToolStripItemCollection items, string zone, int index)
    {
        items.Add("打开网页", null, async (sender, args) => await OpenWeb(index));
        items.Add("启动", null, async (sender, args) => await Lifecycle("start", zone));
        items.Add("重启", null, async (sender, args) => await Lifecycle("restart", zone));
        items.Add("停止", null, async (sender, args) => await Lifecycle("stop", zone));
    }

    internal void AddGroupMenu(ToolStripItemCollection items)
    {
        items.Add("按已保存配置启动", null, async (sender, args) => await Lifecycle("start", null));
        items.Add("按已保存配置重启", null, async (sender, args) => await Lifecycle("restart", null));
        items.Add("停止所有区域", null, async (sender, args) => await Lifecycle("stop", null));
    }

    private void Post(Action action)
    {
        try { dispatcher.BeginInvoke(action); }
        catch (InvalidOperationException) { } // Dispatcher is closing during session termination.
    }

    internal void ShowWindow()
    {
        if (closing) return;
        if (window == null)
        {
            window = new ManagerWindow(this);
            window.FormClosed += (sender, args) => { window = null; timer.Interval = 30000; };
            window.Show();
        }
        if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
        window.Activate();
        timer.Interval = 5000;
        PaintWindow();
        var _ = Refresh();
    }

    private void PaintWindow()
    {
        if (window != null) window.UpdateState(states, feedback, working || editing, familyMemory);
    }

    private async Task Refresh()
    {
        if (refreshing || working || closing) return;
        refreshing = true;
        try
        {
            var snapshot = await Task.Run(() => instance.Invoke("status", null, null));
            if (closing) return;
            states = snapshot.Instances();
            Home = Manager.Text(snapshot.Value, "configuredMode") == "home";
            redMenu.Available = groupMenu.Available = states.Length == 2;
            // 公司模式尚未生效时保留旧红区的网页和停止入口，不允许按旧模式重新启动。
            redMenu.DropDownItems[1].Enabled = redMenu.DropDownItems[2].Enabled = Home;
            var live = states.Where(state => state.Running).ToArray();
            familyMemory = null;
            if (window != null && (live.Length == 2 || (live.Length == 0 && states.All(state => state.Code == 0 &&
                (Manager.Text(state.Value, "state") == "stopped" || Manager.Text(state.Value, "state") == "failed")))))
            {
                var pids = live.SelectMany(state => new[] { Manager.Field(state.Value, "supervisorPid"), Manager.Field(state.Value, "pid") }).ToArray();
                if (pids.All(pid => pid is int && (int)pid > 0))
                    familyMemory = await Task.Run(() => ManagerMemory.Read(pids.Cast<int>().ToArray(), instance.TrayPid()));
            }
            if (closing) return;
            var summary = string.Join("  ", states.Select(state => Manager.ZoneName(Manager.Text(state.Value, "zone")) + StateTitle(state)));
            tray.Text = Manager.Name + " · " + summary;
            PaintWindow();
        }
        finally { refreshing = false; }
    }

    private async Task Run(string activity, Func<Task<string>> operation)
    {
        if (working || editing || closing) return;
        working = true;
        feedback = activity;
        PaintWindow();
        try { feedback = await operation(); }
        catch (Exception error) { feedback = error.Message; }
        finally { working = false; }
        if (!closing)
        {
            PaintWindow();
            await Refresh();
        }
    }

    internal static string StateTitle(Result result)
    {
        if (result == null) return "正在读取状态";
        if (result.Code != 0) return "无法确认状态";
        switch (Manager.Text(result.Value, "state"))
        {
            case "starting": return "启动中";
            case "recovering": case "restarting": return "恢复中";
            case "draining": case "stopping": return "正在停止";
            case "failed": return "运行失败";
            default: return result.Running ? "运行中" : "已停止";
        }
    }

    internal static string ErrorText(Result result)
    {
        return string.IsNullOrWhiteSpace(result.Error) ? "操作失败（退出码 " + result.Code + "）。" : result.Error;
    }

    private async Task<Result> BusyOperation(string zone, params string[] command)
    {
        var result = await Task.Run(() => instance.Call(zone, command));
        var policy = closing ? null : PickStopPolicy(window, Manager.ZoneName(zone), result);
        return policy == null ? result : await Task.Run(() => instance.Call(zone, command.Concat(new[] { policy }).ToArray()));
    }

    internal static string PickStopPolicy(IWin32Window owner, string target, Result result)
    {
        string code = Manager.Text(Manager.Map(result.Value, "error"), "code");
        if (result.Code != 3 || (code != "tasks-active" && code != "worker-unresponsive")) return null;
        using (var dialog = new Form { Text = target + " · 有任务正在运行", StartPosition = FormStartPosition.CenterParent, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, ShowInTaskbar = false })
        {
            var layout = Ui.Stack();
            dialog.Controls.Add(layout);
            Ui.Add(layout, Ui.Label(ErrorText(result) + "\n等待会暂停接纳新任务；强制停止可能中断未完成的工作。", 460));
            var wait = Ui.Button("等待任务结束", () => { dialog.DialogResult = DialogResult.Yes; });
            var force = Ui.Button("强制停止", () => {
                if (MessageBox.Show(dialog, "立即中断正在进行的工作？", Manager.Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.OK)
                    dialog.DialogResult = DialogResult.No;
            });
            var cancel = Ui.Button("取消", () => { dialog.DialogResult = DialogResult.Cancel; });
            dialog.AcceptButton = wait;
            dialog.CancelButton = cancel;
            Ui.Add(layout, Ui.Actions(wait, force, cancel));
            var decision = dialog.ShowDialog(owner);
            return decision == DialogResult.Yes ? "--wait" : decision == DialogResult.No ? "--force" : null;
        }
    }

    internal Task Lifecycle(string verb, string zone)
    {
        return Run(verb == "start" ? "正在启动…" : verb == "stop" ? "正在停止…" : "正在重启…", () => ChangeLifecycle(verb, zone));
    }

    private async Task<string> ChangeLifecycle(string verb, string zone)
    {
        string target = zone == null ? "整个部署" : Manager.ZoneName(zone);
        var whole = await Task.Run(() => instance.Invoke(verb, zone, null));
        if (verb != "start")
        {
            var policy = closing ? null : PickStopPolicy(window, target, whole);
            if (policy != null) whole = await Task.Run(() => instance.Invoke(verb, zone, policy));
        }
        if (whole.Code == 0) return target + (verb == "start" ? "已启动。" : verb == "stop" ? "已停止。" : "已重启。");
        var each = Manager.Field(whole.Value, "instances") as IEnumerable;
        return each == null ? ErrorText(whole) : string.Join("\n", each.Cast<Dictionary<string, object>>().Select(item =>
            Manager.ZoneName(Manager.Text(item, "zone")) + "：" + (Manager.True(item, "ok")
                ? (Manager.True(item, "running") ? "运行中" : "已停止") : Manager.Text(Manager.Map(item, "error"), "message"))));
    }

    internal static string[] Addresses(Result state)
    {
        if (state == null || !state.Running) return new string[0];
        var items = Manager.Field(state.Value, "addresses") as IEnumerable;
        if (items == null || items is string) return new string[0];
        return items.OfType<string>().Where(address => {
            Uri uri;
            return Uri.TryCreate(address, UriKind.Absolute, out uri) && (uri.Scheme == "http" || uri.Scheme == "https");
        }).Distinct().OrderBy(address => !new Uri(address).IsLoopback).ToArray();
    }

    internal async Task OpenWeb(int index)
    {
        await Refresh();
        var addresses = Addresses(states == null || index >= states.Length ? null : states[index]);
        if (addresses.Length > 0) Open(addresses[0]);
        else
        {
            feedback = (index == 0 ? "黄区" : "红区") + "暂时没有可用地址，请检查运行状态。";
            ShowWindow();
        }
    }

    internal bool Open(string path)
    {
        try
        {
            using (Process.Start(new ProcessStartInfo(path) { UseShellExecute = true })) { }
            return true;
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            feedback = "无法打开：" + error.Message;
            ShowWindow();
            return false;
        }
    }

    internal bool Autostart()
    {
        try { return instance.AutostartEnabled(); }
        catch (UnauthorizedAccessException) { return false; }
    }

    internal void Autostart(bool enabled)
    {
        try
        {
            instance.SetAutostart(enabled);
            feedback = enabled ? "下次登录 Windows 时自动启动。" : "已禁用登录启动，当前后台不受影响。";
        }
        catch (Exception error) { feedback = "无法更改登录启动：" + error.Message; }
        PaintWindow();
    }

    internal void Data(string zone) { Open(Path.Combine(instance.Root, zone)); }

    internal Task Logs(string zone)
    {
        return Run("正在定位日志…", async () => {
            var result = await Task.Run(() => instance.Call(zone, "logs"));
            if (result.Code != 0) return ErrorText(result);
            string logs = Manager.Text(result.Value, "logs");
            if (string.IsNullOrEmpty(logs)) return "没有可用的日志路径。";
            return Open(logs) ? "日志位置：" + logs : feedback + "\n日志位置：" + logs;
        });
    }

    internal async Task Settings(string zone)
    {
        if (working || editing || closing) return;
        editing = true;
        var owner = window;
        PaintWindow();
        try
        {
            // 待切回公司时旧红区只保留运行管理入口，配置从有效的黄区入口读取。
            if (!Home) zone = "yellow";
            var result = await Task.Run(() => instance.Call(zone, "config", "show"));
            if (window != owner || closing || window == null) return;
            var path = Manager.Text(result.Value, "configPath");
            var configured = Manager.Map(result.Value, "configured");
            if (result.Code != 0 || configured == null)
            {
                feedback = ErrorText(result);
                if (File.Exists(path) && MessageBox.Show(window, feedback + "\n\n打开配置文件修正？", Manager.Name, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                    Open(path);
                return;
            }
            bool anyRunning = result.Running || (states != null && states.Any(state => state.Running));
            var revision = Manager.Text(result.Value, "configRevision");
            if (string.IsNullOrEmpty(revision)) { feedback = "无法取得配置版本，请检查业务程序版本后重新打开配置。"; return; }
            using (var form = new ManagerSettings(instance, zone, path, configured, Manager.Map(result.Value, "runtime"),
                revision, Manager.Text(result.Value, "mode"), anyRunning, Manager.True(result.Value, "pendingRestart")))
            {
                if (form.ShowDialog(window) != DialogResult.OK) return;
                feedback = form.Restart ? "配置已保存，已按新设置重启。" :
                    anyRunning ? "配置已保存。运行中的实例将在重启后使用新设置。" : "配置已保存，下次启动时生效。";
            }
        }
        finally
        {
            editing = false;
            PaintWindow();
        }
        await Refresh();
    }

    internal Task Export(string zone, string verb)
    {
        return Run(verb == "backup" ? "正在准备备份…" : "正在准备诊断…", async () => {
            string name = ManagerBuild.Product + "-" + zone + "-" + verb + "-" + DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
            string output;
            if (verb == "backup")
            {
                if (MessageBox.Show(window, "备份仅包含产品自身的持久数据，不含日志、缓存、外部项目、共享目录或 OMP 原生环境。请先停止应用。", Manager.Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK)
                    return "已取消备份。";
                using (var dialog = new FolderBrowserDialog { Description = "选择用于存放备份的目录。程序将在其中创建新的备份文件夹。" })
                {
                    if (dialog.ShowDialog(window) != DialogResult.OK) return "已取消备份。";
                    output = Path.Combine(dialog.SelectedPath, name);
                }
            }
            else
            {
                using (var dialog = new SaveFileDialog {
                    Title = "导出诊断", Filter = "JSON 文件 (*.json)|*.json",
                    AddExtension = true, DefaultExt = "json", FileName = name + ".json"
                })
                {
                    if (dialog.ShowDialog(window) != DialogResult.OK) return "已取消导出。";
                    output = dialog.FileName;
                }
            }
            var result = await Task.Run(() => instance.Call(zone, verb, "--output", output));
            return result.Code == 0 ? "已保存：" + output : ErrorText(result);
        });
    }

    internal Task Restore(string zone)
    {
        return Run("正在准备恢复…", async () => {
            using (var dialog = new FolderBrowserDialog { Description = "选择包含 manifest.json 的备份文件夹。", ShowNewFolderButton = false })
            {
                if (dialog.ShowDialog(window) != DialogResult.OK) return "已取消恢复。";
                if (MessageBox.Show(window, "恢复会替换本产品" + Manager.ZoneName(zone) + "的持久数据。外部目录和 OMP 原生环境不属于此备份。继续？", Manager.Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.OK)
                    return "已取消恢复。";
                var stopped = await BusyOperation(zone, "stop");
                if (stopped.Code != 0 || stopped.Running) return ErrorText(stopped);
                var result = await Task.Run(() => instance.Call(zone, "restore", "--input", dialog.SelectedPath, "--confirm"));
                if (result.Code != 0) return ErrorText(result);
                var recovery = Manager.Map(Manager.Map(result.Value, "maintenance"), "handoffRecovery");
                return recovery == null ? "恢复完成。" : await CheckHandoff(recovery);
            }
        });
    }

    internal Task CheckHandoff()
    {
        return Run("校对黄区的交接水位…", () => CheckHandoff(null));
    }

    private async Task<string> CheckHandoff(Dictionary<string, object> recovery)
    {
        using (var dialog = new Form {
            Text = "黄区 · 校对交接水位", Font = SystemFonts.MessageBoxFont,
            StartPosition = FormStartPosition.CenterParent, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, ShowInTaskbar = false
        })
        {
            var layout = Ui.Stack();
            dialog.Controls.Add(layout);
            var minimum = Manager.Text(recovery, "minimumSent");
            Ui.Add(layout, Ui.Label("请查阅实际发送记录和红区接收记录后填写。下一交接编号必须高于两端水位。" +
                (minimum.Length == 0 ? "" : "\n恢复前黄区发出编号至少为 " + minimum + "。"), 450));
            var labels = new[] { "黄区已发最高编号", "红区已收最高编号", "下一交接编号" };
            var values = labels.Select(label => new TextBox { Width = 190, AccessibleName = label }).ToArray();
            for (int i = 0; i < labels.Length; i++) Ui.Add(layout, Ui.Actions(Ui.Label(labels[i]), values[i]));
            var message = Ui.Label("", 450);
            Ui.Add(layout, message);
            var submit = Ui.Button("确认水位", () => {
                if (values.Any(value => { long number; return !long.TryParse(value.Text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out number); }))
                    message.Text = "请填写三个非负整数。";
                else dialog.DialogResult = DialogResult.OK;
            });
            var cancel = Ui.Button("稍后校对", () => { dialog.DialogResult = DialogResult.Cancel; });
            dialog.AcceptButton = submit;
            dialog.CancelButton = cancel;
            Ui.Add(layout, Ui.Actions(submit, cancel));
            if (dialog.ShowDialog(window) != DialogResult.OK)
                return recovery == null ? "未提交交接水位。" : "未校对水位；恢复后的黄区在确认前不会继续发送交接。";
            var result = await Task.Run(() => instance.Call("yellow", "restore", "--sent-watermark", values[0].Text.Trim(),
                "--received-watermark", values[1].Text.Trim(), "--next-sequence", values[2].Text.Trim()));
            return result.Code == 0 ? "交接水位已确认。" : ErrorText(result);
        }
    }

    private void EndSession()
    {
        // Only logoff/shutdown ends the service. Locking, minimizing and closing the window do not.
        var stop = Task.Run(() => instance.Invoke("stop", null, "--force"));
        ((IAsyncResult)stop).AsyncWaitHandle.WaitOne(3000);
    }

    protected override void ExitThreadCore()
    {
        closing = true;
        base.ExitThreadCore();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            closing = true;
            exitRegistration.Unregister(null);
            showRegistration.Unregister(null);
            timer.Dispose();
            tray.Visible = false;
            tray.Dispose();
            productIcon.Dispose();
            menu.Dispose();
            if (window != null) window.Dispose();
            dispatcher.Dispose();
        }
        base.Dispose(disposing);
    }

    private sealed class SessionWindow : Form
    {
        private readonly Action onEnd;
        internal SessionWindow(string title, Action onEnd) { Text = title; ShowInTaskbar = false; this.onEnd = onEnd; }
        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x16 && message.WParam != IntPtr.Zero) onEnd(); // WM_ENDSESSION
            base.WndProc(ref message);
        }
    }
}

internal sealed class ManagerWindow : Form
{
    private readonly ManagerTray actions;
    private readonly ComboBox zonePicker, address;
    private readonly Label status, details, handoff, feedback;
    private readonly Button open, start, stop, restart, watermarks, both;
    private readonly FlowLayoutPanel maintenance;
    private readonly CheckBox autostart;
    private Result[] states;
    private bool updating, working;
    private long? familyMemory;
    private int Selected { get { return zonePicker.SelectedIndex; } }
    private string Zone { get { return Selected == 1 ? "red" : "yellow"; } }

    internal ManagerWindow(ManagerTray actions)
    {
        this.actions = actions;
        Text = Manager.Name + " 管理";
        Font = SystemFonts.MessageBoxFont;
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(540, 408);
        ClientSize = new Size(552, 375);
        var stack = Ui.Stack();
        var scroll = new Panel { AutoScroll = true, Dock = DockStyle.Fill };
        Controls.Add(scroll);
        scroll.Controls.Add(stack);
        var heading = Ui.Label(Manager.Name);
        var titleFont = new Font(Font.FontFamily, 15, FontStyle.Bold);
        heading.Font = titleFont;
        FormClosed += (sender, args) => titleFont.Dispose();
        Ui.Add(stack, heading);
        status = Ui.Label("正在读取状态");
        zonePicker = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 120, AccessibleName = "管理区域" };
        zonePicker.Items.AddRange(new object[] { "黄区", "红区" });
        zonePicker.SelectedIndex = 0;
        zonePicker.SelectedIndexChanged += (sender, args) => Render();
        Ui.Add(stack, Ui.Actions(zonePicker, status));
        details = Ui.Label("", 490);
        Ui.Add(stack, details);
        handoff = Ui.Label("", 490);
        Ui.Add(stack, handoff);
        address = new ComboBox { Width = 344, DropDownStyle = ComboBoxStyle.DropDownList, AccessibleName = "本机和局域网访问地址" };
        open = Ui.Button("打开网页", () => { var entry = address.SelectedItem as Address; if (entry != null) actions.Open(entry.Url); });
        Ui.Add(stack, Ui.Actions(address, open));
        start = Ui.Button("启动", async () => await actions.Lifecycle("start", Zone));
        stop = Ui.Button("停止", async () => await actions.Lifecycle("stop", Zone));
        restart = Ui.Button("重启", async () => await actions.Lifecycle("restart", Zone));
        var dual = new ContextMenuStrip();
        actions.AddGroupMenu(dual.Items);
        both = Ui.Button("管理整个部署…", () => dual.Show(both, new Point(0, both.Height)));
        FormClosed += (sender, args) => dual.Dispose();
        Ui.Add(stack, Ui.Actions(start, stop, restart, both));
        autostart = new CheckBox { Text = "登录 Windows 时启动", AutoSize = true };
        autostart.CheckedChanged += (sender, args) => { if (!updating) actions.Autostart(autostart.Checked); };
        Ui.Add(stack, autostart);
        Ui.Add(stack, Ui.Label("配置与维护"));
        maintenance = Ui.Actions(Ui.Button("配置…", async () => await actions.Settings(Zone)), Ui.Button("日志", async () => await actions.Logs(Zone)),
            Ui.Button("数据目录", () => actions.Data(Zone)), Ui.Button("备份…", async () => await actions.Export(Zone, "backup")),
            Ui.Button("恢复…", async () => await actions.Restore(Zone)), Ui.Button("导出诊断…", async () => await actions.Export(Zone, "doctor")));
        Ui.Add(stack, maintenance);
        watermarks = Ui.Button("校对恢复交接水位…", async () => await actions.CheckHandoff());
        Ui.Add(stack, watermarks);
        feedback = Ui.Label("", 490);
        Ui.Add(stack, feedback);
        Render();
    }

    internal void UpdateState(Result[] states, string message, bool working, long? familyMemory)
    {
        this.states = states;
        this.working = working;
        this.familyMemory = familyMemory;
        feedback.Text = message;
        Render();
    }

    private sealed class Address
    {
        internal readonly string Url;
        internal Address(string url) { Url = url; }
        public override string ToString() { return (new Uri(Url).IsLoopback ? "本机  " : "局域网  ") + Url; }
    }

    private void Render()
    {
        bool dual = states != null && states.Length == 2;
        zonePicker.Visible = both.Visible = dual;
        if (!dual && Selected != 0) { zonePicker.SelectedIndex = 0; return; }
        var state = states == null ? null : states[Selected];
        var value = state == null ? null : state.Value;
        var running = state != null && state.Running;
        var runtime = Manager.Map(value, "runtime");
        string version = Manager.Text(value, "version");
        if (string.IsNullOrEmpty(version)) version = ManagerBuild.Version;
        var live = states == null ? null : states.Where(item => item.Running).ToArray();
        var memory = live == null || live.Length != 1 ? (object)familyMemory : Manager.Field(live[0].Value, "memoryBytes");
        if (states != null && states.Any(item => item.Code != 0 || (!item.Running && Manager.Field(item.Value, "supervisorPid") != null))) memory = null;
        var uptime = Manager.Field(value, "uptimeMs");
        string used = memory is IConvertible && Convert.ToDouble(memory, CultureInfo.InvariantCulture) > 0
            ? (Convert.ToDouble(memory, CultureInfo.InvariantCulture) / (1024 * 1024)).ToString("N1") + " MiB" : "不可用";
        string elapsed = running && uptime is IConvertible ? TimeSpan.FromMilliseconds(Convert.ToDouble(uptime, CultureInfo.InvariantCulture)).ToString(@"d\.hh\:mm\:ss") : "—";
        status.Text = Manager.ZoneName(Zone) + " · " + ManagerTray.StateTitle(state);
        if (dual)
        {
            int other = 1 - Selected;
            status.Text += "    |    " + (other == 1 ? "红区" : "黄区") + " · " + ManagerTray.StateTitle(states[other]);
        }
        var failure = Manager.Field(value, "lastFailure");
        var error = state == null ? "" : state.Error;
        if (string.IsNullOrEmpty(error) && failure is Dictionary<string, object>) error = Describe((Dictionary<string, object>)failure, "message", "reason", "code");
        if (string.IsNullOrEmpty(error) && failure is string) error = (string)failure;
        details.Text = "版本 " + version + "    运行时长 " + elapsed + "    应用内存 " + used + (string.IsNullOrEmpty(error) ? "" : "\n" + error);
        if (states != null && states.Any(item => item.Running && Manager.Text(item.Value, "mode") != (actions.Home ? "home" : "company")))
            details.Text += "\n已保存" + (actions.Home ? "家庭双区" : "公司黄区") + "配置，需重启整个部署后生效。";
        // 停机时没有实时运行值，云龙模式回退到只读读取的已保存配置；交接沿用持久保存的最近本区结果。
        string cloud = Manager.Text(runtime, "cloud");
        if (string.IsNullOrEmpty(cloud)) cloud = Manager.Text(value, "configuredCloud");
        string transfer = HandoffDescription(Manager.Map(value, "handoff"));
        handoff.Text = "云龙 " + (cloud == "real" ? "正式" : cloud == "mock" ? "离线" : cloud == "disabled" ? "禁用" : "—") +
            "    最近交接 " + (string.IsNullOrEmpty(transfer) ? "暂无已报告状态" : transfer);
        string previous = (address.SelectedItem as Address) == null ? null : ((Address)address.SelectedItem).Url;
        var listed = ManagerTray.Addresses(state);
        if (!listed.SequenceEqual(address.Items.OfType<Address>().Select(item => item.Url)))
        {
            address.Items.Clear();
            foreach (var url in listed) address.Items.Add(new Address(url));
            int previousIndex = Array.IndexOf(listed, previous);
            if (listed.Length > 0) address.SelectedIndex = previousIndex < 0 ? 0 : previousIndex;
        }
        address.Enabled = listed.Length > 0;
        open.Enabled = listed.Length > 0;
        bool supervised = Manager.Field(value, "supervisorPid") != null;
        bool available = Zone == "yellow" || actions.Home;
        start.Enabled = !working && available && !running && !supervised;
        stop.Enabled = !working && (running || supervised);
        restart.Enabled = !working && available && running;
        both.Enabled = !working;
        maintenance.Enabled = !working;
        watermarks.Visible = Zone == "yellow";
        watermarks.Enabled = !working && !running;
        updating = true;
        autostart.Checked = actions.Autostart();
        updating = false;
    }

    private static string HandoffDescription(Dictionary<string, object> data)
    {
        if (data == null) return "";
        string state = Manager.Text(data, "status");
        switch (state)
        {
            case "idle": state = "尚未交接"; break;
            case "pending": state = "待处理"; break;
            case "submitted": state = "已提交"; break;
            case "confirmed": state = "发送已确认"; break;
            case "failed": state = "最近失败"; break;
            case "unknown": state = "结果未知"; break;
            case "accepted": state = "已接纳，待投递"; break;
            case "landed": state = "已落地"; break;
        }
        var sequence = Manager.Text(data, "sequence");
        var count = Manager.Text(data, "documentCount");
        var lines = new List<string>();
        var accepted = Manager.Text(data, "acceptedSequence");
        // 失败的包不推进接纳水位，项目投递与正文冲突也不是整包接收失败。
        if (accepted.Length > 0)
            lines.Add("最后接纳 #" + accepted + "  " + HandoffTime(data, "acceptedAt"));
        bool same = accepted.Length > 0 && Manager.Text(data, "status") != "failed" && sequence == accepted;
        lines.Add(string.Join(" · ", new[] { state, same || sequence.Length == 0 ? "" : "#" + sequence,
            same ? "" : HandoffTime(data, "updatedAt"), count.Length == 0 ? "" : count + " 份文档", Manager.Text(data, "reason") }
            .Where(part => part.Length > 0)));
        var conflicts = Manager.Field(data, "basisConflicts") as IEnumerable;
        if (conflicts != null)
            foreach (var conflict in conflicts.OfType<Dictionary<string, object>>())
                lines.Add("正式依据冲突：" + Manager.Text(conflict, "projectId") + " / " + Manager.Text(conflict, "irId") +
                    "，保留第 " + Manager.Text(conflict, "acceptedVersion") + " 版，收到第 " + Manager.Text(conflict, "incomingVersion") + " 版。");
        var pending = Manager.Field(data, "pendingProjects") as IEnumerable;
        var reasons = Manager.Map(data, "pendingProjectReasons");
        if (pending != null)
            foreach (string project in pending.OfType<string>())
                lines.Add("待投递：" + project + "  " + Manager.Text(reasons, project));
        return string.Join("\n", lines);
    }

    private static string HandoffTime(Dictionary<string, object> data, string key)
    {
        long time;
        return long.TryParse(Manager.Text(data, key), out time)
            ? new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(time).ToLocalTime().ToString("g") : "";
    }

    private static string Describe(Dictionary<string, object> data, params string[] keys)
    {
        return string.Join(" · ", keys.Select(key => Manager.Text(data, key)).Where(text => !string.IsNullOrEmpty(text)).Distinct());
    }
}

internal sealed class ManagerSettings : Form
{
    private readonly Instance instance;
    private readonly string revision;
    private readonly bool initialHome;
    private readonly ComboBox mode;
    private readonly Dictionary<string, object> configured;
    private readonly Dictionary<string, object> runtime;
    private readonly TableLayoutPanel fields;
    private readonly List<Action<Dictionary<string, object>>> apply = new List<Action<Dictionary<string, object>>>();
    private readonly Label feedback;
    private readonly Button save, saveRestart, cancel;
    internal bool Restart { get; private set; }

    internal ManagerSettings(Instance instance, string zone, string path, Dictionary<string, object> configured, Dictionary<string, object> runtime,
        string revision, string runtimeMode, bool anyRunning, bool pendingRestart)
    {
        this.instance = instance;
        this.revision = revision;
        initialHome = Manager.Text(configured, "mode") == "home";
        this.configured = configured;
        this.runtime = runtime;
        Text = Manager.Name + " " + Manager.ZoneName(zone) + "配置";
        Font = SystemFonts.MessageBoxFont;
        StartPosition = FormStartPosition.CenterParent;
        MinimumSize = new Size(620, 450);
        ClientSize = new Size(642, 555);
        var body = new Panel { AutoScroll = true, Dock = DockStyle.Fill };
        fields = new TableLayoutPanel { ColumnCount = 3, Dock = DockStyle.Top, AutoSize = true, Width = 590 };
        fields.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 140));
        fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 53));
        fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 47));
        var content = Ui.Stack();
        body.Controls.Add(content);
        Ui.Add(content, Ui.Label(path, 580));
        Ui.Add(content, Ui.Label(pendingRestart ? "有已保存的设置尚未生效。请重启应用。" : "空白表示使用部署默认值。保存不会更改正在运行的配置。", 580));
        Ui.Add(content, fields);
        Row(Ui.Label("设置"), Ui.Label("待生效配置"), Ui.Label("当前运行值"));
        mode = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Top, AccessibleName = "部署区域" };
        mode.Items.AddRange(new object[] { "公司环境 · 黄区", "家庭测试 · 黄区和红区" });
        mode.SelectedIndex = initialHome ? 1 : 0;
        Row(Ui.Label("部署区域"), mode, Ui.Label(runtime == null ? "—" :
            (runtimeMode == "home" ? "家庭测试 · " : "公司环境 · ") + Manager.ZoneName(zone)));
        Input("黄区端口", "apiPort", zone == "yellow" ? "port" : null, true);
        Input("黄区工作目录", "workspace", zone == "yellow" ? "workspace" : null, false);
        var redPort = Input("红区端口", "redApiPort", zone == "red" ? "port" : null, true);
        var redWorkspace = Input("红区工作目录", "redWorkspace", zone == "red" ? "workspace" : null, false);
        Input("监听地址", "host", "host", false);
        Input("OMP Profile", "profile", "profile", false);
        Choice("桌面与浏览器", "computer", RenderBool(Manager.Field(runtime, "computer")));
        var cloud = Choice("正式云龙", "useClouddragon", zone == "red" ? "—" :
            Manager.Text(runtime, "cloud") == "real" ? "启用" : Manager.Text(runtime, "cloud") == "disabled" ? "禁用" :
            Manager.Text(runtime, "cloud") == "mock" ? "离线" : "—");
        var exchange = Input("交接目录", "exchange", "exchange", false);
        var consequence = Ui.Label("", 580);
        Ui.Add(content, consequence);
        string companyExchange = initialHome ? "" : exchange.Text, homeExchange = initialHome ? exchange.Text : "";
        Action updateMode = () => {
            bool home = mode.SelectedIndex == 1;
            redPort.Enabled = redWorkspace.Enabled = home;
            cloud.Enabled = !home;
            consequence.Text = home
                ? "家庭模式使用内置离线云龙和本地交接目录。两区端口和工作目录必须独立。"
                : "公司模式只启动黄区，默认使用正式云龙和公司单向传输工具。";
            if (home != initialHome) consequence.Text += "\n切换后使用新环境的交接目录，留空使用默认值。原目录和业务数据不会删除。";
        };
        mode.SelectedIndexChanged += (sender, args) => {
            if (mode.SelectedIndex == 1) { companyExchange = exchange.Text; exchange.Text = homeExchange; }
            else { homeExchange = exchange.Text; exchange.Text = companyExchange; }
            updateMode();
        };
        updateMode();
        Input("追加管理员", "appendAdmins", "appendAdmins", false, true);
        feedback = Ui.Label("", 580);
        feedback.Dock = DockStyle.Bottom;
        feedback.Padding = new Padding(12, 4, 12, 4);
        save = Ui.Button("保存", async () => await Save(false));
        saveRestart = Ui.Button("保存并重启", async () => await Save(true));
        saveRestart.Enabled = anyRunning;
        cancel = Ui.Button("取消", () => { DialogResult = DialogResult.Cancel; });
        var footer = Ui.Actions(save, saveRestart, cancel);
        footer.Dock = DockStyle.Bottom;
        footer.Padding = new Padding(12, 6, 12, 10);
        Controls.Add(body);
        Controls.Add(feedback);
        Controls.Add(footer);
        AcceptButton = save;
        CancelButton = cancel;
        FormClosing += (sender, args) => { if (!cancel.Enabled) args.Cancel = true; };
    }

    private void Row(Control a, Control b, Control c)
    {
        int row = fields.RowCount++;
        fields.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        fields.Controls.Add(a, 0, row);
        fields.Controls.Add(b, 1, row);
        fields.Controls.Add(c, 2, row);
    }

    private static string RenderBool(object value) { return object.Equals(value, true) ? "启用" : object.Equals(value, false) ? "禁用" : "—"; }
    private static string RenderField(object value)
    {
        var items = value as IEnumerable;
        return items != null && !(value is string) ? string.Join(", ", items.Cast<object>()) : Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    private TextBox Input(string title, string key, string actualKey, bool number, bool list = false)
    {
        var initial = RenderField(Manager.Field(configured, key));
        var input = new TextBox { Text = initial, Dock = DockStyle.Top, AccessibleName = title };
        var actual = actualKey == null ? "" : RenderField(Manager.Field(runtime, actualKey));
        var label = new TextBox { Text = string.IsNullOrEmpty(actual) ? "—" : actual, ReadOnly = true, Dock = DockStyle.Top, AccessibleName = title + "当前运行值" };
        Row(Ui.Label(title), input, label);
        apply.Add(data => {
            if (!input.Enabled) return;
            var text = input.Text.Trim();
            if (text == initial) return;
            if (string.IsNullOrEmpty(text)) data.Remove(key);
            else if (number)
            {
                int numeric;
                if (!int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out numeric))
                    throw new ArgumentException(title + "必须是整数。");
                data[key] = numeric;
            }
            else if (list) data[key] = text.Split(new[] { ',', '，', ' ', ';', '；' }, StringSplitOptions.RemoveEmptyEntries);
            else data[key] = text;
        });
        return input;
    }

    private ComboBox Choice(string title, string key, string actual)
    {
        var input = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Top, AccessibleName = title };
        input.Items.AddRange(new object[] { "默认", "启用", "禁用" });
        int initial = object.Equals(Manager.Field(configured, key), true) ? 1 : object.Equals(Manager.Field(configured, key), false) ? 2 : 0;
        input.SelectedIndex = initial;
        Row(Ui.Label(title), input, Ui.Label(actual));
        apply.Add(data => {
            if (input.SelectedIndex == initial) return;
            if (input.SelectedIndex == 0) data.Remove(key);
            else data[key] = input.SelectedIndex == 1;
        });
        return input;
    }

    private Dictionary<string, object> Candidate()
    {
        var data = new Dictionary<string, object>(configured);
        foreach (var change in apply) change(data);
        bool home = mode.SelectedIndex == 1;
        if (home != initialHome)
        {
            data["mode"] = home ? "home" : "company";
            data["zone"] = "yellow";
            if (home) data.Remove("useClouddragon");
            else { data.Remove("redApiPort"); data.Remove("redWorkspace"); }
        }
        return data;
    }

    private async Task Save(bool restart)
    {
        bool originalRestart = saveRestart.Enabled;
        Dictionary<string, object> data;
        try { data = Candidate(); }
        catch (ArgumentException error) { feedback.Text = error.Message; return; }
        bool home = mode.SelectedIndex == 1;
        if (home != initialHome)
        {
            string impact = home
                ? "切换到家庭双区后使用离线云龙和本地目录交接，移除正式云龙开关。"
                : "切换到公司黄区后不再启动红区，移除红区端口和工作目录设置，交接改用公司单向传输工具。";
            impact += "\n不会删除原目录或业务数据。" + (restart ? "现在停止原实例并按新模式启动？" : "仅保存配置，不改变正在运行的实例？");
            if (MessageBox.Show(this, impact, "确认切换部署区域", MessageBoxButtons.OKCancel,
                MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
        }
        string candidate = Path.Combine(Path.GetTempPath(), ManagerBuild.Product + "-config-" + Guid.NewGuid().ToString("N") + ".yaml");
        save.Enabled = saveRestart.Enabled = cancel.Enabled = fields.Enabled = false;
        feedback.Text = restart ? "正在校验、保存并重启…" : "正在校验并保存…";
        Result result;
        try
        {
            using (var file = new StreamWriter(new FileStream(candidate, FileMode.CreateNew, FileAccess.Write, FileShare.None), new System.Text.UTF8Encoding(false)))
                file.Write(Manager.Encode(data));
            // 整表来自打开窗口时的快照，重试也必须沿用同一基线，由业务端持锁检查后再写入。
            var command = new[] { "config", "save", "--file", candidate, "--expected-revision", revision };
            if (restart) command = command.Concat(new[] { "--restart" }).ToArray();
            result = await Task.Run(() => instance.Call("yellow", command));
            if (restart)
            {
                string target = "整个部署";
                string policy = ManagerTray.PickStopPolicy(this, target, result);
                if (policy != null)
                {
                    feedback.Text = policy == "--wait" ? "正在等待任务结束并重启…" : "正在停止任务并重启…";
                    result = await Task.Run(() => instance.Call("yellow", command.Concat(new[] { policy }).ToArray()));
                }
            }
            if (result.Code != 0)
            {
                feedback.Text = ManagerTray.ErrorText(result);
                string code = Manager.Text(Manager.Map(result.Value, "error"), "code");
                if (code == "config-changed")
                    feedback.Text += "\n请先记下未保存的修改，关闭并重新打开配置，核对最新值后再保存。";
                if (code == "config-rollback-failed")
                    feedback.Text += "\n原运行状态未完全恢复。请关闭配置窗口查看当前状态并导出诊断，再决定是否重试。";
            }
        }
        catch (Exception error) { feedback.Text = error.Message; return; }
        finally
        {
            try { File.Delete(candidate); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            save.Enabled = cancel.Enabled = fields.Enabled = true;
            saveRestart.Enabled = originalRestart;
        }
        if (result.Code == 0)
        {
            Restart = restart;
            DialogResult = DialogResult.OK;
        }
    }
}

internal static class Ui
{
    internal static TableLayoutPanel Stack()
    {
        var panel = new TableLayoutPanel { ColumnCount = 1, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Dock = DockStyle.Top, Padding = new Padding(16, 12, 16, 12) };
        panel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        return panel;
    }
    internal static void Add(TableLayoutPanel panel, Control control)
    {
        int row = panel.RowCount++;
        panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        panel.Controls.Add(control, 0, row);
    }
    internal static Label Label(string value, int maxWidth = 0)
    {
        return new Label { Text = value, AutoSize = true, MaximumSize = new Size(maxWidth, 0), Margin = new Padding(3, 5, 3, 5) };
    }
    internal static Button Button(string text, Action click)
    {
        var button = new Button { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, MinimumSize = new Size(74, 27), UseVisualStyleBackColor = true };
        button.Click += (sender, args) => click();
        return button;
    }
    internal static FlowLayoutPanel Actions(params Control[] items)
    {
        var row = new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, WrapContents = false, Margin = Padding.Empty };
        row.Controls.AddRange(items);
        return row;
    }
}
