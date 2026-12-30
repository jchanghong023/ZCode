# 当前系统文档

[已确认的产品决策](../DECISIONS.md) · [详细需求与验收场景](../openspec/specs/) · [业务背景与使用说明](briefings/business-context-and-usage.md)

产品范围以决策为准。[单产品变更](../openspec/changes/split-aireq-and-omp-chat/proposal.md)尚未归档，部分主规格仍描述个人聊天、安卓和子对话发送，不是当前使用入口。

## 产品与支持范围

AIReq 是芯片团队的电脑浏览器工作台，两区均从 `/` 进入。生产环境由同一端口提供网页、HTTP API 和 WebSocket。

- [安装与部署](deployment.md)：Windows x64 当前用户离线 EXE 支持公司黄区和家庭双区；Linux x64 离线 ZIP 用于公司红区，支持 CentOS 7 普通用户部署。
- [快速开始](../README.md#快速开始)：`bun run dev`、`bun run prod`、端口与隔离路径。[配置](configuration.md)：`--root`、`--zone yellow|red`、`--mode company|home` 与 `aireq.yaml`。
- [运维](operations.md)：数据迁移、手动备份、恢复与诊断。外部项目、共享文档和 OMP 原生环境须另行备份；卸载默认保留数据。

## AIReq 团队工作台

- [准入、权限与模型](briefings/business-context-and-usage.md#准入权限与模型)：管理白名单和项目角色，设置团队默认模型或临时切换会话模型，处理云龙目录故障。
- [自由讨论](briefings/business-context-and-usage.md#自由讨论) · [文件交付](briefings/business-context-and-usage.md#文件交付)：共享团队会话，下载历史消息中的文件副本。

### 需求定版与单向交接

- [交接规则](../DECISIONS.md#需求定版与跨区交接)：哪些内容会发送，何时触发，失败后如何恢复。
- [进度、故障与红区依据核对](briefings/business-context-and-usage.md#单向交接与红区依据核对)：按编号区分黄区发送、红区接纳、正文落地和开发核对。

## 验证与发布边界

[构建与发布](../README.md#构建与发布) · [状态与未验证范围](../README.md#状态与未验证范围) · [前端 UT、浏览器 E2E 与后端 ST](testing/unit-test-quality.md)

Windows EXE 与 Linux ZIP 分别验收。开发联调和自动化不能代替成品验收，家庭环境或 WSL 不能代替现场云龙、GreeneTrans 红区落点及 CentOS 7、NFS、SSH 验证。

## 产品与交互

- [项目／版本／导航](../openspec/specs/aireq-section-navigation/spec.md) · [右侧工作区与材料](../openspec/specs/aireq-unified-side-pane/spec.md) · [主题与动效](../DESIGN.md#主题与动效)
- [自由讨论](../openspec/specs/aireq-free-discussion/spec.md) · [原生会话与文件交付](../openspec/specs/aireq-conversation/spec.md) · [AI 配置与 Agent 角色](../openspec/specs/aireq-tools-settings/spec.md#requirement-agent-角色) · [方案与评审](../openspec/specs/aireq-proposals/spec.md)

## 架构与工程维护

- [后端服务与部署拓扑](architecture/backend-topology.md#后端服务与部署拓扑) · [模块所有权](architecture/pure-web-module-ownership.md) · [依赖与清理](../README.md#依赖与清理)
- [公开接口](../openspec/specs/aireq-contract-design/spec.md) · [连接身份与二进制协议](../openspec/specs/aireq-connection-identity/spec.md)
- [云龙 CLI 命令与字段](architecture/clouddragon-cli.md) · [黄区向红区传送文件（GreeneTransClient）](architecture/greenetrans-client.md)
