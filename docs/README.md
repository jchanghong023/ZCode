# 当前系统文档

现行需求统一维护在 [OpenSpec 主规格](../openspec/specs/)中。每份规格按用途、需求和验收场景组织，以下链接直接指向对应能力。

## 系统范围

AIReq 面向芯片团队，使用电脑浏览器。业务在黄区澄清 IR，开发和测试在红区结合代码做方案。两区的需求、交接和定版规则统一见[需求共创](../openspec/specs/aireq-proposals/spec.md)。

`/chat` 是独立的个人入口，可通过手机或电脑浏览器，以及打包同一聊天界面的安卓 App，远程与自己电脑上的 Agent 对话。该入口不要求工作台账号，能够连接的访问者共享本实例的个人历史。会话行为见[Web Agent 聊天](../openspec/specs/web-agent-chat/spec.md)。

个人聊天是 OMP SDK 的 Web 前端，提交用户输入与操作意图，呈现 SDK 返回的对话、思考、工具、子代理、状态与错误。除宿主通过 SDK 注册的文件发布工具外，工具清单和实现由 OMP 提供。Agent 执行、模型与工作模式的运行行为、执行权限与限制、审批和恢复均由 OMP 决定。AIReq 的业务材料、展示和交互仍归既有工作流。

在电脑浏览器、手机浏览器或安卓 App 的个人主会话中，发送 `/team` 开启团队模式，也可以发送 `/team 核对本次改动` 同时交付首个任务。开启后直接发送正文或附件，不用重复加 `/team`。再次单独发送 `/team` 退出；若仍有子代理在工作，确认退出会停止它们并取消排队工作。仅切换模式不会产生聊天消息或安卓完成提醒。安卓 App 需更新安装包才能使用新界面。

在电脑、手机 Chat 和 AIReq 自由讨论中，请 AI 交付文件后，点击文件名和大小旁的「下载」。多个文件请让 AI 先打成一个 ZIP。需求和方案讨论不提供此功能。服务器按会话保存每次发布的副本，占用本区磁盘空间；换设备访问同一实例或重开历史仍可下载，不受源文件改动影响。能访问该实例的人拿到链接即可下载，请谨慎转发。删除会话同时删除该会话的全部发布副本，旧链接立即失效，不影响源文件、其他会话的副本或已下载的文件。

系统提供黄区和红区后端，两区可在同一开发机独立启动，均使用真实 OMP SDK，业务数据各自保存在 SQLite。开发联调和自动化验收使用相同后端及隔离数据；模型请求走官方本地 VidaiMock，所需云龙数据可来自隔离的真实依赖或独立离线 mock。运行方式见[开发与产品入口](../README.md#开发与产品入口)，服务契约见[发布边界](../openspec/specs/aireq-contract-design/spec.md#requirement-发布边界)。

## 产品与交互

个人聊天和 AIReq 需求、方案讨论的输入框下方只有一个模型按钮。打开后按 `default`、`smol`、`slow`、`task` 四行查看实际模型、提供商和思考强度。蓝点表示当前会话的临时选择；逐行恢复时按所属项目最新的 OMP 配置重新解析。回复和评审中也可以修改，已经发出的请求和已启动的子代理、评审继续执行。

个人聊天页头的齿轮管理所连电脑上 OMP 的全部内置和已有自定义角色，点选即写入运行账号的配置，所有连接者共享。项目列表底部的「提供商额度」按提供商和脱敏账号列出可查询的剩余额度、周期和重置时间，可手动刷新。AIReq 讨论不提供这两个入口。

- [业务背景与 FDTH 案例](briefings/business-context-and-usage.md)。
- [项目／版本／导航](../openspec/specs/aireq-section-navigation/spec.md)。
- [原生会话](../openspec/specs/aireq-conversation/spec.md)。
- [AI 配置与 Agent 角色](../openspec/specs/aireq-tools-settings/spec.md#requirement-agent-角色)、[右侧工作区与材料](../openspec/specs/aireq-unified-side-pane/spec.md)、[主题与动效](../DESIGN.md#主题与动效)。

## 架构与工程维护

- [后端服务与部署拓扑](architecture/backend-topology.md#后端服务与部署拓扑)。
- [云龙 CLI 实现参考](architecture/clouddragon-cli.md)包含命令用法、返回示例、字段类型和门户字段目录。
- [黄区向红区传送文件（GreeneTransClient）](architecture/greenetrans-client.md)。
- [公开接口](../openspec/specs/aireq-contract-design/spec.md)、[连接身份与二进制协议](../openspec/specs/aireq-connection-identity/spec.md)。
- [模块所有权](architecture/pure-web-module-ownership.md)、[构建与依赖](../README.md#依赖与清理)。
- [前端 UT、浏览器 E2E 与后端 ST](testing/unit-test-quality.md)。
