# 公开服务与 AIReq 契约 Specification

## Purpose

明确浏览器与服务端之间可调用的公开接口、权限约束及发布边界。

本文件是当前对接目录，不以内部类成员、旧页面、纯 DTO 或协议 schema 扩大服务能力。[后端拓扑](../../../docs/architecture/backend-topology.md)记录实现限制，[连接身份](../aireq-connection-identity/spec.md)记录身份、版本、幂等与二进制接线。

## Requirements

### Requirement: 1. 权威契约与公开范围

Web SHALL 只装配白名单指定的频道和成员。

#### Scenario: 频道白名单

- **WHEN** 浏览器装配 AIReq 公开服务
- **THEN** 只提供指定的七个频道，不装配通用桌面成员。

**权威契约与公开范围的适用规则与边界**

- `packages/services/src/aireq/contract.ts` 定义 `IAIReqService` descriptor；公开子入口 `@zcode/services/aireq`。
- `remote-operations.ts` 定义 correlated path/args/result；`AIReqRemotePath` 是 operation map 的键，不接受任意字符串或万能 unknown[] 代理。
- `packages/server/src/aireq/wire-schemas.ts`、`validation.ts` 做运行时校验，静态类型不代替 wire 校验。
- `packages/server/src/http.ts` 的 `publicMembers` 是部署白名单。只公开指定方法／事件；overrides 不绕过白名单，不能反射实现类私有方法。
- `RemoteServiceAccess` 通过公开成员装配 Web 服务。只公开下列 7 个频道，不把通用 Agent 服务的桌面成员带入 Web。

聊天接口只承载 OMP SDK 的用户意图与返回投影。公开成员、请求形状、工作区及会话目标绑定是传输和路由约定，不是 Agent 权限或工具策略；执行能力、权限与限制、审批和恢复由 OMP 决定，Web 和宿主不重复裁决。AIReq 材料等业务接口仍按各自业务契约处理。

| 频道            | 方法                                                                         | 事件        |
| --------------- | ---------------------------------------------------------------------------- | ----------- |
| aireq           | bootstrap、call                                                              | onDidChange |
| zcode-agent     | 见下一节                                                                     | 见下一节    |
| file            | searchWorkspaceFiles、stat、checkFilesExist、readMediaPreview、readFileRange | 无          |
| project         | resolveSessionDirectories、readTree                                          | 无          |
| broadcast       | send                                                                         | onMessage   |
| setting         | get、update                                                                  | 无          |
| model-selection | getView、getSessionModelLevels                                                | 无          |

AIReq 的七个频道在 `/ws` 连接上复用同一二进制传输。独立聊天 `/chat` 通过 `/ws/chat` 连接，公开 Agent 和 ModelSelection 的个人聊天成员（模型目录、会话四行、getModelLevels、setModelLevel、getProviderUsage），以及[提及候选](../web-agent-chat/spec.md#requirement-装配接口与状态)使用的 `file.searchWorkspaceFiles` 和 `project.readTree`。文件查询除 `rootPath`、`query`、`limit` 外，续聊可带 `sessionId`、`workspaceIdentity`，本机历史项目草稿可带 `historyProjectSessionId`；按原生会话目录规则校验后只返回相对路径，不开放其他文件方法。该连接的 `project.readTree()` 只返回个人 Chat 可访问的目录分组及会话，不受侧栏最近列表的条目数限制，也不读取 AIReq 项目或会话。父会话范围内的子对话能力见[发布边界](#requirement-发布边界)。

浏览器构建只提供 AIReq `/` 与个人 `/chat`。旧 `/remote` 路径和 `remote` 查询参数不触发专门的跳转、登录或远端连接。

Git、文件监听、MCP 同步、独立媒体预览、client-config RPC、skills RPC、任务分组、跨宿主附件转移不属于公开服务。HTTP configs、原生 Skill catalog 与 AIReq Skill 不因此消失。受管 worktree、插件、终端等纯类型或通用展示组件存留不授权对应 RPC。

Web 不提供 `system` 或 `subagents` 服务声明与代理，不读取宿主主目录，不加载子代理目录。工作区目录继续使用业务工作区标识及路径；子代理工作记录从父会话帧投影展示。

Web 不公开 `provider-settings`。AIReq 和 `/chat` 通过 `model-selection.getView` 读取模型目录，不订阅目录事件。供应商条目不包含 `templateId`；供应商的 `config` 只包含可选的 `logo`、`api` 和 `access`，不下发分组、可见性规则或模型 ID／排序配置。`config.api` 只投影 `type`，不下发 `baseUrl` 或 `headers`；`config.access` 只投影访问类型和套餐展示字段，不下发 `apiKey` 或 `apiKeyManagementUrl`。Web 发送遥测保留模型与供应商 ID，不上报端点主机名。候选供应商、模型和会话参数的运行可用性以 OMP 为准；Web 选择器按 `providers[].models` 显示候选和顺序，不因缺少可选的 `config.api` 隐藏候选。模型配置不另返回 `enabled`。模型的 `config.optionSpecs` 只包含 `reasoningLevel.values`，用于展示思考档位；`config.properties` 只包含 `inputFormat.supportsImage`，用于展示图片能力。运行中的上下文窗口由会话用量快照提供。

`model-selection.getView` 可无参调用，或接收一个 `{ selection }` 参数；第二个实参在读取目录前拒绝。`selection` 为 `null` 时和无参查询一样使用当前入口的默认选择；非空选择只包含 `providerId`、`modelId` 和可选的 `options.reasoningLevel`。请求及嵌套对象中的额外字段在读取目录前拒绝，响应只使用校验后的选择。

`file` 的 descriptor、浏览器代理和服务端共用 `WebFileService`。`stat({path})` 对目录只返回 `{type: "directory"}`，对文件只返回 `{type: "file", size, mtimeMs}`；`size` 为字节数，缺失路径拒绝。

`project` 的 descriptor、浏览器代理和服务端共用 `WebProjectService`；仓储 DTO 不扩大 Web 查询参数或投影。

Web 的 `project.resolveSessionDirectories` 只接收一个会话引用对象，字段为 `taskId`、`workspacePath` 和可选的 `workspaceIdentity`。第二个实参及对象中的 `hostId` 等额外字段均在查询前拒绝。只返回 `{ projectId }`。服务端仍校验会话归属、路径和稳定身份；文件提及在校验后只搜索当前工作区，不查询附加目录。

Web 的 `project.readTree()` 不接收参数；传入 `hostId` 或其他实参时拒绝请求。顶层只返回 `{ projects, tasks }`。`projects` 条目只包含 `id` 和 `name`；`tasks` 条目只包含 `taskId`、`title`、`workspacePath`、`workspaceIdentity`、`createdAt`、`updatedAt` 和 `projectId`。会话提及按 `projectId` 分组，搜索关键词使用前端当前 Agent 类型；会话范围、排序和权限校验不变。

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

### Requirement: 3. AIReq 服务入口

AIReq SHALL 通过无创建副作用的 bootstrap 提供初始化信息。

#### Scenario: 初始化工作台

- **WHEN** 浏览器首次初始化 AIReq
- **THEN** 只读取一次 bootstrap，不创建业务对象。

**AIReq 服务入口的适用规则与边界**

```ts
bootstrap(identity: AIReqIdentity): Promise<AIReqRemoteBootstrap>;
call<P extends AIReqRemotePath>(
  identity: AIReqIdentity,
  path: P,
  args: AIReqRemoteArgs<P>,
): Promise<AIReqRemoteResult<P>>;
readonly onDidChange: Event<AIReqRemoteEvent>;
```

`call` 只接收 `identity`、`path` 和 `args`，在进入业务处理前拒绝额外实参。操作在各自的 `args` 中声明和校验目标；不接收独立的导航选择。

`bootstrap` 无业务创建副作用，返回 `contractVersion`、opaque `backend.id`、`capabilities.workflowCommands`、可选 `initialProjectId`、提示词 `saved/revision`、`projects.workspaces` 和可选 Skill 存储目标。`projects.workspaces` 以项目 ID 为键，与同项目的 `readWorkflow.workspace` 同源，包含 `identity`、`kind` 及可选 `path`、`error`。初始化和元数据失效只读一次 bootstrap；浏览器不拼接身份、不用旧值覆盖不可用结果，也不猜测省略的默认项目。显式分享链接优先。响应不返回导航、私人草稿、服务注册清单或后端配置；刷新不覆盖未保存的提示词草稿。

AIReq bootstrap 业务契约版本为 `49`，预检返回签字范围及对应文件清单。bootstrap 能力中的 `canSendToRedZone`、`canAccessCloudComments` 和 `canEditCloudRequirements` 分别决定全量交接、云龙评论和 IR 字段编辑入口。`canConfigureProjectRepository` 仅在红区为 true，决定项目设置中的仓库字段。浏览器要求服务端返回相同的契约版本。该版本与原生 Agent 的 Protocol v4 独立。工作流修订号用于适用 CAS 的写入，文档版本号由该需求的材料与确认事实决定。

追加指令使用共享的工作流角色清单，包含 `requirements`、`requirements-review`、`solution` 和 `solution-review`。

工作流首次按项目、IR 和目标 Agent 返回可访问的讨论会话引用时，原子绑定 OMP 默认模型与当时已保存的追加指令。评审在接纳时读取追加指令。目录加载、无 IR 的项目投影和需求详情不绑定配置；右侧材料区只读项目投影。稳定会话 ID 预先分配，未绑定的目录条目不具有运行时模型。后续保存不改写已绑定会话、已接纳执行或历史报告，绑定本身不推进工作流写入 revision。提示词快照是已保存的追加指令。原生会话投影提供当前模型、思考档位和角色模型覆盖。

`readWorkflow` 返回 `{view,session?,workspace}`，将业务投影、IR 级原生会话引用与同源工作区配对。读取与恢复会话共用 `AIReqWorkflowTarget`，仅接纳可选 `projectId`、`irId`、`discussionPhase`；省略 `discussionPhase` 时使用本区 Agent。普通讨论不按项目角色准入。SR 链接仍可在浏览器定位文档，但 SR、阅读路径及历史版本不随工作流或命令请求往返。

`clearDiscussionHistory` 接收 `[workflowTarget, sessionId, logEpoch, seq]`，目标必须明确指向本区当前讨论。原生服务比较日志代际和水位，拒绝忙碌或已变化的会话。成功返回 `null`，提交后的 v4 快照以新 `logEpoch` 和 `historyReset: true` 表示新的聊天记录和输入历史范围。业务工作流引用和修订号保持原值。

`proposals.syncToRedZone` 只接收空参数 `[]`。手动同步要求至少拥有一个项目的开发角色，内置管理员可执行。服务端在请求接纳时固定该页已加载的云龙目录；没有已加载目录时拒绝，不额外发起读取，也不等排队执行时重读页面快照。同步范围不受当前项目、Release、筛选、分页或列配置影响。固定目录只决定交接范围和云龙字段。提交给传输端口时，按项目组 ID 和 IR 业务号读取当前工作流的确认历史和当前文件；正文及其版本元数据以同一次文件读取为准。任一项目读取失败或已有的需求文档不可读取，整次同步失败，不交接部分结果。

交接仅包含项目组 ID 和名称、快照内的 IR 业务字段（含原始完整描述、所属 PI、进展、人员和创建时间）及可选的当前 `requirements.md` 完整正文，不携带仓库配置、评论、其他材料、历史版本或会话。接收端按项目组 ID 和 IR 业务号更新目录与只读需求正文，保留红区方案材料；未附正文不触发文件删除。回执 `status`、`projectCount`、`count`、`documentCount` 表示实际交接状态和项目、IR、需求文档数。

服务端每 5 分钟使用云龙目录读取端口读取完整目录并比较内容；只有内容与上次已确认交接不同，或上次发送未确认时，才使用同一传输端口发送新的全量交接包，不修改页面快照。内容未变化时不分配序号、不落盘、不调用传输工具。自动任务和手动任务串行，已有自动任务尚未完成时不再入队；失败只记录日志，下一周期继续。手动同步始终发送。已结束（已确认、失败或未知）的交接包只保留最近 5 份，未结束或待恢复的包不清理。同页进行中的手动同步复用该次结果，不新增公开操作或持久的去重保证。

`proposalTable.readPreferences` 和 `proposalTable.savePreferences` 只访问当前连接工号的列配置。列键由共享契约定义，必须至少一个且不能重复。排序字段必须可见，默认排序允许在创建时间降序时隐藏该列。列配置键 `owner` 保留为当前责任人列，继续应用已保存的可见性和顺序；需求提出人使用独立键 `requester`。迁移写入使用 `initializeOnly`，服务端已有记录时返回该记录。可选 `autoFit` 标记精简配置会按表格宽度显示进展、停留时间、工作量和开发及测试责任人，显式为 false 表示自定义配置。

`projects.refreshSnapshot` 以 `[workflowTarget]` 请求更新当前页面的云龙快照，并按当前目标返回与 `readWorkflow` 相同的投影。普通工作流读取、详情读取和通知造成的重读复用该页旧目录，叠加当前本地业务状态，不因刷新在途而切换。只有项目目录及其全部项目的 IR 均读取成功，刷新才替换该页快照；失败拒绝请求并保留原快照。首次普通读取可展示部分成功的目录和项目，所选项目读取失败且没有可用数据时返回错误。云龙读取共享并发请求及完成后 3 秒结果缓存，但各页面独立采纳版本。WebSocket 的可选 `pageId` 与重连保留窗口见[连接身份](../aireq-connection-identity/spec.md#requirement-1-身份来源)。

`readRequirementDetails` 按项目组 ID 和 IR 业务号返回页面快照中的原始描述、字段名和可读值。数组和对象以 JSON 字符串返回。详情及字段编辑回执的 `detail.operationHistory` 按时间倒序返回本区平台操作，包含操作类型、实际操作者账号、可用的姓名与工号和时间，以及字段变更列表或需求文档版本号。新写入的属性编辑及定版快照保存操作当时的姓名和工号，旧记录在详情投影时使用平台目录补齐。目录快照仅用于校验 IR 归属和读取详情字段，历史由服务端读取平台持久化记录。属性编辑使用云龙本次写入回执的 `before` 和 `changed`，需求文档定版复用黄区确认快照。历史不会随黄区到红区交接。同一项目的 `ir list --all` 可返回多个需求域，目录保留每条 IR 自己的需求域。评论使用独立的 `requirementComments.list`、`requirementComments.add` 和 `requirementComments.delete`；服务端按当前页快照校验项目与 IR 归属并取得该 IR 的需求域，再调用云龙。评论列表按云龙返回顺序投影，缺少有效 ID 的条目以 `id: null` 返回。评论新增和删除只由用户显式操作发起。

`requirementComments.addDocumentPart` 每次提交一条文档分段评论。`args` 为 `[{projectId,irId},body]`：目标只接受非空的项目组 ID 和 IR 业务号，`body` 是非空白、不含 NUL 且最多 10,000 个 UTF-16 代码单元的字符串。成功返回该条的 `AIReqRequirementComment`，写入和回执语义与普通评论相同。服务端只在黄区处理：先按当前页目录核验 IR 归属并取得需求域，再检查调用者为目标项目的开发成员或内置管理员。仅有测试角色不授权该操作。

`allowlist.read`、`allowlist.import` 和 `allowlist.export` 仅可由内置管理员调用。导入接收 XLSX 字节、替换标志和当前名单版本，提交完整名单后断开不再准入的连接。人员下拉通过 `directory.searchPeople` 按关键词查询最多 30 条在册身份及姓名。

`requirementComments.add` 的业务错误仅在服务端确认该次未写入时带 `retryable: true`。缺失或未知的写入回执只能通过读到对应评论来确认写入，不能用空回读证明未写入。

`requirements.editableFields` 使用云龙 `ir fields` 的 `data.fields` 投影可编辑系统字段，把 `current` 转为业务接口的 `value`，并校验 `business_no` 和 `domain.id`。浏览器在表格行进入视口后按 IR 读取可编辑字段，单个连接最多并行四次元数据读取。`requirements.editField` 接受 IR 目标和 `{field, value, format, expected}`，只允许黄区写入已绑定页面目录内的 IR。读取可编辑字段和提交编辑都要求目标项目的开发或测试角色，内置管理员可执行。服务端同一时刻只接纳该 IR 的一次编辑，回读元数据验证字段和当前值。当前值仍等于 `expected` 时，进展使用 `ir update --process` 单独提交，其他字段按格式使用 `--field` 或 `--field-json`。返回 `{status, detail, target}`，状态为 `confirmed`、`conflict` 或 `unconfirmed`。详情为经定位校验后回读的云龙 IR，换域后目标以 CLI 的新业务号为准。没有可用回读时请求失败。写入结果未知后只读回核对；单人字段的门户回读可用白名单工号匹配「姓名 工号」。页面提交回读快照后刷新工作流投影。

IR 编辑器优先展示选择型控件。健康状态、开发跟踪状态、网络安全标识、所属领域使用可用的枚举，写入使用云龙字段元数据的值。缺少确认的枚举选项时显示当前值及不可用提示。分解与代码开发始终使用布尔选择。PI 和迭代从当前项目、需求空间内全部已同步 IR 补齐；PI 按 ID 去重并显示名称，迭代以当前 PI 关联，PI 保存回读后迭代使用新范围。需求空间用可搜索选择。微服务提供可信选项时使用可搜索选择，字段元数据确认数组类型时可多选。日期用日期控件，描述用保留原稿的富文本编辑器。保存、冲突、回读及权限仍由原字段流程负责。桌面浏览器验收覆盖无选项状态、PI 与迭代联动、日期和枚举保存。

AIReq 工作区 `kind` 仅为 `proposal`（已登记项目）或 `unavailable`。切换对象需匹配新目标的读取结果；对象未就绪不借前一个对象的工作区。历史文档通过工作流的已确认快照读取。AIReq 不自建原生 UI 状态或输入预测帧；现用原生会话仍走 Protocol v4。

工作流读取失败通过 RPC 拒绝返回，`view` 不含通用 `error` 字段。工作区和单份材料的错误仍随各自的投影返回。

项目和 IR 来自云龙；`view.releases` 按各项目快照内的 `pi` 分组，名称取 `piName`，不提供独立 Release 录入。每项提供 `id`、`projectId`、`title`、`createdAt` 和统计字段。`view.projectRequirementCounts` 按项目 ID 提供相同的统计字段，项目级别包含未分配 Release 的 IR。`requirementCount` 是总数，`completedRequirementCount` 统计云龙状态为「完成」的 IR，`confirmedRequirementCount` 统计当前文档版本已确认的需求。详情、材料与会话按查询项目返回。项目 IR 的可选 `irDocument` 提供正式需求文档的正文保存时间、版本号和最近有正式 IR 正文的确认版本。两区需求正文路径均为 `docs/areq/<ir-id>/requirements.md`。正文内容变化才更新时间，同版草稿连续保存也可更新。黄区在已有正文交接时携带该元数据，红区保留来源事实，即使正文相同也接纳新的定版信息；旧包只有正文时不推断其定版状态或保存时间。

项目摘要只含 `id`、`name`、`revision`、`defaultBranch` 和可选的 `repositoryUrl`、`workDirectory`。`workDirectory` 是共享文档链接的配置路径，和浏览器使用的逻辑工作区不同；内部存储元数据不下发。命令回执返回实际操作者工号 `actorEmployeeId`，不下发身份对象或 `clientId`；幂等记录不作为工作流历史下发。`readWorkflow.view.requirements` 返回当前项目的全部需求，包含可用的云龙进展 `process` 和人员字段 `delivererOwner`（当前责任人）、`owner`（需求提出人）、`seId`（设计责任人）、`de`（开发责任人）、`te`（测试责任人），不含录入来源或重复的文件清单，当前文件统一从 `view.materials` 读取。可选 `cloudFields` 携带当前快照中用于额外列表列的云龙字段，按共享白名单投影为字符串、数字、布尔值或字符串数组。数组保留各选项用于多选筛选，其他复合值转换为可读字符串。列配置继续使用原有列键，`release`、`date` 和 `process` 的页面文案为「PI」「创建时间」和「进展」。

`view.projectRoleMembers` 包含全部项目的角色成员记录，每行含 `projectId`、`employeeId` 和 `role`；角色页按所选项目过滤。`view.roleAdministrator` 来自当前连接身份。

`view.materials` 提供当前文件。每条需求的 `documentVersion` 包含当前版本号和可选确认记录。已确认的早期版本通过 `documentHistory` 提供完整材料、SR 清单和确认记录。`documentReviews` 提供按需评审状态、报告、评审角色、版本号和快照是否过时。

`onDidChange` 发送 `presence(snapshot)`、`workflow`、`prompts` 或 `skills(sessionId)`，不携带通用顶层元数据。收到 `workflow` 或 `prompts` 时，浏览器重读 bootstrap 并通知工作流订阅方刷新；`skills` 通知相应 Skill 设计会话重读补充记录。连接恢复通过重读取得当前事实。

`readPresence` 和 `presence` 事件复用 `{ revision, rows }` 快照。在线人数由前端按 `rows[].employeeId` 去重计算，不随快照重复下发。

### Requirement: 4. AIReq 操作登记

服务端 SHALL 按登记的参数、目标和权限执行操作。

#### Scenario: 私有技能会话

- **WHEN** 用户切换项目再打开技能设计
- **THEN** 不会复用其他项目的私有会话。

**AIReq 操作登记的适用规则与边界**

当前 operation map、wire argumentSchemas 与服务分派对应以下操作。`args` 是有序 tuple；`workflowTarget` 表示 `AIReqWorkflowTarget`。省略的结构字段、可选性及联合类型以源码为准。

| path                                | args                                                                                   | result                                    |
| ----------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------- |
| allowlist.read                      | `[]`                                                                                   | `AIReqAllowlist`                          |
| allowlist.import                    | `[bytes: Uint8Array, replace: boolean, revision: number]`                              | `AIReqAllowlist`                          |
| allowlist.export                    | `[]`                                                                                   | `Uint8Array`                              |
| projectRoles.import                 | `[projectId: string, role: AIReqProjectRole, bytes: Uint8Array]`                       | `AIReqProjectRoleImportResult`            |
| directory.searchPeople              | `[query: string]`                                                                      | `AIReqDirectoryPerson[]`                  |
| readPresence                        | `[]`                                                                                   | `AIReqPresenceSnapshot`                   |
| readWorkflow                        | `[workflowTarget]`                                                                     | `AIReqRemoteWorkflow`                     |
| proposals.syncToRedZone             | `[]`                                                                                   | `AIReqRequirementListSyncReceipt`         |
| proposalTable.readPreferences       | `[]`                                                                                   | `AIReqProposalTablePreferences` 或 `null` |
| proposalTable.savePreferences       | `[preferences,initializeOnly]`                                                         | `AIReqProposalTablePreferences`           |
| projects.refreshSnapshot            | `[workflowTarget]`                                                                     | `AIReqRemoteWorkflow`                     |
| readRequirementDetails              | `[{projectId,irId}]`                                                                   | `AIReqRequirementDetails`                 |
| requirements.editableFields         | `[{projectId,irId}]`                                                                   | `AIReqEditableRequirementField[]`         |
| requirements.editField              | `[{projectId,irId},{field,value,format,expected}]`                                     | `AIReqRequirementEditReceipt`             |
| readRequirementImage                | `[{projectId,irId},source]`                                                            | `[mediaType,extension,bytes]`             |
| requirementComments.list            | `[{projectId,irId}]`                                                                   | `AIReqRequirementComment[]`               |
| requirementComments.add             | `[{projectId,irId},body]`                                                              | `AIReqRequirementComment`                 |
| requirementComments.addDocumentPart | `[{projectId,irId},body]`                                                              | `AIReqRequirementComment`                 |
| requirementComments.delete          | `[{projectId,irId},commentId]`                                                         | `null`                                    |
| validateDocumentVersion             | `[{projectId,irId}]`                                                                   | `AIReqDocumentValidation`                 |
| command                             | `[action,{projectId?,irId?},expectedRevision]`                                         | `AIReqWorkflowResult`                     |
| retryMaterial                       | `[{projectId,releaseId,irId,path,sha256}]`                                             | `boolean`                                 |
| retrySession                        | `[workflowTarget,sessionId]`                                                           | `null`                                    |
| clearDiscussionHistory              | `[workflowTarget,sessionId,logEpoch,seq]`                                              | `null`                                    |
| projects.saveRepository             | `[{projectId,repositoryUrl,defaultBranch,workDirectory,expectedRevision,operationId}]` | `null`                                    |
| prompts.save                        | `[value,expectedRevision]`                                                             | `null`                                    |
| skillDesign.session                 | `[projectId]`                                                                          | `AIReqSkillDesignSession`                 |
| skillDesign.read                    | `[sessionId]`                                                                          | `AIReqSkillDesignDraft`                   |
| skillDesign.saveDraft               | `[sessionId,editableFields]`                                                           | `null`                                    |
| skillDesign.prompt                  | `[sessionId,editableFields]`                                                           | `string`                                  |
| skillDesign.readPreview             | `[sessionId]`                                                                          | `AIReqSkillDesignPreview` 或 `null`       |
| skillDesign.listSkills              | `[sessionId]`                                                                          | `string[]`                                |
| skillDesign.savePreview             | `[sessionId,target,expectedPreviewRevision,operationId]`                               | `AIReqSkillSaveReceipt`                   |

`skillDesign.savePreview` 的收据只包含 `path`、`revision` 和 `target`；`skillDesign.readPreview` 重读时附带同形状的已保存收据。保存不接收路径：项目目标由私有会话关联的项目及当前已登记工作区确定，无项目的会话只可保存到共享目录。保存请求按会话和 `operationId` 幂等裁决，比较目标与预览版本；新保存校验 `expectedPreviewRevision`，再由服务端从该版预览读取并校验候选名称。

`skillDesign.session` 按项目和当前工号／客户端打开或读取同一私有会话，一次返回 `sessionId`、可直接使用的 `workspaceIdentity` 和 `temporaryDirectory`。后两项不设独立查询；浏览器不拼接工作区身份。`skillDesign.readPreview` 的文件路径相对于该会话的临时目录，没有预览时仍可从会话结果展示目录。切换项目或浏览器身份不得复用其他作用域的会话。

`skillDesign.listSkills` 按私有会话校验归属并解析工作区，只返回该范围可见技能的 `SKILL.md` 路径数组，供设计页在保存前检查同名冲突。服务端保存时仍校验冲突；原生会话的技能引用目录不变。

关键输入语义：

- `retrySession` 使用当前页绑定的云龙目录和当前本地工作流，按与 `readWorkflow` 相同的规则解析 `AIReqWorkflowTarget`，只恢复该目标绑定的已有原生会话。`sessionId` 必须精确匹配，不匹配、目标不可用或会话不存在时拒绝，不绕过页面目录、不创建替代会话、不修改材料或重放输入。
- `projects.saveRepository` 只更新当前页快照中已登记且仍有效的云龙项目；`projectId`、`repositoryUrl`、`defaultBranch`、`workDirectory`、`expectedRevision`、`operationId` 均必填，不接受 `name` 或其他额外字段，也不能创建或重命名项目。仓库地址与默认分支用于只读代码访问。黄区页面保存工作目录时将两个仓库字段都传空字符串，服务端保留已有仓库值；带仓库值的现有调用仍校验两项。红区保存要求两项有效。文档存储及归档独立于代码配置。
- Skill target 仅 project/user；会话归属、预览版本、路径与同名冲突均由 owner 校验。prompt 只是准备正文，不发送；saveDraft 不等于保存产物。
- `skillDesign.saveDraft` 和 `skillDesign.prompt` 的说明入参只包含 `goal`、`when`、`inputs`、`outputs`、`boundaries`、`references`、`example`，拒绝 `notes`。原生对话完成时由服务端追加 `notes`，表单保存不改写它。草稿读取仍返回补充记录；`skillDesign.prompt` 使用提交的表单字段和当前会话已提交的 `notes` 生成正文。

### Requirement: 5. command 动作与领域门禁

业务命令 SHALL 校验操作编号、业务目标与首次提交的版本基线。

#### Scenario: 幂等回执

- **WHEN** 同一身份以相同操作编号和相同业务参数重试已接纳的命令
- **THEN** 返回原回执，不重复执行。

**command 动作与领域门禁的适用规则与边界**

`command` 通过 `receipt.operationId`、`receipt.status` 和 `receipt.error` 返回操作编号、处理状态和已接纳操作的失败说明。RPC 拒绝仍通过 Promise 错误返回。唯一 CAS 值是第三参：编辑命令使用表单开始编辑时的基线，普通命令使用发起时当前视图的版本。`action` 拒绝 `expectedRevision`。同一操作编号和同一业务目标及参数，先返回已接纳回执，再考虑版本校验；编号复用但业务参数不同则拒绝。切换阅读视图不改变请求目标或幂等摘要；直接发送阅读字段在写入前拒绝。首次接纳的编辑命令直接读取 workflow owner 的版本。客户端不自动重发，命令摘要不进入公开投影。

操作版本记录在 `receipt.revision`；完整工作流及 `view.revision` 通过 `readWorkflow` 获取，命令结果不携带 `view` 或顶层 `revision`。

`addProjectRoleMember` 和 `removeProjectRoleMember` 提交 `projectId`、`employeeId` 和 `role`，沿用通用操作编号和工作流版本。服务端只接纳管理员对指定项目开发或测试名单的修改。

公开动作白名单：

- 项目角色使用 `addProjectRoleMember` 和 `removeProjectRoleMember`。
- 文档评审和定版使用 `reviewDocuments` 和 `confirmDocumentVersion`。

AIReq 不接受创建项目、创建 Release、创建或删除 IR 的请求。验收数据由测试环境的云龙目录提供，不通过生产 RPC 创建。

`reviewDocuments` 接收 `projectId`、`irId`、`agent` 和操作 ID，从工作流捕获接纳时最新已保存文件并派发独立评审。`confirmDocumentVersion` 接收 `projectId`、`irId`、操作 ID 和预检返回的 `snapshot`，只确认同一未定版的版本和文件。两者均不使用第三参的工作流 revision 比较；定版使用快照比对并复核当前文件及 SR 依赖。同一成功操作重试返回原回执，其他未匹配的快照或已确认版本拒绝。历史清单与正文由工作流保存，原生会话负责投递评审结果。

```mermaid
sequenceDiagram
  participant UI as 浏览器
  participant RPC as AIReq 分派
  participant W as workflow owner
  UI->>RPC: bootstrap
  RPC-->>UI: 同一响应中的项目工作区与配置
  UI->>RPC: command(action, target, expectedRevision)
  RPC->>RPC: 严格校验并查幂等回执
  alt 已接纳的相同操作
    RPC-->>UI: 原回执
  else 首次接纳
    RPC->>W: 按命令类型核对工作流基线、预检快照或评审目标
    RPC->>W: 校验并提交业务意图
    W-->>UI: 提交后通知失效
    RPC-->>UI: 公开回执
  end
```

验收覆盖：初次及失效刷新没有逐项目工作流查询；切范围不复用他项目的工作区或统计；包含未分配 Release 的 IR，且没有 IR 的项目统计为零；旧编辑基线拒绝且不写入，已有操作重读后返回原回执；退役动作和请求键被拒绝，公开视图及回执不包含服务端私有字段。

Agent 回合由 OMP 保存项目文件。预览和评审读取实际文件，评审绑定发起时读取的内容；定版核对预检后仅将同一批文件及确认记录存为快照。Web 不保存草稿材料副本。

黄区 `readRequirementImage` 接收当前页面目录中的项目、IR 和原文图片引用。服务端只读取云龙图片目录 `/cd-cloud-cloudreq-obp/images/` 中对应的 HTTP(S) 图片，默认来源为 `https://cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com`。部署可通过 `ZCODE_CLOUDDRAGON_IMAGE_ORIGIN` 指定使用同一路径的镜像来源，值为完整 origin。请求不携带凭据，不跟随重定向，按现有附件大小上限读取并校验栅格图片字节。其他来源、非该 IR 原文图片或读取失败均返回错误。

### Requirement: 项目工作目录

项目工作目录配置 SHALL 按项目独立校验并串行保存。

`projects.saveRepository` 校验服务端绝对路径 `workDirectory`、项目归属及独立的配置 revision。保存串行处理；同一身份、同一操作编号及同一配置的显式重试复用成功结果，比较内容时不含 `expectedRevision`，同编号不同配置则拒绝。准备共享目录期间继续读取既有配置。项目摘要返回 `workDirectory`，客户端由此生成项目级链接。两区 OMP 都在该目录写文件；最新版直接从目录读取，已定版的历史从数据库快照读取。

黄区保存工作目录不登记红区正文投递，也不迁移或删除既有记录；已保存需求仍通过手动或自动全量交接送往红区。红区首次配置或切换实际工作目录时，在同一保存事务中登记已接纳正文的投递；成功写入后才移除对应待投递项，失败保留供重试。

#### Scenario: 配置重试

- **WHEN** 同一身份使用相同操作编号提交不同的工作目录配置
- **THEN** 服务端拒绝复用操作编号。

### Requirement: 6. 拒绝、文件与设置

服务端 SHALL 在访问或写入前拒绝非法请求。

#### Scenario: 非法读取范围

- **WHEN** readFileRange 请求使用负偏移量
- **THEN** 读取前拒绝请求。

**拒绝、文件与设置的适用规则与边界**

未知 path/action、额外封闭字段、非法 tuple／身份／归属／版本在 owner 执行前拒绝；不返回占位成功。请求失败通过原 RPC 的 Promise 错误语义返回，不走 `onDidChange`，不新增统一结果 envelope，也不依赖 Error 自定义属性必定跨 RPC 保留。只有显式安全业务说明对用户保留，未知异常留服务端诊断，不下发内部堆栈。

`retryMaterial` 仅重试当前文件，目标、路径和内容摘要必须匹配当前材料。历史正文由所选的已确认版本提供。

`validateDocumentVersion` 按项目与 IR 读取实际文件并校验开发或测试权限，返回检查范围、版本号、文件清单、问题及不透明 `snapshot`。`confirmDocumentVersion` 重新读取文件比对该标识，只有匹配且检查通过才把这批文件存为定版快照。读取、预检及失败结果不写项目材料，也不存草稿材料。

Web 文件接口只接收一个请求对象；搜索、读取属性、批量存在检查、媒体预览和分段读取均在访问文件前拒绝额外实参或对象字段。分段读取的请求对象只包含 `path`、`offset` 和 `length`。

服务仅向文件接口提供本区数据目录中 `files/` 下的共享文件和已发布的共享／项目 Skill 文件。文件搜索与直接读取使用相同的路径边界，私有预览通过对应的 Skill 会话读取。Web 设置在补丁验证通过后写入本区 SQLite，重启继续使用已保存值。

文件 stat.size、分片 offset 按实际 UTF-8 原始字节；readFileRange 的 offset、length 必须是非负安全整数，非法范围在读取前拒绝，不取整、不把负偏移解释为从文件尾部计数。length=0 返回空字节；到达或超过 EOF 返回短数组或空数组。目录误读与缺失失败，零字节文件成功，next offset 按原契约。没有公开目录全量索引下载或宿主写盘。

Web 的 `file.searchWorkspaceFiles` 请求只接收 `rootPath`、`query` 和可选的 `limit`，在搜索前拒绝 `workspaceIdentity`、客户端索引刷新参数 `refresh` 和其他额外字段。文件提及仍在会话归属校验和前端结果隔离中使用 `workspaceIdentity`。搜索按当前可读文件事实匹配，只返回文件条目的 `path` 和 `relativePath`；`relativePath` 使用 `/` 分隔，最后一段是文件名，目录不进入结果。未命中直接返回空结果；文件目录或索引的新鲜度由服务端负责。

Web 的 `file.stat` 只接收 `{ path }`，不回显路径。目录只返回 `{ type: "directory" }`；文件返回 `{ type: "file", size, mtimeMs }`。文件复制仍使用字节数 `size` 和修改时间 `mtimeMs` 检测读取期间的变化。

Web 的 `file.checkFilesExist` 接收 `{ paths: string[] }`，按请求顺序返回存在的原始路径字符串。文件和目录均计入，不存在的路径不返回。

Web 的 `file.readMediaPreview` 请求只包含 `path`，返回媒体类型 `mediaType` 和完整预览的 `dataBase64`，不回显路径或总字节数。

Web 的 `setting.get` 返回 `AppSettings` 的 Web 投影：保留其他设置及其默认值，不返回下列宿主字段，不能以默认值或空值占位。`setting.update(patch)` 只接收设置 patch，不接收桌面 Provider 的 `expectedAccountSettings`；额外实参在写入前拒绝。

Web 回读和补丁均排除宿主网络配置 `httpProxy`、`httpProxyNoProxy`、`httpProxyCaCertPath`，终端配置 `terminalInheritSystemProfile`、`terminalFontFamily`、`integratedTerminalShell`，以及桌面窗口及电源配置 `desktopZoomLevel`、`desktopWindowSize`、`desktopChromiumHardwareAccelerationEnabled`、`keepAwakeWhileRunning`、`closeToTrayOnWindows`、`closeToTrayOnWindowsMigrationInitialized`、`closeToTrayLinuxMigrationInitialized`。

Web 回读和补丁也均排除桌面远程宿主配置 `sourceServers`、`connectionProfiles`、`sourceServerWorkspaceHistory`、`remoteConversationWorkspaceBySourceServerId`、`remoteStartupAutoReconnectEnabled`、`sourceServerDirectoryMigrationVersion`、`remoteBoundaryOnboardingVersion` 和 `remoteBoundaryIntroAcknowledgedVersion`。浏览器的重连仍按当前 Web 连接协议处理。

Web 回读和补丁均排除桌面最近项目与恢复字段 `recentProjects`、`lastActiveWorkspace`、`lastWorkspaceSession`、`lastActiveTabIndex` 和 `lastActiveTaskByWorkspace`。AIReq 项目入口与 `/chat` 最近会话不从这些设置读取。

Web 回读和补丁均排除旧 ZCode Agent 的工具搜索配置 `nativeSearchEnhancementsEnabled`、`toolSearchMode` 和记忆开关 `memoryEnabled`。

Web 回读和补丁均排除旧桌面账户连接设置 `providerFamilyDomain`、`providerFamilyConnectionSelections`、`providerFamilyDomainUpdatedAt`、`providerFamilyDomainMigrated`，以及桌面运行偏好 `askUserQuestionAutoResolutionEnabled`、`modelIoFullRetentionEnabled`。Web 不切换桌面账户连接、不向 Agent 同步这些偏好；会话选模仍使用当前入口的只读模型目录。

Web 回读和补丁均排除旧 ZCode 内置 Agent CLI 启用列表 `enabledBuiltinAgentCliProviders`。命令、技能和模型仍由各自的目录接口提供。

Web 回读和补丁均排除旧桌面「电脑操作」入口偏好 `computerUseComposerEntryHidden`。

Web 回读和补丁均排除不使用的套餐推荐和引导字段 `startPlanRecommendationDismissed`、`onboardingOccupation`、`proactiveSuggestionsEnabled`，以及旧思考展示迁移标记 `messageStreamShowReasoningMigrationInitialized`。实际的思考与 Todo 展示偏好不变。

Web 不提供自动归档设置：回读不返回 `taskAutoArchiveEnabled`、`taskAutoArchiveOlderThanDays` 或 `taskAutoArchiveResetVersion`，补丁也不接纳这些字段。会话归档事实与恢复行为不变。

Web 回读和补丁均排除桌面数据目录 `dataBaseDir` 和首次设置同步提示标记 `settingsSyncFirstRunPromptHandled`。

Web 回读和补丁均排除旧端点覆盖字段 `zcodeEndpointOrigin`。AIReq 的 WebSocket 地址由启动配置提供，`/chat` 使用同源 `/ws/chat`；连接地址不归设置服务管理。

严格 patch 全部验证后一次合并，partial 不补默认，混合非法输入原子失败。回读和补丁保留 `locale`、`localePreference` 设置字段，但 Web 界面固定使用简体中文，不读取这两个字段来切换语言，也不跟随系统语言。外观沿用 `theme` 与 12—20 整数字号 `uiFontSizePx`。该服务不改变浏览器本地 store owner，也不自动发送广播。`state:theme` 只同步会话内外观。当前页面已有主动选择时，该选择优先于广播。AIReq 新页面固定从钴蓝日间主题启动。AIReq 顶栏主题按钮与外观设置共用同一主题状态，只接受钴蓝日间或动效主题。工作台也只接收这两种主题的广播。

Web 的 `broadcast.send` 只接收一个含 `channel` 和 `payload` 的对象，事件 `broadcast.onMessage` 返回同一形状。额外实参、`sourceWindowId` 及其他额外字段在广播前拒绝，不产生事件。来源由服务端按连接确定，不向接收端下发；发送连接不接收自己的广播。

参数版本、幂等和事件时序见[连接身份](../aireq-connection-identity/spec.md)，不得为表中没有版本／操作标识的接口添加虚构保证。

### Requirement: 发布边界

离线包 SHALL 保持公开协议一致，不向 Web 暴露桌面专用能力。

#### Scenario: Web 订阅边界

- **WHEN** Web 建立原生会话订阅
- **THEN** 只订阅 conversation，不订阅 sessions-index 或 workspace-config。

**发布边界的适用规则与边界**

服务按 Windows x64、Linux x64 分别发布离线 ZIP，在对应平台用兼容的 OMP SDK 和 Bun 编译。包内有内嵌网页和许可的宿主程序，以及配置模板。宿主按同源 HTTP 提供两个 Web 入口，独立于解压目录保存各区的持久数据。

Windows 离线包 MUST 随附无窗口启动器，只支持通过当前用户的「启动应用」自动启动，不提供 Windows 系统服务或计划任务入口。登录启动在该用户的交互桌面会话中运行，沿用实例的配置、原生会话和文件日志。关闭启动应用只影响以后登录。Linux 系统服务不受影响。

离线包前台启动和 `install` 都用 `--apiPort` 指定网页、HTTP API 和 WebSocket 共用的监听端口（默认取 `PORT`，未设置时为 `9336`）；不接受 `--webPort`，也不读取 `ZCODE_WEB_PORT`。受管服务使用安装时保存的端口；旧版注册无需重装即可管理和启动，旧 Web 端口不影响实际监听。仓库根目录的双端口启动方式不变。

Web 两个入口均不装配桌面 `browser-use` 浏览器操作服务、`extension-host` 扩展宿主、`gen-ui` 交互页面宿主或 `local-ttft` 本机首字耗时链路。保留的共享类型、schema 和展示投影不构成可调用的宿主能力。其中 Gen UI 的文件引用可用于现有只读展示，不提供沙箱或交互执行。

共享 v4 传输契约定义 `conversation`、`sessions-index`、`workspace-config` 三个 topic。Web 不装配桌面的三 topic 宿主，只订阅 `conversation`；会话列表和配置目录通过公开读取方法取得，不订阅 `sessions-index` 或 `workspace-config`。

`conversation` 的发射端严格校验逻辑帧信封和物理帧，防止实现内部的额外字段意外成为公开契约。接收端在路由阶段容忍候选物理帧的未知键，以便先按 topic 和订阅归属分流，让本订阅的坏帧产生明确故障而非静默丢弃。归属确认后，组装器仍拒绝物理信封的未知键；逻辑帧信封则忽略未知键，让新增且客户端尚不理解的元数据不阻断已有会话。已知字段仍按 schema 校验，水位、归属和分片完整性检查不放宽。

只提供黄区与红区后端，两区分别持有自己的 SQLite、工作目录与会话。根启动命令 `bun run dev` 和 `bun run prod` 均接受 `--webPort`、`--apiPort` 和 `--zone yellow|red`；默认黄区，开发默认 9332/9334，`bun run prod` 默认 9335/9336（Web/API）。两个启动入口都默认监听本机所有接口，网页开发服务输出含本机真实 IPv4 的 Network 地址，真实 IP 与回环地址访问同一实例得到相同内容；黄区 Chat 的本机 TUI 历史也不因访问地址或代理方式而改变。指定监听 IP 时，网页开发服务的 HTTP 和 WebSocket 代理都连到该监听地址。开发启动或复用本机回环 9337 的同一个 VidaiMock，开发实例退出不停止模型服务；`bun run prod` 不管理该服务。E2E 与 ST 分别使用独立的 Web/API 端口和业务数据，不占用手动启动端口。发布包由后端同源提供两个 Web 入口。工号用于业务操作留痕和项目角色判断；Chat 使用客户端 ID。黄区可选择真实云龙 CLI 或独立的离线 mock CLI，红区只导入文件交接包。两区均在事务提交后通知浏览器，接收端保留本区材料和确认记录。后端绑定完成后输出的「Web 服务已启动」记录本次实际生效的区、监听地址、API 与 Web 端口、OMP profile（未指定 `-P` 时为环境值或默认 profile）和云龙模式；`Listening` 只表示 HTTP 已绑定，两条记录都不代表部署路由可达。

`bun run test:st` 默认在独立目录和动态回环端口启动两区后端，共用 9337 的 VidaiMock，不启动 Web 开发服务器；结束后只回收本轮启动的后端和临时目录。显式设置 `ST_BASE_URL` 时改为连接外部已预备的独占实例，不接管其生命周期。自动启动不代替用例所需的预置业务夹具；连续两轮完整验收使用同一个预备实例。

产品页面、HTTP/API 和 WebSocket 不使用请求的 `Host` 或 `Origin` 作为访问条件，也不执行部署令牌或 cookie 认证。服务监听接口由 `ZCODE_SERVER_HOST` 配置，根启动命令默认 `0.0.0.0`；实际可达性受部署路由与防火墙约束。Web 页面仍按同源地址请求，不因此新增浏览器跨源 HTTP 读取能力。AIReq 工号白名单、业务权限、OMP／云龙凭据规则及黄红区数据隔离不变。

发布[代理切换与子对话](../aireq-conversation/spec.md#requirement-代理切换与子对话)时，AIReq 与 `/chat` 各在原生会话服务按当前父会话公开三项能力：列出完整会话的全部真实分配记录，不受浏览器历史尾窗限制；在同一父会话内按名册中的分配标识有界分页读取真实子对话；将正文转交该分配关联的原生子对话。三项能力复用已打开的父会话连接、入口和工作区。ZCode 按真实分配定位，依据 OMP 的实际可对话状态开放输入，不另设聊天权限、工具白名单、审批或恢复策略，不改变 AIReq 材料规则或其他端点。

公开发送只接受父会话目标、不透明的代理分配标识、正文和原生幂等回执标识；服务端按当前父会话的真实分配关联解析目标，由原生会话接纳正文后返回决定。幂等裁决沿用当前连接的原提交标识及目标；按原标识核对结果不执行或重放发送。浏览器仅在确认接纳后清理对应草稿。公开读取、投影与回执不下发原生子会话标识、原始日志、日志路径或权限令牌；不接受外部子会话标识或宿主路径直接打开，不跨入口或会话存储根，不开放子会话独立订阅或通用控制。浏览器沿用父会话的既有投影事件更新名册与状态，选中子代理时读取最新可用内容；尚未开始、日志不可读或原生无法接收或恢复时如实说明，不用摘要替代。

开发联调和验收使用同一后端、真实 OMP SDK、公开契约与协议；自动化测试涉及模型时通过隔离配置接入官方本地 VidaiMock，不替换应用后端、SDK 或浏览器。测试环境提供隔离数据、仓库和所需的云龙外部依赖，项目、IR 及由 IR 归组的 Release 不由测试调用 AIReq 创建。

通过真实公开接口验证当前文档、按需评审、确认版本和项目代码只读访问。材料摘要和字节数以实际正文为准，确认人和时间以已提交的操作为准。

发布验收关联前端构建、公开契约、测试版本和实际服务入口，按[测试说明](../../../docs/testing/unit-test-quality.md)记录实际环境、结果和限制。

### Requirement: 个人模型服务与会话选择隔离

系统 SHALL 仅在个人 Chat 开放全部角色默认配置读写及提供商额度查询。个人与 AIReq 的会话模型事实仅按当前可访问会话及其真实工作目录解析；会话临时修改和恢复均不写全局配置。

#### Scenario: 两区讨论读取配置
- **WHEN** 在需求或方案讨论查看四行或尝试访问个人接口
- **THEN** 可获取本会话实际模型、提供商、思考强度、覆盖状态及恢复目标，拒绝访问个人额度及全局设置，不允许通过指定其他目录绕过会话隔离。

#### Scenario: 个人额度安全投影
- **WHEN** 个人客户端查询所有已配置提供商的额度
- **THEN** 只返回展示所需的匿名账号标识、提供商、周期、用量和时间状态，不返回原始账号、凭据、内部地址、上游原始载荷或未裁剪错误。

#### Scenario: 两个客户端并行改动
- **WHEN** 旧版本客户端提交角色配置或断线后恢复
- **THEN** 不覆盖已提交的新配置；版本冲突明确失败，重连只重读，不自动重放写入。

### Requirement: 生产启动统一控制浏览器和计算机操作

系统 SHALL 根据 `bun run prod` 是否携带 `--computer` 统一设置本次 OMP 会话的浏览器操作和计算机操作初始状态，覆盖原配置但不写入持久配置，并在启动终端分别显示两项状态。

#### Scenario: 指定参数

- **WHEN** 使用 `bun run prod -P glm --computer` 启动
- **THEN** 会话使用 glm 配置，两项均开启，终端显示「浏览器操作：开启，计算机操作：开启」

#### Scenario: 不指定参数

- **WHEN** 去掉该参数重新启动
- **THEN** 即使 OMP 原配置已开启，两项也均关闭，终端显示「浏览器操作：关闭，计算机操作：关闭」
