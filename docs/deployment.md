# AIReq 离线部署

[Windows 安装与管理](#windows-安装与管理) · [Linux 红区部署](#linux-红区部署) · [配置与家庭双区](configuration.md) · [备份与诊断](operations.md) · [未验证范围](../README.md#状态与未验证范围)

## Windows 安装与管理

Windows 只发布当前用户离线安装 EXE，不要求管理员权限，不需要预装 Bun、Node.js、OMP TUI 或联网安装依赖。安装程序提供图形界面和无人值守命令行；同一套操作覆盖安装、升级、修复、卸载、状态、验证和许可查看。

图形安装选择公司环境或家庭测试并确认数据位置。安装后立即启动并在当前用户桌面后台运行，有默认端口和工作目录，不需要手写配置。模型探测失败时明确提示，不阻止查看已有本地材料和团队历史。

### 命令行安装与维护

安装程序默认文件名为 `aireq-<版本>-windows-x64-setup.exe`（见[构建与发布](../README.md#构建与发布)）。无参数运行打开图形界面；带命令运行时向标准输出打印 JSON，不弹窗、不等待交互输入。

```powershell
# 首次安装：以下两条二选一，默认 company；--root 可省略
.\aireq-0.1.2-windows-x64-setup.exe install --root "C:\AIReq 数据"
.\aireq-0.1.2-windows-x64-setup.exe install --root "C:\AIReq 家庭数据" --mode home
# 查询、验证离线载荷与 SDK、查看许可
.\aireq-0.1.2-windows-x64-setup.exe status
.\aireq-0.1.2-windows-x64-setup.exe verify
.\aireq-0.1.2-windows-x64-setup.exe licenses
# 维护操作示例，按需选一条，不要顺序执行（可加 --root <已登记根>；--wait / --force 仅用于 upgrade、repair、uninstall 且互斥）
.\aireq-0.1.2-windows-x64-setup.exe upgrade --wait
.\aireq-0.1.2-windows-x64-setup.exe repair
.\aireq-0.1.2-windows-x64-setup.exe uninstall
.\aireq-0.1.2-windows-x64-setup.exe uninstall --purge-data
```

- 命令形状：`install [--root <绝对路径>] [--mode company|home] | upgrade | repair | uninstall [--purge-data] | status | verify | licenses | --help`。`--mode` 仅首次安装接受；维护命令的 `--root` 只用于核对已登记的数据根，不能改换位置。
- 程序安装到 `%LOCALAPPDATA%\Programs\aireq\app`，内含 `aireq.exe`、`aireq-manager.exe` 和安装登记。数据根按[产品根规则](configuration.md#产品根与环境变量)选择，不能是卷根、用户主目录、程序目录、OMP 原生目录或其子目录，也不能经过目录链接。
- 首次安装先执行内嵌载荷与真实 OMP SDK 自检，启动后台并确认全部实例就绪后，再登记开始菜单快捷方式、当前用户系统卸载入口和登录启动项。安装登记与快捷方式显示 `AIReq`。
- 若启动中途失败且已有新任务，安装程序不会为回退强制中断它们。状态 `incomplete-installation` 表示保留了可恢复的安装，尚未就绪；等任务结束后用同版安装包执行 `repair` 或 `uninstall`。
- 退出码：`0` 完成；`2` 输入参数错误；`3` 忙或冲突（已安装、版本规则不符、根冲突、数据格式冲突、已有维护占用、非产品独占根等）；`1` 执行失败，包括校验失败或回退失败。JSON 包含 `ok`、`command`、`product`、`version`、`code`、`message`、`installed`、`installedVersion`、`root`、`mode`、`programDir`、`diagnosticLog` 和适用时的 `details`。图形界面的环境选择、数据位置、修复／升级／卸载、停止策略与清理选项调用同一实现；失败信息显示诊断日志路径。
- Windows PowerShell 5.1 解析 JSON 注意事项：安装程序、管理程序与业务 CLI 的 JSON 输出为 UTF-8；直接管道给 `ConvertFrom-Json` 可能按控制台默认代码页解码，使中文错误信息乱码。调用前先设 `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`，或用保留原始字节的重定向写入文件后以 `Get-Content -Raw -Encoding UTF8` 读取再解析；命令结果以进程退出码（`$LASTEXITCODE`）为准，`--json` 不改变退出码约定。
- 安装命令发现已安装会提示维护命令，不会重复登记。升级、修复和卸载遇到在途任务默认返回忙冲突（退出码 `3`），可用 `--wait` 等待或 `--force` 明确中断。升级或修复停止相关实例、保留原配置并替换程序目录；启动失败时也会[回退](#升级修复卸载与数据归属)。数据格式版本不兼容时拒绝停机替换。两步骤之间不会把半成品报为就绪。

### 管理程序、托盘与登录启动

已安装产品用 `%LOCALAPPDATA%\Programs\aireq\app\aireq-manager.exe` 管理；不带命令运行打开唯一的管理窗口，带命令则作为无交互 CLI 使用（加 `--json` 获取结构化结果）。开始菜单和登录启动按安装根读取当前部署模式，不固定为初装模式。

```powershell
# 管理后台（AIReq 家庭模式可加 --zone yellow|red；不带时作用两区）
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" start --root "C:\AIReq 家庭数据" --mode home
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" status --root "C:\AIReq 家庭数据" --mode home --zone yellow --json
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" stop --root "C:\AIReq 家庭数据" --mode home --wait
# 启停登录自启（反映系统实际开关；禁用只影响后续登录）
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" autostart status --root "C:\AIReq 家庭数据"
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" autostart disable --root "C:\AIReq 家庭数据"
```

- 管理命令：`start|status|stop|restart|exit`、`autostart status|enable|disable`；所有命令支持 `--root`（默认按产品环境变量或用户默认根）和 `--json`，支持 `--mode company|home`，分区操作支持 `--zone`；`--wait`／`--force` 仅用于 `stop`、`restart`。退出码同样为 `0/1/2/3`。`tray` 和 `memory --pids` 是内部入口，不供用户手工调用。配置读写、日志、备份、恢复和诊断由业务程序的 CLI 完成（`aireq.exe --help`）。
- 登录启动登记在 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`（值名为产品显示名），以无窗口方式启动管理程序及后台，不注册系统服务。可在 Windows「设置 → 应用 → 启动」或 `autostart` 命令开关；管理窗口显示系统实际状态。登录启动无弹窗，后台异常退出在托盘和管理窗口报告。
- 管理窗口显示实际运行状态、版本、运行时长、应用内存总量、本机与局域网地址；另显示区域、云龙模式、交接状态和恢复水位校对入口。内存只合计本产品归属进程（管理程序只计一次，不含外部浏览器或独立 TUI），采集不到时显示不可用而不是 0。按钮提供打开网页、启动、停止、重启、自启开关、配置、日志、数据目录、备份、恢复、导出诊断和家庭两区批量操作；配置界面区分期望值与原运行值，需要时提供「保存并重启」，只重启原来正在运行的区。
- 关闭管理窗口不停止后台；托盘（双击或右键菜单）可重新打开窗口、打开网页、启动／重启／停止对应实例（家庭双区可分别或批量操作）。锁屏后后台和非桌面任务继续运行，不保证锁屏桌面的截图和输入可用；注销或关机时管理进程停止后台。

在管理窗口配置中可切换公司黄区和家庭双区。仅保存不会立即改变运行范围，状态和停止操作仍包含正在运行的旧区。选择「保存并重启」前请核对生效区域、云龙和交接目录；切换模式不删除业务数据。若另一入口修改了配置，请重新打开窗口核对后再保存。

### 升级、修复、卸载与数据归属

- 日常升级由用户主动取得新版安装 EXE，再执行安装程序的 `upgrade`（不同版本）或 `repair`（同版本）；不提供联网自动更新。升级保留该产品的配置、数据目录与登录自启设置；配置由用户主动维护，升级不导入旧产品数据格式。
- 替换前须确认旧进程释放写权和端口；强制中断会记录未决状态。替换失败回退旧程序、原配置与原先运行的实例。
- 升级、修复或卸载时，如果运行中的实例与保存配置不一致，或无法确认原运行参数，安装程序在停机前返回 `pending-restart`。可先让待生效配置重启生效，或停止实例后再维护。保留数据卸载不要求修复已停机实例的损坏配置。
- 清理范围与实际工作目录重叠、或无法核实目录归属时，请保留数据卸载。清理家庭双区的项目目录索引只删除索引数据库和配套文件，不删除其登记的项目目录。
- `uninstall` 停止并移除选中产品，取消登录启动、开始菜单快捷方式和当前用户卸载登记，**默认保留产品数据**。只有在安装前根为空或不存在（产品独占根）时才能同时选择 `--purge-data`；清理只删除已知产品文件（配置、数据库与回滚日志、交接状态、会话记录、发布副本、离线云龙库、日志及 AIReq 自由讨论工作目录 `discussion/` 等），不清理 `workspace/`、`exchange/`、`backups/` 或缓存目录，不跟随目录链接，绝不删除外部项目、共享文档、OMP 配置或 TUI 历史。安装前已有内容的根会以 `unowned-data-root` 拒绝清理，用户仍可取消清理并保留数据卸载。

## Linux 红区部署

Linux x64 只发布 AIReq 公司红区离线 ZIP（`aireq-<版本>-linux-x64-red.zip`），必须支持 **CentOS 7 x64、普通用户、无 root 权限**部署。ZIP 解压到可执行目录即可使用，内含 `aireq` 和 `release.json`，不要求 sudo、Bun、Node.js、OMP TUI、Docker、图形桌面或其他系统组件，不写系统目录，也不注册系统服务。Linux 仅提供红区命令行管理，不包含黄区发送端。

```bash
unzip aireq-0.1.2-linux-x64-red.zip -d "$HOME/aireq-app"
"$HOME/aireq-app/aireq" --version
"$HOME/aireq-app/aireq" --help
# 前台运行（可观察启动和关闭；不要求安装）
"$HOME/aireq-app/aireq" --root "$HOME/aireq-data"
# 后台启动：脱离控制终端，返回时已就绪；随后可用 status 查询
"$HOME/aireq-app/aireq" start --root "$HOME/aireq-data"
"$HOME/aireq-app/aireq" status --root "$HOME/aireq-data" --json
"$HOME/aireq-app/aireq" stop --root "$HOME/aireq-data" --wait
"$HOME/aireq-app/aireq" restart --root "$HOME/aireq-data"
"$HOME/aireq-app/aireq" backup --root "$HOME/aireq-data" --wait
"$HOME/aireq-app/aireq" doctor --root "$HOME/aireq-data"
```

- 普通用户管理命令与 Windows 共用适用约定：`run|start|status|stop|restart|version|logs|config|backup|restore|doctor`，退出码 `0/1/2/3`，`--json` 输出结构化结果，`--wait`／`--force` 保护在途任务。后台由同程序监督进程和工作进程组成，状态经当前用户私有临时目录（优先 `/tmp/aireq-omp-<uid>`，不可写或位于网络文件系统时回退 `/var/tmp/aireq-omp-<uid>`）下的 Unix 套接字查询，套接字不放在 NFS 上；异常退出在 5 分钟内最多自动重启 3 次，主动停止不重启。服务器重启后由部署人员或外部脚本重新拉起，不强制开机自启，也不依赖 `systemctl --user`、crontab 或容器。
- 共享盘部署时程序、用户主目录、配置、数据库、工作文件和日志都可以放在可执行、可持久写入并支持必需文件锁的 NFS 挂载上；程序所在挂载不得 `noexec`，SQLite 使用回滚日志并拒绝不满足锁／持久化条件的危险写入。具体要求、已有证据、未实测边界和放行复核步骤见[后端拓扑的 Linux 红区核验](architecture/backend-topology.md#linux-红区前置条件与放行核验)。
- Linux 离线包不在系统安装，删除解压后的程序目录即可停止使用程序；产品数据根独立保存，按需手工保留或清理，不涉及 Windows 安装登记。
