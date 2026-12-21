# AIReq 与 OMP Chat

AIReq（产品标识 `aireq`）与 OMP Chat（产品标识 `omp-chat`）是两个独立产品，分别构建、配置、安装、运行、编号、发布和升级。已确认的产品决策以 [DECISIONS.md](DECISIONS.md) 为准；本文说明当前源码提供的启动、配置、交付与管理方式，不表示成品已经验收，未实测范围见[状态与未验证范围](#状态与未验证范围)。完整文档索引见 [docs/README.md](docs/README.md)。

| 产品 | 用途 | 正式发布物 | 网站入口 |
| --- | --- | --- | --- |
| AIReq | 芯片团队需求工作台：黄区澄清需求，红区结合代码编写方案；不含个人聊天、Android 接入或局域网发现 | Windows x64 离线安装 EXE（公司环境或家庭双区）；Linux x64 离线 ZIP（仅公司红区，CentOS 7 普通用户） | 各自根路径 `/` |
| OMP Chat | 个人电脑上的聊天服务与 Android 后端；与运行账号的 OMP TUI 共享原生会话 | Windows x64 离线安装 EXE；随该产品发布的 Android APK（构建见 [android-chat/README.md](android-chat/README.md)） | 根路径 `/` |

- 两个产品可以分别从源码启动，开发时能同时运行。AIReq 公司黄区与 OMP Chat 可在同一台 Windows 电脑独立全新安装、同时运行并分别启停，但各自使用独立的安装目录、产品根、端口及网站根入口；不提供二合一模式，也不要求共同运行。网页随各自服务端交付，不单独分发，不提供额外 Windows 便携版、容器版或桌面业务客户端；安装程序、窗口、快捷方式和发布物使用各自产品名，不向用户展示 ZCode 品牌。
- 两个产品都由网站根路径 `/` 进入，旧 `/chat` 路径已移除；只有**开发**启动器同时监听 Vite 网页端口和后端 API 端口，生产与离线成品均由单个后端端口同时提供网页、HTTP API 和 WebSocket。
- AIReq 两区都只提供团队工作台。自由讨论使用独立的团队会话作用域；正式需求、方案和评审材料由业务文档管理。OMP Chat 不包含云龙、工作台账号和角色、需求定版或跨区交接，电脑浏览器、手机浏览器、Android 与 OMP TUI 共享运行账号的原生历史。
- 本文涉及 Windows 安装程序、管理程序、家庭双区、CentOS 7 普通用户 NFS 部署和公司传输工具的界面与命令，按源码和设计契约记录；已取得的成品证据与外部未验证范围见[状态与未验证范围](#状态与未验证范围)。

## 快速开始

### 环境与安装

- Bun：Windows 与 Linux 均为 **1.5.0**，由 [mise.toml](mise.toml) 固定；须与本平台原生 OMP SDK 归档内清单声明的 Bun 版本一致，以实际归档清单为准。
- pnpm **10.33.2**，由 [package.json](package.json) 的 `packageManager` 固定，用于 workspace 依赖管理；不要求安装 Node.js 或全局 pnpm。
- 源码开发、打包与测试还需要本机 OMP SDK 归档（默认 `.zcode-runtime/sdk/omp-sdk-win32-x64.zip` 或 `.zcode-runtime/sdk/omp-sdk-linux-x64.zip`，也可用 `OMP_SDK_ZIP`/`OMP_SDK_SHA256` 指定）。从 [OMP SDK 发行页](https://cnb.cool/jchanghong/bin/-/releases) 获取匹配本机平台、架构和固定 Bun 版本的 x64 归档并按发布方 SHA-256 校验后使用；Windows 可在停止使用该 SDK 的本地进程后运行 `bun run updateOmpSdk`，按发布方摘要校验后原位替换默认 Windows x64 归档并清理旧解包缓存，失败时保留原 ZIP。正式成品内嵌 SDK，目标机不要求预装 OMP TUI 或开发工具。
- 浏览器验收使用真实 Chromium；开发联调与自动化测试需要的模型由本地 VidaiMock 提供，不读取真实模型凭据。Android 构建与连接说明见 [android-chat/README.md](android-chat/README.md)。

```bash
mise install
bun run bootstrap
```

不使用 mise 时，先安装对应平台的固定 Bun 版本，再执行 `bun run bootstrap`。`bootstrap` 校验工具链、处理已打补丁的依赖、安装 workspace 依赖，并构建服务端与两个产品的网页产物。

只安装或同步依赖：

```bash
bun x --bun --package pnpm@10.33.2 pnpm install
```

不要使用 `bun install` 或系统 pnpm／Corepack shim 代替上述入口。首次获取包管理器和依赖需要 registry 或可用的本地缓存。

### 开发启动

开发启动器以隔离配置、隔离工作目录、隔离 OMP 环境和本地 VidaiMock 启动单个产品实例；两个产品可同时运行，不使用正式产品根，也不读取常用 OMP 凭据。默认配置在 `.zcode-runtime/dev-config/<product>/<product>.yaml`（首启自动生成），各实例数据位于 `.zcode-runtime/dev/<instance>/`，AIReq 黄红区共享 `.zcode-runtime/dev/exchange`。开发模式忽略配置中的 `profile`、`computer`、`dataDir`、`workspace`、`redWorkspace` 和 `exchange`。

```bash
# AIReq 开发实例，默认黄区
bun run dev
# AIReq 家庭红区开发实例（与黄区共享开发交换目录）
bun run dev --zone red
# OMP Chat 开发实例
bun run dev:chat
```

| 开发实例 | 网页端口 | 后端 API／WebSocket 端口 |
| --- | --- | --- |
| AIReq 黄区 | `9332` | `9334` |
| AIReq 红区（家庭模式） | `9432` | `9434` |
| OMP Chat | `9532` | `9534` |
| VidaiMock（全机共用，保留端口） | — | `9337` |

VidaiMock 首次由开发启动器准备或复用 `127.0.0.1:9337`；可用 `VIDAIMOCK_BIN` 指定官方本地可执行文件，未指定时使用 `.zcode-runtime/vidaimock/vidaimock.exe`（Windows）或 `.zcode-runtime/vidaimock/vidaimock`（Linux），缺失或版本不符时启动失败，不自动下载。VidaiMock 进程在开发实例退出后可能继续运行；修改其配置后须手动重启该模型实例。开发入口参数为 `[--root <目录>] [--product aireq|omp-chat] [--zone yellow|red] [--mode company|home]`；`--config <YAML>` 仅用于内部联调，正式用户不要依赖。

### 源码生产启动

源码生产启动不启动 Vite：后端读取产品根内配置，从 `packages/web/dist/<product>/` 提供静态网页，并以单个端口提供网页、HTTP API 和 WebSocket。先在仓库执行过一次构建（`bun run bootstrap` 或 `bun run build`），否则缺少网页资源会拒绝启动。

```bash
bun run build
# AIReq 单独使用隔离产品根，避免写入默认 ~/.aireq
bun run prod --root "D:\aireq-runtime"
# AIReq 家庭双区：两个独立进程共用同一产品根，黄区和红区使用不同端口
bun run prod --root "D:\aireq-home" --mode home --zone yellow
bun run prod --root "D:\aireq-home" --mode home --zone red
# OMP Chat 单独使用隔离产品根，避免写入默认 ~/.omp-chat
bun run prod:chat --root "D:\omp-chat-runtime"
```

源码生产的默认产品根是产品专属环境变量或 `~/.aireq`／`~/.omp-chat`（不再读取仓库根配置或 `.zcode-runtime`）；为避免影响已有正式安装，建议用 `--root` 指向独立目录。首次使用空产品根时会自动生成 `<product>.yaml`（AIReq 写入所选 `mode` 和 `zone`，Linux 离线固定公司红区；OMP Chat 不含区或模式）；非空根缺少配置会拒绝启动，不会悄悄创建空库。修改配置后须重启实例。

| 源码生产实例 | 默认端口（单端口） |
| --- | --- |
| AIReq 公司黄区或独立红区 | `9336` |
| AIReq 家庭红区 | `9436` |
| OMP Chat | `9335` |

- 源码生产命令参数：`[--root <目录>] [--product aireq|omp-chat] [--zone yellow|red] [--mode company|home]`；`--root` 与内部诊断用途的 `--config <YAML>` 不能同时使用，正式用户通过 `--root`、环境变量或默认目录管理产品根，不直接维护内部 `--config` 文件。默认监听 `0.0.0.0`。OMP Chat 不接受 `--zone` 或 `--mode`；Linux 官方离线构建只接受 AIReq 公司红区。
- 旧启动参数 `-P`／`--profile`、`--host`、`--apiPort`、`--webPort`、`--workspace`、`--computer`、`--data-dir`、`--append-admin`、`--use-clouddragon` 不再支持，传参会报错并提示改用根内 `<product>.yaml` 的对应字段；旧 `/chat` 入口、系统级 systemd 服务命令、旧 Windows ZIP 与 `aireq-desktop-launcher.exe` 也已移除，不保留兼容别名。

## 配置与环境变量

### 产品根与环境变量

产品根按“命令行显式指定 `--root` > 本产品专属环境变量 > 当前用户默认目录”的顺序选择；指定了不可用的路径会明确失败，不会改用空目录。安装程序、管理程序、后台程序、管理和维护 CLI 共用同一规则。

| 归属 | 环境变量 | 默认位置 | 说明 |
| --- | --- | --- | --- |
| AIReq 产品根 | `AIREQ_CONFIG_ROOT` | `~/.aireq` | 环境变量必须为绝对路径；根内保存 `aireq.yaml` 及适用数据 |
| OMP Chat 产品根 | `OMP_CHAT_CONFIG_ROOT` | `~/.omp-chat` | 仅 Windows 正式部署；环境变量必须为绝对路径 |
| OMP 原生环境 | `OMP_CONFIG_ROOT` | 按 OMP 原生规则 | 外部原生配置与会话来源，不是产品根；备份时另行安排 |

- 产品根不能与程序目录、另一产品根、`OMP_CONFIG_ROOT` 或 OMP 原生默认目录重叠，也不能使用另一产品已占用的根；用于正式部署的根不能通过目录链接指向别处，配置中的区数据目录、自由讨论目录和家庭交换目录同样不能是链接。
- 开发启动不继承 `AIREQ_CONFIG_ROOT` 或 `OMP_CHAT_CONFIG_ROOT`，默认使用仓库内开发沙箱；传 `--root` 时把该目录作为开发配置和沙箱位置。
- `OMP_SDK_ZIP`、`OMP_SDK_SHA256` 和 `VIDAIMOCK_BIN` 只影响源码开发／构建时的 SDK 与模型替身选择；发布成品内嵌 SDK。`OMP_CONFIG_ROOT` 与 `OMP_PROFILE` 沿用 OMP 原生规则，模型与凭据由 OMP 管理，不写进产品配置或本文环境变量表。
- 旧部署环境变量（`PORT`、`ZCODE_ZONE`、`ZCODE_SERVER_HOST`、`ZCODE_WEB_PORT`、`ZCODE_DATA_DIR`、`ZCODE_SERVER_WORKSPACE`、`ZCODE_CLOUDDRAGON_MODE`）不再用于覆盖部署配置。网页头像构建变量 `VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE` 可在构建前通过 `.env.local` 配置，未配置时显示通用头像。

### 配置文件字段

每个产品只读自身产品根内的 `aireq.yaml` 或 `omp-chat.yaml` 一份严格 UTF-8 YAML，不叠加环境变量覆写、`.env` 或其他配置文件。相对路径按配置文件所在目录解析；`dataDir` 仅保留给源码内部 `--config` 用法，正式产品根不接受 `dataDir`；`webPort`、`redWebPort` 仅用于源码开发双端口，单端口生产部署不接受它们。字段参考模板见 [aireq.example.yaml](aireq.example.yaml)，但不要求用户手工复制：空根首次启动会自动生成最小配置。

| 字段 | 适用 | 说明 |
| --- | --- | --- |
| `product` | 两者 | `aireq` 或 `omp-chat`；与启动的成品不一致时拒绝启动 |
| `host` | 两者 | 监听地址，默认 `0.0.0.0`；不接受空白或路径字符 |
| `apiPort` | 两者 | 后端 HTTP/API/WebSocket 端口；默认见上表；`9337` 保留给 VidaiMock |
| `workspace` | 两者 | Agent 工作目录，默认数据目录下的 `workspace`；可在根外，备份时不计入 |
| `profile` | 两者 | OMP Profile 名（合法小写名）；省略则沿用 OMP 原生规则；不保存凭据 |
| `computer` | 两者 | 同时控制 OMP 浏览器与计算机工具；Windows 默认开启，Linux 默认关闭；不写回 OMP 原配置；启动输出显示实际值 |
| `mode` | AIReq | `company`（公司环境）或 `home`（家庭测试）；Windows 安装默认公司，Linux 离线固定公司红区 |
| `zone` | AIReq | `yellow` 或 `red`；Linux 离线固定红区；家庭配置记录黄区入口，红区进程显式选 `--zone red` |
| `redApiPort` | AIReq 家庭 | 家庭红区端口，默认 `9436`；仅 `mode: home` 可用 |
| `redWorkspace` | AIReq 家庭 | 家庭红区工作目录；仅 `mode: home` 可用 |
| `useClouddragon` | AIReq 公司黄区 | 公司黄区默认使用正式云龙；设为 `false` 可禁用。红区与家庭模式不接受 `true`；家庭黄区固定使用内置离线云龙 |
| `appendAdmins` | AIReq | 本次启动追加管理员的公司账号字符串列表，去空格、转小写并去重；保留在文件中时每次启动都会重新授权，移除后须重启才撤销；不写数据库 |
| `exchange` | AIReq | 交接目录。家庭默认 `<产品根>/exchange`，必须位于产品根内且独立于 `yellow/`、`red/`；公司默认写入各自区的 `outbox/` 或读取 `inbox/`。家庭根不接受链接 |
| `transferTool`、`transferLog` | AIReq 公司黄区 | 正式单向传输工具（GreeneTrans）与日志路径；家庭模式不接受。公司黄区缺少配置时发送失败，不会改用家庭目录交接 |
| `dataDir` | 内部 `--config` | 仅源码内部文件用法；正式产品根的数据位置由 `--root` 决定 |
| `webPort`、`redWebPort` | 开发 | 仅开发 Vite 双端口，或内部 `--config` 联调；单端口成品拒绝 |

配置中的旧字段或已被产品边界拒绝的字段（如 OMP Chat 的 `mode`、`zone`、`useClouddragon`、`appendAdmins`、`exchange`、`transferTool`、`transferLog`）会报错，不会静默忽略。

配置校验失败（非法 YAML、重复键、锚点/别名、未知字段、端口冲突、禁用字段或路径重叠）时不会覆盖原配置，也不会以默认值启动。管理入口区分已保存的期望值与实际运行值；运行中的实例需要重启才生效。

修改配置使用 `<product> config validate --file <候选 YAML>` 与 `config save --file <候选 YAML> [--restart [--wait|--force]]`：保存前对将使用的监听地址做实际端口预检（端口被占用返回冲突 `3`，不覆盖原配置；已运行实例沿用原地址时跳过该区检查；预检通过不保证稍后仍空闲）。普通保存只原子替换根内配置，不自动重启；带 `--restart` 时按原运行集停止、替换并重启（切换 `mode` 时按新模式的适用区启动），有在途任务时须选 `--wait` 或 `--force`。候选启动失败会报告真实失败，恢复原配置并尝试恢复原运行实例。GUI 的「保存并重启」调用同一规则。

### 家庭双区

AIReq 的 `mode: home` 是一次安装、独立运行黄红两区的部署方式，适用于 Windows 公司外测试和个人环境；它与公司环境使用同一套业务和交接规则：

- 黄区和红区各有独立端口、数据目录（`<产品根>/yellow`、`<产品根>/red`）和运行状态，可单独启停、重启、查询和备份；停止一区不影响另一区。
- 家庭黄区使用内置离线云龙示例库（`<产品根>/yellow/clouddragon.sqlite`）；首次使用提供示例项目、需求、版本和评论，允许增删数据，仅显式重置才恢复示例。正常重启和升级不会重置。已有的 `aireq clouddragon` 命令管理该离线库，详见[云龙 CLI 实现参考](docs/architecture/clouddragon-cli.md)。
- 家庭黄区向红区写交接包时，在家庭 `exchange` 目录完成原子发布，红区自动扫描导入；不要求人工复制，业务规则与公司传输相同。手工使用正式包时仍使用真实 OMP 配置和模型，离线云龙只替代云龙。
- 家庭管理操作不带 `--zone` 时默认作用于两区（如 `status`、`stop`）；备份、恢复和带 `--output` 的 `doctor` 必须显式选 `--zone`。

## 数据、备份与诊断

### 产品根内容与移动

产品程序与持久数据分离。产品根统一容纳本产品的配置、数据库、业务会话、发布副本、交接状态、日志、缓存和默认备份；AIReq 在根内按 `yellow/`、`red/` 存放分区数据，家庭交换目录位于根内独立的 `exchange/`。项目代码、共享业务文档和 OMP 原生环境（`OMP_CONFIG_ROOT` 及运行账号的原生会话历史）位于产品根之外，产品根不改变它们的归属。

停机移动：先停止本产品全部适用实例，复制整个产品根到新位置，再把 `--root` 或对应环境变量指向新位置后启动。配置中的相对路径随根一起移动；绝对路径、外部工作目录、项目与共享文档、`OMP_CONFIG_ROOT` 和 OMP 原生个人历史需自行安排与保留，不能只复制产品根来备份个人原生历史。旧目录不会自动删除。

### 手动备份与恢复

只在显式请求时备份和恢复，不设定时自动备份。备份以停止写入后的同一代数据为界，包含产品配置、数据库（含配对回滚日志）、团队会话记录、附件与已发布文件副本、工作目录（位于产品根内时）、待投递／已接纳交接状态和 AIReq 离线云龙库；备份清单记录产品、区、数据格式、文件大小与 SHA-256、排除项和被跳过的目录链接。**不包含**日志、缓存、已有备份、家庭 `exchange` 目录中的文件、外部传输工具与日志、外部工作区／项目／共享文档、OMP 原生配置与个人历史。

```bash
# 先停止目标实例（家庭模式两区都须停止），再手动备份；默认输出到 <产品根>/backups/
aireq.exe backup --root "C:\AIReq 数据" --zone yellow
aireq.exe backup --root "C:\AIReq 数据" --zone yellow --output "D:\aireq-backups\2026-12-20"
# 恢复前核对备份来源；目标已有数据需显式 --confirm，不匹配的产品或区域会被拒绝
aireq.exe restore --root "C:\AIReq 数据" --zone yellow --input "D:\aireq-backups\2026-12-20" --confirm
```

- 维护操作（`stop`、`restart`、`backup`、`restore`）默认不中断在途任务；可用 `--wait` 等待任务排空后停止，或 `--force` 明确中断（二者互斥）。备份与恢复会取得目标实例的独占管理锁，实例仍在运行时返回忙冲突；家庭双区备份／恢复还要求另一区也处于停止状态（不带 `--zone` 的 `stop` 可停止两区）。
- 恢复先在目标文件系统暂存并校验每个文件的产品、区域、大小和摘要，再原子换入；失败时撤回已换入的文件并恢复原数据，不会自动重放业务写命令。链接、未登记文件、缺失文件、损坏备份或错误产品／区域的备份都会被拒绝。
- 恢复黄区备份后，发送序号可能落后于已发送或红区已接收的水位；在人工核对红区显示的已接收水位前，黄区发送会保持暂停。停止黄区并核对后执行下列命令清除暂停并设置新的发送序号（不需要 `--input`／`--confirm`）：

```bash
aireq.exe restore --root "C:\AIReq 数据" --zone yellow \
  --sent-watermark 12 --received-watermark 11 --next-sequence 13
```

`--sent-watermark` 不得低于本地记录的高水位，`--next-sequence` 必须高于发送和接收水位；确认后须启动黄区才继续交接。该操作不建立红区向黄区的反向链路，也不静默复用旧编号。

### 日志、启动诊断与诊断包

- 运行日志固定为四个文件：`<产品根>/[区/]logs/debug_<product>.log`、`info_<product>.log`、`warn_<product>.log`、`error_<product>.log`，附产品、版本和区域；单文件达到 50 MB 时清理到 40 MB 以内，不生成备份文件。`<product> --root <目录> logs [--zone ...]` 只打印日志目录，不启动应用。
- 启动失败时写入独立的启动诊断而不是只在终端：Windows 为 `%LOCALAPPDATA%\AIReq\startup.log`（AIReq）或 `%LOCALAPPDATA%\omp-chat\startup.log`（OMP Chat）；Linux 为 `${XDG_STATE_HOME:-$HOME/.local/state}/aireq/startup.log`。每条记录包含版本、产品、区域、操作、阶段及受控错误原因，不记录凭据或业务正文；Windows 安装程序自身失败诊断写入 `%LOCALAPPDATA%\<product>\setup.log`。
- 诊断包用 `doctor` 导出，默认写入 `<产品根>/diagnostics/diagnostics-<时间>-<标识>.json`，也可用 `--output <文件>` 指定；家庭双区指定 `--output` 时必须同时指定 `--zone`。诊断包含程序版本、运行状态、配置摘要、系统环境、外部依赖检查（工作区、交换目录、交接工具/日志、云龙、SDK、模型）及近期启动和服务日志的受控字段；配置损坏或后台已停止时仍可导出可得信息和缺失原因。诊断包不能代替业务回执。

## Windows 安装与管理

Windows 只发布当前用户离线安装 EXE，不要求管理员权限，不需要预装 Bun、Node.js、OMP TUI 或联网安装依赖。安装程序同时提供图形界面和无人值守命令行；同一套操作覆盖安装、升级、修复、卸载、状态、验证和许可查看。AIReq 公司黄区与 OMP Chat 可在同一台 Windows 电脑分别以各自安装 EXE 和独立产品根全新安装、同时运行并分别启停；它们各自使用独立安装目录、端口（默认 AIReq `9336`、OMP Chat `9335`）、开始菜单快捷方式、卸载登记、登录自启项和网站根 `/`，不得共用产品根或覆盖另一产品。

开箱使用：AIReq 图形安装选择公司环境或家庭测试并确认数据位置；OMP Chat 使用默认值即可一键安装。安装后立即启动并在当前用户桌面后台运行，默认提供端口与工作目录且不需要手写配置文件；没有可用模型时页面明确提示配置，不要求手写配置，模型探测失败也不阻止查看已有本地材料和历史。

### 命令行安装与维护

安装程序文件名默认为 `aireq-<版本>-windows-x64-setup.exe` 或 `omp-chat-<版本>-windows-x64-setup.exe`（见[构建与发布](#构建与发布)）。无参数运行打开图形界面；带命令运行时始终向标准输出打印 JSON（也可显式加 `--json`），不弹窗、不等待交互输入。

```powershell
# 首次安装：下面两条 AIReq 命令二选一，默认 company。--root 可省略，默认使用产品环境变量或 ~/.aireq、~/.omp-chat
.\aireq-0.1.1-windows-x64-setup.exe install --root "C:\AIReq 数据"
.\aireq-0.1.1-windows-x64-setup.exe install --root "C:\AIReq 家庭数据" --mode home
.\omp-chat-0.2.1-windows-x64-setup.exe install
# 查询、验证离线载荷与 SDK、查看许可
.\omp-chat-0.2.1-windows-x64-setup.exe status
.\omp-chat-0.2.1-windows-x64-setup.exe verify
.\omp-chat-0.2.1-windows-x64-setup.exe licenses
# 维护操作示例，按需选一条，不要顺序执行（可加 --root <已登记根>；--wait / --force 仅用于 upgrade、repair、uninstall 且互斥）
.\aireq-0.1.1-windows-x64-setup.exe upgrade --wait
.\aireq-0.1.1-windows-x64-setup.exe repair
.\aireq-0.1.1-windows-x64-setup.exe uninstall
.\aireq-0.1.1-windows-x64-setup.exe uninstall --purge-data
```

- 命令形状：`install [--root <绝对路径>] [--mode company|home] | upgrade | repair | uninstall [--purge-data] | status | verify | licenses | --help`。`--mode` 仅 AIReq 首次安装接受，OMP Chat 不接受 `--mode`、`--zone`；维护命令的 `--root` 只用于核对已登记的数据根，不能改换位置。
- 程序安装到 `%LOCALAPPDATA%\Programs\<product>\app`，内含 `<product>.exe`、`<product>-manager.exe` 和安装登记；默认数据根为 `%USERPROFILE%\.aireq` 或 `%USERPROFILE%\.omp-chat`（或安装时指定的绝对路径），不能是卷根、用户主目录、程序目录、另一产品根、OMP 原生目录或其子目录，且安装根不能经过目录链接。
- 首次安装先执行内嵌载荷与真实 OMP SDK 自检，启动后台并确认全部实例就绪后，再登记开始菜单快捷方式、当前用户系统卸载入口和登录启动项。安装登记与快捷方式使用产品显示名 `AIReq`／`OMP Chat`。
- 退出码：`0` 完成；`2` 输入参数错误；`3` 忙或冲突（已安装、版本规则不符、根冲突、数据格式冲突、已有维护占用、非产品独占根等）；`1` 执行失败，包括校验失败或回退失败。JSON 包含 `ok`、`command`、`product`、`version`、`code`、`message`、`installed`、`installedVersion`、`root`、`mode`、`programDir`、`diagnosticLog` 和适用时的 `details`。图形界面的环境选择、数据位置、修复／升级／卸载、停止策略与清理选项调用同一实现；失败信息显示诊断日志路径。
- Windows PowerShell 5.1 解析 JSON 注意事项：安装程序、管理程序与业务 CLI 的 JSON 输出为 UTF-8；直接管道给 `ConvertFrom-Json` 可能按控制台默认代码页解码，使中文错误信息乱码。调用前先设 `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`，或用保留原始字节的重定向写入文件后以 `Get-Content -Raw -Encoding UTF8` 读取再解析；命令结果以进程退出码（`$LASTEXITCODE`）为准，`--json` 不改变退出码约定。
- 同版本再次安装使用 `repair`，不同版本使用 `upgrade`；安装命令发现已安装会提示维护命令，不会重复登记。升级、修复和卸载遇到在途任务默认返回忙冲突（退出码 `3`），可用 `--wait` 等待或 `--force` 明确中断。升级或修复停止相关实例、保留原配置并替换程序目录；启动失败时恢复旧程序、原配置和原先运行的区。数据格式版本不兼容时拒绝停机替换。两步骤之间不会把半成品报为就绪。

### 管理程序、托盘与登录启动

已安装产品用 `%LOCALAPPDATA%\Programs\<product>\app\<product>-manager.exe` 管理；不带命令运行打开唯一的管理窗口，带命令则作为无交互 CLI 输出 JSON（可加 `--json`）。开始菜单快捷方式和登录启动登记都显式带上安装根与模式。

```powershell
# 管理后台（AIReq 家庭模式可加 --zone yellow|red；不带时作用两区）
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" start --root "C:\AIReq 家庭数据" --mode home
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" status --root "C:\AIReq 家庭数据" --mode home --zone yellow --json
& "$env:LOCALAPPDATA\Programs\aireq\app\aireq-manager.exe" stop --root "C:\AIReq 家庭数据" --mode home --wait
# 启停登录自启（反映系统实际开关；禁用只影响后续登录）
& "$env:LOCALAPPDATA\Programs\omp-chat\app\omp-chat-manager.exe" autostart status --root "$env:USERPROFILE\.omp-chat"
& "$env:LOCALAPPDATA\Programs\omp-chat\app\omp-chat-manager.exe" autostart disable --root "$env:USERPROFILE\.omp-chat"
```

- 管理命令：`start|status|stop|restart|exit`、`autostart status|enable|disable`；所有命令支持 `--root`（默认按产品环境变量或用户默认根）和 `--json`，AIReq 另支持 `--mode company|home`，分区操作支持 `--zone`；`--wait`／`--force` 仅用于 `stop`、`restart`。退出码同样为 `0/1/2/3`。`tray` 和 `memory --pids` 是内部入口，不供用户手工调用。配置读写、日志、备份、恢复和诊断由业务程序的 CLI 完成（`<product>.exe --help`）。
- 登录启动登记在 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`（值名为产品显示名），以无窗口方式启动管理程序及后台，不注册系统服务。可在 Windows「设置 → 应用 → 启动」或 `autostart` 命令开关；管理窗口显示系统实际状态。登录启动无弹窗，后台异常退出在托盘和管理窗口报告。
- 管理窗口显示实际运行状态、版本、运行时长、应用内存总量、本机与局域网地址；AIReq 另显示区域、云龙模式、交接状态和恢复水位校对入口。内存只合计本产品归属进程（管理程序只计一次，不含外部浏览器或独立 TUI），采集不到时显示不可用而不是 0。按钮提供打开网页、启动、停止、重启、自启开关、配置、日志、数据目录、备份、恢复、导出诊断和家庭两区批量操作；配置界面区分期望值与原运行值，需要时提供「保存并重启」，只重启原来正在运行的区。
- 关闭管理窗口不停止后台；托盘（双击或右键菜单）可重新打开窗口、打开网页、启动／重启／停止对应实例（家庭双区可分别或批量操作）。锁屏后后台、普通聊天和非桌面任务继续运行，不保证锁屏桌面的截图和输入可用；注销或关机时管理进程停止本产品后台。登录自启已在本机重启后验证；注销、锁屏、托盘和图形安装须单独验收。

### 升级、修复、卸载与数据归属

- 日常升级由用户主动取得新版安装 EXE，再执行安装程序的 `upgrade`（不同版本）或 `repair`（同版本）；不提供联网自动更新。升级保留该产品的配置、数据目录与登录自启设置；配置由用户主动维护，升级不导入旧产品数据格式。
- 升级当前有任务时默认等待确认，不会静默中断；`--wait` 等待在途任务结束，`--force` 明确中断并记录未决状态。替换前须确认旧进程释放写权和端口；替换失败回退旧程序、原配置与原先运行的实例。
- `uninstall` 停止并移除选中产品，取消登录启动、开始菜单快捷方式和当前用户卸载登记，**默认保留产品数据**。只有在安装前根为空或不存在（产品独占根）时才能同时选择 `--purge-data`；清理只删除已知产品文件（配置、数据库与回滚日志、交接状态、会话记录、发布副本、离线云龙库、日志及 AIReq 自由讨论工作目录 `discussion/` 等），不清理 `workspace/`、`exchange/`、`backups/` 或缓存目录，不跟随目录链接，绝不删除外部项目、共享文档、另一产品数据、OMP 配置或 TUI 历史。安装前已有内容的根会以 `unowned-data-root` 拒绝清理，用户仍可取消清理并保留数据卸载。

## Linux 红区部署

Linux x64 只发布 AIReq 公司红区离线 ZIP（`aireq-<版本>-linux-x64-red.zip`），必须在 **CentOS 7 x64、普通用户、无 root 权限**环境中运行。ZIP 解压到可执行目录即可使用，含 `aireq` 可执行文件与 `release.json`，不要求 sudo、Bun、Node.js、OMP TUI、Docker、图形桌面或系统组件，不写系统目录，也不注册系统服务。没有 Linux GUI，也不发布个人聊天或黄区发送端。

```bash
unzip aireq-0.1.1-linux-x64-red.zip -d "$HOME/aireq-app"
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
- 共享盘部署时程序、用户主目录、配置、数据库、工作文件和日志都可以放在可执行、可持久写入并支持必需文件锁的 NFS 挂载上；程序所在挂载不得 `noexec`，SQLite 使用回滚日志并拒绝不满足锁／持久化条件的危险写入。具体要求、已有证据、未实测边界和放行复核步骤见[后端拓扑的 Linux 红区核验](docs/architecture/backend-topology.md#linux-红区前置条件与放行核验)。
- Linux 离线包不在系统安装，删除解压后的程序目录即可停止使用程序；产品数据根独立保存，按需手工保留或清理，不涉及 Windows 安装登记。

## 构建与发布

### 源码构建与页面产物

```bash
bun run build          # 服务端打包与两个产品的网页构建
bun run build:server   # 生成 packages/server/dist/aireq.js 与 packages/server/dist/omp-chat.js
bun run build:web      # 同时构建 packages/web/dist/aireq 与 packages/web/dist/omp-chat
bun run build:web:aireq
bun run build:web:chat
```

每个产品的网页构建只输出一个 `/` 入口（`packages/web/dist/<product>/index.html`），不生成旧 `/chat` 目录。构建产物保留代码高亮按需从同源加载的 `.wasm` 资源、第三方声明和版本标记；`bun run build` 不下载 SDK 或模型。打包后的服务端入口可按产品直接运行：`bun packages/server/dist/aireq.js --root <产品根>` 或 `bun packages/server/dist/omp-chat.js --root <产品根>`，默认从仓库内 `packages/web/dist/<product>/` 提供该产品静态页面，并按配置中的 `host`、`apiPort` 提供 HTTP/API 与 WebSocket；缺少网页资源时会提示先构建对应产品。

### 正式交付物构建

在目标平台 x64 构建机上，使用与固定 Bun 版本匹配的 OMP SDK 归档和发布方 SHA-256 构建。发布版本来自根 `package.json` 的 `productVersions.aireq` 与 `productVersions.omp-chat`；两个产品独立编号。

```sh
# Windows x64：生成安装 EXE（AIReq 或 OMP Chat）
bun run build:prod <omp-sdk.zip> <sha256> --product aireq
bun run build:prod <omp-sdk.zip> <sha256> --product omp-chat
# Linux x64：只允许 AIReq 公司红区 ZIP
bun run build:prod <omp-sdk.zip> <sha256> --product aireq
```

- 命令形状：`bun run build:prod <omp-sdk.zip> <sha256> [输出路径] --product aireq|omp-chat`。默认输出：Windows 为 `dist/aireq-<版本>-windows-x64-setup.exe` 或 `dist/omp-chat-<版本>-windows-x64-setup.exe`；Linux 为 `dist/aireq-<版本>-linux-x64-red.zip`。输出路径不能指向输入的 SDK 归档（包括硬链接或大小写差异的同一文件），输出后缀必须为 Windows `.exe` 或 Linux `.zip`。
- Windows 安装 EXE 内嵌离线载荷（含 `release.json`、`<product>.exe`、`<product>-manager.exe`）；Windows 构建须使用 Bun **1.5.0** 做 AOT 宿主编译（失败不回退普通版），还需系统 `tar.exe` 和 .NET Framework 4.x x64 `csc.exe`，不依赖目标机联网。Linux ZIP 只含 `aireq` 与 `release.json`，构建使用 Bun **1.5.0**、`zip` 和 `unzip`；ZIP 构建成功不等于已在 CentOS 7 或 NFS 验收。
- 构建机需要有效 Git 提交（写入发布清单）、平台匹配且 Bun 版本一致的 OMP SDK 归档（实际 SDK 版本、提交与所需 Bun 以归档内 `omp-sdk.json` 清单为准）、仓库依赖，以及构建 SDK 锁文件依赖时可用的网络或完整本地缓存。`release.json` 记录产品、版本、目标、提交、Bun 与 SDK 版本及摘要、网页摘要、会话协议、数据格式和（AIReq）业务契约版本；同一产品的安装器、管理程序、CLI、日志和网页引用同一发布标识。
- 成品命令 `--version`（输出 `product/version omp-sdk/<版本>`）、`--licenses`、`--build-info` 不要求启动配置；`--check-embedded-sdk` 装载真实内嵌 OMP SDK 并申请、释放临时会话写权，用于构建自检和隔离验收，执行时应使用隔离的 `OMP_CONFIG_ROOT`、`OMP_DAEMON_DIR` 和临时工作目录。
- AIReq 离线云龙命令只编译进 Windows AIReq 成品：`aireq.exe clouddragon [--root <家庭产品根>] [--zone yellow] <资源> <动作>`，只操作所选家庭黄区实例的离线库；公司环境或红区拒绝执行。用法示例见[云龙 CLI 实现参考](docs/architecture/clouddragon-cli.md#家庭开发机)。

## 测试

- 前端、后端、共享逻辑与工程脚本的单元测试运行 `bun run test:ut`，每轮输出覆盖率并生成 `.tmp/ut-coverage/index.html`。有用例失败，或全局行、语句、函数覆盖率中任一项低于 90%，命令即失败；分支覆盖率仍报告，但不影响通过。测试环境与覆盖范围见[单元测试说明](docs/testing/unit-test-quality.md)。
- 浏览器验收运行 `bun run test:e2e`，使用真实无头 Chromium。启动器在临时根下为 AIReq 黄区、红区与 OMP Chat 分别启动独立开发实例，动态分配 `9332–9337` 以外的端口并隔离数据、配置、模型和 OMP 环境；AIReq 两个区与 OMP Chat 各自访问自己的 `/`，不再把个人聊天挂到黄区路径下。模型请求只走本地 VidaiMock。
- 后端 ST 运行 `bun run test:st`：未设置外部地址时，启动器自动在动态回环端口启动隔离的 AIReq 黄区、红区和 OMP Chat 后端，不启动 Vite，使用整机共用的 `127.0.0.1:9337` VidaiMock，结束时只停止本轮启动的后端并清理临时目录。显式设置 `ST_BASE_URL`（AIReq 黄区）、`ST_RED_BASE_URL`（红区）或 `ST_CHAT_BASE_URL`（OMP Chat）时连接已启动实例；只设置 `ST_RED_BASE_URL` 而不设置 `ST_BASE_URL` 无效，端口不能冲突且须避开 `9332–9337`。业务夹具、完整两轮验收、跳过判定与失败产物见[测试说明](docs/testing/unit-test-quality.md)。
- 首次代码检查按变更范围执行 `bun run typecheck`、`bun run lint`、`bun run architecture:check --changed` 和 `bun run knip`；前端改动关注 React Hooks 规则，模型与浏览器规则见测试说明。

## 依赖与清理

Bun 和 Vite 直接消费 workspace 源码。跨包导入使用包 manifest 的公开 `exports`，类型检查使用 `tsc -b`。升级补丁依赖时，同时核对根 manifest 的 `pnpm.patchedDependencies`、[补丁](patches)和[锁文件](pnpm-lock.yaml)。产品边界、公开入口和依赖方向由 [architecture-policy.yaml](architecture-policy.yaml) 与 `bun run architecture:check` 约束，说明见[模块所有权](docs/architecture/pure-web-module-ownership.md)。

`bun run knip` 扫描所有工作区的 JS／TS 和应用静态资源（CSS、HTML、PNG、SVG、MP3、SQL），默认包含测试，不含 Git 忽略的构建产物和依赖；`bun run knip --files` 只看整文件候选。Markdown 文档和其他不参与模块引用图的文件不由 Knip 判定；保留组件仍可出现在报告中，不得仅据此删除。删除前还须核对动态路径、构建扫描、测试和公开契约。

`bun run clean` 清理根目录与各包的 `dist`、`*.tsbuildinfo`；`bun run clean:deps` 额外清除对应的 `node_modules`。

## 状态与未验证范围

本文按当前源码、配置解析和设计契约整理，用于开发和实际部署时查找入口；以下只把已有实际证据列为已验证能力，不把源码、静态检查或另一平台结果当成本次成品验收。

### 已验证能力

- **Windows 安装 EXE**：两款安装 EXE（内嵌 OMP SDK `19.8.6`、Bun `1.5.0`）已在普通用户账号下通过无交互 CLI 完成各自全新安装；登录自启后的实际运行状态与各自根路径 `/` 页面正常。这对应同机独立全新安装与登录自启后的同时运行；已分别启停并核对另一产品仍在运行。上述证据范围不包括未列出的界面与维护场景。
- **Linux 红区 ZIP**：AIReq Linux x64 离线 ZIP（内嵌 OMP SDK `19.8.6`、Bun `1.5.0`）已在 CentOS 7.9 WSL2 环境的普通非 root 账号中实际通过内嵌 SDK 会话租约（lease）、前后台运行、本地伪终端（PTY）运行、手动备份与恢复及诊断导出。该证据不包含真实服务器、SSH 或 NFS。

### 未验证与外部限制

- 公司环境的正式云龙、实际 GreeneTrans 单向投递与红区落点尚未验收；家庭目录交接、离线云龙与本地替身只证明业务逻辑，不能替代公司通路。正式云龙删除命令仍待正式确认。
- CentOS 7 现场服务器、真实 NFS 挂载与文件锁、目标 CPU／内核、关闭终端或断开 SSH 后的后台存活，以及宿主重启后人工拉起尚未在现场验证；WSL2 本地环境不能替代现场放行核验（见[Linux 红区核验](docs/architecture/backend-topology.md#linux-红区前置条件与放行核验)）。
- Android 实机的安装、局域网／远程连接、后台与锁屏提醒和文件下载尚未验收；模拟器结果不替代实机。APK 与 OMP Chat Windows 成品需配套发布。
- Windows 图形安装界面、升级／修复／卸载回滚、注销／锁屏／托盘、管理窗口内存统计和家庭双区完整业务流程等未列入上述已取得证据的场景，须按真实会话与成品验收另行记录，不能仅凭源码、自动化测试或命令行安装结果标为通过。
- 源码构建、静态检查、UT／ST／E2E 及本地 VidaiMock 结果只证明对应范围内的行为，不能代替发布物、公司通路或真实设备的验收。未通过的成品不发布，未取得证据的场景不标为通过。

## License

Apache-2.0，见 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
