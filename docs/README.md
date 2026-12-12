# 当前系统文档

## 系统范围

AIReq 面向芯片团队，使用电脑浏览器。业务在黄区澄清 IR，开发和测试在红区结合代码做方案。两区的需求、交接和定版规则统一见[需求共创](specs/aireq/proposals.md)。

`/chat` 是独立的个人入口，可通过手机或电脑浏览器，以及打包同一聊天界面的安卓 App，远程与自己电脑上的 Agent 对话。会话行为见[Web Agent 聊天](specs/web-agent-chat.md)。

个人聊天是 OMP SDK 的 Web 前端，宿主只做必要转发和数据适配：提交用户输入与操作意图，呈现 SDK 返回的对话、思考、工具、子代理、状态与错误。Agent 执行、工具清单及实现、模型与工作模式的运行行为、执行权限与限制、审批和恢复均由 OMP 决定；Web 与宿主不另建规则，也不重复裁决。AIReq 的业务材料、展示和交互仍归既有工作流。

系统提供黄区和红区后端，两区可在同一开发机独立启动，均使用真实 OMP SDK，业务数据各自保存在 SQLite。开发联调和自动化验收使用相同后端及隔离数据；模型请求走官方本地 VidaiMock，所需云龙数据可来自隔离的真实依赖或独立离线 mock。运行方式见[开发与产品入口](../README.md#开发与产品入口)，服务契约见[发布边界](specs/aireq/contract-design.md#发布边界)。

## 产品与交互

- [业务背景与 FDTH 案例](briefings/business-context-and-usage.md)。
- [项目／版本／导航](specs/aireq/section-navigation.md)。
- [原生会话](specs/aireq/conversation.md)。
- [AI 配置与 Agent 角色](specs/aireq/tools-settings.md#agent-角色)、[右侧工作区与材料](specs/aireq/unified-side-pane.md)、[主题与动效](../DESIGN.md#主题与动效)。

## 架构与工程维护

- [后端服务与部署拓扑](architecture/backend-topology.md#后端服务与部署拓扑)。
- [云龙 CLI 实现参考](architecture/clouddragon-cli.md)包含命令用法、返回示例、字段类型和门户字段目录。
- [黄区向红区传送文件（GreeneTransClient）](architecture/greenetrans-client.md)。
- [公开接口](specs/aireq/contract-design.md)、[连接身份与二进制协议](specs/aireq/connection-identity.md)。
- [模块所有权](architecture/pure-web-module-ownership.md)、[构建与依赖](../README.md#依赖与清理)。
- [前端 UT、浏览器 E2E 与后端 ST](testing/unit-test-quality.md)。
