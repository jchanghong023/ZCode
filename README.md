# AIReq

AIReq 是芯片团队的需求工作台。黄区澄清、定版需求，红区根据交接的定版需求编写设计与测试方案。两区均从电脑浏览器访问各自的 `/`。自由讨论使用独立团队会话，正式需求、方案和评审使用业务文档。

- [Windows 安装与管理](docs/deployment.md#windows-安装与管理)：x64 当前用户离线安装 EXE，公司黄区或家庭双区。
- [Linux 红区部署](docs/deployment.md#linux-红区部署)：x64 公司红区离线 ZIP，面向 CentOS 7 普通用户。
- [配置与环境变量](docs/configuration.md) · [数据、备份与诊断](docs/operations.md) · [状态与未验证范围](#状态与未验证范围)
- [已确认的产品决策](DECISIONS.md) · [完整文档索引](docs/README.md)

成品内嵌网页和 OMP SDK，无需预装 OMP TUI 或开发工具。不单独分发网页，不提供 Windows 便携版、容器版或桌面业务客户端。

## 快速开始

### 环境与安装

Windows 和 Linux 均使用 [mise.toml](mise.toml) 固定的 **Bun 1.5.0** 安装依赖、构建和测试，无需 Node.js 或其他包管理器。

开发、打包和测试前，从 [OMP SDK 发行页](https://cnb.cool/jchanghong/bin/-/releases) 获取本机平台的 x64 归档，按发布方 SHA-256 校验。SDK 版本、提交及所需 Bun 以归档内 `omp-sdk.json` 为准，Bun 必须与固定版本一致。可用 `OMP_SDK_ZIP`、`OMP_SDK_SHA256` 指定归档和摘要，默认路径为：

- Windows：`.zcode-runtime/sdk/omp-sdk-win32-x64.zip`
- Linux：`.zcode-runtime/sdk/omp-sdk-linux-x64.zip`

Windows 更新 SDK 前先停止使用它的本地进程，再运行 `bun run updateOmpSdk`。命令按发布方摘要校验，原位替换默认归档并清理旧解包缓存；失败时保留原 ZIP。

```bash
mise install       # 已手动安装固定版本 Bun 时跳过
bun run bootstrap  # 校验 Bun，按锁文件安装工作区依赖、应用补丁并构建服务端和网页
```

首次安装须能访问 registry 或有可用缓存。仅同步依赖用 `bun install --frozen-lockfile`；主动变更依赖用 `bun install` 更新 `bun.lock`，再运行 `bun scripts/licenses.mjs notices` 更新第三方声明。

### 开发启动

先用 `VIDAIMOCK_BIN` 指定官方本地可执行文件，或放到 `.zcode-runtime/vidaimock/`（Windows 为 `vidaimock.exe`，Linux 为 `vidaimock`）。缺失或版本不符时启动失败，不自动下载。

```bash
bun run dev             # 默认黄区
bun run dev --zone red  # 家庭红区，可另开终端与黄区同时运行
```

| 实例 | 网页端口 | 后端 HTTP API／WebSocket 端口 |
| --- | --- | --- |
| 黄区 | `9332` | `9334` |
| 家庭红区 | `9432` | `9434` |

启动器每次启动一区，隔离配置、工作目录和 OMP 环境，不使用正式产品根或常用 OMP 凭据。全机共用 VidaiMock，启动器在保留地址 `127.0.0.1:9337` 启动或复用它。开发实例退出后模型进程可能仍在运行，修改模型配置后须手动重启该进程。

- 首启生成 `.zcode-runtime/dev-config/aireq/aireq.yaml`，忽略其中的 `profile`、`computer`、`dataDir`、`workspace`、`redWorkspace`、`exchange`。
- 两区数据分别在 `.zcode-runtime/dev/{yellow,red}/`，共享 `.zcode-runtime/dev/exchange`。
- 开发和源码生产均支持 `[--root <目录>] [--zone yellow|red] [--mode company|home]`；`--config <YAML>` 仅供内部联调。开发时 `--root` 指定上述 `.zcode-runtime/` 的父目录，不读取或迁移该目录顶层的正式配置和数据。

### 源码生产启动

先运行 `bun run bootstrap` 或 `bun run build`。生产不启动网页开发服务，后端从 `packages/web/dist/aireq/` 提供网页，缺少资源时提示构建并拒绝启动。**建议用独立产品根，避免写入已有正式安装。**

```bash
bun run prod --root "D:\aireq-runtime"
# 或在两个终端启动家庭双区，两个进程共用同一产品根
bun run prod --root "D:\aireq-home" --mode home --zone yellow
bun run prod --root "D:\aireq-home" --mode home --zone red
```

`--root` 与 `--config` 互斥。未指定根时用 `AIREQ_CONFIG_ROOT`，默认 `~/.aireq`。空根首启生成 `aireq.yaml` 并记录所选 `mode`、`zone`；非空根缺配置则拒绝启动，不建空库。修改配置后须重启，不使用旧部署参数。

源码生产和离线成品每区按 `host`、`apiPort` 等配置用一个端口提供网页、HTTP API 和 WebSocket。默认监听 `0.0.0.0`，黄区或独立红区用 `9336`，家庭红区用 `9436`。旧 `/chat` 无页面或跳转。

## 构建与发布

### 源码构建与页面产物

```bash
bun run build          # 同时构建服务端与网页，不下载 SDK 或模型
bun run build:server   # packages/server/dist/aireq.js
bun run build:web      # packages/web/dist/aireq/
```

网页仅有 `/` 入口（`packages/web/dist/aireq/index.html`），保留代码高亮按需加载的同源 `.wasm`、第三方声明和版本标记。构建后也可直接运行 `bun packages/server/dist/aireq.js --root <产品根>`。

### 正式交付物构建

在目标平台的 x64 构建机上准备有效 Git 提交、仓库依赖、匹配固定 Bun 的本机 SDK 和发布方摘要。构建 SDK 锁文件依赖还需联网或完整本地缓存。发布版本取根 `package.json` 的 `version`（当前 `0.1.2`）。

```sh
bun run build:prod <omp-sdk.zip> <sha256> [输出路径]
```

| 平台 | 默认输出与内容 | 额外构建要求 |
| --- | --- | --- |
| Windows | `dist/aireq-<版本>-windows-x64-setup.exe`，内嵌 `release.json`、`aireq.exe`、`aireq-manager.exe` | 系统 `tar.exe`、.NET Framework 4.x x64 `csc.exe`；Bun 1.5.0 AOT 宿主编译失败不回退普通版 |
| Linux | `dist/aireq-<版本>-linux-x64-red.zip`，仅含 `aireq`、`release.json` | `zip`、`unzip`；固定公司红区 |

输出须保留对应平台的 `.exe` 或 `.zip` 后缀，不能指向输入 SDK 归档（含硬链接或仅大小写不同的同一文件）。`release.json` 记录产品、版本、目标、提交、Bun 与 SDK 版本及摘要、网页摘要、会话协议、数据格式和业务契约版本。安装器、管理程序、CLI、日志与网页共用发布标识。

- 成品 `--version`（输出 `product/version omp-sdk/<版本>`）、`--licenses`、`--build-info` 无需启动配置。
- 构建时用 `--check-embedded-sdk` 加载内嵌 SDK，申请并释放临时会话写权；另启动独立工作进程核对命令输出及退出状态。验收时须隔离 `OMP_CONFIG_ROOT`、`OMP_DAEMON_DIR` 和临时工作目录。
- 仅 Windows 成品编入[离线云龙命令](docs/architecture/clouddragon-cli.md#家庭开发机)：`aireq.exe clouddragon [--root <家庭产品根>] [--zone yellow] <资源> <动作>`。仅操作所选家庭黄区离线库，公司环境或红区拒绝执行。

## 测试

开发联调和自动化测试只通过本地 VidaiMock 调用模型，不读取真实模型凭据。环境、夹具、两轮验收、跳过判定和失败产物见[测试说明](docs/testing/unit-test-quality.md)。

- `bun run test:ut`：前端、后端、共享逻辑和工程脚本单测。用例失败即命令失败；`.tmp/ut-coverage/coverage-summary.json` 仅用于查漏，不设覆盖率门槛。
- `bun run test:e2e`：在临时根用动态端口启动隔离的两区开发实例，真实无头 Chromium 从各区 `/` 进入。
- `bun run test:st`：默认用动态回环端口启动两区后端，不启网页开发服务，结束只停本轮后端并清理临时目录。连接已有测试实例用 `ST_BASE_URL`（黄区）；涉及红区时还须设 `ST_RED_BASE_URL`。
- 按改动范围运行 `bun run typecheck`、`bun run lint`、`bun run architecture:check --changed` 和 `bun run knip`，前端另核对 React Hooks 规则。

## 依赖与清理

Bun 直接使用工作区源码；跨包只用包清单的公开 `exports`，类型检查用 `bun check -b`。升级补丁依赖须同时核对根清单的 `patchedDependencies`、[补丁](patches)和[锁文件](bun.lock)。[架构策略](architecture-policy.yaml)与 `bun run architecture:check` 约束产品边界、公开入口和依赖方向，见[模块所有权](docs/architecture/pure-web-module-ownership.md)。

- `bun run knip` 扫描所有工作区 JS／TS 和应用静态资源（CSS、HTML、PNG、SVG、MP3、SQL），含测试，不含 Git 忽略的构建产物和依赖。`bun run knip --files` 只列整文件候选。
- Knip 不判断 Markdown 等模块引用图外的文件。保留组件也可能上报，**不得仅凭报告删除**；先核对动态路径、构建扫描、测试与公开契约。
- `bun run clean` 清理根目录及各包的 `dist`、`*.tsbuildinfo`；`bun run clean:deps` 还会删除对应的 `node_modules`。

## 状态与未验证范围

Windows 安装 EXE 和 Linux 红区 ZIP 须分别验收当前成品。本文不声明通过；历史 Windows 安装、CentOS 7.9 WSL2、源码构建、静态检查、UT／ST／E2E 与本地 VidaiMock 结果均不能替代成品、公司通路或真实设备验收。**无证据不标通过，未通过不发布。**

- 公司：正式云龙、GreeneTrans 实际单向投递和红区落点尚未验收。家庭目录交接、离线云龙和本地替身仅验证业务逻辑；正式云龙删除命令仍待正式确认。
- Linux：CentOS 7 现场服务器、真实 NFS 挂载与文件锁、目标 CPU／内核、关闭终端或断开 SSH 后后台存活、宿主重启后人工拉起均未现场验证，见[Linux 红区核验](docs/architecture/backend-topology.md#linux-红区前置条件与放行核验)。
- Windows：须在真实会话用当前成品分别验收图形与无人值守安装、登录自启、升级／修复／卸载回滚、注销／锁屏／托盘、内存统计和家庭双区完整业务流程。

## License

Apache-2.0，见 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
