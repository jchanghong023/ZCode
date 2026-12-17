# AIReq — AI 需求协作

供芯片团队在黄区澄清需求、在红区结合代码做方案的桌面 Web 应用。[需求共创规格](openspec/specs/aireq-proposals/spec.md)定义产品规则。前端使用 React／Vite，后端使用 Bun／Hono，通过同源 WebSocket 二进制 Channel RPC 通信，业务会话使用 ZCode Protocol v4。

本项目开发成员和管理员可在黄区设置工作目录，在红区还可设置 Git 仓库和默认分支。开发可在「需求共创」复制项目文档目录的软链接命令，并在自己的仓库中查看最新文档。[查看最新文档](openspec/specs/aireq-proposals/spec.md#requirement-在开发仓库中查看最新文档)

工作台在受信环境使用自报公司账号和系统白名单，不验证是否本人。首次配置用内置管理员 `g00000000`（或本次启动追加的管理员）进入「权限管理 → 系统白名单」导入公司 XLSX。浏览器同源标签页共用登录账号，直到退出，共用电脑请主动退出。

启动配置可写 `appendAdmins: ['g12345678', 'g87654321']`，账号去除首尾空格、转小写并去重；纯数字账号也要用引号。非法账号会阻止启动。追加管理员可直接登录、管理白名单和项目角色，并拥有全部项目的开发和测试权限。名单不写入业务库，但**文件中保留的账号每次重启都会重新获得权限**。临时授权结束后删除相应账号并重启。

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

首次启动将 [aireq.example.yaml](aireq.example.yaml) 复制为仓库根目录的 `aireq.yaml`，按注释修改。**从旧版升级时先核对原数据目录、工作目录、自由讨论目录和 OMP 根**；示例为离线包指定了外部数据和工作目录，若沿用源码生产默认目录，请删除示例中的 `dataDir` 和 `workspace`。已有实例不要覆盖配置。不要在文件中保存密码、模型密钥或令牌。

```sh
bun run dev
bun run prod
```

二选一。开发 Web/API 默认 `9332`/`9334`，源码生产默认 `9335`/`9336`。默认黄区、所有网卡、离线云龙。换文件只需 `bun run prod --config ./configs/red.yaml` 或 `bun run dev --config ./configs/red.yaml`。显式路径相对调用目录；文件内路径相对文件目录。一次只读一份 UTF-8 YAML，不叠加环境变量、`.env` 或其他文件。只用默认值时可写 `{}`。配置更改须重启。查看 `--help` 不要求文件存在。

| 旧参数或部署变量（不再生效） | 配置字段 |
| --- | --- |
| `--zone`、`ZCODE_ZONE`、`--host`、`ZCODE_SERVER_HOST` | `zone`（`yellow` 或 `red`）、`host` |
| `--apiPort`、`PORT`、`--webPort`、`ZCODE_WEB_PORT` | `apiPort`、`webPort`（仅源码双端口） |
| `--data-dir`、`ZCODE_DATA_DIR`、`--workspace`、`ZCODE_SERVER_WORKSPACE` | `dataDir`、`workspace` |
| `--pwd`、`--exchange-dir`、`ZCODE_EXCHANGE_DIR` | `pwd`、`exchangeDir` |
| `-P`、`--profile`、`--omp-config-root` | `profile`、`ompConfigRoot`（省略沿用 OMP 原生规则） |
| `--computer`、`--use-clouddragon`、`ZCODE_CLOUDDRAGON_MODE` | `computer`、`useClouddragon`，默认 `false` |
| `--append-admin`、`--account`、`ZCODE_DEV_ROOT` | `appendAdmins` 字符串列表、`account`、`devRoot` |

原 `-P glm` 改写为 `profile: glm`。只有源码生产可以设置 `computer: true` 同时开启真实浏览器和桌面操作，状态在终端显示，不改写 OMP 配置。只在可信环境开启。开发使用隔离的本地模型，忽略 `profile`、`ompConfigRoot`、`computer`、`dataDir`、`workspace`、`exchangeDir`；生产不使用 `devRoot`。

生产入口只运行黄区或红区后端；开发与发布使用同一服务和真实 **OMP SDK**。两区均从 `/` 进入 AIReq，从 `/chat` 进入个人聊天。本地开发默认读取 `.zcode-runtime/sdk/omp-sdk-win32-x64.zip` 或 `.zcode-runtime/sdk/omp-sdk-linux-x64.zip`，也可通过 `OMP_SDK_ZIP` 指定归档路径、`OMP_SDK_SHA256` 指定校验值。发布版使用由同一类 SDK ZIP 编入的运行时，解压应用包即可启动。部署的模型和凭据沿用本机 OMP TUI 配置。

开发启动首次遇到新的 ZIP 时，会按归档内的锁文件准备依赖并生成 SDK 资源，需要本机已有依赖缓存或可访问包源。相同 SHA-256 的后续启动复用已准备的缓存；发布包启动无需这一步。

更新 Windows x64 的开发 SDK 时，先停止使用该 SDK 的本地进程，再在仓库根目录运行 `bun run updateOmpSdk`。命令从 [OMP SDK 发行页](https://cnb.cool/jchanghong/bin/-/releases) 获取 Windows x64 附件和发布方的 SHA-256，校验后原位替换 `.zcode-runtime/sdk/omp-sdk-win32-x64.zip`，并清理旧 Windows x64 SDK 的解包缓存。下载或摘要校验失败时保留原 ZIP。用默认路径启动时，`bun run dev` 和 `bun run prod` 下次启动就会共享更新后的 SDK。如果终端曾显式设置 `OMP_SDK_ZIP` 或 `OMP_SDK_SHA256`，使用默认路径前清除这些覆盖值。

云龙是独立外部依赖，黄区按环境使用公司 CLI 或离线 mock CLI。单独运行离线 CLI 要操作对应黄区数据时，设置 `ZCODE_CLOUDDRAGON_MOCK_DB` 为该实例数据目录里的 `clouddragon.sqlite`。黄区项目开发、测试和管理员可直接在工作台提交需求。正式云龙的删除命令与回执**待正式确认**，删除入口禁用并说明原因；目前仅独立离线云龙支持删除。

交接包含全部项目及 IR 目录，只附最近一次已定版的需求正文。没有定版的需求只传云龙字段。红区只读需求依据；手动将全文追加到云龙评论也只取黄区定版快照。

源码生产默认数据库分别在 `.zcode-runtime/yellow/aireq.sqlite` 和 `.zcode-runtime/red/aireq.sqlite`。并行实例须分开 `dataDir`、工作目录及端口。

黄区写入 `outbox/aireq-transfer.json`，红区读取 `inbox/aireq-transfer.json`，可分别用 `exchangeDir` 指定交接目录。本机联调将黄区完成的文件复制到红区收件目录，或将两边的交接目录指向同一测试目录。红区使用回滚日志模式，实际 NFS 挂载需支持 SQLite 文件锁与持久写入。

业务会话和评审的原生日志保存在本区数据目录的 `omp-sessions/aireq/`；不与 TUI 共用的个人 Chat 日志在 `omp-sessions/chat/`。备份时停服并同时保存 SQLite 和这些日志目录。

黄区 Web Chat 与同一用户的 OMP TUI 共用个人会话日志，不受监听地址、访问地址或反向代理影响。启动本机黄区时和 TUI 使用同一个 `OMP_CONFIG_ROOT`（未设置时默认 `~/.omp`）。任一端可新建会话，另一端可恢复并继续；要先结束另一端对该会话的占用。同一会话不会为续聊创建副本。共用会话的备份另包含 OMP 的会话目录。

### 自由讨论的工作目录

`pwd` 只设置 AIReq「自由讨论」目录，不改个人 Chat、项目工具或 IR 讨论目录。默认跟随有效 `workspace`。例如 `pwd: 'D:\Team Files\exports'`。缺失时自动创建，路径是文件或不可用时停止启动。

所有获准进入本区的工号都能查看和续写服务运行账号及当前 OMP 配置在此目录可恢复的原生会话，包括已有的 TUI 和个人 Chat 记录，也能停止他人发起的运行。**`pwd` 不是工具沙箱**，工具按服务账号权限执行。即使端口或数据库不同，共用运行账号、OMP 根和讨论目录也可能共享原生日志。

### 开发联调

默认 Vite 输出本机真实 IPv4 与回环地址，两者的页面、API 和 WebSocket 访问范围相同。可用 `host` 限制监听地址。并行运行红区时另存一份配置，例如 `{zone: red, webPort: 9433, apiPort: 9434}`。同区并行开发还须使用不同的 `devRoot`。

在仓库根目录的 `.env.local` 设置 `VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE` 可启用人员头像。值使用部署提供的 HTTPS 图片地址模板，工号位置写 `{工号}`。配置后重启 `bun run prod` 或 `bun run dev`。离线包在构建 Web 产物时读取同一配置。未配置或浏览器无法加载照片时显示通用头像。

开发启动使用同一后端、真实 OMP SDK 和 [VidaiMock v0.4.0](docs/testing/unit-test-quality.md#不调用真实模型的后端联调)，不读取常用 OMP 配置或真实模型凭据。`127.0.0.1:9337` 专供整台机器共用的 VidaiMock，不用作 Web/API 端口。`bun run dev` 可启动或复用该回环模型服务，黄红区开发实例与 E2E 不各自启动模型副本。后台模型进程在开发实例退出后仍继续运行，直到手动停止；修改模型服务配置后，需要手动停止并重新启动该模型实例，重启应用本身不会重新加载模型配置。

首次启动模型时，优先使用 `VIDAIMOCK_BIN` 指定的本地官方可执行文件；未指定时使用 `.zcode-runtime/vidaimock/vidaimock.exe`（Windows）或 `.zcode-runtime/vidaimock/vidaimock`（Linux）。文件缺失或 `--version` 不符时启动失败，不自动下载。

各区的开发数据、工作区、OMP 配置和用户目录默认位于 `.zcode-runtime/dev/<zone>/{data,workspace,omp,home}`，共享 `.zcode-runtime/dev/exchange`。黄区可用 `useClouddragon: true` 选择能在隔离环境认证的公司 CLI。见[云龙 CLI 实现参考](docs/architecture/clouddragon-cli.md)。

从相应实例打开 `/chat` 即可匿名使用个人聊天，工作目录根为有效 `workspace`；会话范围见[Web Agent 聊天](openspec/specs/web-agent-chat/spec.md)。

个人 Chat 的安卓 APK 独立构建，见[安卓 App 构建说明](android-chat/README.md)。APK 内置聊天界面，服务器地址在 App 内设置；AIReq 仍通过电脑浏览器使用。

手工复现 [Task 子代理用例](docs/testing/unit-test-quality.md#无头浏览器-e2e)：运行 `bun run dev`，打开启动输出中的 `/chat` 地址，新建会话并保留默认开发模型，原样发送 `E2E delegate to child.`（包括句末英文句号）。这个示例应经真实 OMP SDK 执行 Task，并在输入框上方显示主代理与子代理的切换栏；不需要改模型或启动 Playwright。其他输入不保证触发 Task 或得到固定回复。

验证后台 Task 时，在新会话中选择开发工作区下的 `background-task` 目录（黄区默认是 `.zcode-runtime/dev/yellow/workspace/background-task`），保留默认开发模型，原样发送 `E2E delegate to background child.`。主代理回复已分配后，子代理仍在执行；此时刷新网页，等约 12 秒，再从最近会话打开原会话，检查主代理收到结果、Task 显示已执行且只有一个对应子代理，打开该子代理可读到独立回复。只在该示例项目启用 OMP 异步任务，普通开发工作区仍使用同步 Task 示例。

## 构建与部署

```bash
bun run build
```

`bun run build` 只编译 `packages/server/dist/production.js` 和 `packages/web/dist/`，不下载 SDK 或模型。后端 bundle 由固定版本 Bun 执行，可同时托管 HTTP、WebSocket 和前端静态资源，不依赖部署目录的 `node_modules`。离线包按下节打包。

Web 生产构建按依赖和页面模块分包，保持 Vite 默认的 500 kB JavaScript 分包告警阈值。代码高亮首次使用时从同源加载带内容哈希的 Oniguruma `.wasm`，与其他 `dist/assets/` 资源一同部署。验收以实际构建输出无分包体积告警、两个浏览器入口均可用且代码预览能加载高亮为准。

PowerShell 先设置 `$env:ZCODE_WEB_STATIC_ROOT = (Resolve-Path packages/web/dist).Path`，再运行 `bun packages/server/dist/production.js`。配置中的 `apiPort`、`host` 控制后端监听。产品页面、HTTP/API 和 WebSocket 不检查请求 `Host` 或 `Origin`，网络可达性由部署路由与防火墙约束。详见[服务端部署说明](docs/architecture/backend-topology.md)。

### 服务离线 ZIP

在目标平台的 x64 构建机上，使用该平台的 OMP SDK ZIP 及其 SHA-256 构建。Windows 使用系统自带的 `tar.exe` 和 Windows PowerShell 5.1（编译 SCM 服务宿主）；Linux 使用 `zip` 和 `unzip`。SDK 方的构建脚本需要能够获取其锁定的依赖。Windows 和 Linux 发布同一应用版本时，应选用同一 OMP 版本。

```sh
bun run build:prod <omp-sdk.zip> <sha256> [output.zip] [--web-dist <前端构建目录>]
```

输出 ZIP 不能指向输入的 SDK 归档。在 Windows 等不区分文件名大小写的环境中，仅改变文件名大小写也会被拒绝，原归档保持不变。

默认生成 `dist/aireq-<版本>-win32-x64.zip` 或 `dist/aireq-<版本>-linux-x64.zip`。可先执行一次 `bun run build:web`，将同一份 `packages/web/dist` 作为两次打包的 `--web-dist` 输入。解压后是 `aireq.exe` 或 `aireq`、`web/` 与 `LICENSES.txt`；Windows 还包含 `aireq-service.exe`，仅由 SCM 调用。程序使用内置的 Bun 与 OMP SDK，从同级 `web/` 提供 `/` 和 `/chat`。

将包内 `aireq.example.yaml` 复制为可执行文件旁的 `aireq.yaml`，显式指定 `workspace` 和程序目录外的 `dataDir`。前台运行 `.\aireq.exe`（Windows）或 `./aireq`（Linux），也可用 `--config <路径>`。网页、HTTP API 和 WebSocket 共用 `apiPort`（默认 9336），不得填写 `webPort`。升级替换程序及资源，不覆盖本机配置。

`aireq.exe clouddragon project list` 或 `./aireq clouddragon project list` 独立操作离线云龙，设置 `ZCODE_CLOUDDRAGON_MOCK_DB` 指向目标 `dataDir` 下的 `clouddragon.sqlite`。`--version` 显示应用与 SDK 版本。

### 系统服务与开机自启

仅允许管理员修改程序、静态资源、配置及其父目录。为非特权服务账号准备可读配置和可写数据、工作目录，填写 `account`（Windows 例如 `'.\aireqsvc'`，Linux 例如 `aireqsvc`）。Windows SCM 需要 .NET Framework 4.x、Windows PowerShell 5.1 以及“作为服务登录”权限，密码只在系统提示中输入。Linux 需要系统级 systemd。后台使用服务账号的 OMP 配置，可显式指定 `ompConfigRoot`。Git、MCP 和公司 CLI 也须对该账号可用。

管理员 PowerShell：

```powershell
.\aireq.exe install --config D:\aireq\yellow.yaml
.\aireq.exe start --config D:\aireq\yellow.yaml
.\aireq.exe status --config D:\aireq\yellow.yaml
```

Linux：

```sh
sudo ./aireq install --config /etc/aireq/red.yaml
sudo ./aireq start --config /etc/aireq/red.yaml
./aireq status --config /etc/aireq/red.yaml
```

`install` 注册开机自启但不立即启动，`start` 等待就绪，重复启动不重载。`status` 查看实际监听与日志。修改端口、`pwd` 后须用同一配置路径 `stop` 再 `start`；改变区、账号或配置路径须 `uninstall` 再安装。两区不能共用配置路径、数据目录或端口。文件损坏或丢失时仍可使用原登记路径查询、停止或卸载。`stop` 保留自启，`uninstall` 停止并取消注册，保留配置及数据。

旧服务仍按安装快照运行，用匹配区的有效配置选择旧服务。切换前备份配置和数据，停止并卸载旧注册，再用原数据目录安装新服务。回滚时停止并卸载新注册，恢复旧程序和原注册方式，沿用原持久目录。详见[服务端部署说明](docs/architecture/backend-topology.md#离线包与系统服务)。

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
