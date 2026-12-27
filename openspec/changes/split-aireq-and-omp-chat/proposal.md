# Proposal

## Why

AIReq 是唯一保留的产品。保留个人聊天的独立装配、历史互通和多端交付会让工作台持续承担不再需要的接口、配置、发布及测试。团队用户仍需要在黄区和红区完成原有工作、讨论与跨区交接。

## What Changes

- **BREAKING** 网页主对话只接受技能命令和普通输入；子对话仅保留查看与跟踪，移除用户发送接口。工作台按钮和代理间通信不变。

- **BREAKING** 删除 OMP Chat 个人网页、服务、TUI 历史接入、安卓全端、个人 Windows 安装管理、发现服务、双产品装配及个人专属配置、发布、测试和文档。只提供工作台 `/` 和团队 `/ws`，不保留个人路径、接口、协议、工具、命令、配置、客户端或个人历史的兼容、转发与迁移。
- 保留 AIReq 自由讨论、需求、方案、评审及团队历史；保留发布文件和图片预览、模型与思考切换、工具、技能、子代理、附件、重连和后台工作。既有云龙、项目及权限管理、需求定版、交接和红区方案依据规则保持不变。
- 仅交付 AIReq Windows x64 离线安装 EXE、Linux x64 离线 ZIP；保留公司黄区、Windows 家庭双区及 CentOS 7 普通用户红区部署。AIReq 和外部项目、OMP 原生配置及历史不因个人产品退场被自动清理。

## Capabilities

### New Capabilities

- `product-deployment`: AIReq 公司及家庭部署、Windows 安装和管理、Linux 红区、无人值守命令及成品验收。
- `product-data-lifecycle`: AIReq 根目录、配置生效、移动和手动备份恢复。

### Modified Capabilities

- `aireq-contract-design`: 唯一工作台公开面、原生命令清理、交接与部署配置。
- `aireq-connection-identity`: 唯一工号连接及会话归属，交接接纳与完成独立。
- `web-agent-chat`: 删除全部个人聊天能力要求；AIReq 仍使用的共用行为归团队规格。
- `aireq-conversation`: 工作台各类讨论、自由讨论和文件交付、真实 OMP 共用能力。
- `aireq-tools-settings`: 团队默认模型权限和会话级选择。
- `aireq-proposals`: 定版交接、重试、只读依据、开发核对与定版。
- `aireq-section-navigation`: 两区状态入口和方案可用性。
- `aireq-unified-side-pane`: 当前依据、变更核对与历史依据。
- `aireq-service-logs`: AIReq 日志归属、启动失败和交接诊断。

## Impact

影响网页入口、生产宿主、公开契约及消费方、原生会话历史来源、产品配置、平台构建和发布脚本、测试启动器及面向用户的文档。保留真实 OMP SDK、团队协议与分区工作流，不改 OMP 自身或现有工作台流程。以桌面工作台及 Windows、Linux 实际交付物验收，公司工具、NFS 等未实测条件独立列出。