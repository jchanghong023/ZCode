# Proposal

## Why

只保留 AIReq，免去个人聊天独立装配、历史互通和多端交付带来的接口、配置、发布与测试成本。团队仍须在黄红两区照常工作、讨论和交接。

## What Changes

- **BREAKING** 网页主对话只接受普通输入和技能命令；子对话只供查看、跟踪，移除用户发送接口。工作台按钮和代理间通信不变。
- **BREAKING** 只保留工作台 `/` 和团队 `/ws`。删除 OMP Chat 网页、服务、TUI 历史接入、全部安卓端、个人 Windows 安装管理、发现服务、双产品装配及个人专属配置、发布、测试和文档。个人路径、接口、协议、工具、命令、配置、客户端及历史均不兼容、转发或迁移。退场时不自动清理 AIReq 数据、外部项目及 OMP 原生配置和历史。
- 保留自由讨论、需求、方案、评审、团队历史、文件发布与图片预览、模型与思考切换、工具、技能、子代理、附件、重连和后台工作。云龙全文评论只发最新定版。保护输入实际交付、文件核对和迁移恢复，避免旧页面或其他区的状态覆盖当前数据。
- 恢复后的交接按 IR 保留更高或同版不同内容的红区正式依据，其他 IR 继续接收。扩展本区交接进度，分别显示已接纳水位、冲突及待投递原因。永久缺少核对起点的未知包按已结束包留存。
- 仅交付 Windows x64 离线安装 EXE（公司黄区、家庭双区）和 Linux x64 离线 ZIP（CentOS 7 普通用户红区）。

## Capabilities

### New Capabilities

- `product-deployment`: 公司与家庭部署、Windows 安装管理、Linux 红区、无人值守命令及成品验收。
- `product-data-lifecycle`: AIReq 根目录、配置生效、移动与手动备份恢复。

### Modified Capabilities

- `aireq-contract-design`: 工作台唯一公开面、原生命令清理、交接与部署配置。
- `aireq-connection-identity`: 唯一工号连接、会话归属；交接接纳与完成独立。
- `web-agent-chat`: 删除全部个人聊天要求，AIReq 沿用的共用行为归团队规格。
- `aireq-conversation`: 各类业务讨论、自由讨论与文件交付、真实 OMP 共用能力。
- `aireq-tools-settings`: 团队默认模型权限与会话级选择。
- `aireq-proposals`: 定版交接、重试、只读依据、开发核对与定版。
- `aireq-section-navigation`: 两区状态入口与方案可用性。
- `aireq-unified-side-pane`: 当前依据、变更核对与历史依据。
- `aireq-service-logs`: AIReq 日志归属、启动失败与交接诊断。

## Impact

涉及网页入口、生产宿主、公开契约及消费方、原生会话历史来源、产品配置、各平台构建与发布脚本、测试启动器和用户文档。沿用真实 OMP SDK、团队协议、分区及工作台流程，不改 OMP 本身。

以桌面工作台和 Windows、Linux 实际交付物验收；公司工具、NFS 等未实测项单列为未验证。
