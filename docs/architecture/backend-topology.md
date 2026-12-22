# 后端服务与部署拓扑

本文记录当前源码的装配边界、运行管理契约、部署限制和未实测范围。产品决策以 [DECISIONS.md](../../DECISIONS.md) 为准；精确公开面见[契约设计](../../openspec/specs/aireq-contract-design/spec.md)，浏览器接线与身份见[连接身份](../../openspec/specs/aireq-connection-identity/spec.md)，模块与依赖方向见[模块所有权](pure-web-module-ownership.md)。本文是源码与设计契约说明，不是成品验收记录；未验证事项见[交付与验证边界](#8-交付与验证边界)。

## 1. 产品运行拓扑

AIReq（`aireq`）与 OMP Chat（`omp-chat`）分别在 `packages/server/src/production/entry-aireq.ts` 和 `entry-omp-chat.ts` 启动，由各自的宿主装配建立单独的依赖图；共享代码不共享进程内单例、实例目录或会话来源。AIReq 公司黄区与 OMP Chat 可在同一台 Windows 电脑分别全新安装、同时运行和分别启停，但各自使用独立安装目录、产品根、端口、本机管理状态与网站根 `/`，不共用实例，不提供二合一模式。两个产品各有网站根路径 `/`，网页随各自服务端交付；旧 `/chat` 路径已移除，静态服务在 SPA 回退前拒绝它。两边都只在开发启动器（Vite + 后端）使用两个端口，生产与离线成品均以单个后端端口同时提供网页、HTTP API 和 WebSocket。

```text
AIReq 网页 (/) → @zcode/client → 同源 /ws 二进制 Channel RPC
  → packages/server/src/production/aireq-host.ts
  → 团队路由与身份白名单：项目、材料、评审、团队会话、交接、云龙、发布副本
  → 原生会话模块（团队会话来源）→ 真实 OMP SDK

OMP Chat 网页/Android → @zcode/client → 同源 /ws/chat 二进制 Channel RPC
  → packages/server/src/production/chat-host.ts
  → 个人连接：原生会话、模型、工作目录、文件副本、额度、局域网发现
  → 原生会话模块（个人原生会话来源）→ 真实 OMP SDK
```

- **AIReq**：黄区与红区使用同一产品实现，各自持有本区 SQLite、团队会话、发布副本、工作文件和交接状态。两区都不提供个人 Chat、Android 接入或局域网发现。自由讨论经工号连接下的独立团队作用域工作，不读取部署账号的 TUI 个人历史；需求、方案和评审由工作流管理。团队管理员与普通成员的配置权限不同，会话临时选模不回写默认值。
- **OMP Chat**：仅 Windows 正式部署，同时是 Android 后端。只面向一个运行账号及其多台设备，不包含 AIReq 的云龙、工作台账号、项目角色、需求定版或跨区交接。电脑浏览器、手机浏览器、Android 和同账号的 OMP TUI 共享一份 OMP 原生历史，不复制会话；保留团队模式、子代理、附件和文件下载。局域网发现只在 IPv4 非回环监听（含默认 `0.0.0.0`）的个人宿主启用，AIReq 不启用。
- 两个产品共用真实 OMP SDK 和会话模块能力；执行、权限、审批、恢复及多会话桌面并发由 OMP 负责。Windows 正式默认开启 OMP 浏览器与计算机工具（同一个 `computer` 开关，显式 `false` 可关闭，不写回 OMP 原配置）；Linux 红区默认关闭，只提供非桌面能力。

默认端口是部署配置的默认值，不参与会话归属；`9337` 保留给整机共用的 VidaiMock，部署配置拒绝使用。

| 运行方式 | AIReq 黄区 | AIReq 红区 | OMP Chat |
| --- | --- | --- | --- |
| 正式／源码生产（单端口） | `9336`（默认公司黄区或独立实例） | `9436`（仅家庭模式红区）；独立红区默认 `9336`，并行时须改配置 | `9335` |
| 源码开发（Vite 网页 / 后端 API） | `9332` / `9334` | `9432` / `9434`（家庭模式） | `9532` / `9534` |
| 本地模型替身 VidaiMock | `9337`（全机共用，保留） | `9337` | `9337` |

## 2. 配置、环境变量与产品根

产品根按 `--root` > 产品专属环境变量 > 当前用户默认目录选择。环境变量必须是绝对路径；不可用的指定路径明确失败，不会悄悄回退到空根。开发启动不继承正式产品根环境变量，默认使用仓库内开发沙箱。

| 归属 | 环境变量 | 默认位置 |
| --- | --- | --- |
| AIReq 产品根 | `AIREQ_CONFIG_ROOT` | `~/.aireq` |
| OMP Chat 产品根（仅 Windows） | `OMP_CHAT_CONFIG_ROOT` | `~/.omp-chat` |
| OMP 原生环境 | `OMP_CONFIG_ROOT` | 按 OMP 原生规则 |

- 产品根只保存本产品的配置、数据库、业务会话、交接状态、发布副本、日志、缓存和默认备份；AIReq 在根内分 `yellow/`、`red/` 保存分区数据，家庭交换目录为根内独立的 `exchange/`。产品根不能与程序目录、另一产品根、`OMP_CONFIG_ROOT` 或 OMP 原生默认目录重叠，也不能是另一产品已占用的根；正式部署的根、区数据目录、自由讨论目录和家庭交换目录不能通过目录链接使用。
- 每个产品根内只有一份严格 UTF-8 YAML：`aireq.yaml` 或 `omp-chat.yaml`。不叠加环境变量覆写、`.env` 或其他文件；字段清单与示例见 [README 配置字段](../../README.md#配置文件字段) 和 [aireq.example.yaml](../../aireq.example.yaml)。相对路径按配置文件目录解析。`dataDir` 只用于源码内部 `--config` 文件；正式产品根拒绝 `dataDir`，并拒绝与 `--root` 同时使用 `--config`。`webPort`／`redWebPort` 只在源码开发双端口或内部联调使用，单端口成品与正式源码生产拒绝它们。
- 配置文件损坏、未知字段、重复键、YAML 标签/别名、非法端口或路径重叠时拒绝启动并定位字段；不会覆盖原有效配置，也不以默认值继续。首次启动空根（或尚未创建的根）时自动生成最小配置：AIReq 写入 `mode`、`zone`（Linux 离线固定公司红区），OMP Chat 只写入 `product: omp-chat`；非空根缺少配置时拒绝初始化，避免在错误目录建立空库。
- 公司黄区默认接正式云龙，`useClouddragon: false` 可禁用；红区不接云龙；家庭模式黄区固定内置离线云龙，红区不接云龙，且 `useClouddragon: true` 在红区和家庭模式会被拒绝。公司黄区配置 `transferTool`、`transferLog` 才调用正式 GreeneTrans 适配器；缺少配置时发送失败，不回退到本地目录交接。
- `appendAdmins` 是 AIReq 启动追加管理员列表，去空格、转小写并去重，保留内置管理员 `g00000000`；不写业务数据库。名单保留在文件中时每次启动都会重新授权，移除后须重启撤销。OMP Chat 配置出现 AIReq 专属字段（`mode`、`zone`、`useClouddragon`、`appendAdmins`、`exchange`、`transferTool`、`transferLog`、`redApiPort`、`redWebPort`、`redWorkspace`）时拒绝启动。

成品业务程序的管理命令与通用参数：

```text
run | start | status | stop | restart | version | logs
config show | validate [--file <YAML>] | save --file <YAML> [--restart [--wait|--force]]
backup [--output <目录>] | restore --input <目录> --confirm | doctor [--output <文件>]
restore --sent-watermark <N> --received-watermark <N> --next-sequence <N>
通用选择: [--root <产品根>] [--zone yellow|red] [--mode company|home] [--json]
```

- 根源码启动脚本 `bun run dev`（AIReq）、`bun run dev:chat`（OMP Chat）、`bun run prod`、`bun run prod:chat` 只接受 `--root <路径>` 或内部联调用的 `--config <YAML>`（互斥）、`--product aireq|omp-chat`、`--zone yellow|red`、`--mode company|home`。OMP Chat 不接受 `--zone`／`--mode`；Linux 官方离线只接受 AIReq 公司红区。
- 开发配置在 `.zcode-runtime/dev-config/<product>/<product>.yaml`，各实例沙箱在 `.zcode-runtime/dev/{yellow,red,chat}/{data,workspace,omp,home}`，AIReq 黄红区共享 `.zcode-runtime/dev/exchange`；开发忽略配置中的 `profile`、`computer`、`dataDir`、`workspace`、`redWorkspace`、`exchange`，模型使用隔离的 VidaiMock。源码生产不启动 Vite，后端直接从 `packages/web/dist/<product>/` 提供网页，因此须先完成 `bun run build`（或 `bootstrap`）；如缺少网页资源会提示先构建对应产品。源码生产默认监听 `0.0.0.0`，AIReq 默认 `9336`，家庭红区 `9436`，OMP Chat `9335`。
- 已移除的旧入口与参数：`/chat`、二合一运行、旧 Windows ZIP 与 `aireq-desktop-launcher.exe`、系统级 systemd `sudo ./aireq install/start`，以及旧启动参数 `-P`／`--profile`、`--host`、`--apiPort`、`--webPort`、`--workspace`、`--computer`、`--data-dir`、`--append-admin`、`--use-clouddragon` 和旧部署环境变量（`PORT`、`ZCODE_ZONE`、`ZCODE_SERVER_HOST`、`ZCODE_WEB_PORT`、`ZCODE_DATA_DIR`、`ZCODE_SERVER_WORKSPACE`、`ZCODE_CLOUDDRAGON_MODE`）。这些参数由配置字段取代并在解析时明确拒绝；旧数据库、配置、任务、接口、客户端和在途任务不迁移，首次切换使用新产品根。

## 3. 生命周期与管理契约

### 进程模型与任务保护

- 产品 `aireq.exe`／`omp-chat.exe`（Windows）或 `./aireq`（Linux）承担业务、后台监督和管理 CLI。无参数执行 `run` 为前台监督进程加工作进程；`start` 脱离控制终端启动监督进程，等待工作进程取得写权、准备目录、打开存储与监听就绪后返回运行状态，重复 `start` 不创建第二个实例；`status` 只查询本机管理信息，不启动后端。Linux 使用同一程序的监督进程而非单纯 `nohup`，后台输出重定向，关闭终端或断开 SSH 后是否存活必须在目标系统与清理策略下实测；Windows 不注册系统服务。
- 工作进程在开始服务前取得该产品、根和区域的本机独占写权；停止后释放写权和监听才允许替换、升级或恢复。Windows 本机管理通道为当前用户命名管道（元数据位于 `%LOCALAPPDATA%\AIReq-OMP-Control` 或 `LOCALAPPDATA` 下的等价目录）；Linux 使用本机临时目录中当前用户私有目录的 Unix 套接字（优先 `/tmp/aireq-omp-<uid>`，不可写或为网络文件系统时尝试 `/var/tmp/aireq-omp-<uid>`，没有可用本机临时目录则报错）。跨进程响应校验实例标识和进程代次，不新增浏览器调试接口。
- 后台异常退出时有限自动重启：五分钟内最多三次，连续失败达到上限后停止重试并在管理入口与日志报告；主动停止不触发重启。端口占用、数据库不可用或配置无效使启动失败；云龙或模型探测失败只影响依赖操作，不阻止已存历史与本地材料读取，恢复后可继续操作，不自动切换模拟服务。停止、重启、备份或恢复遇到在途任务时默认返回忙冲突（退出码 3），不中断任务；`--wait` 先排空（拒绝新写入、新定时生产和 Agent 回合，允许在途结算），`--force` 明确中断并记录未决状态；二者互斥，默认不强制中断。
- 管理命令退出码：`0` 命令完成（只读查询可成功返回已停止），`1` 执行失败，`2` 输入参数错误，`3` 忙或冲突。`--json` 输出单行结构化结果，标准输出承载结果，标准错误留给诊断；缺参或未知命令立即退出，不等待交互。单实例结果含 `ok`、`command`、`product`、`root`、`zone`、`mode`、`version`、`configPath`、`logs`、`state`、`running`、`pid`、`supervisorPid`、`generation`、`workerGeneration`、`startedAt`、`uptimeMs`、`addresses`、`activeTasks`、`memoryBytes`、`runtime`、`configured`（配置命令）、`lastFailure`、`handoff` 和适用时的 `error { code, message }`；家庭模式批量操作用 `instances[]` 逐项报告，部分实例失败不能整体返回成功。Windows PowerShell 5.1 默认控制台代码页可能把 UTF-8 JSON 的中文解码成乱码：解析前先设置 `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`，或以保留原始字节的重定向写入文件后用 UTF-8 读取后再 `ConvertFrom-Json`；命令结果以退出码为准，不以解码后的字段代替退出码判断。

### 管理与维护命令

- `run`：前台运行监督进程（家庭模式必须用 `--zone` 选一个区）。`start`：后台启动并等待就绪。`status`：返回实际运行状态、版本、代次、地址、活动任务、内存与最近失败。`stop`：停止选中实例的监听与存储写入，不取消登录自启；`restart`：停止后重新启动；`version`：输出 `product version`。`logs`：打印 `<产品根>/[区/]logs` 路径。家庭模式不带 `--zone` 时 `start`、`status`、`stop`、`restart` 作用于两区；`run`、备份和恢复须指定区。
- `config show`：读取保存的配置并投影当前有效值，附带运行状态与是否 `pendingRestart`（运行中且有效值与实际运行值不同）；不把未重启的修改当成已生效。`config validate [--file <YAML>]`：校验当前或候选完整 YAML，不写入；`config save --file <YAML>`：保存前对将使用的监听地址做实际端口预检，通过后校验并原子替换根内配置（权限与路径约束同启动），不覆盖非法候选，也不自动重启；已运行实例沿用原 host/port 时跳过该区预检。`config save --file <YAML> --restart [--wait|--force]`：在端口预检与保存后按原运行集停止、替换并重启（变更 `mode` 时按新模式的适用区启动；仅在没有任何带监督进程的运行实例时只保存）；候选启动失败会报告真实失败，恢复原配置并尝试恢复原运行实例，回滚失败返回执行失败并报告原因。端口被占用返回冲突（退出码 3）且不覆盖原配置，非法监听地址返回输入错误（2）；预检只代表当时可绑定，不保证保存与重启之间端口仍无人占用。`--wait`／`--force` 仅在带 `--restart` 时可用于处理在途任务，二者互斥；不带 `--restart` 时只保存，需要时另行重启使配置生效。
- `backup [--output <目录>]`：手动备份，不带 `--output` 时写入 `<产品根>/backups/<product>[-<zone>]-<时间>-<标识>`；自定义输出只能位于产品根外或产品根 `backups/` 下，输出已存在返回冲突。备份内容是停止写入后的同一代产品持久数据：配置、数据库与配对回滚日志、团队会话、附件、发布副本、位于根内的工作目录、AIReq 的离线云龙库、交接待投递／接纳状态与恢复状态；清单记录 `format`、`product`、`zone`、创建时间、文件大小与 SHA-256、排除项和跳过的链接。**排除**日志、缓存、既有备份、家庭 `exchange` 文件、外部传输工具与日志、根外工作目录／项目／共享文档、OMP 原生配置与个人历史。家庭模式备份必须指定 `--zone`，且维护锁要求另一区也先停止。
- `restore --input <目录> --confirm`：要求备份清单与目标产品或区域一致、所有文件摘要和大小校验通过，先在目标文件系统暂存再原子换入；目标已有数据必须显式 `--confirm`；失败回退原数据。错误产品／区域／格式、损坏或缺失文件、链接或未登记文件均拒绝；不会自动重放业务写命令。`restore --sent-watermark <N> --received-watermark <N> --next-sequence <N>`（不带 `--input`）仅用于 AIReq 黄区：恢复后的黄区带发送暂停标记，必须先人工核对红区显示的已接收水位，再确认 `--sent-watermark`（不得低于本地高水位）、`--received-watermark` 和更高的 `--next-sequence`；确认后清除暂停并设置新的下一发送序号，不建立红区回传链路，也不复用旧编号。黄区恢复命令只在嵌入对应能力的 Windows AIReq 构建可用；Linux 成品固定红区，不适用黄区恢复核对。
- `doctor [--output <文件>]`：导出一份 JSON 诊断包，默认写入 `<产品根>/diagnostics/diagnostics-<时间>-<标识>.json`；家庭模式指定 `--output` 时须同时指定 `--zone`。内容含产品、版本、导出时间、系统与 Bun 版本、状态摘要、配置摘要、依赖检查（工作区、交换目录、交接工具／日志、云龙、SDK、模型）以及近期启动诊断和服务日志的受控字段；不导出凭据、业务正文或原始日志正文。配置损坏或后台已停止时仍导出可得字段并标明缺失原因。诊断包不替代业务回执或现场重新验证。

### Windows 安装程序与管理程序

Windows 正式发布当前用户离线安装 EXE（`aireq-<版本>-windows-x64-setup.exe`、`omp-chat-<版本>-windows-x64-setup.exe`）。无参数运行打开图形安装／维护界面；带命令运行不弹窗，始终向标准输出打印 JSON：

```text
install [--root <绝对路径>] [--mode company|home] | upgrade | repair | uninstall [--purge-data]
status | verify | licenses | --help
```

- `install` 仅可首次安装；`--mode` 仅 AIReq 首次安装接受（默认 `company`），OMP Chat 不接受模式。默认数据根取本产品环境变量或 `%USERPROFILE%\.aireq`／`.omp-chat`，也可用绝对 `--root` 指定；不能是卷根、程序目录、用户主目录、另一产品根、OMP 原生目录或链接路径。`upgrade` 用于不同版本，`repair` 用于同版本，`upgrade`／`repair`／`uninstall` 可加 `--root` 核对已登记根，并可加 `--wait` 或 `--force`（互斥）。`verify` 在临时目录校验内嵌离线载荷并运行真实内嵌 SDK 自检；`status` 查询当前用户安装登记，不需要已安装即可返回 `not-installed`；`licenses` 输出内置许可全文。
- 安装程序把程序放在 `%LOCALAPPDATA%\Programs\<product>\app`，内含 `<product>.exe`、`<product>-manager.exe` 和安装登记；先通过内嵌载荷和 SDK 自检再替换程序。调用管理程序启动后台并确认全部实例就绪，再登记开始菜单产品快捷方式（打开管理窗口）、当前用户卸载入口（`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\<product>`）和登录启动项（`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，值名为显示名 `AIReq`／`OMP Chat`）。首次安装启用登录启动；升级和修复保留已有自启状态；失败回滚程序目录、配置字节、快捷方式和注册表登记，并恢复原先运行的区。升级和修复遇到不兼容数据格式或校验失败时不会替换；同版本重复安装不创建第二套登记。
- 安装和维护失败追加诊断到 `%LOCALAPPDATA%\<product>\setup.log`（参数输入错误不写执行日志）。输出 JSON 字段含 `ok`、`command`、`product`、`version`、`code`、`message`、`installed`、`installedVersion`、`root`、`mode`、`programDir`、`diagnosticLog` 与适用时的 `details`；退出码为 `0` 完成、`2` 输入错误、`3` 忙或冲突、`1` 执行失败。图形界面调用同一引擎，提供数据位置、AIReq 公司／家庭选择、修复／升级／卸载、在途任务停止策略及卸载清理确认。
- `uninstall` 停止后台、退出管理程序、移除快捷方式、登录启动与卸载登记、删除程序目录，**默认保留产品数据**。`--purge-data` 只在安装前根为空或不存在（登记为产品独占根）时允许，并按已知产品路径清理配置、数据库与回滚日志、交接状态、会话、发布副本、离线云龙库、日志及 AIReq 自由讨论工作目录 `discussion/`；不清理 `workspace/`、`exchange/`、`backups/` 或缓存目录，不跟随目录链接，不删除外部项目、共享资料、其他产品或 OMP 原生环境。非独占根返回 `unowned-data-root`，用户可改为不带清理卸载。
- 管理程序 `<product>-manager.exe`（安装目录 `app` 下）不带命令打开唯一管理窗口；命令形状为 `start|status|stop|restart|exit [--zone yellow|red] [--wait|--force]`、`autostart status|enable|disable`；支持 `--root`、`--json`，AIReq 另支持 `--mode`。`exit` 只退出托盘且要求后台全停；`tray`、`memory --pids` 是内部入口。登录自启登记以管理程序 `start` 启动后台并驻留托盘，`autostart` 读取／修改系统实际开关（`Run` 与 `StartupApproved\Run`），禁用只影响后续登录。管理窗口的配置、日志、备份、恢复和诊断通过业务程序 CLI 的同一事实执行；保存并重启只重启原来正在运行的区。关闭窗口释放窗口资源不停后台；托盘可打开窗口、打开网页、启动／重启／停止相应实例，家庭双区可分别或批量操作。登录、注销、锁屏、托盘、窗口内存去重和真实 GUI 流程须在真实 Windows 会话验收。

### Linux 红区管理

Linux 成品只提供 AIReq 公司红区命令行（无 GUI、无个人聊天、无黄区发送端）。`./aireq` 使用与 Windows 相同的适用管理命令和退出码；`--root`、`AIREQ_CONFIG_ROOT` 或 `~/.aireq` 决定产品根，配置首启写入 `mode: company` 与 `zone: red`，默认单端口 `9336`、监听 `0.0.0.0`。`run` 前台观察，`start` 后台启动并等待就绪，`status` 从当前用户本机 Unix 套接字读取真实状态，`stop` 释放写入者与监听，`restart`、`logs`、`config`、`backup`、`restore`、`doctor` 与上文约定一致；不需要、也不使用 sudo、root、系统服务、开机自启或容器。宿主重启后由人工或外部脚本重新执行 `start`。Linux 解压目录不注册安装，删除程序目录与保留／清理数据根由操作者决定。

## Linux 红区前置条件与放行核验

旧版系统级 systemd 的 `install`／`start` 路径（需 root/sudo 注册服务、服务进程可降权到登记账号）已移除，不属于现行普通用户部署，也不得用 systemd 开机自启结果替代无 root 验收。当前 Linux 红区按上节的用户态 `./aireq` 命令运行。

红区交付目标是单台 CentOS 7 x64，由无 root 权限的用户解压离线 ZIP，从命令行前台运行或后台启动。部署不要求 sudo、Bun、Node.js、OMP TUI、Docker、图形桌面、系统服务或系统目录写入；宿主重启后由操作人员或外部脚本拉起。程序、用户主目录、配置、数据库、工作文件和日志须能放在可执行、可持久写入的 NFS 挂载上，无须另备持久本地盘。程序所在挂载不得 `noexec`，部署账号须能遍历、读取、创建、修改和更名所用目录中的文件；SQLite 须使用回滚日志，并且不能禁用其所需的文件锁。用户态管理套接字使用本机临时目录，不放在 NFS 上。

### 已验证能力（当前成品；不含现场 SSH/NFS）

AIReq Linux x64 离线 ZIP（内嵌 OMP SDK `19.8.6`、Bun `1.5.0`）已在 CentOS `7.9` WSL2 环境的普通非 root 账号中实际通过：

- 内嵌 OMP SDK 会话租约（lease）获取与释放自检；
- 前台运行与后台启动、状态查询及停止；
- 本地伪终端（PTY）下的运行；
- 手动备份、恢复与诊断导出。

该验证使用隔离配置与本地环境，不代表真实目标服务器、实际 SSH 会话、真实 NFS 挂载、目标 CPU／内核或宿主重启后的行为。

### 现场放行核验

1. 核对成品 ZIP 的发布清单（产品、版本、SDK 与 Bun 要求与实际归档内 `omp-sdk.json` 一致）并记录摘要；以目标普通用户（`id -u` 不为 0）记录 `uname -rm`、`getconf GNU_LIBC_VERSION`、`lscpu`，确认系统库能提供可执行文件实际所需符号；在隔离配置下运行 `./aireq --version` 及 `./aireq --check-embedded-sdk`，确认内嵌 SDK 会话租约可获取、释放并可再次获取。
2. 只在获准的目标 NFS 挂载上准备全新目录，用 `findmnt -n -o FSTYPE,OPTIONS --target <目录>` 确认它是可执行、可持久写入的实际共享挂载（非 `noexec`）；用新的 `HOME`、`XDG_*`、`OMP_CONFIG_ROOT`、`OMP_DAEMON_DIR`、`PI_NATIVES_DIR` 与工作目录运行，验证配置、数据库、会话、附件和工作文件的读写、重开与同目录原子更名；确认 SQLite 回滚日志、持久写入和排他锁生效。锁、同步或持久写不满足时拒绝该环境交付。
3. 在目标宿主实际会话清理策略下关闭启动终端和断开 SSH，再从新终端查询状态、监听与数据访问，并确认停止后进程退出与锁释放；另验证宿主重启后由人工或外部脚本拉起。PTY、WSL2、`nohup` 或忽略 SIGHUP 的结果不能替代本项。

## 4. 权威状态

| 状态                                             | 唯一所有者                                       | 边界                                 |
| ------------------------------------------------ | ------------------------------------------------ | ------------------------------------ |
| 产品根、配置与路径校验                           | `production/product-config.ts`、`options.ts`     | GUI／CLI 共用同一解析、校验和保存规则 |
| 实例进程、代次、管理通信与维护锁                 | `production/managed-service/runtime.ts`          | 跨进程校验实例与代次；读写者独占锁   |
| 项目与 IR 来源字段、按 PI 派生的 Release         | 云龙；连接 owner 持有页面读取快照                | 普通读取复用已绑定目录               |
| 项目仓库配置、角色、SR、当前材料、文档版本和评审 | `aireq/project-settings.ts`、`aireq/workflow.ts` | UI 重读与页面目录合并后的投影        |
| 讨论初始模型与追加指令                           | `aireq/agent-models.ts`、`personalization.ts`    | OMP 提供模型，bootstrap 提供追加指令 |
| 已有技能目录与调用 | OMP | 输入器只选择和引用 |
| 原生会话、执行、队列、计划、用量与 Task          | OMP SDK                                          | 会话服务转发输入并投影实际状态       |
| 会话投影水位、回执与附件事务                     | 原生会话服务                                     | Composer 只拥有未发送草稿与引用      |
| 通用应用设置                                     | 持久化设置服务                                   | 不与 AIReq 模型／提示词共用版本      |

服务端校验身份、参数和项目角色，再提交并通知。原生执行绑定对象和会话。材料变化更新当前未确认版本，或在上一版已确认时开启下一版。服务端提供只读文件检查。定版再次校验完整性与格式，通过后在同一事务保存当前全部文件。按需评审绑定发起时的文件快照。

## 5. 业务实现与数据隔离

### 业务数据与材料

项目需求总数包括未分配 PI 的 IR；Release 仅由当前目录中的 IR 按 PI 归组，并统计其中状态为「完成」和正式需求正文至少定版过一次的需求数。后续草稿不撤销「曾定版」统计，同一 IR 不重复计数。

专用测试项目与 IR 由隔离的云龙依赖提供，工作台不增删项目。IR 增删仅在独立离线云龙中验收，正式删除接口待正式确认。角色、材料、文档版本和既有项目的仓库配置由业务操作维护。确认快照保存正文、摘要和大小；依赖清单使用纯 JSON，由右侧文档区按对应版本绘制依赖图。云龙读取合并并发请求，完成结果共享 3 秒；项目可以包含多个需求域，评论定位保留各 IR 自己的需求域。连接 owner 按工号、客户端和可选 `pageId` 保留页面快照，最后一个连接断开后仍可在 30 分钟内复用；没有 `pageId` 的快照只属于当前连接。首次普通读取可取得部分成功的目录，刷新必须等项目目录及所有 IR 列表完整成功才替换该页快照。

### 团队会话、个人会话与文件交付

- AIReq 在本区 SQLite 持久化材料、版本、角色和配置；模型目录来自 OMP 投影。需求、方案讨论与评审使用真实 OMP 执行，记录在本区 `omp-sessions/aireq/` 下；自由讨论使用独立团队作用域和 `omp-sessions/discussion/`，固定工作目录 `discussion/`，通过工号连接下的团队会话公开方法恢复、续写和停止，不读取或混入个人 TUI 历史。团队记录按操作者归因，切换区域不会串用。
- 原生会话提供握手、快照、增量、分页、命令决定查询、草稿退回确认与附件事务。Web 与宿主按当前执行目标和规则引导执行，将尚未交付的输入退回原发送者草稿；窗口关闭或设备断开不取消已接纳的后台任务。思考、Todo 和子代理记录来自 OMP 实际执行；Web 不公开桌面 Agent 进程或独立会话生命周期控制。既有技能由原生会话或工作区的 OMP 目录提供，Web 不提供私有制作、预览及发布流程。
- 文件交付是普通聊天的工具扩展：宿主只在 OMP Chat 和 AIReq 自由讨论的根会话通过 OMP SDK 注册 `publish_file` 与交付指令，需求、方案和评审不加载该工具。原生会话服务按产品实例和会话保存不可变副本并登记归属，Web 只投影文件名、大小、发布标识和实际字节对应的受支持位图类型，从 `GET /api/v1/chat/files/{id}` 下载；受支持的已发布图片由网页经 `GET /api/v1/chat/files/{id}/preview` 直接显示，非图片、SVG 与安卓 App 仅保留下载。删除会话立即删除该会话副本，链接与重启后失效，不影响源文件、其他会话副本或已下载文件。OMP Chat 保留团队模式、个人角色与提供商额度界面；AIReq 不提供这些个人入口，团队全局模型与提供商配置只允许管理员按版本读写，普通成员只能临时切换当前会话模型。

### 定版交接与红区依据

- 黄区工作流在定版事务中登记待发送代次，提交后唤醒交接发送者；另有每五分钟的完整目录检查和手动交接。检查只读取目录并比较内容摘要，内容与上次已确认交接相同且没有未确认发送时不生成包、不分配序号、不调用传输工具；内容变化或上次发送未确认时自动发送。每次发送读取完整目录和各 IR 最近一次已定版快照，草稿不进入正文；缺项目或已定版快照不可读时整包拒绝。发送使用独立递增序号与不可变唯一文件名 `aireq-transfer-<序号>-<摘要>.json`；发送意图、未决包和回执保存在本区 SQLite。已结束包只保留最近 5 份文件，回执保留，未结束或待恢复的包不清理。串行发送者合并自动触发，仅清除已覆盖代次，期间新的定版不会丢失。
- 公司黄区通过 GreeneTrans 适配器提交不可变包，按提交后连续日志中唯一文件名的 `STOR` 与完整 `226 Transfer complete.` 判断发送确认；进程退出、同名历史、日志轮换或无法唯一关联都不能算确认。明确失败自动重试；结果未知时先按原编号核对日志区间，不盲重放外部写入，下一轮可用新编号发送最新全量包。家庭黄区在本机共享 `exchange/` 目录原子发布交接包，由红区自动扫描。接收方显示接纳、导入和落地状态，黄区发送成功不代表红区已接收。正式 GreeneTrans 命令与日志形状及未验证范围见[黄区向红区传送文件](greenetrans-client.md)。
- 红区扫描前先恢复本区已有暂存状态；重复同包无副作用，同号异摘要拒绝，迟到包不回退水位；完整校验后可跳过中间版本。只有带定版依据的正文才更新需求依据；仅目录或不能确认定版的正文不能开始正式方案编写或定版。依据标识绑定项目、IR、黄区定版号与正文摘要；当前正式正文落地后即可编写，依据变化后须由项目开发成员或管理员显式核对才能通过定版预检和定版，旧核对不能代替新版本核对，重复接收同版不撤销核对。方案写入检查最新依据和落地状态，定版事务还要重新检查核对状态、角色与材料快照，历史版本不随新依据漂移；不自动改写、删除或重生成已有方案。云龙删除 IR 后的完整目录交接只将其移出红区当前列表，不删除本区已有设计、测试方案、历史版本和讨论。
- 黄区与红区各持有自己的 SQLite、工作目录、业务会话和交接目录；红区恢复与导入结果不依赖黄区回传。家庭模式两区共用产品根内的交换目录但各有独立数据目录；开发联调把黄区写入共享 `.zcode-runtime/dev/exchange`，由红区自动读取或按测试夹具准备。详细业务规则与场景以[决策](../../DECISIONS.md)及[变更规格](../../openspec/changes/split-aireq-and-omp-chat/specs/product-deployment/spec.md)为准。

## 6. HTTP、资源与访问控制

| 接入面                          | 当前行为                                                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/`（各产品独立） | AIReq 与 OMP Chat 各自静态托管本产品单页；不要求登录、部署令牌或认证 cookie。工作台只支持桌面浏览器，个人聊天支持电脑／手机浏览器与安卓同源页面 |
| `/chat`、`/chat/` | 旧双入口已移除：静态回退前返回 404，不重写到任一产品首页 |
| `/ws` | 仅 AIReq 注册；校验工号、客户端业务身份及可选 `pageId`；不校验部署令牌，仅二进制 Channel RPC，文本消息以 1003 关闭。自由讨论经同一工号连接下的团队作用域，不借用匿名个人通道 |
| `/ws/chat` | 仅 OMP Chat 注册；校验 UUID `clientId`；不校验部署令牌，仅限个人聊天公开方法，不按用户或网络来源准入，使用同一二进制协议 |
| `GET /api/v1/client/configs`    | 兼容 HTTP 接口，独立于 RPC 配置服务，当前 Web 不消费。读取 [`config/default.json`](../../config/default.json)，以 `Cache-Control: no-store` 返回 `{code:0,data:{configs:{feedbackUrl:…}}}`；不要求认证 |
| `GET /api/v1/chat/files/{id}`   | 按本产品实例与会话副本标识下载单个已发布文件，返回原文件名、字节长度和附件内容，不缓存；不接受磁盘路径，不要求登录；会话删除后返回 404。双端口开发使用网页 `/api` 代理，成品单端口同源访问 |
| `GET /api/v1/chat/files/{id}/preview` | 按同一发布标识和副本校验内联返回 PNG、JPEG、GIF、WebP、BMP 或 AVIF 图片，`Content-Type` 取实际字节类型，`Content-Disposition: inline`，不缓存；非图片返回 415，非法标识或查询返回 400，缺失、不完整或会话删除后返回 404；不接受磁盘路径，不要求登录 |
| `POST /api/v1/telemetry/events` | 严格 shared `ui`／`arms` 信封；清洗副本交诊断后返回 202 空响应；非法 JSON／字段 400，内部失败安全 500；不要求认证 |
| 静态托管                        | 配置 staticRoot 后启用；HTML `no-cache`，带内容哈希 assets 一年 immutable，其他资源重新校验；支持 HEAD、br/gzip/identity 与 `Vary: Accept-Encoding` |
| SPA fallback                    | 不覆盖 `/api/` 或 `/ws` 及其子路由；拒绝 `chat` 旧路径、目录穿越、盘符路径及 `.map`；没有可接受编码返回 406 |

浏览器标签页图标由各产品 `index.html` 内嵌 PNG 提供，静态发布目录不提供根路径的 `favicon.ico` 文件。只读材料摘要和大小取自实际正文的 UTF-8 字节。遥测 202 仅表示本服务诊断接纳，不表示第三方上传或持久化；无公开读取和重试队列。文件媒体返回字节或浏览器可达 URL，不能把服务器磁盘路径／`file://` 放入浏览器资源地址；跨源资源需 CORS，HTTPS 页面不能混用 HTTP 媒体。

服务使用 `createHttpServer` 按监听地址绑定；HTTP 与 WebSocket 不校验请求的 `Host`、`Origin` 或部署令牌。每条 WebSocket 独占 socket、协议、ChannelServer、固定身份 facade 和连接作用域；关闭只释放连接资源和订阅，不销毁共享业务所有者。HTTP 层不复制业务或重放账本；server 返回可由调用者 `stop()` 的 Bun server。页面、HTTP/API 与 WebSocket 的网络可达性由部署路由与防火墙约束；浏览器端按同源连接，AIReq 继续执行工号白名单和业务权限检查。在线名单记录接入进程看到的实际 TCP 对端；根开发启动器为 Vite 与后端生成同实例的转发凭据，外部反代接入时显示代理地址，不读 `X-Forwarded-For`；内部凭据不参与用户登录或 TUI 历史范围判断。身份来源、重连与回执见[连接身份](../../openspec/specs/aireq-connection-identity/spec.md)。

## 7. 开发、测试与源码依据

开发与自动化验收使用同一真实 OMP SDK 和隔离的应用数据、OMP 配置及工作目录；模型请求只走本地 VidaiMock，云龙使用隔离的真实 CLI 或独立离线 mock CLI。浏览器验收启动隔离的 AIReq 黄区、红区和 OMP Chat 三个实例（动态端口避开 `9332–9337`），从各产品根路径验证，不把个人聊天挂到 AIReq 路径。后端 ST 自动模式在动态回环端口启动同样的隔离实例；外部模式要求显式 `ST_BASE_URL`、`ST_RED_BASE_URL`、`ST_CHAT_BASE_URL` 且端口不冲突。详见[测试说明](../testing/unit-test-quality.md)。

- `packages/server/src/production/entry-aireq.ts`、`entry-omp-chat.ts`、`aireq-host.ts`、`chat-host.ts`、`host.ts`：产品入口、宿主装配与生命周期。
- `packages/server/src/production/options.ts`、`product-config.ts`：产品根、环境变量、配置解析与路径校验。
- `packages/server/src/production/managed-service/`：管理 CLI、本机通信、监督进程与工作进程。
- `packages/server/src/production/maintenance/`：备份、恢复、黄区水位核对与诊断包。
- `packages/server/src/aireq/http.ts`、`packages/server/src/chat/http.ts`、`packages/server/src/http.ts`：产品公开面与共享 HTTP/WebSocket 宿主。
- `packages/server/src/aireq/handoff-queue.ts`、`handoff-sender.ts`、`greene-transfer.ts`、`zone-receiver.ts`：定版触发的交接队列、发送者、公司工具适配器与红区接收。
- `packages/server/src/aireq/clouddragon.ts`：云龙 CLI 调用、返回校验与业务投影；精确原生契约见 `packages/services/src/zcode-agent/zcodeAgent.ts` 与 `packages/shared/src/zcode-protocol-v4/`。
- 产品发布壳生成见 `scripts/build-production.ts`、`scripts/build-production-entry.ts`；Windows 安装与管理程序源码见 `scripts/windows/`。

## 8. 交付与验证边界

正式交付物只有 AIReq Windows x64 离线安装 EXE、AIReq Linux x64 离线 ZIP、OMP Chat Windows x64 离线安装 EXE 和随 OMP Chat 发布的 Android APK。以下区分已有实际证据与仍需验收的外部条件；源码构建、静态检查、自动化测试和本地替身不代替成品证据：

- **已验证的 Windows 成品能力**：两款安装 EXE（内嵌 OMP SDK `19.8.6`、Bun `1.5.0`）已在普通用户账号下通过无交互 CLI 完成各自全新安装；登录自启后的实际运行状态与各自根路径 `/` 页面正常，对应同机独立全新安装与登录自启后的同时运行。两者以独立安装、产品根、端口和自启登记分别管理，可分别启停。
- **已验证的 Linux 成品能力**：AIReq Linux x64 离线 ZIP（内嵌 OMP SDK `19.8.6`、Bun `1.5.0`）在 CentOS `7.9` WSL2 普通非 root 账号中实际通过内嵌 SDK 会话租约自检、前后台运行、本地伪终端（PTY）、手动备份与恢复及诊断导出；该结果不代表现场 SSH、NFS 或目标服务器验收。
- **未验证与外部限制**：公司正式云龙与 GreeneTrans 红区落点尚未验收，黄区发送侧的日志关联仅以非业务样本确认（家庭目录交接与离线云龙仅证明业务逻辑）；Linux 现场 CentOS 7 服务器、真实 NFS 挂载与文件锁、目标 CPU／内核、关闭终端或断开 SSH 后的存活及宿主重启后人工拉起尚未现场验证；Android 实机安装、局域网／远程连接、后台与锁屏提醒和文件下载尚未验收；Windows 图形安装界面、升级／修复／卸载回滚、注销／锁屏／托盘、内存统计和家庭双区完整流程等未列入已取得证据的场景，仍须按真实会话验收。
- 发布验收按渠道记录通过、失败和未验证项，不以重新构建的其他包或另一平台结果替代；未通过的成品不发布，未取得证据的场景不标为通过。任务进度与验收证据见[变更任务表](../../openspec/changes/split-aireq-and-omp-chat/tasks.md)。
