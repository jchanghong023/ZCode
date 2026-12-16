## MODIFIED Requirements

### Requirement: 2. 原生 Agent 精确公开成员

原生会话服务 SHALL 在执行前校验公开成员的参数范围。

#### Scenario: 握手字段校验

- **WHEN** 握手请求包含未约定字段
- **THEN** 服务端拒绝请求。

**原生 Agent 精确公开成员的适用规则与边界**

方法按用途列出，名称是 Channel 包装方法，不是 wire 路径：

- 目录：`getSkillReferenceCatalog`、`getConversationCommandCatalog`。
- AIReq 最近讨论：`listRecentAIReqDiscussions()`，无参，读取当前连接工号可访问且已有实际讨论的本区会话。每项包含项目和 IR 标识、Release、讨论类型、标题、最近活动时间、讨论是否仍在处理及本人参与标记。正在处理包括前台讨论及该会话仍在运行的调研子代理（黄区 `scan`、红区 `scout`），供[顶栏入口](../aireq-section-navigation/spec.md#requirement-页面与正文)使用。
- 握手／会话：`helloConversationV4`、`initializeConversationV4`、`subscribeConversationV4`、`resyncConversationV4`、`unsubscribeConversationV4`、`conversationRowsRangeV4`、`sendConversationCommandV4`、`queryConversationCommandsV4`。
- 附件：`attachmentBeginV4`、`attachmentChunkV4`、`attachmentCommitV4`、`attachmentAbortV4`、`attachmentReadV4`。

独立聊天复用上述附件上传事务（begin、chunk、commit、abort），不公开 `getSkillReferenceCatalog`；`/` 和 `$` 使用 `getConversationCommandCatalog` 中的 OMP Skill 事实。侧栏使用 `listRecentChatSessions()` 读取含主回合 `running` 标记的条目；仅 `/ws/chat` 允许已完成握手的客户端无参监听 `onDynamicRecentChatSessionsChanged`，通知不含数据。仅已握手的 `/ws/chat` 可按主会话 ID 监听 `onDynamicChatTurnState` 获取回合完成状态，见[安卓 App](../web-agent-chat/spec.md#requirement-安卓-app)。提及使用 `project.readTree`，不返回运行标记；两者遵守相同的个人 Chat 历史隔离。

AIReq 与 `/chat` 的 `getConversationCommandCatalog` 按已选连接定位目录。请求对象接收 `workspacePath`、可选的 `workspaceIdentity` 和可选的 `sessionId`；仅 `/chat` 的新会话草稿可另带 `historyProjectSessionId`，由原生会话服务按首发规则校验本机历史项目与目录的一致性。`remoteSessionId` 等额外字段在读取目录前拒绝。已有会话仍校验会话归属。

单个会话的实时事件为 `onDynamicConversationFrame`。AIReq 与 `/chat` 的 Web 监听只接收 `workspacePath` 和可选的 `workspaceIdentity`；`remoteSessionId` 等额外字段在建立帧监听前拒绝。帧仍按当前连接、工作区、topic 和 `subscriptionId` 校验归属，帧格式和释放语义不变。Web 仅通过连接、订阅、快照和 `logEpoch` 恢复单个会话；最近列表失效通知不承载 Agent 运行时事件或会话数据。

AIReq Web 的 `getSkillReferenceCatalog` 只返回 `{ skills }`，不回显本次查询取自会话还是工作区。每条技能提供 `id`、`name`、`description`、`path`、`scope` 和可选的 `pluginName`，用于生成引用、区分同名技能及展示来源，不包含 `enabled`、正文或管理配置。带 `sessionId` 时投影该会话的 OMP 目录，否则投影当前工作区的 OMP 目录；Web 不另行冻结目录或裁决技能是否可用。

`getSkillReferenceCatalog` 按已选连接定位目录。请求对象只接收 `workspacePath`、可选的 `workspaceIdentity` 和可选的 `sessionId`；`remoteSessionId` 等额外字段在读取目录前拒绝。前端的连接作用域隔离不变。

AIReq 与 `/chat` 的 `helloConversationV4` 只返回 `kind`、`protocolVersion` 和 `capabilities`；`capabilities` 只允许可选的 `historyFirst`。服务端持有连接标识；运行模式和投递结果以 OMP 为准。旧 Plan、Hook 审批、GenUI、工作流增量、输入预测及桌面、手机和传输标识不在 Web 握手中；旧 Plan 和 GenUI 协议命令不属于 Web 公开成员。通用 ZCode 握手不变。

AIReq 业务工作流通知仍走 `aireq.onDidChange`。WebSocket 二进制传输、原生会话快照、普通增量和工作记录不变。

AIReq 与 `/chat` 的 `initializeConversationV4` 只接收 `kind`、`protocolVersion`、`clientId` 和可选 `capabilities`。`capabilities` 只接受可选的 `historyFirst`，拒绝 `workspaceHookReviewUi`、`workflowRunDeltas` 和其他字段；请求不接收 `clientKind` 或 `appVersion`。客户端只在宿主宣告 `historyFirst` 时回传该能力。连接上下文用于路由；不据此另设 Agent 投递策略。连接身份和通用 ZCode 握手协议不变。

AIReq 与 `/chat` 的 `subscribeConversationV4` 接收 `workspacePath`、可选 `workspaceIdentity`、`sessionId` 和可选 `base`，在创建订阅前拒绝 `remoteSessionId`、`visibility` 和 `retryInitialization`。浏览器前后台不改变订阅策略，手动重试重新订阅，不指定宿主初始化尝试。Web 回执的 `ack` 只包含 `subscriptionId`、`mode` 和 `logEpoch`，不返回桌面端打开耗时 `openTiming`。会话归属、`base` 水位、首次快照、实时帧和通用订阅协议不变。

AIReq 与 `/chat` 的 `resyncConversationV4` 只接收 `workspacePath`、可选的 `workspaceIdentity`、`subscriptionId`、`base` 和可选的 `forceSnapshot`；`remoteSessionId`、`runtimePolicy` 等额外字段在查询订阅归属及恢复前拒绝。Web 回执的 `ack` 只包含 `subscriptionId` 和 `mode`，恢复版本从会话帧的 `logEpoch` 获取。订阅归属、恢复行为和通用协议不变。

AIReq 与 `/chat` 的 `unsubscribeConversationV4` 只接收 `workspacePath`、可选的 `workspaceIdentity` 和 `subscriptionId`；`remoteSessionId`、`runtimePolicy` 等额外字段在查询订阅归属及释放前拒绝。正常退订的归属检查、幂等语义和返回值不变。

AIReq 与 `/chat` 的 `conversationRowsRangeV4` 在读取前拒绝 `remoteSessionId`，按当前连接、工作区和 `sessionId` 定位会话。通用分页游标与 `residency: "resident-only"` 行为不变；返回 `rows`、`hasMore`、`atLogEpoch` 和 `atRevision`，不返回 `atSeq`。会话实时帧的水位和通用接口不变。

AIReq 与 `/chat` 的 `sendConversationCommandV4` 只在请求外层携带 `workspacePath` 和可选的 `workspaceIdentity`，在执行前拒绝信封中的 `workspace`、桌面／移动来源 `inputOrigin`、本机首字耗时遥测 `ttft` 和定位行命令的 `baseLogEpoch`，以及顶层 `remoteSessionId`、`projectId`、`clientMode`。服务端从外层工作区构造内部信封；项目归属由 AIReq 业务服务校验。AIReq 黄区需求使用 OMP 原生 `requirements`，红区方案使用 OMP 原生 `solution`；个人 Chat 不主动指定工作模式。普通讨论的浏览器草稿和待确认命令只在当前页面内保存，项目标记不随原生命令发送。Web 回执 `WebCommandAck` 不返回 `memoryEnabled` 或 `ttftExcluded`。命令信封中的 `sessionId`、`baseRevision`、归属校验、幂等语义和通用协议不变。

Web 的 `createSession` 载荷不接收 `workspaceId`；创建归属只使用请求外层工作区。浏览器按原命令编号和工作区查询回执；读取旧待确认记录时仍可用其中的 `workspaceId` 定位工作区，用户确认重发时新载荷不携带该字段。通用创建协议仍保留 `workspaceId`。

AIReq 与 `/chat` 的 `queryConversationCommandsV4` 接收 `workspacePath`、可选的 `workspaceIdentity` 和 `commands`，在读取回执前拒绝 `remoteSessionId` 和本地校时字段 `clock`。只返回 `{ results: [{ key, result }] }`，其中 `result` 为 `unknown` 或与即时回执同形状的 `WebCommandAck`；当前回合状态由会话快照和帧提供。回执归属、重连恢复及通用 ZCode 查询协议不变。

AIReq 的 `attachmentBeginV4` 在创建上传事务前拒绝 `remoteSessionId`，按当前身份、工作区、`sessionId` 和 `uploadId` 绑定上传。`staging` 回执只返回 `state` 与 `nextChunkIndex`，`committed` 回执只返回 `state` 与 `ref`。续传、重复初始化及通用接口不变。

AIReq Web 的 `attachmentChunkV4` 在写入分片前拒绝 `remoteSessionId`，以当前上传者、`sessionId` 和 `uploadId` 定位上传事务。回执只返回 `nextChunkIndex`；分片顺序、重试、归属校验及通用接口不变。

AIReq Web 的 `attachmentCommitV4` 在提交前拒绝 `remoteSessionId`，按上传者、`sessionId` 和 `uploadId` 定位事务。分片完整性和 SHA-256 校验不变；重复提交返回同一 `ref`。通用接口不变。

AIReq Web 的 `attachmentAbortV4` 在清理前拒绝 `remoteSessionId`，按上传者、`sessionId` 和 `uploadId` 定位事务。重复取消无副作用；已被消息或队列采用的附件继续保留。通用接口不变。

AIReq 的 `attachmentReadV4` 在读取前拒绝 `remoteSessionId`，按当前连接、工作区、`sessionId` 和 `ref` 定位附件并校验消息行归属。回执只包含 `dataBase64`、`mediaType` 和 `totalBytes`。前端用请求偏移与实际解码字节数计算后续偏移；分片限制和通用 CLI 协议不变。

`/ws/chat` 同样要求完成连接握手，并沿用工作区、会话、附件引用与分片规则。只返回可访问的个人主会话用户消息实际采用的 Markdown 附件；不读取排队、暂存、已退回的草稿附件，也不接受本机路径作为读取目标。其它附件格式不因本接口而开放；AIReq 的既有读取能力不变。

精确请求／结果由 `packages/services/src/zcode-agent/zcodeAgent.ts` 和 shared `zcode-protocol-v4` 的 schemas 定义。当前服务接口不提供 Host 流控、按工作区或全局销毁、旧 Plan／子代理查询、选区批注探测及独立会话生命周期查询或事件。WebSocket 关闭由服务端释放该连接的订阅；不清除共享会话、其他连接的订阅或历史。原生 v4 父会话子代理行可选携带 actualModel（非空模型名称字符串）；子代理行和 listConversationSubagentsV4 名册可选携带 failureReason（nameConflict、invalidResult、modelUnavailable）；其他帧字段与 workspace-config 通用 wire 类型不变。

AIReq 与 `/chat` 的发送、停止和状态使用 [OMP 对齐的聊天语义](../aireq-conversation/spec.md#requirement-聊天命令和会话配置)。`/chat` 白名单包含 `queryConversationCommandsV4`，回执与会话同受匿名归属约束。现有二进制传输、其余时间线字段和其他 Agent 消费者的契约保持不变。

AIReq 会话命令接纳创建、发送、目标停止、确认退回输入和会话标题更新。`/chat` 通过 OMP 拼写 `/rename <title>` 更新标题。`deleteSession` 仅用于[个人 Chat 主会话](../web-agent-chat/spec.md#requirement-装配接口与状态)，不适用于 AIReq 讨论或子对话。个人 Chat 和 AIReq 需求／方案讨论都支持既有 `switchModelConfig` 和[会话级角色模型覆盖](../aireq-conversation/spec.md#requirement-聊天命令和会话配置)，不属于桌面运行时设置同步。会话队列投影的 `returnedInputs` 只发给原提交者，重订可恢复尚未确认的原文、附件与引用。客户端应用草稿后通过 `acknowledgeReturnedInputs` 提交已回填的原命令编号，服务端只移除当前可信提交身份的对应记录。不向两端暴露旧 Plan 目录、子代理目录与控制、选区批注或桌面运行时设置同步。移除队列编辑与提升、单条选模、协作模式、分叉、文件回滚、后台任务恢复、回复反馈及原生工具交互裁决。手写已移除的 RPC/命令不可执行；不删通用消费者需要的共享类型、组件及协议值。

#### Scenario: 子代理模型仅来自对应分配的执行事实

- **WHEN** 实时更新或恢复历史时，该分配有可核实的子代理任务模型调用
- **THEN** 父会话子代理行 SHALL 返回最近一次实际调用的模型名，不包含路由地址、凭据或原始日志；不依赖当前选中项，不以名称、序号或时间邻近关联。
- **WHEN** 没有可核实的执行模型
- **THEN** 省略 actualModel；缺少此字段的旧行仍可读取，状态和子对话可用性独立判断。

#### Scenario: 子代理失败分类隔离
- **WHEN** 已确认失败的分配有可信原生原因
- **THEN** 服务 SHALL 仅在对应分配返回白名单分类，不发送原始异常、凭据、路径或栈，不根据普通消息、其他分配或缺失日志推断。旧行可缺省该字段。
