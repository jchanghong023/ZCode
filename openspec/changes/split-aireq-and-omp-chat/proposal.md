# Proposal

## Why

芯片团队需要把定版需求可靠地从黄区交给红区，个人用户需要在手机上继续自己电脑的 OMP 会话。当前一个宿主同时启动两套业务，既混用了会话来源，也无法满足 Windows 一键安装与红区 CentOS 7 无 root 部署这两种不同的交付要求。

## What Changes

- **BREAKING** 按 [已确认决策](../../../DECISIONS.md) 拆为独立构建、版本、启动、配置和发布的 AIReq 与 OMP Chat。各自网站只从 `/` 进入，取消 `/chat`、二合一运行和旧产品兼容迁移；保留 OMP 原生 TUI 互通和未被决策改变的功能与交互。
- **BREAKING** AIReq 两区均不提供个人入口、安卓接入或局域网发现。自由讨论保留团队共享和文件交付，改用独立团队历史；团队管理员管理全局模型，成员只改当前会话。个人产品仅在 Windows 部署，服务电脑、手机网页与同系列安卓 App。
- **BREAKING** 交接全部项目和 IR 目录，但正文只取黄区最近定版。定版立即触发、每五分钟及手动补充，公司单向工具与家庭本地投递共用规则。分别展示发送、接纳和实际落地结果。红区无正式依据不能编写或定版方案，依据更新须由开发核对后再定版。
- **BREAKING** Windows 两款产品各发布一个离线安装 EXE，提供当前用户登录启动、托盘、简单管理窗口和同能力无人值守 CLI。AIReq 一次安装可运行家庭双区与离线云龙。红区发布可在 CentOS 7 x64 普通用户和 NFS 环境直接运行的 ZIP，取消系统级服务依赖。
- 产品数据根可重定位，提供手动备份恢复、有限重启、外部依赖降级和诊断导出。以两款安装程序、Linux ZIP 和 Android APK 的实际行为验收。
- 本次最终验收在用户当前 Windows 电脑全新安装 AIReq 黄区和 OMP Chat，验证独立启停、同机运行和自启登记；用户本人重启并重新登录后再验证两款产品均自动恢复。先卸载并清理旧安装，不采用覆盖、升级、修复或仅解包；不备份的清理仅限已确认归属的旧安装目录，外部资料与 OMP 原生环境保留。

## Capabilities

### New Capabilities

- `product-deployment`: 双产品安装、家庭双区、运行管理、CLI 与成品交付验收。
- `product-data-lifecycle`: 根目录、配置生效、移动、清理、手动备份及恢复。

### Modified Capabilities

- `aireq-contract-design`: 双产品公开面、团队配置、交接与核对契约、发布及桌面工具开关。
- `aireq-connection-identity`: 分离连接身份与回执，区分交接接纳和完成。
- `web-agent-chat`: 独立根入口、TUI 互通、安卓连接发现及多端验收。
- `aireq-conversation`: 团队会话来源、自由讨论、文件交付与方案执行条件。
- `aireq-tools-settings`: 团队全局模型及提供商的管理权限和会话级选择。
- `aireq-proposals`: 仅定版交接、重试、只读依据、红区核对与定版。
- `aireq-section-navigation`: 两区状态入口和方案可用性。
- `aireq-unified-side-pane`: 当前依据、变更核对与历史依据的区分。
- `aireq-service-logs`: 产品日志归属、启动失败与跨区诊断。

## Impact

涉及 `packages/{server,services,shared,client,rpc,ui,web}` 的装配、契约和消费方，`scripts/`、Windows 管理程序、`android-chat/`、架构规则、测试启动器与发布说明。复用真实 OMP SDK、浏览器会话协议和 SQLite；不新建远端平台或第二套 Agent。启动追加管理员、默认故障诊断沿用已归档的主规格，不重复落地，交叉归属及验收顺序见 [设计](design.md)。CentOS 7 原生依赖、实际 NFS 与公司传输工具需要单独取证，不能用家庭联调代替。