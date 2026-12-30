# 公开服务与 AIReq 契约 Specification

## Purpose

本文限定 Web 公开接口、权限与发布范围。实现限制见[后端拓扑](../../../docs/architecture/backend-topology.md)，身份、版本、幂等及二进制接线见[连接身份](../aireq-connection-identity/spec.md)。

## Requirements

### Requirement: 1. 权威契约与公开范围

Web SHALL 只装配白名单指定的频道和成员。

#### Scenario: 频道白名单

- **WHEN** 浏览器装配 AIReq 公开服务
- **THEN** 只提供指定的七个频道，不装配通用桌面成员。

- `packages/services/src/aireq/contract.ts` 定义 `IAIReqService` descriptor，入口 `@zcode/services/aireq`；`remote-operations.ts` 关联 path/args/result。`AIReqRemotePath` 仅取 operation map 的键，禁止任意字符串或通用 `unknown[]` 代理。
- `packages/server/src/aireq/wire-schemas.ts`、`validation.ts` 执行运行时校验，静态类型不能替代。`RemoteServiceAccess` 按 `packages/server/src/http.ts` 的 `publicMembers` 装配方法和事件；overrides 不得绕过白名单，禁止反射私有方法。
- 聊天仅传递 OMP SDK 用户意图与结果投影。成员、请求形状、工作区和会话绑定只用于传输与路由；执行、工具、权限、限制、审批和恢复由 OMP 裁决，Web 和宿主不重复判断。AIReq 材料等仍按业务契约处理。

**入口与频道**

浏览器只提供 AIReq `/` 和个人 `/chat`。旧 `/remote` 路径和 `remote` 查询参数不触发专门跳转、登录或远端连接。AIReq 在 `/ws` 上复用二进制传输：

| 频道            | 方法                                                                         | 事件        |
| --------------- | ---------------------------------------------------------------------------- | ----------- |
| aireq           | bootstrap、call                                                              | onDidChange |
| zcode-agent     | 见下一节                                                                     | 见下一节    |
| file            | searchWorkspaceFiles、stat、checkFilesExist、readMediaPreview、readFileRange | 无          |
| project         | resolveSessionDirectories、readTree                                          | 无          |
| broadcast       | send                                                                         | onMessage   |
| setting         | get、update                                                                  | 无          |
| model-selection | getView、getSessionModelLevels                                                | 无          |

`/chat` 通过 `/ws/chat` 公开 Agent、ModelSelection 的个人成员（模型目录、会话四行、`getModelLevels`、`setModelLevel`、`getProviderUsage`），以及[提及候选](../web-agent-chat/spec.md#requirement-装配接口与状态)所需的：

- `file.searchWorkspaceFiles`：除 `rootPath`、`query`、`limit` 外，续聊可带 `sessionId`、`workspaceIdentity`，本机历史项目草稿可带 `historyProjectSessionId`。按原生会话目录规则校验后只返回相对路径，不开放其他文件方法。
- `project.readTree()`：只返回可访问的个人目录分组和会话，不限侧栏最近条数，不读 AIReq 项目或会话。父会话内的子对话见[发布边界](#requirement-发布边界)。

内部类、旧页面、DTO、schema、受管 worktree、插件、终端等类型或组件均不授权 RPC。Web 不公开 Git、文件监听、MCP 同步、独立媒体预览、client-config RPC、skills RPC、任务分组或跨宿主附件转移；保留 HTTP configs、原生 Skill catalog 和 AIReq Skill。不声明或代理 `system`、`subagents`，不读宿主主目录或加载子代理目录。工作区目录用业务标识和路径，子代理工作记录取自父会话帧。

**模型目录（两入口）**

不公开 `provider-settings`，不订阅目录事件。`model-selection.getView` 可无参或传一个 `{ selection }`；无参或 `selection: null` 用入口默认值，否则只接受 `providerId`、`modelId` 和可选 `options.reasoningLevel`。读目录前拒绝第二实参及各层额外字段，响应只用已校验的选择。

- 供应商无 `templateId`；`config` 仅含可选 `logo`、`api`、`access`，不含分组、可见性、模型 ID 或排序配置。`config.api` 仅含 `type`，无 `baseUrl`、`headers`；`config.access` 仅含访问类型及套餐展示字段，无 `apiKey`、`apiKeyManagementUrl`。发送遥测保留模型和供应商 ID，不报端点主机名。
- 按 `providers[].models` 原序展示候选，缺少 `config.api` 也不隐藏候选；供应商、模型和会话参数的运行可用性由 OMP 决定。模型无 `enabled`；`config.optionSpecs` 仅含思考档位 `reasoningLevel.values`，`config.properties` 仅含图片能力 `inputFormat.supportsImage`。运行上下文窗口取自会话用量快照。

**文件与项目**

`file`、`project` 的 descriptor、浏览器代理和服务端分别共用 `WebFileService`、`WebProjectService`。文件属性见第 6 节；仓储 DTO 不扩大 Web 查询或投影。

- `project.resolveSessionDirectories` 仅接受一个对象（`taskId`、`workspacePath`、可选 `workspaceIdentity`），查询前拒绝第二实参及 `hostId` 等额外字段。服务端校验会话归属、路径与稳定身份，只返回 `{ projectId }`；文件提及校验后只搜当前工作区，不查附加目录。
- `project.readTree()` 拒绝 `hostId` 等任何实参。只返回 `{ projects, tasks }`：项目仅含 `id`、`name`；会话仅含 `taskId`、`title`、`workspacePath`、`workspaceIdentity`、`createdAt`、`updatedAt`、`projectId`。会话提及按 `projectId` 分组，搜索关键词使用前端当前 Agent 类型，范围、排序与权限校验不变。

### Requirement: 2. 原生 Agent 精确公开成员

原生会话服务 SHALL 在执行前校验公开成员的参数范围。

#### Scenario: 握手字段校验

- **WHEN** 握手请求包含未约定字段
- **THEN** 服务端拒绝请求。

以下为 Channel 方法而非 wire 路径。请求与结果以 `packages/services/src/zcode-agent/zcodeAgent.ts` 和 shared `zcode-protocol-v4` schemas 为准。除注明外，两入口共用 Web 规则，不改变连接身份、二进制传输、通用 ZCode／CLI 协议、其他 Agent 消费者及其共享类型、组件和协议值。

**目录与最近会话**

两种目录均按已选连接定位，前端隔离连接作用域。请求只含 `workspacePath`、可选 `workspaceIdentity`、可选 `sessionId`，读取前拒绝 `remoteSessionId` 等额外字段。

- `getConversationCommandCatalog`：已有会话校验归属。仅 `/chat` 新草稿可另带 `historyProjectSessionId`，原生服务按首发规则核对本机历史项目与目录。独立聊天的 `/`、`$` 使用此目录的 OMP Skill 事实。
- `getSkillReferenceCatalog` 仅 AIReq 公开。带 `sessionId` 取该会话，否则取当前工作区的 OMP 目录；Web 不冻结或裁决可用性。仅返回 `{ skills }`，不回显查询来源。各项含 `id`、`name`、`description`、`path`、`scope` 和可选 `pluginName`，用于引用、同名区分及来源展示，无 `enabled`、正文或管理配置。
- `listRecentAIReqDiscussions()`：无参，供[顶栏入口](../aireq-section-navigation/spec.md#requirement-页面与正文)读取当前连接工号可访问且已有实际讨论的本区会话。返回项目和 IR 标识、Release、讨论类型、标题、最近活动时间、处理中及本人参与标记。处理中包括前台讨论和仍运行的调研子代理（黄区 `scan`、红区 `scout`）。
- 个人侧栏用 `listRecentChatSessions()` 读取主回合 `running` 标记；提及用 `project.readTree`，无运行标记，两者同受个人历史隔离。仅已握手的 `/ws/chat` 可无参监听 `onDynamicRecentChatSessionsChanged`（失效通知无数据或 Agent 运行时事件），或按主会话 ID 监听 `onDynamicChatTurnState` 获取回合完成状态，见[安卓 App](../web-agent-chat/spec.md#requirement-安卓-app)。

**握手、订阅与恢复**

`helloConversationV4` 只返回 `kind`、`protocolVersion`、`capabilities`；`initializeConversationV4` 只接受 `kind`、`protocolVersion`、`clientId` 和可选 `capabilities`，拒绝 `clientKind`、`appVersion`。两者的能力仅允许可选 `historyFirst`，拒绝 `workspaceHookReviewUi`、`workflowRunDeltas` 等；宿主宣告后客户端才回传。握手不含旧 Plan、Hook 审批、GenUI、工作流增量、输入预测、桌面／手机／传输标识。服务端持有连接标识，上下文只路由；运行模式和投递结果由 OMP 决定。AIReq 工作流通知走 `aireq.onDidChange`。

下文「工作区」指 `workspacePath` 和可选 `workspaceIdentity`。本节下列帧监听、订阅、分页、命令发送与回执查询均在操作前拒绝 `remoteSessionId` 等额外字段；恢复、释放在查询归属前即拒绝。

- `onDynamicConversationFrame`：只接收工作区，按当前连接、工作区、topic、`subscriptionId` 校验单会话帧归属。仅靠连接、订阅、快照与 `logEpoch` 恢复；快照、帧格式、水位、普通增量、工作记录和释放语义不变。WebSocket 关闭只释放本连接订阅，不清共享会话、其他订阅或历史。
- `subscribeConversationV4`：工作区、`sessionId`、可选 `base`；创建前拒绝 `visibility`、`retryInitialization`。前后台策略一致，手动重试重新订阅，不指定宿主初始化尝试。`ack` 仅含 `subscriptionId`、`mode`、`logEpoch`，无 `openTiming`。会话归属、`base` 水位、首次快照和实时帧不变。
- `resyncConversationV4`：工作区、`subscriptionId`、`base`、可选 `forceSnapshot`，拒绝 `runtimePolicy`。`ack` 仅含 `subscriptionId`、`mode`，恢复版本取帧 `logEpoch`，归属和恢复行为不变。
- `unsubscribeConversationV4`：工作区、`subscriptionId`，拒绝 `runtimePolicy`；保留归属校验、幂等和返回值。
- `conversationRowsRangeV4`：按当前连接、工作区、`sessionId` 读取，沿用分页游标与 `residency: "resident-only"`。返回 `rows`、`hasMore`、`atLogEpoch`、`atRevision`，无 `atSeq`。

**命令与回执**

发送、停止和状态遵循 [OMP 对齐的聊天语义](../aireq-conversation/spec.md#requirement-聊天命令和会话配置)。

- `sendConversationCommandV4`：工作区只在请求外层传入，由服务端构造内部信封。执行前拒绝信封的 `workspace`、来源 `inputOrigin`、本机首字耗时 `ttft`、定位行命令的 `baseLogEpoch`，以及顶层 `projectId`、`clientMode`。保留信封 `sessionId`、`baseRevision`、归属校验和幂等。AIReq 业务服务校验项目归属，项目标记不随原生命令发送。黄区需求用 OMP `requirements`，红区方案用 `solution`，个人 Chat 不主动指定模式。普通讨论草稿和待确认命令仅存当前页面。`WebCommandAck` 无 `memoryEnabled`、`ttftExcluded`。
- `createSession` 仅按外层工作区确定归属，载荷拒绝 `workspaceId`（通用协议保留）。按原命令编号和工作区查回执，旧待确认记录可用该字段定位，用户确认重发时去掉。
- `queryConversationCommandsV4`：两入口均公开，接收工作区与 `commands`，读回执前拒绝校时字段 `clock`。只返回 `{ results: [{ key, result }] }`，`result` 为 `unknown` 或即时同形 `WebCommandAck`。当前回合状态取快照和帧。归属与重连恢复不变，`/chat` 回执和会话同受匿名归属约束。

AIReq 接纳创建、发送、目标停止、确认退回输入和更新标题。`/chat` 以 OMP `/rename <title>` 改名；`deleteSession` 仅限[个人 Chat 主会话](../web-agent-chat/spec.md#requirement-装配接口与状态)，不含 AIReq 讨论或子对话。个人 Chat、AIReq 需求及方案讨论支持 `switchModelConfig` 和[会话级角色模型覆盖](../aireq-conversation/spec.md#requirement-聊天命令和会话配置)，不做桌面运行时设置同步。

队列 `returnedInputs` 仅发给原提交者，重订恢复未确认的原文、附件和引用。客户端回填草稿后以 `acknowledgeReturnedInputs` 提交已回填的原命令编号；服务端仅移除当前可信提交身份的对应记录。

**附件**

两入口复用上传事务（begin、chunk、commit、abort）。下列方法在创建、写入、提交、清理或读取前拒绝 `remoteSessionId`。分片、提交和取消均按上传者、`sessionId`、`uploadId` 定位。

- `attachmentBeginV4`：绑定当前身份、工作区、`sessionId`、`uploadId`。`staging` 只返回 `state`、`nextChunkIndex`，`committed` 只返回 `state`、`ref`；续传、重复初始化不变。
- `attachmentChunkV4`：只返回 `nextChunkIndex`，保留分片顺序、重试和归属校验。
- `attachmentCommitV4`：校验分片完整性和 SHA-256，重复提交返回同一 `ref`。
- `attachmentAbortV4`：重复取消无副作用，保留消息或队列已采用的附件。
- `attachmentReadV4`：按当前连接、工作区、`sessionId`、`ref` 定位并校验消息行归属。仅返回 `dataBase64`、`mediaType`、`totalBytes`。前端按请求偏移加实际解码字节数续读，分片限制不变。

`/ws/chat` 须完成连接握手，沿用工作区、会话、附件引用和分片规则，只可读取可访问的个人主会话用户消息实际采用的 Markdown 附件，不接受本机路径、其他格式或排队、暂存、已退回的草稿附件。AIReq 读取能力不变。

**服务边界与子代理行**

两端均不提供 Host 流控、工作区或全局销毁、旧 Plan 目录／查询／命令、GenUI 命令、旧子代理查询、子代理目录与控制、选区批注及探测、独立会话生命周期查询或事件、队列编辑与提升、单条选模、协作模式、分叉、文件回滚、后台任务恢复、回复反馈或原生工具交互裁决。手写已移除 RPC／命令也不可执行。

原生 v4 父会话子代理行可带 `actualModel`（非空模型名）；该行和 `listConversationSubagentsV4` 名册可带 `failureReason`（`nameConflict`、`invalidResult`、`modelUnavailable`）。其他时间线、帧字段和 `workspace-config` 通用 wire 类型不变。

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

**初始化与版本**

```ts
bootstrap(identity: AIReqIdentity): Promise<AIReqRemoteBootstrap>;
call<P extends AIReqRemotePath>(
  identity: AIReqIdentity,
  path: P,
  args: AIReqRemoteArgs<P>,
): Promise<AIReqRemoteResult<P>>;
readonly onDidChange: Event<AIReqRemoteEvent>;
```

`call` 在业务处理前拒绝额外实参。各操作在 `args` 中声明并校验目标，不接受独立导航选择。

初始化或元数据失效各读一次 `bootstrap`。显式分享链接优先；浏览器不猜省略的默认项目、不拼接身份、不用旧值替代不可用结果，刷新不覆盖未保存的提示词草稿。响应不含导航、私人草稿、服务注册清单或后端配置，返回：

- `contractVersion`（两端必须同为 `49`，独立于原生 Agent Protocol v4）、不透明 `backend.id`、`capabilities.workflowCommands`、可选 `initialProjectId`、提示词 `saved/revision`、可选 Skill 存储目标。
- 能力 `canSendToRedZone`、`canAccessCloudComments`、`canEditCloudRequirements` 分别控制全量交接、云龙评论、IR 字段编辑入口；`canConfigureProjectRepository` 仅红区为 true，控制项目设置仓库字段。
- `projects.workspaces`：以项目 ID 为键，与同项目 `readWorkflow.workspace` 同源。含 `identity`、`kind`（仅已登记项目 `proposal` 或 `unavailable`）、可选 `path`、`error`。切换须匹配新目标读取结果，未就绪不借用旧工作区。

**工作流与会话**

`readWorkflow` 返回 `{view,session?,workspace}`，配对业务投影、IR 级原生会话引用和工作区。读取、恢复共用 `AIReqWorkflowTarget`，只接受可选 `projectId`、`irId`、`discussionPhase`；未指定阶段用本区 Agent。普通讨论不按项目角色准入。SR 链接可在浏览器定位文档，工作流和命令请求不携带 SR、阅读路径或历史版本。读取失败由 RPC 拒绝，`view` 无通用 `error`；工作区、单份材料各自投影错误。

- 稳定会话 ID 预分配。首次按项目、IR 和目标 Agent 返回可访问讨论引用时，原子绑定 OMP 默认模型和当时已保存的追加指令（提示词快照），不推进工作流写入 `revision`。评审在接纳时读取追加指令。共享角色为 `requirements`、`requirements-review`、`solution`、`solution-review`。
- 目录、无 IR 的项目投影、需求详情不绑定配置，未绑定条目无运行时模型。右侧材料区只读项目投影。后续保存不改已绑定会话、已接纳执行或历史报告。原生 v4 会话投影提供当前模型、思考档位和角色模型覆盖；AIReq 不自建原生 UI 状态或输入预测帧。
- `clearDiscussionHistory` 必须明确指向本区当前讨论。原生服务核对 `logEpoch` 和 `seq`，拒绝忙碌或已变化的会话。成功返回 `null`；提交后 v4 快照以新 `logEpoch` 和 `historyReset: true` 重置聊天记录与输入历史范围，不改工作流引用或修订号。

**云龙快照与投影**

`projects.refreshSnapshot` 更新当前页云龙快照，按目标返回与 `readWorkflow` 相同的投影。只有项目目录及全部项目 IR 读取成功才替换，否则拒绝并保留旧快照。普通工作流、详情、通知重读复用该页目录并叠加当前本地业务状态，刷新在途不切换。首次普通读取可展示部分成功的目录和项目；所选项目读取失败且无可用数据时报错。云龙共享并发请求及完成后 3 秒缓存，页面独立采纳版本。WebSocket 可选 `pageId` 和重连保留窗口见[连接身份](../aireq-connection-identity/spec.md#requirement-1-身份来源)。

- 项目和 IR 来自云龙，详情、材料和会话按查询项目返回。项目摘要仅含 `id`、`name`、`revision`、`defaultBranch` 及可选 `repositoryUrl`、`workDirectory`。后者是共享文档链接配置路径，不是浏览器逻辑工作区。不下发内部存储元数据。
- `view.releases` 按各项目快照的 `pi` 分组，名称取 `piName`，不单独录入 Release。各项含 `id`、`projectId`、`title`、`createdAt` 和统计。`view.projectRequirementCounts` 按项目 ID 统计，含未分配 Release 的 IR。两者均提供总数 `requirementCount`、云龙「完成」数 `completedRequirementCount`、当前文档版本已确认数 `confirmedRequirementCount`。
- `readWorkflow.view.requirements` 含当前项目全部需求、可用进展 `process` 及人员 `delivererOwner`（当前责任人）、`owner`（需求提出人）、`seId`（设计责任人）、`de`（开发责任人）、`te`（测试责任人），无录入来源或重复文件清单。可选 `cloudFields` 按共享白名单投影快照中的额外列为字符串、数字、布尔值或字符串数组；保留数组选项供多选筛选，其他复合值转可读字符串。
- `view.projectRoleMembers` 返回全部项目的 `projectId`、`employeeId`、`role`，角色页按所选项目过滤。`view.roleAdministrator` 取自当前连接身份。
- `view.materials` 提供当前文件。工作流修订号用于适用 CAS 的写入，文档版本由该需求材料及确认事实决定。`documentVersion` 含当前版本号和可选确认记录；`documentHistory` 从已确认快照提供早期版本完整材料、SR 清单及确认记录；`documentReviews` 提供按需评审状态、报告、角色、版本号及快照是否过时。定版预检返回签字范围及对应文件清单。
- 两区需求正文路径均为 `docs/areq/<ir-id>/requirements.md`。项目 IR 的可选 `irDocument` 含正式需求正文保存时间、版本号和最近有正式 IR 正文的确认版本。仅正文变化才更新时间，同版草稿连续保存也可更新。黄区随正文交接元数据；红区保留来源事实，正文相同也接纳新定版信息，旧包仅有正文不推断定版状态或保存时间。

**全量交接**

- 手动 `proposals.syncToRedZone` 只接收 `[]`，要求至少一个项目的开发角色或内置管理员。接纳时固定该页已加载的云龙目录；未加载则拒绝，不额外读取或在出队时重读。目录仅决定范围与云龙字段，不受当前项目、Release、筛选、分页或列配置影响。手动始终发送；同页在途调用复用结果，不新增公开操作或持久去重保证。
- 提交传输端口时，按项目组 ID 和 IR 业务号读取当前工作流确认历史及当前文件；正文和版本元数据取自同一次文件读取。任一项目读取失败或已有需求文档不可读，整次失败，不部分交接。
- 仅交接项目组 ID 和名称、快照内 IR 业务字段（含完整原始描述、所属 PI、进展、人员、创建时间）和可选的当前 `requirements.md` 全文，不带仓库配置、评论、其他材料、历史版本或会话。接收端按项目组 ID 和 IR 业务号更新目录、只读需求正文，保留红区方案材料，未附正文不删文件。`status`、`projectCount`、`count`、`documentCount` 分别回报实际状态及项目、IR、需求文档数。
- 服务端每 5 分钟通过云龙目录读取端口读取完整目录，不改页面快照。仅内容不同于上次已确认交接或上次发送未确认时，经同一传输端口全量发送，否则不分配序号、不落盘、不调用传输工具。自动与手动串行，自动任务未结束不重复入队；自动失败只记日志，下周期继续。已结束包（已确认、失败或未知）仅留最近 5 份，未结束或待恢复的不清理。

**列配置与人员**

`proposalTable.readPreferences`、`proposalTable.savePreferences` 仅访问当前连接工号的配置。共享列键至少一个且不重复；排序字段须可见，默认创建时间降序可隐藏该列。沿用旧键：`owner` 为当前责任人，保留可见性和顺序；`requester` 为需求提出人；`release`、`date`、`process` 显示「PI」「创建时间」「进展」。迁移传 `initializeOnly`，已有记录则返回原记录。可选 `autoFit` 标记精简配置，按表宽显示进展、停留时间、工作量、开发及测试责任人；显式 false 表示自定义。

`allowlist.read`、`allowlist.import`、`allowlist.export` 仅限内置管理员。导入传 XLSX 字节、替换标志及当前名单版本，提交完整名单后断开不再准入的连接。人员下拉用 `directory.searchPeople` 按关键词查最多 30 条在册身份及姓名。

**详情与评论**

`readRequirementDetails` 按项目组 ID 和 IR 业务号读页面快照的原始描述、字段名及可读值，数组和对象转 JSON 字符串。快照仅校验 IR 归属并提供详情字段。详情及编辑回执的 `detail.operationHistory` 取本区平台持久化记录，按时间倒序列出操作类型、实际操作者账号、可用姓名和工号、时间、字段变更列表或文档版本号。新编辑与定版快照保存当时姓名和工号，旧记录投影时从平台目录补齐。属性编辑取云龙本次写入回执 `before`、`changed`，定版复用黄区确认快照；历史不跨区交接。

同项目 `ir list --all` 可含多个需求域，目录逐 IR 保留。`requirementComments.list`、`requirementComments.add`、`requirementComments.delete` 调用云龙前按当前页快照校验项目和 IR 归属并取该 IR 需求域。

- 列表沿用云龙顺序，缺有效 ID 返回 `id: null`。增删仅由用户显式发起。新增业务错误只在服务端确认未写入时带 `retryable: true`。回执缺失或未知只能读到对应评论才确认写入，空回读不证明未写入。
- `requirementComments.addDocumentPart` 每次一条文档分段评论，写入和回执同普通评论。目标仅含非空项目组 ID 和 IR 业务号；`body` 非空白、不含 NUL，最多 10,000 个 UTF-16 代码单元。仅黄区处理，先按当前页目录核验归属并取需求域，再要求目标项目开发成员或内置管理员；仅测试角色无权提交。

**IR 编辑**

读可编辑字段及提交均要求项目开发、测试角色之一或内置管理员。

- `requirements.editableFields` 校验 `business_no`、`domain.id`，从云龙 `ir fields` 的 `data.fields` 投影可编辑系统字段，`current` 转 `value`。行进入视口后按 IR 读取，每连接最多并行四次元数据读取。
- `requirements.editField` 只允许黄区写入已绑定页面目录内的 IR。同一 IR 同时只接纳一次编辑，回读元数据验证字段和当前值。仍等于 `expected` 时，进展单独用 `ir update --process`，其他字段按格式用 `--field` 或 `--field-json`。
- 返回 `{status, detail, target}`，状态为 `confirmed`、`conflict` 或 `unconfirmed`。详情取定位校验后的云龙 IR 回读，换域以 CLI 新业务号为准。无可用回读则失败；写入未知只回读核对。单人字段门户回读可用白名单工号匹配「姓名 工号」。页面提交回读快照后刷新工作流投影。
- 优先选择控件。健康状态、开发跟踪状态、网络安全标识、所属领域用已确认枚举，写云龙元数据值；无确认选项显示当前值和不可用提示。分解、代码开发始终用布尔选择。PI、迭代从当前项目和需求空间全部已同步 IR 补齐；PI 按 ID 去重显示名称，迭代随当前 PI 联动，PI 保存回读后用新范围。
- 需求空间可搜索选择；微服务有可信选项时可搜索选择，元数据确认数组才可多选。日期用日期控件，描述用保留原稿的富文本编辑器。沿用原字段保存、冲突、回读与权限流程。桌面浏览器验收无选项状态、PI 与迭代联动、日期和枚举保存。

**通知**

`onDidChange` 不带通用顶层元数据。`workflow`、`prompts` 触发浏览器重读 bootstrap 并通知工作流订阅方刷新；`skills(sessionId)` 通知对应 Skill 设计会话重读补充记录。重连后重读当前事实。`presence(snapshot)` 与 `readPresence` 共用 `{ revision, rows }`，前端按 `rows[].employeeId` 去重计算在线人数，不重复下发。

### Requirement: 4. AIReq 操作登记

服务端 SHALL 按登记的参数、目标和权限执行操作。

#### Scenario: 私有技能会话

- **WHEN** 用户切换项目再打开技能设计
- **THEN** 不会复用其他项目的私有会话。

operation map、wire argumentSchemas 和服务分派须一致。`args` 为有序元组；`workflowTarget` 即 `AIReqWorkflowTarget`。省略字段、可选性和联合类型以源码为准。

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

**私有 Skill 设计**

- `skillDesign.session` 按项目、当前工号／客户端打开或读取同一会话，不跨项目或浏览器身份复用。一次返回 `sessionId`、可直接用的 `workspaceIdentity` 和 `temporaryDirectory`，后两者无独立查询，浏览器不拼接身份。`skillDesign.readPreview` 路径相对此临时目录，无预览也可展示目录。
- `skillDesign.saveDraft`、`skillDesign.prompt` 的说明只接受 `goal`、`when`、`inputs`、`outputs`、`boundaries`、`references`、`example`，拒绝 `notes`。服务端在原生对话完成时追加 `notes`，草稿读取返回、表单保存不改写。保存草稿不保存产物；prompt 用提交的表单和本会话已提交的 `notes` 生成正文，不发送。
- `skillDesign.listSkills` 校验归属并解析工作区，仅返回可见技能的 `SKILL.md` 路径数组供保存前查重，不改原生引用目录。
- `skillDesign.savePreview` 不接受路径。目标仅 `project`、`user`；项目取私有会话关联项目及当前已登记工作区，无项目只能存共享目录。按会话和 `operationId` 幂等比较目标与预览版本。owner 校验归属、版本、路径及同名冲突；新保存先核对 `expectedPreviewRevision`，再从该版预览读取并校验候选名称。收据仅含 `path`、`revision`、`target`，重读预览附同形已保存收据。

**恢复与仓库**

- `retrySession` 按 `readWorkflow` 规则用当前页云龙目录和当前本地工作流解析目标，仅恢复已绑定原生会话。`sessionId` 不精确匹配、目标不可用或会话不存在均拒绝；不绕过目录、创建替代会话、改材料或重放输入。
- `projects.saveRepository` 仅更新当前页快照中已登记且仍有效的云龙项目。表中六个字段必填，拒绝 `name` 等额外字段，不创建或重命名项目。仓库地址与默认分支仅用于只读代码访问，与文档存储、归档独立。黄区页面保存工作目录时两项均传空字符串，服务端保留原值；带仓库值的调用仍校验两项。红区要求两项有效。

### Requirement: 5. command 动作与领域门禁

业务命令 SHALL 校验操作编号、业务目标与首次提交的版本基线。

#### Scenario: 幂等回执

- **WHEN** 同一身份以相同操作编号和相同业务参数重试已接纳的命令
- **THEN** 返回原回执，不重复执行。

`command` 只公开以下动作，不接受创建项目、创建 Release、创建或删除 IR。验收数据由测试环境云龙目录提供，不通过生产 RPC 创建。

- `addProjectRoleMember`、`removeProjectRoleMember`：仅管理员可改指定项目开发或测试名单。传 `projectId`、`employeeId`、`role`，沿用通用操作编号和工作流版本。
- `reviewDocuments`、`confirmDocumentVersion`：均传 `projectId`、`irId`、操作 ID，不比较第三参工作流 revision。评审另传 `agent`，独立派发，绑定工作流接纳时最新已保存文件，由原生会话投递结果。定版另传预检 `snapshot`，复核当前文件及 SR 依赖，只确认同一未定版版本和文件；除成功重试外，快照不符或已确认均拒绝。工作流保存历史清单与正文。

**版本与回执**

- 第三参是唯一工作流 CAS 值，`action` 拒绝 `expectedRevision`。编辑取表单开始编辑时基线，首次接纳直接读 workflow owner 版本；普通命令取发起时当前视图版本。相同身份、编号、目标和参数先复用已接纳回执再考虑版本；同编号异参拒绝。切换阅读视图不改目标或幂等摘要，直接传阅读字段在写前拒绝。客户端不自动重发。
- `receipt.operationId`、`receipt.status`、`receipt.error`、`receipt.revision` 分别返回操作编号、状态、已接纳操作的失败说明及操作版本。RPC 拒绝走 Promise 错误。回执只标实际操作者工号 `actorEmployeeId`，不含身份对象或 `clientId`；命令摘要不公开，幂等记录不作工作流历史下发。结果无 `view` 或顶层 `revision`，完整工作流及 `view.revision` 由 `readWorkflow` 获取。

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

OMP 在 Agent 回合保存项目文件，Web 不存草稿材料副本。预览和评审读实际文件，定版只存预检匹配的文件和确认记录。

黄区 `readRequirementImage` 仅接受当前页目录的项目、IR 和原文图片引用。只读云龙 `/cd-cloud-cloudreq-obp/images/` 下对应 HTTP(S) 图片，默认来源 `https://cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com`；可用 `ZCODE_CLOUDDRAGON_IMAGE_ORIGIN` 指定同路径镜像的完整 origin。不带凭据、不跟随重定向，按附件大小上限读取并校验栅格图片字节。其他来源、非该 IR 原图或读取失败均报错。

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

未知 path/action、封闭对象额外字段、非法元组、身份、归属或版本在 owner 执行前拒绝，不返回占位成功。失败沿用原 RPC Promise 错误，不走 `onDidChange`、不加统一结果信封、不依赖 Error 自定义属性跨 RPC 保留。仅显式安全业务说明可见；未知异常留服务端诊断，不下发内部栈。

- `retryMaterial` 只重试目标、路径和内容摘要均匹配的当前材料；历史正文取所选已确认版本。
- `validateDocumentVersion` 按项目、IR 读取实际文件，校验开发或测试权限，返回检查范围、版本号、文件清单、问题和不透明 `snapshot`。`confirmDocumentVersion` 重读比对，匹配且检查通过才存该批定版文件。读取、预检和失败均不写项目材料或存草稿。

**文件**

AIReq 文件搜索和直接读取仅限本区数据目录 `files/` 下共享文件及已发布共享／项目 Skill 文件；私有预览走对应 Skill 会话。不开放目录全量索引下载或宿主写盘。以下 `file` 方法只收一个请求对象，访问前拒绝额外实参和字段。

- `searchWorkspaceFiles`：`rootPath`、`query`、可选 `limit`，搜索前拒绝 `workspaceIdentity` 和客户端索引刷新 `refresh`。提及仍用 `workspaceIdentity` 校验会话归属、隔离前端结果。服务端保证目录或索引新鲜，按当前可读文件匹配，仅返回文件 `path` 和 `relativePath`（`/` 分隔，末段文件名），无命中返回空结果。
- `stat({path})`：路径缺失拒绝，不回显路径。目录仅返回 `{type: "directory"}`，文件仅返回 `{type: "file", size, mtimeMs}`。复制用字节数和修改时间检测读取期间变化。
- `checkFilesExist({ paths: string[] })`：按请求顺序返回存在的文件及目录原始路径字符串。
- `readMediaPreview({path})`：仅返回 `mediaType`、完整预览 `dataBase64`，无路径或总字节数。
- `readFileRange`：只收 `path`、`offset`、`length`。`stat.size` 和分片偏移按 UTF-8 原始字节计。偏移和长度须为非负安全整数，否则读前拒绝，不取整、不从尾部倒数。`length=0` 返回空字节；到达或超过 EOF 返回短数组或空数组。目录或缺失失败，零字节文件成功，next offset 沿用原契约。

**设置**

`setting.get` 返回 `AppSettings` 的 Web 投影，保留其余设置和默认值。`setting.update(patch)` 只接受补丁，写前拒绝桌面 Provider 的 `expectedAccountSettings` 和额外实参。回读与补丁均排除以下字段，不用默认值或空值占位：

- 网络、终端、窗口及电源： `httpProxy`、`httpProxyNoProxy`、`httpProxyCaCertPath`、`terminalInheritSystemProfile`、`terminalFontFamily`、`integratedTerminalShell`、`desktopZoomLevel`、`desktopWindowSize`、`desktopChromiumHardwareAccelerationEnabled`、`keepAwakeWhileRunning`、`closeToTrayOnWindows`、`closeToTrayOnWindowsMigrationInitialized`、`closeToTrayLinuxMigrationInitialized`。
- 远程宿主：`sourceServers`、`connectionProfiles`、`sourceServerWorkspaceHistory`、`remoteConversationWorkspaceBySourceServerId`、`remoteStartupAutoReconnectEnabled`、`sourceServerDirectoryMigrationVersion`、`remoteBoundaryOnboardingVersion` 和 `remoteBoundaryIntroAcknowledgedVersion`。浏览器的重连仍按当前 Web 连接协议处理。
- 最近项目与恢复：`recentProjects`、`lastActiveWorkspace`、`lastWorkspaceSession`、`lastActiveTabIndex` 和 `lastActiveTaskByWorkspace`。AIReq 项目入口与 `/chat` 最近会话不从这些设置读取。
- 旧工具搜索与记忆：`nativeSearchEnhancementsEnabled`、`toolSearchMode`、`memoryEnabled`。
- 桌面账户与运行偏好：`providerFamilyDomain`、`providerFamilyConnectionSelections`、`providerFamilyDomainUpdatedAt`、`providerFamilyDomainMigrated`、`askUserQuestionAutoResolutionEnabled`、`modelIoFullRetentionEnabled`。Web 不切换桌面账户连接、不向 Agent 同步这些偏好；会话选模仍使用当前入口的只读模型目录。
- 内置 Agent CLI：`enabledBuiltinAgentCliProviders`。命令、技能和模型仍由各自的目录接口提供。
- 桌面「电脑操作」入口：`computerUseComposerEntryHidden`。
- 套餐推荐、引导及迁移：`startPlanRecommendationDismissed`、`onboardingOccupation`、`proactiveSuggestionsEnabled`，以及旧思考展示迁移标记 `messageStreamShowReasoningMigrationInitialized`。实际的思考与 Todo 展示偏好不变。

- 自动归档：`taskAutoArchiveEnabled`、`taskAutoArchiveOlderThanDays` 或 `taskAutoArchiveResetVersion`。会话归档事实与恢复行为不变。
- 桌面数据目录及首次设置同步提示：`dataBaseDir`、`settingsSyncFirstRunPromptHandled`。
- 旧端点覆盖：`zcodeEndpointOrigin`。AIReq 的 WebSocket 地址由启动配置提供，`/chat` 使用同源 `/ws/chat`；连接地址不归设置服务管理。

补丁全量校验后一次合并写入本区 SQLite，重启保留；缺项不补默认，混合非法输入原子失败。回读和补丁保留 `locale`、`localePreference` 设置字段，但 Web 界面固定使用简体中文，不读取这两个字段来切换语言，也不跟随系统语言。外观沿用 `theme` 与 12—20 整数字号 `uiFontSizePx`。该服务不改变浏览器本地 store owner，也不自动发送广播。`state:theme` 只同步会话内外观。当前页面已有主动选择时，该选择优先于广播。AIReq 新页面固定从钴蓝日间主题启动。AIReq 顶栏主题按钮与外观设置共用同一主题状态，只接受钴蓝日间或动效主题。工作台也只接收这两种主题的广播。

Web 的 `broadcast.send` 只接收一个含 `channel` 和 `payload` 的对象，事件 `broadcast.onMessage` 返回同一形状。额外实参、`sourceWindowId` 及其他额外字段在广播前拒绝，不产生事件。来源由服务端按连接确定，不向接收端下发；发送连接不接收自己的广播。

参数版本、幂等和事件时序见[连接身份](../aireq-connection-identity/spec.md)，不得为表中没有版本／操作标识的接口添加虚构保证。

### Requirement: 发布边界

离线包 SHALL 保持公开协议一致，不向 Web 暴露桌面专用能力。

#### Scenario: Web 订阅边界

- **WHEN** Web 建立原生会话订阅
- **THEN** 只订阅 conversation，不订阅 sessions-index 或 workspace-config。

**离线包**

Windows x64、Linux x64 分别在对应平台用兼容 OMP SDK 和 Bun 编译离线 ZIP，含内嵌网页和许可的宿主程序及配置模板。宿主同源 HTTP 提供两入口，各区数据独立于解压目录持久化。

- Windows 包 MUST 随附无窗口启动器，仅支持当前用户「启动应用」自动启动，不提供系统服务或计划任务入口。登录后在用户交互桌面运行，沿用实例配置、原生会话和文件日志；关闭自启只影响以后登录。Linux 系统服务不变。
- 前台启动和 `install` 用 `--apiPort` 指定网页、HTTP API、WebSocket 共用端口（默认 `PORT`，未设取 `9336`）。不接受 `--webPort`，不读 `ZCODE_WEB_PORT`。受管服务用安装时保存的端口；旧注册无需重装即可管理和启动，旧 Web 端口不影响监听。根命令仍用双端口。

**Web 与 v4 传输**

两入口均不装配桌面 `browser-use`、`extension-host`、`gen-ui` 或本机首字耗时 `local-ttft`。共享类型、schema、展示投影不授权宿主能力；Gen UI 文件引用仅供既有只读展示，无沙箱或交互执行。

共享 v4 定义 `conversation`、`sessions-index`、`workspace-config`，Web 不装配桌面三 topic 宿主，列表和配置目录走公开读取方法。`conversation` 发射端严格校验逻辑信封及物理帧，不泄露内部额外字段。接收端先容忍候选物理帧未知键，按 topic 和订阅归属路由，使本订阅坏帧明确报错而不静默丢弃。归属确认后，组装器拒绝物理信封未知键，忽略逻辑信封未知键以兼容新增元数据；已知字段仍按 schema 校验，水位、归属和分片完整性检查不变。

**部署与启动**

仅黄、红两区，各自持有 SQLite、工作目录和会话。工号用于操作留痕与项目角色判断，Chat 用客户端 ID。黄区可选真实云龙 CLI 或独立离线 mock CLI；红区只导入文件交接包，保留本区材料及确认记录。两区均在事务提交后通知浏览器。

- 根命令 `bun run dev`、`bun run prod` 均接收 `--webPort`、`--apiPort`、`--zone yellow|red`，默认黄区，Web/API 端口分别默认 9332/9334、9335/9336。`ZCODE_SERVER_HOST` 配置监听接口，默认 `0.0.0.0`。网页开发服务输出本机真实 IPv4 Network 地址；真实 IP 和回环访问同实例内容一致，黄区 Chat 本机 TUI 历史不随地址或代理改变。指定 IP 时 HTTP、WebSocket 代理均连接该地址。
- 开发启动或复用本机回环 9337 的同一 VidaiMock，退出不停止，`bun run prod` 不管理。E2E 与 ST 各用独立 Web/API 端口和数据，不占手动启动端口。
- 绑定后「Web 服务已启动」记录实际区、监听地址、API 与 Web 端口、OMP profile（无 `-P` 取环境值或默认 profile）和云龙模式。`Listening` 只表示 HTTP 已绑定，两者都不证明部署路由可达。
- 产品页面、HTTP/API、WebSocket 不按 `Host` 或 `Origin` 限制访问，不做部署令牌或 cookie 认证。可达性取决于路由和防火墙；页面仍同源请求，不新增跨源 HTTP 读取。工号白名单、业务权限、OMP／云龙凭据及两区数据隔离不变。

**父会话内的子对话**

[代理切换与子对话](../aireq-conversation/spec.md#requirement-代理切换与子对话)在 AIReq 与 `/chat` 复用已打开父会话的连接、入口和工作区。原生会话服务仅按当前父会话提供：

1. 列出完整会话全部真实分配，不限浏览器历史尾窗。
2. 按名册分配标识有界分页读取真实子对话。
3. 转交正文到该分配关联的原生子对话。只接受父会话目标、不透明分配标识、正文和原生幂等回执标识。服务端按真实分配解析，原生会话接纳后返回决定。按当前连接原提交标识和目标裁决幂等；按原标识核对不执行或重放，确认接纳才清对应草稿。

ZCode 按 OMP 实际可对话状态开放输入，不另设聊天权限、工具白名单、审批或恢复策略，不改 AIReq 材料规则或其他端点。公开读取、投影、回执均不含原生子会话标识、原始日志、日志路径或权限令牌。禁止外部子会话标识或宿主路径直开、跨入口或存储根、独立订阅及通用控制。浏览器用父会话投影事件更新名册和状态，选中时读最新可用内容；未开始、日志不可读、原生无法接收或恢复均如实说明，不以摘要替代。

**联调与验收**

- `bun run test:st` 默认在独立目录和动态回环端口启动两区后端，共用 9337 VidaiMock，不启 Web 开发服务器；结束仅回收本轮后端和临时目录。指定 `ST_BASE_URL` 则连接外部已预备独占实例，不接管生命周期。自动启动不替代预置业务夹具；连续两轮完整验收用同一预备实例。
- 开发与验收共用同一后端、真实 OMP SDK、公开契约和协议；自动化模型调用用隔离配置接官方本地 VidaiMock，不替换应用后端、SDK 或浏览器。测试环境提供隔离数据、仓库及云龙外部依赖，不通过 AIReq 创建项目、IR 或由 IR 归组的 Release。
- 经真实公开接口验证当前文档、按需评审、确认版本和项目代码只读访问。摘要与字节数取实际正文，确认人和时间取已提交操作。发布验收关联前端构建、公开契约、测试版本和实际入口，按[测试说明](../../../docs/testing/unit-test-quality.md)记录环境、结果和限制。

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

### Requirement: 已发布聊天文件下载

现有 HTTP 服务 SHALL 通过 `GET /api/v1/chat/files/{id}` 按无路径的发布标识返回本实例已登记、已提交的单个自由讨论副本。无需原浏览器、在线会话、工号或新增审批；不接受客户端指定路径，不列目录，不改变入口准入和执行权限。

#### Scenario: 从同一工作台读取发布副本

- **WHEN** 用户请求下载或预览未在本实例登记、仅属其他区、其他实例或个人历史的文件
- **THEN** 对格式有效的标识返回 404，不读源路径，不提供其他文件或把错误页冒充下载。

#### Scenario: 从同一实例重复下载

- **WHEN** 其他设备通过有效链接反复访问同一实例，即使原会话离线
- **THEN** 每次返回 200 和发布时的字节（含零字节文件）；`Content-Length` 为实际字节数，`Content-Disposition` 为附件，保留文件名中可安全保存的中文和空格。

#### Scenario: 拒绝无效读取

- **WHEN** 标识非法、仅属其他区或未知，副本未提交或丢失，或请求指定服务器文件路径
- **THEN** 返回 4xx，副本不存在时返回 404 和可读说明；不返回文件、目录信息或服务器路径，不回退到网页入口。

#### Scenario: 通过不同部署入口访问

- **WHEN** 从开发双端口网页、源码生产或离线单端口网页下载
- **THEN** 当前站点提供同一接口，无需填写 API 端口或另启服务。

### Requirement: 已发布聊天图片预览

现有 HTTP 服务 SHALL 通过 `GET /api/v1/chat/files/{id}/preview` 按无路径的发布标识预览本区已提交副本。沿用下载的分区隔离和副本完整性校验，拒绝客户端指定路径或查询参数；仅按字节识别受支持的位图，不看扩展名。

#### Scenario: 返回已提交图片

- **WHEN** 本区发布标识有效，副本字节为 PNG、JPEG、GIF、WebP、BMP 或 AVIF
- **THEN** 每次返回 200 和发布时的原字节；`Content-Type` 为实际图片类型，`Content-Disposition` 为 `inline`，保留文件名中可安全保存的中文和空格；`Content-Length`、`nosniff`、`no-store` 与下载一致。

#### Scenario: 拒绝非图片预览

- **WHEN** 记录存在，副本为普通文本、SVG、TIFF、HEIC 或其他不支持的格式
- **THEN** 返回 415 和可读说明，不返回图片 `Content-Type` 或文件字节；同一标识仍可按附件下载原文件。

#### Scenario: 拒绝无效预览读取

- **WHEN** 标识非法、未知或仅属其他区，副本缺失或尺寸不符，或请求带查询参数或额外路径段
- **THEN** 非法标识、额外路径段或查询参数返回 400；未知、跨区、缺失或不完整返回 404 和可读说明；均不返回目标字节、目录信息或服务器路径。

#### Scenario: 通过不同部署入口预览

- **WHEN** 从开发双端口网页、源码生产或离线单端口网页加载已发布图片
- **THEN** 当前站点通过同源 `/api` 提供预览，无需填写 API 端口或另启服务。
