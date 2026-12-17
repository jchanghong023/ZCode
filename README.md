# AIReq — AI 需求协作

供芯片团队在黄区澄清需求、在红区结合代码做方案的桌面 Web 应用。[需求共创规格](openspec/specs/aireq-proposals/spec.md)定义产品规则。前端使用 React／Vite，后端使用 Bun／Hono，通过同源 WebSocket 二进制 Channel RPC 通信，业务会话使用 ZCode Protocol v4。

本项目开发成员和管理员可在黄区设置工作目录，在红区还可设置 Git 仓库和默认分支。开发可在「需求共创」复制项目文档目录的软链接命令，并在自己的仓库中查看最新文档。[查看最新文档](openspec/specs/aireq-proposals/spec.md#requirement-在开发仓库中查看最新文档)

工作台在受信环境使用自报公司账号和系统白名单，不验证是否本人。首次配置用内置管理员 `g00000000`（或本次启动追加的管理员）进入「权限管理 → 系统白名单」导入公司 XLSX。浏览器同源标签页共用登录账号，直到退出，共用电脑请主动退出。

可在启动时追加管理员，例如：

```sh
bun run prod -P glm --append-admin g12345678 --append-admin g87654321
```

`bun run dev` 和离线程序 `aireq` / `aireq.exe` 也支持同一参数。参数可重复传入，账号去除首尾空格、统一小写并去重，格式无效时拒绝启动。追加账号与内置 `g00000000` 均可直接登录、管理系统白名单和项目角色，并拥有全部项目的开发和测试权限。追加名单仅在本次进程生效，不写入数据库；下次启动不带参数时恢复为普通账号的准入及项目权限。红黄区分别配置。系统服务安装命令不保存此参数。

**个人 Chat 不设用户或网络准入。** 能连接同一实例的访问者可查看、续写和永久删除共享历史。黄区与同一系统运行账号的 OMP TUI 共用原生记录；后台服务换运行账号后看到的记录不同。备份须包含相应账号的 OMP 数据，不能只备份工作台 SQLite。建议部署在可信局域网；需要远程连接时可用外部认证转发。[系统范围](docs/README.md#系统范围)

## 环境与安装

- Bun **1.4.4**，由 `mise.toml` 固定；JavaScript／TypeScript 工具统一由 Bun 执行。
- pnpm **10.33.2**，由 `package.json` 固定，用于 workspace 依赖管理，不要求安装 Node.js 或全局 pnpm。

```bash
mise install
bun run bootstrap
```

不使用 mise 时，先安装固定版本 Bun，再执行 `bun run bootstrap`。初始化会校验工具链、刷新被补丁修改的依赖、安装 workspace 依赖并构建前后端。`mise run install` 只安装依赖，与初始化共用 `package.json` 的 `packageManager` 版本。工具链校验失败时，查看失败命令及其错误输出。

独立管理依赖：

```bash
bun x --bun --package pnpm@10.33.2 pnpm install
```

不要使用 `bun install` 或系统 pnpm／Corepack shim 替代上述安装入口。首次获取包管理器和依赖需要 registry 或预先准备的缓存。

## 开发与产品入口

| 实例           | 仓库根目录启动命令                             | Web  | 后端 |
| -------------- | ---------------------------------------------- | ---- | ---- |
| 黄区，离线云龙 | `bun run prod`                                 | 9335 | 9336 |
| 黄区，公司云龙 | `bun run prod --zone yellow --use-clouddragon` | 9335 | 9336 |
| 红区           | `bun run prod --zone red`                      | 9335 | 9336 |

仓库根目录的 `bun run dev` 和 `bun run prod` 都接受 `--webPort <端口>`、`--apiPort <端口>` 和 `--zone yellow|red`。区默认是 `yellow`，不影响端口默认值：开发 Web/API 为 `9332`/`9334`，`bun run prod` 的 Web/API 为 `9335`/`9336`。例如，使用默认端口启动黄区实例后，可用 `bun run prod --zone red --webPort 9435 --apiPort 9436` 同时启动红区实例。`bun run prod` 不管理开发模型服务，只使用应用自身配置的模型。

用 `bun run prod -P <profile>` 选择 OMP profile，例如 `bun run prod -P work`。未指定时沿用 OMP 的环境或默认 profile；`-P default` 显式选择默认 profile。离线版的 `aireq.exe`／`aireq` 前台启动时也接受这一选项。

`bun run prod` 默认关闭 OMP 浏览器操作和计算机操作。用 `bun run prod --computer` 同时开启，也可与 `-P` 组合，例如 `bun run prod -P glm --computer`。终端会显示两项启动状态，仅对本次运行生效，不改写 OMP 配置。开启后 OMP 可操作服务端的真实浏览器和桌面，请仅在可信环境中使用。

生产入口只运行黄区或红区后端；开发与发布使用同一服务和真实 **OMP SDK**。两区均从 `/` 进入 AIReq，从 `/chat` 进入个人聊天。本地开发默认读取 `.zcode-runtime/sdk/omp-sdk-win32-x64.zip` 或 `.zcode-runtime/sdk/omp-sdk-linux-x64.zip`，也可通过 `OMP_SDK_ZIP` 指定归档路径、`OMP_SDK_SHA256` 指定校验值。发布版使用由同一类 SDK ZIP 编入的运行时，解压应用包即可启动。部署的模型和凭据沿用本机 OMP TUI 配置。

开发启动首次遇到新的 ZIP 时，会按归档内的锁文件准备依赖并生成 SDK 资源，需要本机已有依赖缓存或可访问包源。相同 SHA-256 的后续启动复用已准备的缓存；发布包启动无需这一步。

更新 Windows x64 的开发 SDK 时，先停止使用该 SDK 的本地进程，再在仓库根目录运行 `bun run updateOmpSdk`。命令从 [OMP SDK 发行页](https://cnb.cool/jchanghong/bin/-/releases) 获取 Windows x64 附件和发布方的 SHA-256，校验后原位替换 `.zcode-runtime/sdk/omp-sdk-win32-x64.zip`，并清理旧 Windows x64 SDK 的解包缓存。下载或摘要校验失败时保留原 ZIP。用默认路径启动时，`bun run dev` 和 `bun run prod` 下次启动就会共享更新后的 SDK。如果终端曾显式设置 `OMP_SDK_ZIP` 或 `OMP_SDK_SHA256`，使用默认路径前清除这些覆盖值。

云龙是独立外部依赖，黄区按环境使用公司 CLI 或离线 mock CLI。单独运行离线 CLI 要操作对应黄区数据时，设置 `ZCODE_CLOUDDRAGON_MOCK_DB` 为该实例数据目录里的 `clouddragon.sqlite`。黄区项目开发、测试和管理员可直接在工作台提交需求。正式云龙的删除命令与回执**待正式确认**，删除入口禁用并说明原因；目前仅独立离线云龙支持删除。

交接包含全部项目及 IR 目录，只附最近一次已定版的需求正文。没有定版的需求只传云龙字段。红区只读需求依据；手动将全文追加到云龙评论也只取黄区定版快照。

两套服务的数据库默认分别在 `.zcode-runtime/yellow/aireq.sqlite` 和 `.zcode-runtime/red/aireq.sqlite`。每个运行实例必须独占持久数据目录。用 `bun run prod` 或离线包前台并行启动同区实例时，除了指定不同的监听端口，还要用 `ZCODE_DATA_DIR` 为各实例设置不同的数据目录。

黄区写入 `outbox/aireq-transfer.json`，红区读取 `inbox/aireq-transfer.json`，可分别用 `ZCODE_EXCHANGE_DIR` 指定公司工具的交接目录。本机联调将黄区完成的文件复制到红区收件目录，或将两边的交接目录指向同一测试目录。红区使用回滚日志模式，实际 NFS 挂载需支持 SQLite 文件锁与持久写入。

业务会话和评审的原生日志保存在本区数据目录的 `omp-sessions/aireq/`；不与 TUI 共用的个人 Chat 日志在 `omp-sessions/chat/`。备份时停服并同时保存 SQLite 和这些日志目录。

黄区 Web Chat 与同一用户的 OMP TUI 共用个人会话日志，不受监听地址、访问地址或反向代理影响。启动本机黄区时和 TUI 使用同一个 `OMP_CONFIG_ROOT`（未设置时默认 `~/.omp`）。任一端可新建会话，另一端可恢复并继续；要先结束另一端对该会话的占用。同一会话不会为续聊创建副本。共用会话的备份另包含 OMP 的会话目录。

### 自由讨论的工作目录

`bun run dev`、`bun run prod` 和离线包前台启动均支持 `--pwd <目录>`。它只设置 AIReq「自由讨论」的工作目录，不改个人 Chat、项目工具或 IR 讨论的目录。省略时使用启动命令所在的当前目录；相对路径也从该目录解析。服务会创建不存在的目录，路径是文件或目录不可用时会报错并停止启动。例如在 Windows PowerShell 中：

```powershell
bun run prod --pwd "D:\Team Files\exports"
```

同一部署区内，所有获准进入 AIReq 的工号都能查看和续写该目录下服务运行账号及当前 OMP 配置可恢复的原生会话，包括已有的 TUI 和个人 Chat 记录；也能停止他人发起的运行。部署前请检查固定目录里已有的会话。工具沿用 Chat 的权限，按服务运行账号执行；`--pwd` 不限制工具访问目录外的文件。若多个部署共用运行账号、OMP 配置根和工作目录，即使使用不同的端口或 AIReq 数据库，也可能共用原生日志；不要依赖部署区或工号隔离这份历史。

### 开发联调

在仓库根目录按需运行：

```bash
bun run dev                                 # 黄区，离线云龙
bun run dev --zone red                      # 红区
bun run dev --zone yellow --use-clouddragon   # 黄区，已能独立认证的公司云龙 CLI
```

开发默认监听本机所有接口，Vite 同时输出 `http://localhost:9332/` 与含本机真实 IPv4 的 Network 地址（形如 `http://192.168.1.10:9332/`），API 端口为 `9334`，黄红区相同；真实 IP 与 `127.0.0.1` 访问页面、API 和 WebSocket 得到完全相同的内容。`bun run prod` 与开发一样默认监听本机所有接口，Vite 输出含真实 IPv4 的 Network 地址（端口 9335/9336），真实 IP 与 `127.0.0.1` 访问内容相同。用 `ZCODE_SERVER_HOST` 可指定其它监听地址。同时运行两区时，必须为其中一个实例通过 `--webPort` 和 `--apiPort` 指定另一对空闲端口（例如 `bun run dev --zone red --webPort 9433 --apiPort 9434`）。同区并行运行时，除不同的 Web/API 端口外，也必须为每个实例使用不同的 `ZCODE_DEV_ROOT`，避免共享可变开发数据。

在仓库根目录的 `.env.local` 设置 `VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE` 可启用人员头像。值使用部署提供的 HTTPS 图片地址模板，工号位置写 `{工号}`。配置后重启 `bun run prod` 或 `bun run dev`。离线包在构建 Web 产物时读取同一配置。未配置或浏览器无法加载照片时显示通用头像。

开发启动使用同一后端、真实 OMP SDK 和 [VidaiMock v0.4.0](docs/testing/unit-test-quality.md#不调用真实模型的后端联调)，不读取常用 OMP 配置或真实模型凭据。`127.0.0.1:9337` 专供整台机器共用的 VidaiMock，不用作 Web/API 端口。`bun run dev` 可启动或复用该回环模型服务，黄红区开发实例与 E2E 不各自启动模型副本。后台模型进程在开发实例退出后仍继续运行，直到手动停止；修改模型服务配置后，需要手动停止并重新启动该模型实例，重启应用本身不会重新加载模型配置。

首次启动模型时，优先使用 `VIDAIMOCK_BIN` 指定的本地官方可执行文件；未指定时使用 `.zcode-runtime/vidaimock/vidaimock.exe`（Windows）或 `.zcode-runtime/vidaimock/vidaimock`（Linux）。文件缺失或 `--version` 不符时启动失败，不自动下载。

各区的开发数据、工作区、OMP 配置和用户目录默认位于 `.zcode-runtime/dev/<zone>/{data,workspace,omp,home}`，两区默认的开发交接目录为 `.zcode-runtime/dev/exchange`。黄区开发默认接入独立离线云龙。特定联调可用 `--use-clouddragon` 选择公司 CLI，但该 CLI 须能以隔离的身份环境认证；使用真实账号配置时按上表运行 `bun run prod`。公司 CLI 的安装、凭据和离线用法见[云龙 CLI 实现参考](docs/architecture/clouddragon-cli.md)。

从相应实例打开 `/chat` 即可匿名使用个人聊天，工作目录根沿用 `ZCODE_SERVER_WORKSPACE` 或服务工作目录；会话范围见[Web Agent 聊天](openspec/specs/web-agent-chat/spec.md)。

个人 Chat 的安卓 APK 独立构建，见[安卓 App 构建说明](android-chat/README.md)。APK 内置聊天界面，服务器地址在 App 内设置；AIReq 仍通过电脑浏览器使用。

手工复现 [Task 子代理用例](docs/testing/unit-test-quality.md#无头浏览器-e2e)：运行 `bun run dev`，打开启动输出中的 `/chat` 地址，新建会话并保留默认开发模型，原样发送 `E2E delegate to child.`（包括句末英文句号）。这个示例应经真实 OMP SDK 执行 Task，并在输入框上方显示主代理与子代理的切换栏；不需要改模型或启动 Playwright。其他输入不保证触发 Task 或得到固定回复。

验证后台 Task 时，在新会话中选择开发工作区下的 `background-task` 目录（黄区默认是 `.zcode-runtime/dev/yellow/workspace/background-task`），保留默认开发模型，原样发送 `E2E delegate to background child.`。主代理回复已分配后，子代理仍在执行；此时刷新网页，等约 12 秒，再从最近会话打开原会话，检查主代理收到结果、Task 显示已执行且只有一个对应子代理，打开该子代理可读到独立回复。只在该示例项目启用 OMP 异步任务，普通开发工作区仍使用同步 Task 示例。

## 构建与部署

```bash
bun run build
```

`bun run build` 只编译 `packages/server/dist/production.js` 和 `packages/web/dist/`，不下载 SDK 或模型。后端 bundle 由固定版本 Bun 执行，可同时托管 HTTP、WebSocket 和前端静态资源，不依赖部署目录的 `node_modules`。离线包按下节打包。

Web 生产构建按依赖和页面模块分包，保持 Vite 默认的 500 kB JavaScript 分包告警阈值。代码高亮首次使用时从同源加载带内容哈希的 Oniguruma `.wasm`，与其他 `dist/assets/` 资源一同部署。验收以实际构建输出无分包体积告警、两个浏览器入口均可用且代码预览能加载高亮为准。

PowerShell 先设置 `$env:ZCODE_WEB_STATIC_ROOT = (Resolve-Path packages/web/dist).Path`，再运行后端产物。`PORT` 控制后端端口，`ZCODE_SERVER_HOST` 控制监听地址（默认 `0.0.0.0`，与 `bun run dev`、`bun run prod` 相同）。产品页面、HTTP/API 和 WebSocket 不检查请求 `Host` 或 `Origin`，网络可达性由部署路由与防火墙约束。详见[服务端部署说明](docs/architecture/backend-topology.md)。

### 服务离线 ZIP

在目标平台的 x64 构建机上，使用该平台的 OMP SDK ZIP 及其 SHA-256 构建。Windows 使用系统自带的 `tar.exe` 和 Windows PowerShell 5.1（编译 SCM 服务宿主）；Linux 使用 `zip` 和 `unzip`。SDK 方的构建脚本需要能够获取其锁定的依赖。Windows 和 Linux 发布同一应用版本时，应选用同一 OMP 版本。

```sh
bun run build:prod <omp-sdk.zip> <sha256> [output.zip] [--web-dist <前端构建目录>]
```

输出 ZIP 不能指向输入的 SDK 归档。在 Windows 等不区分文件名大小写的环境中，仅改变文件名大小写也会被拒绝，原归档保持不变。

默认生成 `dist/aireq-<版本>-win32-x64.zip` 或 `dist/aireq-<版本>-linux-x64.zip`。可先执行一次 `bun run build:web`，将同一份 `packages/web/dist` 作为两次打包的 `--web-dist` 输入。解压后是 `aireq.exe` 或 `aireq`、`web/` 与 `LICENSES.txt`；Windows 还包含 `aireq-service.exe`，仅由 SCM 调用。程序使用内置的 Bun 与 OMP SDK，从同级 `web/` 提供 `/` 和 `/chat`。

如需前台启动，设置 `ZCODE_DATA_DIR` 指向本区持久目录，再运行 `.\aireq.exe --zone yellow`（Windows）或 `./aireq --zone red`（Linux）。网页、HTTP API 和 WebSocket 共用 `--apiPort` 指定的监听端口（未指定时取 `PORT`，默认 `9336`）；离线包不接受 `--webPort`。黄区默认使用离线云龙，可追加 `--use-clouddragon` 切换为已安装的公司 CLI。红区从文件接收数据。

使用 `aireq.exe clouddragon project list` 或 `./aireq clouddragon project list` 可直接操作包内的离线云龙。与黄区服务使用相同的 `ZCODE_DATA_DIR` 和可选的 `ZCODE_CLOUDDRAGON_MOCK_DB`，即可读写同一模拟库。`--version` 显示应用与 SDK 版本。

### 系统服务与开机自启

将 ZIP 解压到稳定的部署目录。只有管理员可修改程序目录（含 `web/`）；为运行账号预先准备可写的数据目录和工作目录，不要将数据放在程序目录中。Windows 使用 SCM，需要 .NET Framework 4.x 和 Windows PowerShell 5.1；服务账号应为有“作为服务登录”权限的非管理员账号，安装时由 PowerShell 安全提示输入该账号密码。Linux 使用系统级 systemd，需要预先创建非 root 账号。

在管理员 PowerShell 中（替换账号和目录）：

```powershell
.\aireq.exe install --zone yellow --account '.\aireqsvc' --data-dir 'D:\aireq-data\yellow' --workspace 'D:\aireq-work\yellow' -P default --host 127.0.0.1
.\aireq.exe start --zone yellow
.\aireq.exe status --zone yellow
```

在 Linux（替换账号和目录）：

```sh
sudo ./aireq install --zone red --account aireqsvc --data-dir /var/lib/aireq/red --workspace /srv/aireq-work/red -P default --host 127.0.0.1
sudo ./aireq start --zone red
./aireq status --zone red
```

`install` 注册自启但不立即启动；`start` 等待服务就绪。手动执行 `stop --zone <区>` 不取消自启；`uninstall --zone <区>` 停止服务并取消注册和自启，不删除数据。日志位置见 `status`。与前台启动相同，`install` 用 `--apiPort` 配置唯一监听端口，不接受 `--webPort`。旧版注册的服务仍使用原 API 端口，无需重装。同时部署两区时，分别指定数据目录和 `--apiPort`，避免两区端口冲突。无反向代理要求时可先用示例中的回环地址；默认监听 `0.0.0.0`，可达范围仍由防火墙和部署路由控制。

后台实例使用服务账号的 OMP 配置，不使用执行 `start` 的用户配置；必要时在安装时加 `--omp-config-root <绝对路径>`。系统服务使用安装时的 `--workspace` 作为服务工作目录，因此自由讨论也默认使用该目录。红区 Git／MCP 及黄区公司 CLI 也须在服务账号下可访问。完整命令行为和双平台重启验收见[服务端部署说明](docs/architecture/backend-topology.md#离线包与系统服务)。

## 依赖与清理

Bun 和 Vite 直接消费 workspace 源码。跨包导入使用包 manifest 的公开 `exports`，类型检查使用 `tsc -b`。升级补丁依赖时，同时核对根 manifest 的 `pnpm.patchedDependencies`、[补丁](patches)和[锁文件](pnpm-lock.yaml)。

`bun run knip` 扫描所有工作区的 JS／TS 和应用静态资源（CSS、HTML、PNG、SVG、MP3、SQL），默认包含测试，不含 Git 忽略的构建产物和依赖。`bun run knip --files` 只看整文件候选。静态扫描不需要启动浏览器测试或设置测试端口。[Knip 配置](knip.ts)按实际启动、构建、公开包入口和工具调用确定入口；保留组件仍可出现在报告中，但不得据此删除。删除前还须核对动态路径、构建扫描、测试和公开契约。Markdown 文档和其他不参与模块引用图的文件不由 Knip 判定。包入口与浏览器边界由 `bun run architecture:check` 校验。

`bun run clean` 清理根目录与各包的 `dist`、`*.tsbuildinfo`；`bun run clean:deps` 额外清除对应的 `node_modules`。

## 测试

前端 UT（`test/ut/`，含服务端独立逻辑与部署脚本）运行 `bun run test:ut`。浏览器验收 `bun run test:e2e` 使用真实无头 Chromium，通过与手工相同的 `bun run dev` 启动黄区和红区，动态分配四个互不相同的 Web/API 端口并通过 CLI 显式传入；应用数据隔离，模型及配置与手工开发相同。

未设置 `ST_BASE_URL` 时，`bun run test:st` 自动在两个不同的动态回环端口启动隔离的黄区和红区后端，不启动 Vite。它使用整机共用的 `127.0.0.1:9337` VidaiMock，不读真实模型凭据；结束时只停止本轮启动的后端并清理本轮临时目录，不停止共用模型或开发者进程。未指定文件和夹具清单（`ST_FILE_JSON`、`ST_FIXTURES_FILE`）时，自动启动用本轮隔离目录生成定向验收所需的文件、媒体、技能和离线云龙业务夹具；完整的两轮外部验收仍须单独准备业务数据。E2E 和 ST 均不使用 `9332`–`9337` 作为应用端口，也不共用应用端口或状态。

显式设置 `ST_BASE_URL` 时，ST 只连接已启动的实例；需要红区接收端时同时设置 `ST_RED_BASE_URL`，不能只设置红区地址。预备业务夹具和完整的同服务两轮验收使用这一模式。开发联调及 UT、ST、E2E 中涉及模型的请求使用官方本地 VidaiMock。环境准备、覆盖范围与失败产物见[测试说明](docs/testing/unit-test-quality.md)。其他工程命令见[根工程配置](package.json)。

## License

Apache-2.0，见 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
