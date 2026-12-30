---
name: aireq-windows-deploy
description: 从当前本地源码构建并安装部署或升级 Windows x64 的 AIReq，卸载本机 AIReq 时默认保留数据。
---

# AIReq Windows 源码部署、升级与卸载

按用户指定的操作执行，不把升级当成全新安装：

- **安装部署**：检查本机是否已安装，未安装时从当前源码构建新 EXE，验证后用该 EXE 执行 `install`。默认公司黄区，明确选择家庭模式才安装双区。已有安装时报告现状，不自动卸载。
- **升级**：核对已有安装和数据根，从当前源码重新构建并验证新 EXE。用新 EXE 更新已安装程序：版本号不同执行 `upgrade`，版本号相同执行 `repair`。保留配置、数据和自启设置，不先卸载。
- **卸载**：直接使用本机登记的维护程序，不构建、不安装，默认保留数据。
- 安装或升级后核对管理程序 `status --json`、原应运行区域的网页入口和自启状态，报告实际结果。若只是询问状态，不执行变更。

- 产品决策以 [DECISIONS.md](../../../DECISIONS.md) 为准；参见[构建与发布](../../../README.md#构建与发布)、[Windows 安装与管理](../../../docs/deployment.md#windows-安装与管理)、[备份与诊断](../../../docs/operations.md)和[后端拓扑](../../../docs/architecture/backend-topology.md#windows-安装程序与管理程序)。本文是部署与验证步骤，不表示成品已经实测通过。
- AIReq Windows 首次安装可选公司环境（仅黄区）或家庭测试（黄红双区）。两区均从各自的 `/` 进入。不要使用旧 `/chat`、Windows ZIP、旧桌面启动器、手工 `shell:startup` 快捷方式或旧 staging 脚本。

## 区分本机安装与仓库安装包

- 查本机服务先核对当前用户卸载登记、程序路径、进程和登录自启；已安装时再查管理程序 `status --json`。`dist` 中的 EXE 是离线安装包，数据目录也不是安装证明。分别报告安装、运行、数据保留和安装包状态。
- 只查状态或卸载时无需构建、安装或启动服务。卸载优先使用已登记的 AIReq 维护程序，核实路径后执行 `uninstall --json`，不自行加 `--force` 或 `--purge-data`。核对后台、托盘、程序、快捷方式、卸载登记和登录自启均已移除。无登记时先排查便携实例，不凭目录名删除文件。

## 安装部署和升级：每次从当前源码构建

1. “最新代码”默认指本地工作树，不自动同步远端。构建前记录 `git rev-parse HEAD` 和 `git status --porcelain=v1 --untracked-files=all`。有暂存、未暂存或未跟踪的构建输入时，提交号不能代表当前源码。保留改动，不擅自提交或还原。
2. 按下节命令构建到本次独立的新输出路径，将 `$setup` 设为该 EXE 的绝对路径。不复用 `dist` 中的旧包，即使版本号和提交号相同。构建或验证失败就停止，不替换现有安装。
3. 构建后复核提交和工作树；构建输入发生变化时重新构建，有本地改动时标注为本地构建。按 [构建脚本](../../../scripts/build-production.ts) 核对本次 EXE 内嵌的 `release.json`，不是旁边的同名文件。可用支持自解压前缀的 ZIP 读取器只读打开 EXE，读取归档根的 `release.json`（可能带 `./`）。比对 `product`、`target`、`version` 和完整 `commit`。部署前核对 EXE 的 SHA-256 与本次已核验产物一致。清单不可读或信息不符时停止。

## 构建安装程序

- 使用仓库固定的 Windows x64 Bun `1.5.0`、与其完全匹配的 OMP SDK 归档及发布方 SHA-256；优先使用显式指定的本地归档，校验失败或版本不匹配时报告，不静默换版本。构建机还需系统 `tar.exe`、.NET Framework 4.x x64 `csc.exe`、有效 Git 提交及可用的依赖缓存或包源；目标机离线，不需要开发工具、Bun、Node.js 或 OMP TUI。
- 运行 `bun run build:prod <omp-sdk.zip> <sha256> [输出路径]`。默认输出为 `dist/aireq-<版本>-windows-x64-setup.exe`，版本取根 `package.json` 的 `version`。输出路径不能指向输入的 SDK 归档。安装 EXE 内嵌 `release.json`、`aireq.exe` 和 `aireq-manager.exe`。只打包不会操作已安装的在线实例。
- 打包成功后记录产物与 SDK 的 SHA-256，在隔离目录或一次性测试账号中运行安装程序的 `verify --json`，确认内嵌离线载荷与真实 OMP SDK 自检通过；再按下方流程验证实际安装。不要用源码构建或静态检查代替安装 EXE 验收。

## 安装、状态与卸载 CLI

安装程序无参数运行打开图形界面；带命令运行不弹窗，始终向标准输出打印 JSON（也可加 `--json`），不等待交互。把 `$setup` 换成本产品的安装 EXE 路径：

```powershell
# $setup 已指向本次从源码构建并核验的 EXE，按所选操作执行对应命令。
# AIReq 首次安装（以下两种环境二选一）：默认公司环境；--root 可省略，默认 AIReq 环境变量或 ~/.aireq
& $setup install --root "C:\AIReq 数据" --json
# AIReq 家庭测试：一次安装，分别管理黄红两区，端口默认 9336 / 9436
& $setup install --root "C:\AIReq 家庭数据" --mode home --json
& $setup status --json
& $setup verify --json
& $setup licenses --json
```

- 命令形状：`install [--root <绝对路径>] [--mode company|home] | upgrade | repair | uninstall [--purge-data] | status | verify | licenses | --help`。`--mode` 仅 AIReq 首次安装接受。维护命令可加 `--root <已登记绝对路径>` 核对数据根；`upgrade`、`repair`、`uninstall` 可选 `--wait` 或 `--force`（互斥），默认遇到在途任务返回忙冲突而不中断。
- 首次安装写入 `%LOCALAPPDATA%\Programs\aireq\app`，登记开始菜单快捷方式、`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\aireq` 卸载入口与 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 登录启动（值名为 `AIReq`）。安装程序启动后台并确认全部实例就绪后才返回成功。`--root` 必须是绝对路径，不能是卷根、程序目录、用户主目录、OMP 原生目录或链接路径。
- 退出码：`0` 完成；`2` 输入错误；`3` 忙或冲突（已安装、同版／异版维护规则不符、根冲突、数据格式冲突、非独占根清理等）；`1` 执行失败。失败诊断追加到 `%LOCALAPPDATA%\aireq\setup.log`，JSON 的 `diagnosticLog` 给出路径。
- Windows PowerShell 5.1 解析 JSON：安装程序、管理程序与业务 CLI 的 JSON 为 UTF-8，默认控制台代码页直接管道给 `ConvertFrom-Json` 可能使中文乱码。调用前设 `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`，或以保留原始字节的重定向写入文件后用 `Get-Content -Raw -Encoding UTF8` 读取再解析；以 `$LASTEXITCODE` 判断结果。

## 管理窗口、托盘、自启与管理 CLI

- 已安装目录 `%LOCALAPPDATA%\Programs\aireq\app` 下的 `aireq-manager.exe` 不带命令打开唯一管理窗口，带命令执行管理操作并输出 JSON。`start` 启动后台并驻留托盘，`status`/`stop`/`restart` 管理后台，`exit` 仅在后台全停时退出托盘；`autostart status|enable|disable` 读取或修改 Windows 实际登录自启开关。所有命令支持 `--root`、`--json`；可用 `--mode` 与 `--zone yellow|red` 指定环境和区域，家庭模式不带 `--zone` 时 `start`/`status`/`stop`/`restart` 作用于两区。`--wait`／`--force` 仅用于 `stop`、`restart`。`tray`、`memory --pids` 是内部入口，不写入用户流程。

```powershell
$mgr = "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe"
& $mgr start --root "C:\AIReq 家庭数据" --mode home --json
& $mgr status --root "C:\AIReq 家庭数据" --mode home --zone yellow --json
& $mgr stop --root "C:\AIReq 家庭数据" --mode home --wait --json
& $mgr autostart disable --root "C:\AIReq 家庭数据" --json
& $mgr autostart status --root "C:\AIReq 家庭数据" --json
```

- 关闭管理窗口只释放窗口资源，不停止后台；托盘菜单可打开窗口、打开网页、启动／重启／停止对应区（家庭双区可分别或批量操作）。登录启动无弹窗；禁用只影响后续登录。注销或关机时管理进程停止本产品后台；锁屏不停止后台、普通聊天及非桌面任务，但不保证锁定桌面的截图和输入可用。这些行为须在真实 Windows 会话验证，不能只凭注册表值声称通过。
- 管理窗口显示真实运行状态、版本、运行时长、去重后的本产品进程内存（不含外部浏览器和独立 TUI，采集缺失显示不可用）、本机与局域网地址；AIReq 另显示区域、云龙模式、交接状态和恢复水位校对入口。配置、日志、数据目录、备份、恢复和导出诊断按钮调用与业务程序 CLI 相同的命令；保存并重启只重启原来运行的区；期望值不等于实际运行值。

业务程序 CLI（`%LOCALAPPDATA%\Programs\aireq\app\aireq.exe`）提供 `config show|validate [--file <YAML>]|save --file <YAML> [--restart [--wait|--force]]`、`logs`、`backup [--output <目录>]`、`restore --input <目录> --confirm`、`doctor [--output <文件>]` 和启停管理；退出码 `0/1/2/3`，与 Windows 安装／管理程序一致：

```powershell
$app = "$env:LOCALAPPDATA\Programs\aireq\app\aireq.exe"
& $app config show --root "C:\AIReq 数据" --zone yellow --json
& $app config validate --root "C:\AIReq 数据" --zone yellow --file "C:\temp\aireq-candidate.yaml" --json
& $app config save --root "C:\AIReq 数据" --zone yellow --file "C:\temp\aireq-candidate.yaml" --restart --wait --json
& $app logs --root "C:\AIReq 数据" --zone yellow
& $app backup --root "C:\AIReq 数据" --zone yellow --wait --json
& $app doctor --root "C:\AIReq 数据" --zone yellow --output "D:\aireq-diagnostics.json" --json
```

- `config save` 保存前先做实际端口预检（占用返回冲突 3 且不覆盖原配置；已运行实例沿用原地址时跳过该区检查；预检通过不保证稍后端口仍空闲）。不带 `--restart` 时只校验并保存，修改须另行重启才生效；带 `--restart` 时按原运行集保存并停止、重启（切换模式时按新模式的适用区启动），有在途任务时须选 `--wait` 或 `--force`。候选启动失败会报告真实失败并恢复原配置、尝试恢复原运行实例。

- `backup` 默认写入 `<产品根>/backups/`，包含配置、数据库与回滚日志配对文件、会话、附件与发布副本、根内工作目录、离线云龙库和待处理交接状态；**排除**日志、缓存、既有备份、家庭 `exchange` 文件、外部工作区／项目／共享资料、OMP 原生配置与个人历史。家庭双区备份／恢复必须显式 `--zone`，且两区都须处于停止状态（必要时先 `stop` 两区）；不带 `--wait`／`--force` 时运行中的实例返回冲突。
- `restore` 拒绝错误产品、区域、损坏或含链接的备份；成功后不自动重放业务写命令。黄区恢复后发送暂停，须人工核对红区显示的水位并执行 `restore --root <根> --zone yellow --sent-watermark <已发> --received-watermark <红区已收> --next-sequence <下一序号>`（下一序号必须高于两者）才可继续发送。
- 运行日志在 `<产品根>/[区/]logs/{debug,info,warn,error}_aireq.log`，固定四个文件、50 MB 清理到 40 MB 内。启动诊断在 `%LOCALAPPDATA%\AIReq\startup.log`。`doctor` 在后台停止或配置损坏时仍导出可得信息、依赖检查与近期受控日志字段，不导出凭据或业务正文；诊断包不是业务回执。

## 升级、修复、卸载与回滚

- 再次运行同产品新版安装程序时识别已有安装：同版本用 `repair`，不同版本用 `upgrade`；重复 `install` 不会创建第二套登记。升级／修复保留产品配置、数据根与已有登录自启状态，不联网自动更新，不迁移重构前的旧数据、配置或任务。
- 维护前确认待替换的区；有在途任务时默认返回忙冲突（退出码 3），按用户选择 `--wait` 等待排空或 `--force` 明确中断。确认写权释放与端口关闭后才替换程序目录；新程序启动失败时回滚旧程序、原配置字节、快捷方式、注册表登记与原先运行的区，并重启旧实例。安装程序不会把未就绪或回退中的实例报告为成功；不兼容的数据格式在停止旧实例前拒绝替换。
- 卸载默认保留数据。仅在用户明确要求清理数据且安装前根为空或不存在（产品独占根）时使用 `uninstall --purge-data`，删除已知产品文件及 AIReq 自由讨论目录 `discussion/` 中的内容；不清理 `workspace/`、`exchange/`、`backups/` 或缓存目录，不跟随目录链接，不删除外部项目、共享文档或 OMP 原生环境。非独占根返回 `unowned-data-root`，不手工绕过保护。

## 当前电脑的 Windows 成品验收

仅用于明确要求的全新安装验收，不用于日常升级、单独卸载或只读检查。

1. 先核验候选 EXE，再卸载有登记的旧安装。对无登记的旧便携部署，先停止旧实例、移除对应自启，再经确认删除已核实归属的旧程序目录。仅该旧程序目录可不备份；保留外置项目、外部数据根及 OMP 配置和历史。
2. 确认旧程序、进程和启动登记无残留后，在用户当前电脑使用已核验的 EXE，以 `install --mode company --root "<新产品根绝对路径>" --json` 全新安装公司黄区。不得用覆盖安装、升级、修复、解包运行或隔离账号测试替代。
3. 核对黄区运行状态、网页入口和登录自启登记。不要替用户重启或注销。由用户本人重启并重新登录后，先查状态，确认未手动启动即自动恢复；此前将登录恢复单列为未验证。

## 验证清单与未验证范围

本文是步骤，不是当前构建的验收记录。历史安装不能代替当前成品验收，外部前置见 [README 状态与未验证范围](../../../README.md#状态与未验证范围)。

在无开发工具和 OMP TUI 的干净当前用户下，使用待发布安装 EXE 与本机实际证据逐项核对，并把通过、失败、未验证分开记录：

1. 核对安装 EXE 与 SDK 的版本、SHA-256 和文件名；`verify` 通过；图形安装与 `install` 无交互安装均不需提权、不联网安装依赖，安装目录、开始菜单、卸载入口、登录启动和后台就绪与约定一致；重复运行识别安装并提供升级、修复、卸载。
2. 从管理窗口和浏览器核对 `/` 的 AIReq 标题、旧 `/chat` 404、`/api/v1/client/configs`、日志目录与新写入。检查管理窗口的版本、状态、时长、地址、内存去重与启停／托盘操作；关闭窗口后台仍在。
3. 用真实注销重登、锁屏和系统「设置 → 应用 → 启动」核对登录无弹窗启动、锁屏后服务与后台非桌面任务继续、注销停止、自启开关反映系统实际状态。没有实际执行这些会话操作时，不声称已实测。
4. 执行同产品升级与修复，核对配置、数据、快捷方式和自启状态保留；模拟坏包或切换失败确认旧程序与原数据回滚；卸载默认保留数据；仅在独占根验证 `--purge-data`，确认 `discussion/` 已清理，外部目录、`workspace/`、交换目录、备份和 OMP 原生历史未被触及。旧 ZIP、旧桌面启动器和手工启动快捷方式不再作为交付或验收方式。
5. 家庭模式核对两个区端口独立（默认 `9336`／`9436`）、分别启停互不影响、自由讨论按区隔离、本地 `exchange` 自动单向投递、离线云龙示例数据的增删与显式重置、重启／升级不重置、备份恢复与水位核对。缺少真实 Windows 会话、公司 GreeneTrans 或其他现场环境证据的场景单列为未验证，不用家庭目录或源码检查替代。
