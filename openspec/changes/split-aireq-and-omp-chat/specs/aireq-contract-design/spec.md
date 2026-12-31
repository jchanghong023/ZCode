# Spec Delta

## MODIFIED Requirements

### Requirement: 1. 权威契约与公开范围

Web SHALL 只装配白名单指定的频道和成员。

#### Scenario: 频道白名单

- **WHEN** 浏览器装配 AIReq 公开服务
- **THEN** 只提供指定的七个频道，不装配通用桌面成员。

- `packages/services/src/aireq/contract.ts` 定义 `IAIReqService` descriptor，入口 `@zcode/services/aireq`。`remote-operations.ts` 关联 path、args、result；`AIReqRemotePath` 仅取 operation map 的键，禁用任意字符串或通用 `unknown[]` 代理。
- `packages/server/src/aireq/wire-schemas.ts`、`validation.ts` 校验运行时数据，静态类型不能替代。`packages/server/src/http.ts` 的 `publicMembers` 限定部署方法和事件，overrides 不得绕过，禁止反射私有方法。
- `RemoteServiceAccess` 仅装配下表成员。聊天接口只传 OMP SDK 用户意图和结果投影；成员、请求形状、工作区和会话绑定仅用于传输与路由。执行能力、权限、限制、工具策略、审批和恢复由 OMP 决定，Web 和宿主不重复裁决。材料等业务接口遵循各自契约。

| 频道 | 方法 | 事件 |
| --- | --- | --- |
| aireq | bootstrap、call | onDidChange |
| zcode-agent | 见下一节 | 见下一节 |
| file | searchWorkspaceFiles、stat、checkFilesExist、readMediaPreview、readFileRange | 无 |
| project | resolveSessionDirectories、readTree | 无 |
| broadcast | send | onMessage |
| setting | get、update | 无 |
| model-selection | getView、getSessionModelLevels | 无 |

七频道共用 `/ws` 二进制传输；父会话内的子对话见[发布边界](#requirement-发布边界)。网页仅从 `/` 进入，不注册个人页面或 WebSocket、匿名连接、发现服务或兼容跳转。`/remote` 和 `remote` 查询参数不触发专门跳转、登录或远端连接。

不公开 Git、文件监听、MCP 同步、独立媒体预览、client-config 或 skills RPC、技能制作、任务分组、跨宿主附件转移。保留 HTTP configs、原生技能目录和已有技能引用；受管 worktree、插件、终端等类型或展示组件不授权 RPC。Web 不声明或代理 `system`、`subagents`，不读宿主主目录或加载子代理目录；工作区沿用业务标识及路径，子代理工作记录取自父会话帧。

**模型目录**

不公开 `provider-settings`。Web 用 `model-selection.getView` 读取目录，不订阅目录事件。请求限无参或单个 `{ selection }`。无参或 `selection` 为 `null` 时取当前入口默认选择，否则仅含 `providerId`、`modelId` 和可选 `options.reasoningLevel`。读目录前拒绝额外实参及各层多余字段，响应仅用已校验选择。

- 供应商不含 `templateId`；`config` 只含可选 `logo`、`api`、`access`，不含分组、可见性、模型 ID 或排序配置。`config.api` 只含 `type`，不含 `baseUrl`、`headers`；`config.access` 只含访问类型及套餐展示字段，不含 `apiKey`、`apiKeyManagementUrl`。发送遥测保留模型和供应商 ID，不报端点主机名。
- 选择器按 `providers[].models` 原序展示，不因缺 `config.api` 隐藏候选。供应商、模型、会话参数的运行可用性由 OMP 决定。模型配置不返回 `enabled`；`config.optionSpecs` 仅含思考档位 `reasoningLevel.values`，`config.properties` 仅含图片能力 `inputFormat.supportsImage`。运行中上下文窗口取自会话用量快照。

**文件与项目**

`file`、`project` 的 descriptor、浏览器代理和服务端分别共用 `WebFileService`、`WebProjectService`，仓储 DTO 不扩大查询或投影。

- `file.stat({path})` 仅返回 `{type: "directory"}` 或 `{type: "file", size, mtimeMs}`，`size` 为字节数，路径缺失则拒绝。
- `project.resolveSessionDirectories` 仅收一个含 `taskId`、`workspacePath`、可选 `workspaceIdentity` 的会话引用，查询前拒绝额外实参和 `hostId` 等多余字段。服务端校验会话归属、路径及稳定身份，只返回 `{ projectId }`。文件提及校验后仅搜当前工作区，不查附加目录。
- `project.readTree()` 拒绝 `hostId` 等任何实参，仅返回 `{ projects, tasks }`。项目仅含 `id`、`name`；任务仅含 `taskId`、`title`、`workspacePath`、`workspaceIdentity`、`createdAt`、`updatedAt`、`projectId`。会话提及按 `projectId` 分组，搜索关键词用前端当前 Agent 类型；会话范围、排序及权限校验不变。

#### Scenario: 已退役入口不可访问
- **WHEN** 请求 `/chat`、`/chat/`、`/ws/chat`，或通过 `/ws` 请求个人方法或只提供匿名标识
- **THEN** 旧路径没有页面、跳转或协议升级，个人方法不可调用；工作台只接受有效工号连接，不读取个人历史。

### Requirement: 2. 原生 Agent 精确公开成员

原生会话服务 SHALL 在执行前校验公开成员的参数范围。

#### Scenario: 握手字段校验

- **WHEN** 握手请求包含未约定字段
- **THEN** 服务端拒绝请求。

以下为 Channel 包装名，非 wire 路径。请求和结果以 `packages/services/src/zcode-agent/zcodeAgent.ts` 及 shared `zcode-protocol-v4` schemas 为准。下列限制仅针对 AIReq Web，不改变通用 ZCode 和 CLI 协议、其他 Agent 消费者契约、二进制传输、原生快照、普通增量、工作记录、其余时间线和帧字段及 workspace-config 通用 wire 类型。业务工作流通知走 `aireq.onDidChange`。

**目录与最近讨论**

`getConversationCommandCatalog`、`getSkillReferenceCatalog` 按当前所选连接定位，保持前端连接隔离。请求对象仅含 `workspacePath`、可选 `workspaceIdentity` 和可选 `sessionId`，读取前拒绝 `historyProjectSessionId`、`remoteSessionId` 等额外字段。命令目录仍校验已有会话归属。

技能目录有 `sessionId` 时取该会话的 OMP 目录，否则取当前工作区的；Web 不冻结目录或裁决可用性。只返回 `{ skills }`，不回显查询来源。每项含 `id`、`name`、`description`、`path`、`scope` 和可选 `pluginName`，用于引用、同名区分和来源展示，不含 `enabled`、正文或管理配置。

[顶栏入口](../../../../specs/aireq-section-navigation/spec.md#requirement-页面与正文)通过无参 `listRecentAIReqDiscussions()` 读取当前连接工号可访问、有实际讨论的本区会话。每项含项目和 IR 标识、Release、讨论类型、标题、最近活动时间、处理中和本人参与标记。处理中包括前台讨论及仍运行的调研子代理（黄区 `scan`、红区 `scout`）。列表失效通知不含 Agent 运行时事件或会话数据。

**握手与订阅**

- `helloConversationV4` 只返回 `kind`、`protocolVersion`、`capabilities`；`initializeConversationV4` 只收 `kind`、`protocolVersion`、`clientId` 及可选 `capabilities`，拒绝 `clientKind`、`appVersion`。两者的 `capabilities` 仅允许可选 `historyFirst`，拒绝 `workspaceHookReviewUi`、`workflowRunDeltas` 等其他字段；客户端仅回传宿主已宣告的能力。
- 握手排除旧 Plan、Hook 审批、GenUI、工作流增量、输入预测及桌面、手机和传输标识。连接身份不变，服务端持有连接标识；连接上下文只用于路由，不另设投递策略。运行模式与投递结果以 OMP 为准。

以下用「工作区」指 `workspacePath` 和可选 `workspaceIdentity`。下表及后续分页、命令和附件请求均在各自校验时点拒绝顶层 `remoteSessionId`，先于读取、执行或事务操作。表内请求只接受所列字段。会话与回执均校验工号连接和工作区归属。

| 成员 | 请求 | 校验时点与结果 |
| --- | --- | --- |
| `onDynamicConversationFrame`（事件） | 工作区 | 建立监听前校验；帧按当前连接、工作区、topic 和 `subscriptionId` 验归属，格式和释放语义不变 |
| `subscribeConversationV4` | 工作区、`sessionId`、可选 `base` | 创建前拒绝 `visibility`、`retryInitialization`；`ack` 仅含 `subscriptionId`、`mode`、`logEpoch`，无 `openTiming` |
| `resyncConversationV4` | 工作区、`subscriptionId`、`base`、可选 `forceSnapshot` | 查询归属及恢复前拒绝 `runtimePolicy`；`ack` 仅含 `subscriptionId`、`mode`，恢复版本取帧的 `logEpoch` |
| `unsubscribeConversationV4` | 工作区、`subscriptionId` | 查询归属及释放前拒绝 `runtimePolicy`；归属、幂等及返回值不变 |

浏览器前后台不影响订阅策略；手动重试重新订阅，不指定宿主初始化尝试。会话与订阅归属、`base` 水位、首次快照、实时帧和恢复行为不变。单会话仅靠连接、订阅、快照和 `logEpoch` 恢复。WebSocket 关闭时服务端只释放该连接的订阅，不清除共享会话、其他订阅或历史。

`conversationRowsRangeV4` 读取前校验，按当前连接、工作区和 `sessionId` 定位；保留通用分页游标、`residency: "resident-only"` 及实时帧水位。返回 `rows`、`hasMore`、`atLogEpoch`、`atRevision`，不返回 `atSeq`。

**命令与回执**

发送、停止和状态遵循 [OMP 对齐的聊天语义](../aireq-conversation/spec.md#requirement-聊天命令和会话配置)。黄区需求用 OMP 原生 `requirements`，红区方案用 `solution`，自由讨论用普通聊天模式。普通讨论草稿及待确认命令仅存当前页面，原生命令不带项目标记。

- `sendConversationCommandV4` 仅在外层指定工作区。执行前拒绝顶层 `projectId`、`clientMode`，以及信封内 `workspace`、来源 `inputOrigin`、首字耗时 `ttft` 和定位行命令的 `baseLogEpoch`。服务端用外层工作区构造内部信封，业务服务校验项目归属。信封 `sessionId`、`baseRevision`、归属及幂等不变。`WebCommandAck` 不含 `memoryEnabled`、`ttftExcluded`。
- `createSession` 归属只取外层工作区，载荷拒绝 `workspaceId`。浏览器按原命令编号和工作区查回执，旧待确认记录可用 `workspaceId` 定位，但用户确认重发时不携带。通用创建协议保留该字段。
- `queryConversationCommandsV4` 接收工作区和 `commands`，读回执前拒绝本地校时 `clock`。仅返回 `{ results: [{ key, result }] }`，`result` 为 `unknown` 或与即时回执同形的 `WebCommandAck`。当前回合状态取自快照和帧；回执归属与重连恢复不变。

接纳创建、发送、目标停止、确认退回输入和更新会话标题；需求／方案讨论保留 `switchModelConfig` 和[会话级角色模型覆盖](../aireq-conversation/spec.md#requirement-聊天命令和会话配置)，不属桌面运行时设置同步。队列 `returnedInputs` 仅发给原提交者，重订可恢复未确认的原文、附件及引用。客户端回填草稿后用 `acknowledgeReturnedInputs` 提交已回填的原命令编号，服务端仅移除当前可信提交身份的对应记录。

**附件**

`attachmentBeginV4` 创建事务前校验，按当前身份、工作区、`sessionId` 和 `uploadId` 绑定；`staging` 仅返回 `state`、`nextChunkIndex`，`committed` 仅返回 `state`、`ref`。续传和重复初始化不变。后续三项按上传者、`sessionId` 和 `uploadId` 定位：

- `attachmentChunkV4` 写分片前校验，只返回 `nextChunkIndex`；顺序、重试及归属检查不变。
- `attachmentCommitV4` 提交前校验，保留分片完整性和 SHA-256 检查；重复提交返回同一 `ref`。
- `attachmentAbortV4` 清理前校验，重复取消无副作用；消息或队列已采用的附件保留。

`attachmentReadV4` 读取前按当前连接、工作区、`sessionId` 和 `ref` 定位并校验消息行归属，仅返回 `dataBase64`、`mediaType`、`totalBytes`。前端用请求偏移加实际解码字节数算下一偏移，分片限制不变。

**子代理与未开放能力**

原生 v4 父会话子代理行可带 `actualModel`（非空模型名）；该行及 `listConversationSubagentsV4` 名册可带 `failureReason`（`nameConflict`、`invalidResult`、`modelUnavailable`）。

两端不开放 Host 流控、按工作区或全局销毁、旧 Plan 目录／查询／命令、GenUI 命令、子代理目录／通用查询／控制、选区批注及探测、独立会话生命周期查询或事件、桌面运行时设置同步、个人会话删除、队列编辑与提升、单条选模、协作模式、分叉、文件回滚、后台任务恢复、回复反馈或原生工具交互裁决。手写已移除的 RPC 或命令也不可执行；保留通用消费者所需共享类型、组件及协议值。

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

```ts
bootstrap(identity: AIReqIdentity): Promise<AIReqRemoteBootstrap>;
call<P extends AIReqRemotePath>(
  identity: AIReqIdentity,
  path: P,
  args: AIReqRemoteArgs<P>,
): Promise<AIReqRemoteResult<P>>;
readonly onDidChange: Event<AIReqRemoteEvent>;
```

`call` 进入业务前拒绝额外实参；目标由各操作在 `args` 内声明和校验，不另收导航选择。

**初始化与通知**

首次初始化或元数据失效各读一次 `bootstrap`，不创建业务对象。返回 `contractVersion`、不透明 `backend.id`、`capabilities.workflowCommands`、可选 `initialProjectId`、提示词 `saved/revision` 和 `projects.workspaces`，不含导航、私人草稿、服务注册清单或后端配置。显式分享链接优先，不猜省略的默认项目，刷新不覆盖未保存的提示词草稿。

`projects.workspaces` 按项目 ID 索引，与同项目 `readWorkflow.workspace` 同源，含 `identity`、`kind`、可选 `path` 和 `error`。`kind` 限 `proposal`（已登记项目）或 `unavailable`。浏览器不拼接身份、不用旧值覆盖不可用结果；切换后仅用匹配新目标的读取结果，未就绪不借旧工作区。

业务契约版本统一升级，以发布常量为准，浏览器与服务端必须一致，独立于原生 Agent Protocol v4。工作流修订号用于适用 CAS 的写入，文档版本由该需求的材料和确认事实决定。未确认的公司能力不开放：

- `canSendToRedZone`、`canAccessCloudComments`、`canEditCloudRequirements` 分别控制全量交接、云龙评论、IR 字段编辑入口。
- `canDeleteCloudRequirements` 仅黄区云龙适配器确认支持删除时为真，不替代用户鉴权；`canConfigureProjectRepository` 仅红区为真，控制项目设置的仓库字段。

`onDidChange` 只发 `presence(snapshot)`、`workflow` 或 `prompts`，无通用顶层元数据。后两者触发浏览器重读 bootstrap 并通知工作流订阅方刷新；重连也靠重读取当前事实。`readPresence` 与 `presence` 共用 `{ revision, rows }`，前端按 `rows[].employeeId` 去重算在线人数，快照不另发人数。

**工作流与会话**

`readWorkflow` 返回 `{view,session?,workspace}`，配对业务投影、IR 级原生会话引用及同源工作区。读取失败拒绝 RPC，`view` 无通用 `error`，工作区和单份材料各自投影错误。读取与恢复共用 `AIReqWorkflowTarget`，仅收可选 `projectId`、`irId`、`discussionPhase`，缺省阶段用本区 Agent。普通讨论不按项目角色准入。浏览器可用 SR 链接定位文档，工作流和命令请求不往返 SR、阅读路径或历史版本。

- 追加指令共用角色 `requirements`、`requirements-review`、`solution`、`solution-review`；提示词快照取已保存的追加指令。稳定会话 ID 预分配，未绑定的目录项无运行时模型。工作流首次按项目、IR、目标 Agent 返回可访问的讨论引用时，原子绑定 OMP 默认模型及当时已保存的追加指令，不推进写入 revision。评审在接纳时读追加指令。后续保存不改已绑定会话、已接纳执行或历史报告。
- 目录加载、无 IR 的项目投影及需求详情不绑定配置；右侧材料区只读项目投影。原生 Protocol v4 会话投影提供当前模型、思考档位和角色模型覆盖；AIReq 不自建原生 UI 状态或输入预测帧。
- `clearDiscussionHistory` 接收 `[workflowTarget, sessionId, logEpoch, seq]`，目标必须明确指向本区当前讨论。原生服务比对日志代际和水位，拒绝忙碌或已变化会话。成功返回 `null`，提交后 v4 快照以新 `logEpoch` 和 `historyReset: true` 标明新聊天及输入历史范围；业务引用和修订号不变。

**云龙页面快照**

`projects.refreshSnapshot` 以 `[workflowTarget]` 更新当前页，按目标返回与 `readWorkflow` 相同的投影。项目目录和全部项目 IR 均读成功才替换，否则拒绝并保留旧快照。普通工作流、详情和通知重读复用该页目录，叠加当前本地业务状态，刷新在途不切换。首次普通读取可展示部分成功的目录和项目；所选项目读取失败且无可用数据则报错。云龙读取共用并发请求和完成后 3 秒缓存，各页独立采纳版本。WebSocket 可选 `pageId` 和重连保留窗口见[连接身份](../aireq-connection-identity/spec.md#requirement-1-身份来源)。

**业务投影**

项目和 IR 来自云龙，详情、材料和会话按查询项目返回。

- 项目摘要仅含 `id`、`name`、`revision`、`defaultBranch` 和可选 `repositoryUrl`、`workDirectory`、`domains`，不发内部存储元数据。黄区 `domains` 含本项目需求域和可用名称，包括暂无 IR 的域。`workDirectory` 是共享文档链接配置路径，不是浏览器逻辑工作区。
- `view.releases` 按各项目快照的 `pi` 分组，以 `piName` 命名，不独立录入 Release。每项含 `id`、`projectId`、`title`、`createdAt` 及统计。`view.projectRequirementCounts` 按项目 ID 给出相同统计，含未分配 Release 的 IR。`requirementCount` 计总数，`completedRequirementCount` 计云龙状态「完成」，`confirmedRequirementCount` 计正式需求至少定版一次的 IR，每条仅计一次，当前稿仍可显示草稿。
- `readWorkflow.view.requirements` 含当前项目全部需求、可用云龙进展 `process`、当前责任人 `delivererOwner`、需求提出人 `owner`、设计责任人 `seId`、开发责任人 `de`、测试责任人 `te`，无录入来源或重复文件清单。额外列表列取可选 `cloudFields`，按共享白名单投影当前快照的字符串、数字、布尔值或字符串数组；数组保留选项供多选筛选，其他复合值转可读字符串。
- 项目 IR 的可选 `irDocument` 提供正式需求正文保存时间、版本号及最近有正式 IR 正文的确认版本。两区正文均在 `docs/areq/<ir-id>/requirements.md`。仅正文变化才更新时间，同版草稿连续保存也可更新。
- `view.materials` 提供当前文件；每条需求的 `documentVersion` 含当前版本号和可选确认记录。历史文档读工作流确认快照，`documentHistory` 提供早期已确认版本的完整材料、SR 清单及确认记录。`documentReviews` 提供按需评审状态、报告、评审角色、版本号及快照是否过时。定版预检返回签字范围和对应文件清单。
- `view.projectRoleMembers` 覆盖全部项目，每行含 `projectId`、`employeeId`、`role`，角色页按所选项目过滤。`view.roleAdministrator` 取当前连接身份。命令回执返回实际操作者工号 `actorEmployeeId`，不发身份对象或 `clientId`；幂等记录不作工作流历史下发。

**全量交接**

`proposals.syncToRedZone` 仅收 `[]`。手动同步须有至少一个项目开发角色，内置管理员可执行。同页在途请求复用原编号。接纳时固定该页已加载的云龙目录；未加载则拒绝。完整性探测仅核实云龙当前可用，不替换固定目录；探测和发送均受停机保护。当前项目、Release、筛选、分页和列配置不限制范围。

- 固定目录只决定范围和云龙字段。轮到发送时按项目和 IR 读最近定版快照及版本；目录不完整或定版快照不可读则整包拒绝，不用草稿补齐。
- 仅交接项目组 ID 和名称、快照内 IR 业务字段（含原始完整描述、所属 PI、进展、人员和创建时间）、可选最近定版正文及其来源版本和摘要。来源仅取随附快照，即使正文相同也接纳变化的定版号，不附较新草稿版本或保存时间。不传仓库配置、评论、其他材料、整套历史或会话。
- 按项目组 ID 和 IR 业务号接收，未附正文不删文件，不把旧文件当未定版 IR 的有效依据。接纳回执含交接编号和状态，生成后提供 `projectCount`、`count`、`documentCount`，无统计不填零。
- 定版提交后立即触发，全量定时任务每五分钟运行，与手动任务串行。自动任务自读完整目录，不改页面快照。发送失败保留任务并自动重试，结果未知先核对；读状态不发包。

**列配置与人员**

`proposalTable.readPreferences`、`proposalTable.savePreferences` 只访问当前连接工号的配置。共享列键至少一个且不重复；排序字段须可见，默认按创建时间降序时该列可隐藏。沿用已存列键、可见性及顺序：`owner` 表示当前责任人，`requester` 表示需求提出人；`release`、`date`、`process` 显示「PI」「创建时间」「进展」。迁移用 `initializeOnly`，已有记录则返回原记录。可选 `autoFit` 标记精简配置按表宽显示进展、停留时间、工作量、开发及测试责任人；显式 false 表示自定义。

仅本实例管理员可调用 `allowlist.read`、`allowlist.import`、`allowlist.export`。导入接收 XLSX 字节、替换标志和当前名单版本，提交完整名单后断开不再准入的连接。人员下拉用 `directory.searchPeople` 按关键词查最多 30 条在册身份及姓名。

**详情与评论**

`readRequirementDetails` 按项目组 ID、IR 业务号返回页面快照的原始描述、字段名及可读值，数组和对象转 JSON 字符串。目录快照只用于核验 IR 归属及读详情字段，历史取服务端平台持久化记录，不随黄区交接。

详情和字段编辑回执的 `detail.operationHistory` 按时间倒序列本区操作类型、实际操作者账号、可用姓名和工号、时间、字段变更列表或需求文档版本号。属性编辑取云龙本次回执 `before` 和 `changed`，定版复用黄区确认快照。新编辑和定版快照保存当时姓名及工号，旧记录在详情投影时从平台目录补齐。

同项目 `ir list --all` 可含多个需求域，目录按 IR 保留。`requirementComments.list`、`requirementComments.add`、`requirementComments.delete` 先按当前页快照核验项目与 IR 归属并取该 IR 的域，再调云龙。列表保留云龙顺序，无有效 ID 返回 `id: null`。增删仅由用户显式发起；`requirementComments.add` 仅在服务端确认未写入时给业务错误标 `retryable: true`。回执缺失或未知时，读到对应评论才能确认写入，空回读不能证明未写。

`requirementComments.addDocumentPart` 仅限黄区，先按当前页目录核验 IR 归属并取域，再核验目标项目开发成员或管理员身份，只有测试角色不授权。每次按目标、定版版本、批次标识及分条序号提交一条，不收客户端正文。服务端从同一定版快照重建分段，每条含标识最多 10,000 个 UTF-16 代码单元。成功返回该条 `AIReqRequirementComment`，写入及回执同普通评论。

**IR 字段编辑**

读取和提交均须目标项目开发或测试角色，内置管理员可执行。行进入视口后浏览器按 IR 读取，单连接最多并行四次元数据读取。`requirements.editableFields` 校验 `business_no`、`domain.id`，从云龙 `ir fields` 的 `data.fields` 投影可编辑系统字段，将 `current` 转为 `value`。

`requirements.editField` 收 IR 目标和 `{field, value, format, expected}`，仅黄区可写已绑定页面目录内的 IR。同一 IR 一次只接纳一项编辑。服务端回读元数据核验字段和当前值；仍等于 `expected` 才提交，进展单用 `ir update --process`，其他按格式用 `--field` 或 `--field-json`。

返回 `{status, detail, target}`，状态为 `confirmed`、`conflict` 或 `unconfirmed`。详情取定位校验后回读的云龙 IR，换域后用 CLI 新业务号，无可用回读则失败。写入结果未知仅回读核对；单人字段门户回读可用白名单工号匹配「姓名 工号」。页面提交回读快照后刷新工作流投影。

编辑器优先用选择控件，保存、冲突、回读和权限沿用字段流程：

- 健康状态、开发跟踪状态、网络安全标识、所属领域用可用枚举，按云龙字段元数据值写入；无确认选项则显示当前值和不可用提示。分解、代码开发始终用布尔选择。
- PI、迭代从当前项目及需求空间全部已同步 IR 补齐。PI 按 ID 去重显示名称，迭代关联当前 PI，PI 保存回读后切换范围。
- 需求空间用可搜索选择；微服务有可信选项时同样可搜索，元数据确认数组类型才可多选。日期用日期控件，描述用保留原稿的富文本编辑器。

桌面浏览器验收覆盖无选项、PI 与迭代联动、日期和枚举保存。

#### Scenario: 按接纳编号核对状态
- **WHEN** 交接接纳后断线再连接
- **THEN** 能读取本区最近结果及其编号；黄区不能宣称已由红区接纳，红区显示接纳和待投递事实。

### Requirement: 4. AIReq 操作登记

服务端 SHALL 按登记的参数、目标和权限执行操作。

#### Scenario: 私有技能会话

- **WHEN** 旧客户端尝试打开技能制作会话
- **THEN** 拒绝该退役操作，现有技能仍可在会话中调用。

operation map、wire argumentSchemas 和服务分派须与下表一致。`args` 为有序元组，`workflowTarget` 指 `AIReqWorkflowTarget`；省略字段、可选性及联合类型以源码为准。

| path | args | result |
| --- | --- | --- |
| allowlist.read | `[]` | `AIReqAllowlist` |
| allowlist.import | `[bytes: Uint8Array, replace: boolean, revision: number]` | `AIReqAllowlist` |
| allowlist.export | `[]` | `Uint8Array` |
| projectRoles.import | `[projectId: string, role: AIReqProjectRole, bytes: Uint8Array]` | `AIReqProjectRoleImportResult` |
| directory.searchPeople | `[query: string]` | `AIReqDirectoryPerson[]` |
| readPresence | `[]` | `AIReqPresenceSnapshot` |
| readWorkflow | `[workflowTarget]` | `AIReqRemoteWorkflow` |
| proposals.syncToRedZone | `[]` | `AIReqRequirementListSyncReceipt` |
| handoff.readStatus | `[]` | 本区状态、编号、时间、统计和原因；红区另按可得性返回 `acceptedSequence`、`acceptedAt`（毫秒）、`pendingProjectReasons`（项目 ID 到原因）及 `basisConflicts`（项目、IR、保留和收到的定版号） |
| proposals.acknowledgeBasis | `[{projectId, irId, basisId, operationId}]` | 核对人、时间及生效依据 |
| teamModels.read | `[]` | 允许管理的配置摘要及版本 |
| teamModels.update | `[{revision, changes, operationId}]` | 已生效配置摘要及新版本 |
| proposalTable.readPreferences | `[]` | `AIReqProposalTablePreferences` 或 `null` |
| proposalTable.savePreferences | `[preferences,initializeOnly]` | `AIReqProposalTablePreferences` |
| projects.refreshSnapshot | `[workflowTarget]` | `AIReqRemoteWorkflow` |
| readRequirementDetails | `[{projectId,irId}]` | `AIReqRequirementDetails` |
| requirements.create | `[{projectId,domainId,title,operationId}]` | `AIReqRequirementMutationResult` |
| requirements.delete | `[{projectId,irId,operationId}]` | `AIReqRequirementDeleteResult` |
| requirements.editableFields | `[{projectId,irId}]` | `AIReqEditableRequirementField[]` |
| requirements.editField | `[{projectId,irId},{field,value,format,expected}]` | `AIReqRequirementEditReceipt` |
| readRequirementImage | `[{projectId,irId},source]` | `[mediaType,extension,bytes]` |
| requirementComments.list | `[{projectId,irId}]` | `AIReqRequirementComment[]` |
| requirementComments.add | `[{projectId,irId},body]` | `AIReqRequirementComment` |
| requirementComments.addDocumentPart | `[{projectId,irId},{version,batchId,part}]` | `AIReqRequirementComment` |
| requirementComments.delete | `[{projectId,irId},commentId]` | `null` |
| validateDocumentVersion | `[{projectId,irId}]` | `AIReqDocumentValidation` |
| command | `[action,{projectId?,irId?},expectedRevision]` | `AIReqWorkflowResult` |
| retryMaterial | `[{projectId,releaseId,irId,path,sha256}]` | `boolean` |
| retrySession | `[workflowTarget,sessionId]` | `null` |
| clearDiscussionHistory | `[workflowTarget,sessionId,logEpoch,seq]` | `null` |
| projects.saveRepository | `[{projectId,repositoryUrl,defaultBranch,workDirectory,expectedRevision,operationId}]` | `null` |
| prompts.save | `[value,expectedRevision]` | `null` |
| documents.restore | `[{projectId,irId,version,path,baselineId,expected,operationId}]` | `null` |

- `retrySession` 与 `readWorkflow` 同样按当前页云龙目录及本地工作流解析 `AIReqWorkflowTarget`，仅恢复目标已绑定的原生会话。目标不可用、会话不存在或 `sessionId` 不精确匹配均拒绝；不绕过页面目录、创建替代会话、修改材料或重放输入。
- `projects.saveRepository` 只更新当前页快照中已登记且仍有效的云龙项目。表列六字段必填，拒绝 `name` 等额外字段，不创建或重命名项目。仓库地址及默认分支仅供只读代码访问；黄区页面保存工作目录时两项传空字符串，服务端保留原值，传仓库值时仍校验两项。红区要求两项有效。文档存储和归档独立于代码配置。
- `requirements.create`、`requirements.delete` 仅限黄区目标项目开发、测试成员或管理员。创建核验项目及需求域；删除须确认云龙支持并核对 IR 归属，证据不足不得提交。提交结果未知不自动重放；完整目录无该 IR 仅证实不存在，不证明本次删除成功。
- `documents.restore` 核对目标、历史定版版本、路径、权限、回合基线标识 `baselineId` 和该文件摘要 `expected`。基线由工作流在中断回合结束时生成，仅在相同实际目录及目录代次有效。切换目录或开始新回合后旧确认失效，即使新文件同名同内容也不得复用。仅恢复本区可编辑材料，不改历史快照或红区只读需求依据，不自动定版。

#### Scenario: 团队新增操作校验
- **WHEN** 成员读取本区状态，或提交需求依据核对及全局模型变更
- **THEN** 状态按登录身份读取；仅红区目标项目开发权限可核对，仅管理员可管理团队默认模型。错误目标、过期版本、提供商启停或未知字段在写入前拒绝，相同操作号不得产生第二次提交。

### Requirement: 5. command 动作与领域门禁

业务命令 SHALL 校验操作编号、业务目标与首次提交的版本基线。

#### Scenario: 幂等回执

- **WHEN** 同一身份以相同操作编号和相同业务参数重试已接纳的命令
- **THEN** 返回原回执，不重复执行。

`command` 的 `receipt.operationId`、`receipt.status`、`receipt.error`、`receipt.revision` 分别给出操作编号、处理状态、已接纳操作的失败说明和操作版本。RPC 拒绝走 Promise 错误。完整工作流及 `view.revision` 从 `readWorkflow` 获取，命令结果无 `view` 或顶层 `revision`，公开投影不含命令摘要。

同一身份、编号、目标和业务参数先查已接纳回执，命中不再验版本；同号异参拒绝。切换阅读视图不改目标或幂等摘要，请求含阅读字段则写前拒绝。客户端不自动重发。CAS 仅用第三参，`action` 拒绝 `expectedRevision`。编辑用表单开始时基线，首次接纳直接读 workflow owner 版本；普通命令用发起时视图版本。

仅开放以下动作：

- `addProjectRoleMember`、`removeProjectRoleMember`：仅管理员能改指定项目开发或测试名单，提交 `projectId`、`employeeId`、`role`，沿用通用操作编号及工作流版本。
- `reviewDocuments`、`confirmDocumentVersion`：均收 `projectId`、`irId` 和操作 ID，不比较第三参工作流 revision。评审另收 `agent`，接纳时由工作流捕获最新已保存文件并派发独立评审，原生会话投递结果。定版另收预检 `snapshot`，比对同一未定版版本和文件并复核当前文件及 SR 依赖。同一成功操作重试返回原回执，其他快照不匹配或已确认版本拒绝。工作流保存历史清单与正文。

`command` 不创建项目或 Release，不绕过云龙增删 IR。黄区以独立云龙操作增删 IR，红区不写云龙。验收数据取隔离云龙目录，生产不开放专用夹具操作。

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

验收覆盖：初次及失效刷新不逐项目查工作流；切范围不复用其他项目工作区或统计；统计含未分配 Release 的 IR，无 IR 项目为零；旧编辑基线拒绝且不写，已有操作重读后返回原回执；拒绝退役动作和请求键；公开视图及回执无服务端私有字段。

Agent 回合由 OMP 保存项目文件，Web 不存草稿材料副本。预览和评审读实际文件，评审绑定发起时所读内容；定版核对预检后仅快照同批文件及确认记录。

黄区 `readRequirementImage` 收当前页目录的项目、IR 和原文图片引用。仅取云龙 `/cd-cloud-cloudreq-obp/images/` 下对应 HTTP(S) 图片，默认源 `https://cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com`，可用 `ZCODE_CLOUDDRAGON_IMAGE_ORIGIN` 指定同路径镜像的完整 origin。请求不带凭据、不跟随重定向，按附件大小上限读取并校验栅格图片字节。其他来源、非该 IR 原图或读取失败均报错。

#### Scenario: 方案依据也是定版条件
- **WHEN** 红区使用旧依据的预检快照，或在新依据尚未落地或未完成必要核对时确认
- **THEN** 即使方案文件未变化也拒绝定版，返回当前依据与下一步操作；重做预检并通过后保留当次依据快照。

### Requirement: 项目工作目录

项目工作目录配置 SHALL 按项目独立校验并串行保存。

`projects.saveRepository` 校验服务端绝对路径 `workDirectory`、项目归属及独立配置 revision。准备目录或提交前核实目标项目开发权限或管理员身份，其他项目开发角色无效。准备共享目录期间仍读原配置。同一身份、编号和配置显式重试复用成功结果，比较排除 `expectedRevision`；同号异配置拒绝。

客户端按项目摘要的 `workDirectory` 生成项目级链接。两区 OMP 在该目录写文件，最新版直接读目录，定版历史读数据库快照。

- 黄区保存不登记红区正文投递，不迁移或删除既有记录；仅通过手动或自动全量交接发送定版需求正文。
- 红区首次配置或切换实际目录时，同一保存事务登记已接纳正文的投递；写成功才移除相应待投递项，失败保留供重试。

#### Scenario: 家庭双区隔离工作目录

- **WHEN** 家庭测试的两个区选择相同或包含彼此的真实项目工作目录，或修改目录期间有旧任务结束
- **THEN** 拒绝冲突配置，禁止向冲突目录覆盖正文；旧任务不能为新目录登记恢复资格。原有效目录和已有文件保持不变。

#### Scenario: 配置重试

- **WHEN** 同一身份使用相同操作编号提交不同的工作目录配置
- **THEN** 服务端拒绝复用操作编号。

### Requirement: 6. 拒绝、文件与设置

服务端 SHALL 在访问或写入前拒绝非法请求。

#### Scenario: 非法读取范围

- **WHEN** readFileRange 请求使用负偏移量
- **THEN** 读取前拒绝请求。

未知 path/action、封闭对象额外字段、非法元组／身份／归属／版本均在 owner 执行前拒绝。失败走原 RPC 的 Promise 错误，不用占位成功、`onDidChange` 或统一结果封装，不依赖 Error 自定义属性跨 RPC 保留。用户仅见显式安全业务说明，未知异常留服务端诊断，不发内部堆栈。

- `retryMaterial` 仅重试目标、路径和内容摘要均匹配的当前文件。历史正文取所选已确认版本。
- `validateDocumentVersion` 按项目和 IR 读实际文件，校验开发或测试权限，返回检查范围、版本号、文件清单、问题及不透明 `snapshot`。`confirmDocumentVersion` 重读比对，匹配且检查通过才存该批文件的定版快照。读取、预检及失败不写项目材料或存草稿。

**文件**

文件接口仅开放本区数据目录 `files/` 下共享文件及已发布的共享／项目 Skill 文件。搜索与直读同界，私有预览走对应 Skill 会话。不提供目录全量索引下载或宿主写盘。以下各方法只收一个请求对象，访问前拒绝额外实参或字段：

- `file.searchWorkspaceFiles` 收 `rootPath`、`query`、可选 `limit`，拒绝 `workspaceIdentity` 和客户端刷新参数 `refresh`。文件提及仍用 `workspaceIdentity` 校验会话归属和隔离前端结果。服务端负责目录或索引新鲜度，按当前可读文件匹配，未命中返回空结果。仅返回文件的 `path`、`relativePath`，后者以 `/` 分隔，末段为文件名；不列目录。
- `file.stat({ path })` 仅返回 `{ type: "directory" }` 或 `{ type: "file", size, mtimeMs }`，不回显路径。复制用字节数 `size` 和修改时间 `mtimeMs` 检测读取期间变化。
- `file.checkFilesExist({ paths: string[] })` 按请求顺序返回存在的文件及目录的原始路径字符串。
- `file.readMediaPreview` 仅收 `path`，仅返回 `mediaType` 和完整预览 `dataBase64`，不含路径或总字节数。
- `file.readFileRange` 仅收 `path`、`offset`、`length`。`stat.size` 和分片偏移按实际 UTF-8 原始字节。偏移和长度须为非负安全整数，非法则读取前拒绝，不取整或从末尾倒数。`length=0` 返回空字节；到达或超过 EOF 返回短数组或空数组。误读目录或缺失路径失败，零字节文件成功，next offset 沿用原契约。

**设置**

`setting.get` 返回 `AppSettings` 的 Web 投影。`setting.update(patch)` 只收补丁，写前拒绝桌面 Provider 的 `expectedAccountSettings` 等额外实参。严格验证全部字段后一次合并写本区 SQLite，重启沿用；部分更新不补默认，混入非法值整体失败。回读保留其他设置及默认值。回读和补丁均排除下列字段，不以默认值或空值占位：

- 网络：`httpProxy`、`httpProxyNoProxy`、`httpProxyCaCertPath`；终端：`terminalInheritSystemProfile`、`terminalFontFamily`、`integratedTerminalShell`。
- 窗口和电源：`desktopZoomLevel`、`desktopWindowSize`、`desktopChromiumHardwareAccelerationEnabled`、`keepAwakeWhileRunning`、`closeToTrayOnWindows`、`closeToTrayOnWindowsMigrationInitialized`、`closeToTrayLinuxMigrationInitialized`。
- 远程宿主：`sourceServers`、`connectionProfiles`、`sourceServerWorkspaceHistory`、`remoteConversationWorkspaceBySourceServerId`、`remoteStartupAutoReconnectEnabled`、`sourceServerDirectoryMigrationVersion`、`remoteBoundaryOnboardingVersion`、`remoteBoundaryIntroAcknowledgedVersion`。重连沿用 Web 协议。
- 最近项目与恢复：`recentProjects`、`lastActiveWorkspace`、`lastWorkspaceSession`、`lastActiveTabIndex`、`lastActiveTaskByWorkspace`，项目入口不读取。
- 工具、记忆、内置 CLI 及电脑操作入口：`nativeSearchEnhancementsEnabled`、`toolSearchMode`、`memoryEnabled`、`enabledBuiltinAgentCliProviders`、`computerUseComposerEntryHidden`。斜杠目录仅列技能，不含团队或其他内置命令。
- 桌面账户及运行偏好：`providerFamilyDomain`、`providerFamilyConnectionSelections`、`providerFamilyDomainUpdatedAt`、`providerFamilyDomainMigrated`、`askUserQuestionAutoResolutionEnabled`、`modelIoFullRetentionEnabled`。Web 不切换桌面账户连接或向 Agent 同步这些偏好；选模用当前入口只读模型目录。
- 套餐、引导及思考展示迁移：`startPlanRecommendationDismissed`、`onboardingOccupation`、`proactiveSuggestionsEnabled`、`messageStreamShowReasoningMigrationInitialized`。思考与 Todo 展示偏好不变。
- 自动归档：`taskAutoArchiveEnabled`、`taskAutoArchiveOlderThanDays`、`taskAutoArchiveResetVersion`。归档事实及恢复不变。
- 数据目录、同步提示和端点覆盖：`dataBaseDir`、`settingsSyncFirstRunPromptHandled`、`zcodeEndpointOrigin`。WebSocket 地址归启动配置，不归设置服务。

回读和补丁保留 `locale`、`localePreference`，界面固定简体中文，不随设置或系统语言切换。外观用 `theme` 和 12—20 整数 `uiFontSizePx`。设置服务不改变浏览器本地 store 归属或自动广播。新页面固定钴蓝日间主题；顶栏和外观设置共用主题状态，仅接受钴蓝日间或动效主题，广播亦然。`state:theme` 只同步会话内外观，当前页主动选择优先。

`broadcast.send` 仅收单个 `{ channel, payload }`，`broadcast.onMessage` 同形。广播前拒绝额外实参、`sourceWindowId` 等额外字段，不产生事件。服务端按连接定来源，不下发来源或回发给发送连接。

参数版本、幂等和事件时序见[连接身份](../aireq-connection-identity/spec.md)，无版本或操作标识的接口不虚构保证。

### Requirement: 发布边界

离线包 SHALL 保持公开协议一致，不向 Web 暴露桌面专用能力。

#### Scenario: Web 订阅边界

- **WHEN** Web 建立原生会话订阅
- **THEN** 只订阅 conversation，不订阅 sessions-index 或 workspace-config。

只交付含工作台网页、许可和匹配 OMP SDK 的 Windows x64 离线安装 EXE 与红区 Linux x64 ZIP。Windows 支持当前用户图形／无交互安装、托盘管理及登录启动，不注册系统服务或计划任务；关闭自启只影响以后登录。Linux 红区在 CentOS 7 以普通用户前台或后台运行，不依赖系统服务。

**访问与传输**

正式实例按生效配置同源单端口提供网页、HTTP API 和 WebSocket，无需独立静态服务器。程序与配置根分离，不读旧安装登记。监听接口取产品配置，根启动命令默认 `0.0.0.0`，可达性取决于路由和防火墙。页面、HTTP/API 和 WebSocket 不按 `Host` 或 `Origin` 限制访问，不做部署令牌或 cookie 认证。网页仍同源请求，不新增浏览器跨源 HTTP 读取能力；工号白名单、业务权限、OMP／云龙凭据及两区隔离不变。

不装配桌面 `browser-use`、`extension-host`、`gen-ui` 或 `local-ttft` 本机首字耗时链路。共享类型、schema 和展示投影不授权宿主调用；Gen UI 文件引用仅供已有只读展示，不提供沙箱或交互执行。

共享 v4 定义 `conversation`、`sessions-index`、`workspace-config`。Web 不装配桌面三 topic 宿主，只订阅 `conversation`，会话列表和配置目录用公开方法读取。

- 发射端严格校验逻辑信封和物理帧，避免泄露内部字段。
- 接收端路由时容忍候选物理帧未知键，先按 topic 和订阅归属分流，本订阅坏帧须明确报错，不静默丢弃。确认归属后组装器拒绝物理信封未知键；逻辑信封忽略未知键以兼容新增元数据。已知字段按 schema 校验，水位、归属、分片完整性检查不放宽。

**父会话内的子对话**

[代理切换与子对话](../aireq-conversation/spec.md#requirement-代理切换与子对话)仅开放两项只读能力，复用已打开的父会话连接、入口及工作区：列出完整父会话的真实分配，不受浏览器历史尾窗限制；按名册内不透明分配标识在同一父会话有界分页读取真实子对话。不提供发送、追问、独立订阅或通用控制，不改代理间通信及材料规则。

读取及投影不发原生子会话标识、原始日志、日志路径或权限令牌；不按外部子会话标识或宿主路径直开，不跨入口或会话存储根。浏览器用父会话投影事件更新名册和状态，选中时读最新可用内容；未开始或日志不可读须如实说明，不以摘要替代。

**联调与发布验收**

两区业务数据、工作目录、团队会话独立，各自保留材料和确认记录，提交后通知。黄区按场景接公司或离线云龙，红区仅导入交接包。源码两区可独立或并行启动。监听就绪后报告实际产品、适用区域、地址、端口、OMP Profile 和云龙模式，不代表部署路由可达。

开发启动或复用本机回环 9337 的同一 VidaiMock，退出不停止；正式产品不管理模型替身。E2E 与 ST 用独立应用端口及数据，不占手动端口。

- `bun run test:st` 默认以独立目录、动态回环端口启动两区后端，共用 9337 的 VidaiMock，不启 Web 开发服务器；结束仅回收本轮后端和临时目录。设置 `ST_BASE_URL` 时连接外部预备的独占实例，不管其生命周期。自动启动不替代业务夹具预置；连续两轮完整验收共用同一预备实例。
- 联调和验收共用同一后端、真实 OMP SDK、公开契约及协议；自动化涉及模型时用隔离配置连接官方本地 VidaiMock，不替换应用后端、SDK 或浏览器。测试环境提供隔离数据、仓库及所需云龙外部依赖，不由测试调用 AIReq 创建项目、IR 或按 IR 归组的 Release。
- 经真实公开接口验证当前文档、按需评审、确认版本及项目代码只读访问。材料摘要和字节数取实际正文，确认人和时间取已提交操作。发布验收关联前端构建、公开契约、测试版本及实际服务入口，按[测试说明](../../../../../docs/testing/unit-test-quality.md)记录实际环境、结果和限制。

### Requirement: 生产启动统一控制浏览器和计算机操作

AIReq SHALL 以一个部署配置开关同时决定 Browser 和 Computer 的初始状态，不改写 OMP 持久配置，并在启动时分别报告两项的实际状态。Windows 正式运行默认开启，Linux 红区不默认启用桌面控制。

#### Scenario: 指定参数
- **WHEN** 指定 OMP Profile 并显式开启联合开关后启动
- **THEN** 按所选 Profile 运行，两项均开启并分别报告开启状态，操作对象是部署账号的电脑而不是访问者电脑。

#### Scenario: 不指定参数
- **WHEN** 正式部署省略联合开关
- **THEN** Windows 两项默认开启，Linux 红区不启用桌面控制。Windows 锁屏不承诺桌面输入或截图成功，不自动解锁。

#### Scenario: 显式关闭
- **WHEN** 关闭开关并重启
- **THEN** 两项同时关闭并分别报告关闭状态，即使 OMP 默认设置开启也不改变其持久配置。

## ADDED Requirements

### Requirement: 会话模型选择隔离

AIReq SHALL 按当前可访问会话和实际工作目录解析模型。会话临时覆盖与恢复不写全局配置，团队默认值仅管理员可修改。无个人设置或个人额度服务。

#### Scenario: 两区讨论读取配置
- **WHEN** 在需求或方案讨论查看四行模型选择，或手写请求访问其他目录
- **THEN** 正常读取本会话的模型、提供商、思考强度、覆盖状态及恢复目标；查询不得绕过会话归属。

#### Scenario: 两个客户端并行改动
- **WHEN** 旧修订的客户端提交角色配置，或客户端断线后恢复
- **THEN** 陈旧修改明确冲突，不覆盖已提交的新配置；重连只重读，不自动重放写入。

## REMOVED Requirements

### Requirement: 个人模型服务与会话选择隔离

**Reason**：个人设置和额度接口已退役，仍有效的团队会话模型范围与并发约束由「会话模型选择隔离」保留。
