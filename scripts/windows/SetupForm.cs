using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class SetupForm : Form
{
    private readonly SetupEngine engine;
    private readonly bool hasPayload;
    private readonly Label heading = new Label(), summary = new Label(), result = new Label();
    private readonly TextBox dataRoot = new TextBox();
    private readonly Button browse = new Button(), action = new Button(), close = new Button();
    private readonly ComboBox modes = new ComboBox(), operations = new ComboBox(), stopOptions = new ComboBox();
    private readonly CheckBox purge = new CheckBox();
    private readonly ProgressBar progress = new ProgressBar();
    private readonly TableLayoutPanel body = new TableLayoutPanel();
    private readonly Label modeLabel, operationLabel, stopLabel;
    private SetupRecord installed;
    private bool working;

    internal SetupForm(SetupEngine engine, bool hasPayload)
    {
        this.engine = engine;
        this.hasPayload = hasPayload;
        Text = SetupEngine.DisplayName + " 安装程序";
        Font = SystemFonts.MessageBoxFont;
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(555, 330);
        MinimumSize = new Size(520, 355);
        MinimizeBox = false;
        MaximizeBox = false;
        ShowIcon = false;
        body.Padding = new Padding(20, 16, 20, 12);
        body.ColumnCount = 1;
        body.Dock = DockStyle.Fill;
        body.AutoScroll = true;
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        Controls.Add(body);

        heading.Font = new Font(Font.FontFamily, 17, FontStyle.Bold);
        heading.AutoSize = true;
        heading.Margin = new Padding(0, 0, 0, 4);
        AddRow(heading);
        summary.AutoSize = true;
        summary.Margin = new Padding(0, 0, 0, 14);
        AddRow(summary);

        LabelFor("&数据位置", dataRoot);
        var rootRow = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Dock = DockStyle.Top, Margin = Padding.Empty };
        rootRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        rootRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        dataRoot.AccessibleName = "数据位置";
        dataRoot.Margin = new Padding(0, 5, 8, 0);
        dataRoot.Dock = DockStyle.Fill;
        browse.Text = "浏览…";
        browse.AutoSize = true;
        browse.Margin = Padding.Empty;
        browse.Click += delegate
        {
            using (var dialog = new FolderBrowserDialog { Description = "选择产品数据所在的目录", SelectedPath = dataRoot.Text })
                if (dialog.ShowDialog(this) == DialogResult.OK) dataRoot.Text = dialog.SelectedPath;
        };
        rootRow.Controls.Add(dataRoot, 0, 0);
        rootRow.Controls.Add(browse, 1, 0);
        AddRow(rootRow);

        modeLabel = LabelFor("安装环境", modes);
        AddCombo(modes, "公司环境（黄区）", "家庭测试（黄区和红区）");
        operationLabel = LabelFor("维护操作", operations);
        AddCombo(operations);
        operations.SelectedIndexChanged += delegate { UpdateControls(); };
        stopLabel = LabelFor("有任务正在运行时", stopOptions);
        AddCombo(stopOptions, "不执行维护，保留正在运行的任务", "等待在途任务完成后继续", "强制停止并中断在途任务");
        purge.Text = "同时清理本产品拥有的数据（保留工作目录、外部资料和 OMP 历史）";
        purge.AutoSize = true;
        purge.Margin = new Padding(0, 9, 0, 0);
        AddRow(purge);

        progress.Style = ProgressBarStyle.Marquee;
        progress.Dock = DockStyle.Top;
        progress.Height = 9;
        progress.Margin = new Padding(0, 13, 0, 0);
        AddRow(progress);
        result.AutoSize = true;
        result.UseMnemonic = false;
        result.Margin = new Padding(0, 10, 0, 0);
        AddRow(result);
        AddRow(new Panel { Height = 8, Margin = Padding.Empty }, SizeType.Percent);

        var buttons = new TableLayoutPanel { ColumnCount = 3, AutoSize = true, Dock = DockStyle.Top, Margin = Padding.Empty };
        buttons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        buttons.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        buttons.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var licenses = new LinkLabel { Text = "第三方许可", AutoSize = true, Anchor = AnchorStyles.Left, Margin = Padding.Empty };
        licenses.LinkClicked += delegate { ShowLicenses(); };
        action.AutoSize = close.AutoSize = true;
        action.MinimumSize = close.MinimumSize = new Size(90, 30);
        action.Click += Run;
        close.Text = "关闭";
        close.Click += delegate { Close(); };
        CancelButton = close;
        AcceptButton = action;
        buttons.Controls.Add(licenses, 0, 0);
        buttons.Controls.Add(action, 1, 0);
        buttons.Controls.Add(close, 2, 0);
        AddRow(buttons);
        FormClosing += delegate(object sender, FormClosingEventArgs args) { if (working && args.CloseReason == CloseReason.UserClosing) args.Cancel = true; };
        SizeChanged += delegate { summary.MaximumSize = result.MaximumSize = new Size(Math.Max(390, ClientSize.Width - 65), 0); };
        summary.MaximumSize = result.MaximumSize = new Size(ClientSize.Width - 65, 0);
        RefreshInstallation();
    }

    private void AddRow(Control control, SizeType size = SizeType.AutoSize)
    {
        var row = body.RowCount++;
        body.RowStyles.Add(new RowStyle(size, size == SizeType.Percent ? 100 : 0));
        body.Controls.Add(control, 0, row);
    }

    private Label LabelFor(string text, Control control)
    {
        var label = new Label { Text = text, AutoSize = true, Margin = new Padding(0, 8, 0, 3) };
        AddRow(label);
        control.AccessibleName = text;
        return label;
    }

    private void AddCombo(ComboBox control, params string[] values)
    {
        control.DropDownStyle = ComboBoxStyle.DropDownList;
        control.Dock = DockStyle.Top;
        control.Margin = Padding.Empty;
        control.Items.AddRange(values);
        if (values.Length != 0) control.SelectedIndex = 0;
        AddRow(control);
    }

    private void RefreshInstallation()
    {
        installed = engine.ReadInstallation();
        operations.Items.Clear();
        if (installed != null)
        {
            heading.Text = "维护 " + SetupEngine.DisplayName;
            summary.Text = "已安装 " + installed.version + (hasPayload ? "，本离线包 " + SetupBuild.Version + "。" : "。");
            dataRoot.Text = installed.root;
            if (ClientSize.Height < 410) ClientSize = new Size(ClientSize.Width, 410);
            if (hasPayload) operations.Items.Add(installed.version == SetupBuild.Version ? "修复当前安装" : "升级到 " + SetupBuild.Version);
            operations.Items.Add("卸载");
            operations.SelectedIndex = 0;
        }
        else
        {
            heading.Text = "安装 " + SetupEngine.DisplayName;
            summary.Text = hasPayload ? SetupBuild.Version + " · 仅当前用户 · 安装后自动启动并启用登录启动。" : "当前用户已无本产品的程序。";
            if (dataRoot.Text.Length == 0) dataRoot.Text = engine.DefaultDataRoot();
        }
        UpdateControls();
    }

    private void UpdateControls()
    {
        var maintenance = installed != null;
        var uninstall = IsUninstall();
        modeLabel.Visible = modes.Visible = SetupEngine.IsAIReq && !maintenance && hasPayload;
        operationLabel.Visible = operations.Visible = maintenance;
        stopLabel.Visible = stopOptions.Visible = maintenance;
        purge.Visible = uninstall;
        purge.Enabled = !working && uninstall && installed.dedicatedRoot;
        if (uninstall) purge.Text = installed.dedicatedRoot ? "同时清理本产品的数据（保留工作目录及外部资料）" : "安装前已有数据，不能自动清理";
        dataRoot.ReadOnly = maintenance || working || !hasPayload;
        browse.Visible = !maintenance && hasPayload;
        browse.Enabled = !working;
        modes.Enabled = operations.Enabled = stopOptions.Enabled = !working;
        action.Text = !maintenance ? "安装" : uninstall ? "卸载" : installed.version == SetupBuild.Version ? "修复" : "升级";
        var available = maintenance || hasPayload;
        action.Visible = available;
        action.Enabled = !working && available;
        close.Enabled = !working;
        progress.Visible = working;
    }

    private bool IsUninstall() { return installed != null && operations.SelectedIndex >= 0 && operations.SelectedIndex == operations.Items.Count - 1; }

    private async void Run(object sender, EventArgs args)
    {
        var uninstall = IsUninstall();
        var force = installed != null && stopOptions.SelectedIndex == 2;
        var purgeData = uninstall && purge.Enabled && purge.Checked;
        if ((uninstall || force) && MessageBox.Show(this,
            (uninstall ? (purgeData ? "卸载程序，并清理此产品拥有的数据？此操作不可恢复。\n" + installed.root : "卸载程序？数据将保留。") : "继续维护？") +
            (force ? "\n正在运行的任务会被中断。" : ""), Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        var request = new SetupRequest {
            Command = installed == null ? "install" : uninstall ? "uninstall" : installed.version == SetupBuild.Version ? "repair" : "upgrade",
            Root = dataRoot.Text,
            Mode = SetupEngine.IsAIReq && installed == null ? modes.SelectedIndex == 1 ? "home" : "company" : null,
            StopOption = installed == null ? null : force ? "--force" : stopOptions.SelectedIndex == 1 ? "--wait" : null,
            Purge = purgeData,
        };
        working = true;
        result.Text = "正在执行" + action.Text + "…";
        UpdateControls();
        var outcome = await Task.Run(delegate
        {
            try { return engine.Execute(request); }
            catch (Exception error) { return engine.Failure(request.Command, error); }
        });
        working = false;
        if (outcome.ok && uninstall) purge.Checked = false;
        try { RefreshInstallation(); }
        catch (Exception error) { outcome = engine.Failure("status", error); }
        result.Text = outcome.ok ? outcome.message : outcome.message + "\n诊断日志：" + outcome.diagnosticLog;
        UpdateControls();
        if (outcome.ok) close.Select();
    }

    private void ShowLicenses()
    {
        using (var window = new Form { Text = SetupEngine.DisplayName + " · 第三方许可", ClientSize = new Size(690, 470), StartPosition = FormStartPosition.CenterParent })
        {
            window.Controls.Add(new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
                Text = SetupEngine.Licenses(), AccessibleName = "第三方许可全文" });
            window.ShowDialog(this);
        }
    }
}
