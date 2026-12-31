# Spec Delta

## ADDED Requirements

### Requirement: 云龙需求操作与定版来源校验

工作台服务 SHALL 逐次校验连接工号、当前项目角色、区域与目标归属。需求增删限黄区云龙；正式删除接口待确认，独立云龙 Mock 验收不作正式接口证据。

#### Scenario: 云龙请求归属

- **WHEN** 用户在黄区创建或删除一条需求
- **THEN** 仅项目开发、测试或内置管理员可提交。创建校验项目、需求域和非空标题；删除由服务端定位项目内的需求域及业务号。操作编号不得重复写入或跨参数复用；未确认可回查，不自动重发。

#### Scenario: 区分删除回执和目录核对

- **WHEN** 同一项目的完整云龙目录不再包含目标业务号
- **THEN** 有可靠写入回执才返回 `confirmed`，否则返回 `absent`（仅核实目录）。回读失败或目标仍在返回 `pending`。已接纳操作保留原编号回执，不自动重放。

#### Scenario: 伪造正文或目标

- **WHEN** 客户端传入任意全文、非定版版本、错误目标或不存在的分条
- **THEN** 拒绝写评论；原批次补发仍取原定版快照，普通评论另走独立操作。

#### Scenario: 核对后恢复文件

- **WHEN** 提交恢复目标、历史版本、文件及停止或失败时记录的内容基线
- **THEN** 工作流逐次复核归属和内容，仅本项目有确认权的成员可恢复本区自有材料。拒绝越界、过期或恢复红区需求正文。成功后重读文件，不改已确认快照。

## MODIFIED Requirements

### Requirement: 1. 权威契约与公开范围

Web SHALL 只装配白名单指定的频道和成员。

#### Scenario: 频道白名单

- **WHEN** 浏览器装配 AIReq 公开服务
- **THEN** 只提供指定的七个频道，不装配通用桌面成员。

**契约与传输**

- `packages/services/src/aireq/contract.ts` 定义 `IAIReqService` descriptor，入口 `@zcode/services/aireq`。`remote-operations.ts` 关联 path/args/result；`AIReqRemotePath` 限 operation map 的键，禁止任意字符串或通用 unknown[] 代理。
- `packages/server/src/aireq/wire-schemas.ts`、`validation.ts` 负责运行时 wire 校验，静态类型不能替代。`packages/server/src/http.ts` 的 `publicMembers` 限定部署公开方法和事件，overrides 不得绕过或反射私有方法。
- `RemoteServiceAccess` 仅装配下表成员，共用 `/ws` 二进制传输。父会话内子对话见[发布边界](../../../../specs/aireq-contract-design/spec.md#requirement-发布边界)。

| 频道            | 方法                                                                         | 事件        |
| --------------- | ---------------------------------------------------------------------------- | ----------- |
| aireq           | bootstrap、call                                                              | onDidChange |
| zcode-agent     | 见下一节                                                                     | 见下一节    |
| file            | searchWorkspaceFiles、stat、checkFilesExist、readMediaPreview、readFileRange | 无          |
| project         | resolveSessionDirectories、readTree                                          | 无          |
| broadcast       | send                                                                         | onMessage   |
| setting         | get、update                                                                  | 无          |
| model-selection | getView                                                                      | 无          |

聊天接口仅传递 OMP SDK 用户意图与返回投影。公开成员、请求形状、工作区和会话目标绑定仅约定传输与路由；执行能力、工具策略、权限、限制、审批和恢复由 OMP 裁决，Web 与宿主不重复判断。AIReq 材料等仍遵循业务契约。

**入口与排除项**

- 浏览器构建仅提供 AIReq `/`。旧 `/remote` 路径和 `remote` 查询参数不触发专门跳转、登录或远端连接。
- 不公开 Git、文件监听、MCP 同步、独立媒体预览、client-config RPC、skills RPC、任务分组、跨宿主附件转移。保留 HTTP configs 与原生技能目录，可引用已有技能，不公开制作接口。受管 worktree、插件、终端等类型和通用展示组件不授权对应 RPC。
- 不声明或代理 `system`、`subagents`，不读宿主主目录或加载子代理目录。工作区目录用业务工作区标识与路径，子代理工作记录从父会话帧投影。

**模型目录**

仅调用 `model-selection.getView`，不订阅目录事件，不公开 `provider-settings`。无参或传单一 `{ selection }`；`selection` 为 `null` 时与无参均取当前入口默认选择，非空仅含 `providerId`、`modelId` 和可选 `options.reasoningLevel`。读目录前拒绝额外实参及各层多余字段，响应只用已校验选择。

- 供应商无 `templateId`；`config` 仅含可选 `logo`、`api`、`access`，排除分组、可见性规则、模型 ID／排序配置。`config.api` 仅含 `type`，无 `baseUrl`、`headers`；`config.access` 仅含访问类型与套餐展示字段，无 `apiKey`、`apiKeyManagementUrl`。遥测保留模型与供应商 ID，不报端点主机名。
- 按 `providers[].models` 原序展示全部候选，不因缺 `config.api` 隐藏。供应商、模型、会话参数的运行可用性由 OMP 决定。模型配置无 `enabled`；`config.optionSpecs` 仅含 `reasoningLevel.values`（思考档位），`config.properties` 仅含 `inputFormat.supportsImage`（图片能力）。运行中上下文窗口取会话用量快照。

**文件与项目**

`file`、`project` 的 descriptor、浏览器代理及服务端分别共用 `WebFileService`、`WebProjectService`，仓储 DTO 不扩大 Web 查询或投影。`stat({path})` 缺失拒绝，目录仅返回 `{type: "directory"}`，文件仅返回 `{type: "file", size, mtimeMs}`（`size` 按字节）。

- `project.resolveSessionDirectories` 仅收一个含 `taskId`、`workspacePath` 和可选 `workspaceIdentity` 的会话引用，查询前拒绝额外实参及 `hostId` 等多余字段。服务端校验会话归属、路径和稳定身份，仅返回 `{ projectId }`。文件提及校验后只搜当前工作区，不查附加目录。
- `project.readTree()` 拒绝 `hostId` 等任何实参，仅返回 `{ projects, tasks }`。`projects` 项仅含 `id`、`name`；`tasks` 项仅含 `taskId`、`title`、`workspacePath`、`workspaceIdentity`、`createdAt`、`updatedAt`、`projectId`。会话提及按 `projectId` 分组，搜索关键词用前端当前 Agent 类型；范围、排序、权限校验不变。

#### Scenario: 同站诊断

- **WHEN** 网页提交运行诊断
- **THEN** 仅向本站发送清理后的必要事件，不带文档、聊天正文、凭据或内部端点，不承诺外部上传或长期保存。

#### Scenario: 下载副本

- **WHEN** 用户选择下载
- **THEN** 只说明已交给浏览器，不声称已在磁盘保存，不提供本机应用打开菜单。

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

`call` 只收 `identity`、`path`、`args`，业务处理前拒绝额外实参。各操作在 `args` 声明并校验目标，不接收独立导航选择。

**初始化与通知**

初始化、元数据失效各读一次 `bootstrap`，返回 `contractVersion`、不透明 `backend.id`、`capabilities.workflowCommands`、可选 `initialProjectId`、提示词 `saved/revision` 和 `projects.workspaces`。不返回导航、私人草稿、服务注册清单或后端配置。显式分享链接优先，不猜缺省项目，刷新不覆盖未保存的提示词草稿。

- 契约版本以 `AIREQ_CONTRACT_VERSION` 为准，浏览器要求与服务端一致，独立于原生 Agent Protocol v4。工作流修订号用于适用 CAS 的写入；文档版本由该需求材料和确认事实决定，预检返回签字范围及对应文件清单。
- `canSendToRedZone`、`canAccessCloudComments`、`canEditCloudRequirements` 分别控制全量交接、云龙评论、IR 字段编辑入口。`canDeleteCloudRequirements` 仅黄区且云龙支持删除时为真，不能替代用户权限校验。`canConfigureProjectRepository` 仅红区为真，控制项目设置仓库字段。
- `onDidChange` 仅发 `presence(snapshot)`、`workflow` 或 `prompts`，不附通用顶层元数据。后两者触发浏览器重读 bootstrap 并通知工作流订阅方刷新；重连重读当前事实。`readPresence` 与 `presence` 共用 `{ revision, rows }`，前端按 `rows[].employeeId` 去重算在线人数，快照不另发人数。

**工作区与讨论**

`readWorkflow` 返回 `{view,session?,workspace}`，配对业务投影、IR 级原生会话引用及工作区。读取失败拒绝 RPC，`view` 无通用 `error`；工作区及单份材料错误随各自投影返回。

- `projects.workspaces` 按项目 ID 与 `readWorkflow.workspace` 同源，含 `identity`、`kind` 和可选 `path`、`error`。`kind` 限 `proposal`（已登记项目）或 `unavailable`。切换对象只用匹配新目标的读取结果，未就绪不借旧工作区；浏览器不拼身份，不用旧值覆盖不可用结果。
- 读取、恢复共用 `AIReqWorkflowTarget`，仅含可选 `projectId`、`irId`、`discussionPhase`，默认本区 Agent。普通讨论不限项目角色。SR 链接可在浏览器定位文档，工作流及命令请求不往返 SR、阅读路径或历史版本。
- 稳定会话 ID 预分配。工作流按项目、IR、目标 Agent 首次返回可访问讨论引用时，原子绑定 OMP 默认模型和当时已保存的追加指令（提示词快照）；评审接纳时读取追加指令。共享角色清单为 `requirements`、`requirements-review`、`solution`、`solution-review`。
- 目录加载、无 IR 的项目投影、需求详情不绑定配置；右侧材料区只读项目投影。未绑定目录项无运行时模型。绑定不推进工作流写入 revision，后续保存不改已绑定会话、已接纳执行或历史报告。原生会话沿用 Protocol v4，投影当前模型、思考档位和角色模型覆盖；AIReq 不自建原生 UI 状态或输入预测帧。
- `clearDiscussionHistory` 接收 `[workflowTarget, sessionId, logEpoch, seq]`，须明确指定本区当前讨论。原生服务比较日志代际与水位，拒绝忙碌或已变化的会话。成功返回 `null`；提交后 v4 快照用新 `logEpoch` 和 `historyReset: true` 界定聊天记录及输入历史，业务工作流引用和修订号不变。

**页面目录与刷新**

项目及 IR 来自云龙。普通工作流、详情和通知重读均沿用本页目录叠加当前本地业务状态，刷新在途不切换。首次普通读取可展示部分成功的目录及项目，所选项目读取失败且无可用数据时报错。

`projects.refreshSnapshot` 仅在项目目录及全部项目 IR 读取成功后替换本页快照，按当前目标返回同 `readWorkflow` 的投影；失败拒绝并保留原快照。云龙读取共享并发请求及完成后 3 秒缓存，各页独立采纳版本。WebSocket 可选 `pageId` 与重连保留窗口见[连接身份](../aireq-connection-identity/spec.md#requirement-1-身份来源)。

**工作流投影**

- 项目摘要仅含 `id`、`name`、`revision`、`defaultBranch` 和可选 `repositoryUrl`、`workDirectory`、`domains`。`workDirectory` 为共享文档链接配置路径，区别于浏览器逻辑工作区；不发内部存储元数据。黄区按项目提供需求域编号和可用名称，含无 IR 的域；无需求项目也可新建需求。
- `view.releases` 按各项目快照的 `pi` 分组，名称取 `piName`，无独立 Release 录入。每项含 `id`、`projectId`、`title`、`createdAt` 和统计。`view.projectRequirementCounts` 按项目 ID 同口径统计，含未分配 Release 的 IR。`requirementCount` 计总数，`completedRequirementCount` 计云龙状态「完成」，`confirmedRequirementCount` 计正式需求正文至少定版一次的 IR，每个只计一次。
- 详情、材料、会话按查询项目返回。`readWorkflow.view.requirements` 含当前项目全部需求及可用的 `process`（进展）、`delivererOwner`（当前责任人）、`owner`（需求提出人）、`seId`（设计责任人）、`de`（开发责任人）、`te`（测试责任人），不含录入来源或重复文件清单。可选 `cloudFields` 按共享白名单投影快照额外列，限字符串、数字、布尔值或字符串数组；数组保留选项供多选筛选，其他复合值转可读字符串。
- 可选 `irDocument` 提供正式需求正文保存时间、版本号及最近含正式 IR 正文的确认版本。两区路径均为 `docs/areq/<ir-id>/requirements.md`。仅正文变化才更新时间，同版草稿连续保存也可更新。红区只收有定版依据的正文与对应版本，不用草稿保存时间代替定版来源。
- 当前文件统一取 `view.materials`。每条需求的 `documentVersion` 含当前版本号及可选确认记录；`documentHistory` 从工作流已确认快照提供早期版本完整材料、SR 清单和确认记录。`documentReviews` 提供按需评审状态、报告、评审角色、版本号及快照是否过时。
- `view.projectRoleMembers` 列全部项目成员的 `projectId`、`employeeId`、`role`，角色页按所选项目过滤。`view.roleAdministrator` 取当前连接身份。命令回执只标实际操作者工号 `actorEmployeeId`，不发身份对象或 `clientId`；工作流历史不含幂等记录。

**交接**

- 手动 `proposals.syncToRedZone` 仅收 `[]`，限至少一个项目的开发或内置管理员。接纳时固定本页已加载云龙目录；未加载则拒绝，不另读或排队后重读。范围不受当前项目、Release、筛选、分页、列配置影响。同页复用进行中的手动同步结果，不新增公开操作或持久去重保证。
- 目录仅决定交接范围和云龙字段。提交传输端口时按项目组 ID、IR 业务号取最新定版快照，正文、版本、确认信息须同源，不读草稿。任一项目读取失败或应发布快照不可读，整次失败，不部分交接。
- 仅交接项目组 ID 和名称、目录快照内 IR 业务字段（含原始完整描述、所属 PI、进展、人员和创建时间）及可选最新定版 `requirements.md` 全文；排除仓库配置、评论、其他材料、历史版本和会话。接收端按项目组 ID、IR 业务号更新目录与只读需求正文，保留红区方案材料，未附正文不删文件。回执 `status`、`projectCount`、`count`、`documentCount` 分别为实际交接状态、项目数、IR 数和需求文档数。
- 服务端每 5 分钟经云龙目录读取端口和同一传输端口自动全量同步，不改页面快照。自动与手动串行，自动任务未完成不再入队；失败仅记日志，下周期继续。

**列配置**

`proposalTable.readPreferences`、`proposalTable.savePreferences` 仅访问连接工号的配置。共享契约列键至少一个、不重复，排序列须可见，默认创建时间降序可隐藏该列。迁移用 `initializeOnly`，已有记录则返回原记录。

保留原列键；`owner` 列仍为当前责任人，沿用已存可见性及顺序；需求提出人另用 `requester`。`release`、`date`、`process` 显示「PI」「创建时间」「进展」。可选 `autoFit` 标记精简配置，按表宽显示进展、停留时间、工作量及开发、测试责任人；显式 false 表示自定义。

**详情与评论**

- `readRequirementDetails` 按项目组 ID、IR 业务号取页面快照的原始描述、字段名和可读值，数组与对象转 JSON 字符串。目录快照只校验 IR 归属和提供详情字段，历史由服务端读取。
- 详情和编辑回执的 `detail.operationHistory` 按时间倒序列本区平台持久化操作：类型、实际操作者账号、可用姓名与工号、时间、字段变更列表或需求文档版本号。新属性编辑和定版快照存操作时姓名、工号，旧记录投影时由平台目录补齐。属性编辑取云龙本次写入回执 `before`、`changed`，需求定版复用黄区确认快照；历史不跨区交接。
- 同项目 `ir list --all` 可跨需求域，目录逐 IR 保留所属域。`requirementComments.list`、`requirementComments.add`、`requirementComments.delete` 独立调用，服务端先据当前页快照校验项目与 IR 归属、取得对应域，再调云龙。列表沿用云龙顺序，无有效 ID 返回 `id: null`。增删须用户显式发起。
- `requirementComments.add` 仅服务端确认未写入时业务错误才带 `retryable: true`。回执缺失或未知时，仅回读到对应评论可确认写入，空回读不能证明未写入。
- `requirementComments.addDocumentPart` 仅黄区，先按本页目录核验 IR 归属并取域，再限目标项目开发或内置管理员（仅测试角色不可）。每次按目标、定版版本、批次和分条序号从对应定版快照重建一条评论，不收浏览器任意正文；含标识最多 10,000 个 UTF-16 代码单元。写入与回执同普通评论，成功返回该条 `AIReqRequirementComment`。

**IR 字段**

读取和编辑均限目标项目开发、测试或内置管理员。

- `requirements.editableFields` 校验 `business_no`、`domain.id`，从云龙 `ir fields` 的 `data.fields` 投影可编辑系统字段，`current` 转 `value`。行进入视口后按 IR 读取，每连接最多并行四次元数据读取。
- `requirements.editField` 接收 IR 目标和 `{field, value, format, expected}`，仅写黄区已绑定页面目录内的 IR，每个 IR 同时只接纳一次编辑。回读元数据核验字段和当前值，仍等于 `expected` 才提交：进展单用 `ir update --process`，其余按格式用 `--field` 或 `--field-json`。写入结果未知只回读核对；单人字段的门户回读可用白名单工号匹配「姓名 工号」。
- 返回 `{status, detail, target}`，状态限 `confirmed`、`conflict`、`unconfirmed`。详情为定位校验后回读的云龙 IR，换域以 CLI 新业务号为目标。无可用回读则失败；页面提交回读快照后刷新工作流投影。
- 编辑器优先选择控件。健康状态、开发跟踪状态、网络安全标识、所属领域用可用枚举，按云龙元数据值写入；缺确认选项时显示当前值及不可用提示。分解与代码开发始终用布尔选择。
- PI、迭代从当前项目及需求空间全部已同步 IR 补齐。PI 按 ID 去重显示名称，迭代关联当前 PI，PI 保存回读后更新范围。需求空间可搜索选择；微服务有可信选项时可搜索选择，元数据确认数组类型才可多选。日期用日期控件，描述用保留原稿的富文本编辑器。
- 沿用原字段保存、冲突、回读、权限流程。桌面浏览器验收覆盖无选项、PI 与迭代联动、日期和枚举保存。

**准入与人员**

`allowlist.read`、`allowlist.import`、`allowlist.export` 限内置管理员。导入 XLSX 字节、替换标志和当前名单版本，完整名单提交后断开失去准入的连接。人员下拉用 `directory.searchPeople` 按关键词查最多 30 条在册身份及姓名。

### Requirement: 4. AIReq 操作登记

服务端 SHALL 按登记的参数、目标和权限执行操作。

#### Scenario: 私有技能会话

- **WHEN** 旧客户端尝试打开技能制作会话
- **THEN** 拒绝该退役操作；已发布技能仍可从会话中调用。

下表对应 operation map、wire argumentSchemas 与服务分派。`args` 为有序 tuple，`workflowTarget` 即 `AIReqWorkflowTarget`。省略的结构字段、可选性及联合类型以源码为准。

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
| proposalTable.readPreferences | `[]` | `AIReqProposalTablePreferences` 或 `null` |
| proposalTable.savePreferences | `[preferences,initializeOnly]` | `AIReqProposalTablePreferences` |
| projects.refreshSnapshot | `[workflowTarget]` | `AIReqRemoteWorkflow` |
| readRequirementDetails | `[{projectId,irId}]` | `AIReqRequirementDetails` |
| requirements.editableFields | `[{projectId,irId}]` | `AIReqEditableRequirementField[]` |
| requirements.editField | `[{projectId,irId},{field,value,format,expected}]` | `AIReqRequirementEditReceipt` |
| readRequirementImage | `[{projectId,irId},source]` | `[mediaType,extension,bytes]` |
| requirementComments.list | `[{projectId,irId}]` | `AIReqRequirementComment[]` |
| requirementComments.add | `[{projectId,irId},body]` | `AIReqRequirementComment` |
| requirementComments.addDocumentPart | `[{projectId,irId},{version,batchId,part}]` | `AIReqRequirementComment` |
| requirements.create | `[{projectId,domainId,title,operationId}]` | 已确认的云龙编号或待核对状态 |
| requirements.delete | `[{projectId,irId,operationId}]` | `confirmed` 确认删除、`absent` 仅核实目录无目标，或 `pending` 待核对 |
| documents.restore | `[{projectId,irId,version,path,baselineId,expected,operationId}]` | 成功返回 `null`，失败拒绝 |
| requirementComments.delete | `[{projectId,irId},commentId]` | `null` |
| validateDocumentVersion | `[{projectId,irId}]` | `AIReqDocumentValidation` |
| command | `[action,{projectId?,irId?},expectedRevision]` | `AIReqWorkflowResult` |
| retryMaterial | `[{projectId,releaseId,irId,path,sha256}]` | `boolean` |
| retrySession | `[workflowTarget,sessionId]` | `null` |
| clearDiscussionHistory | `[workflowTarget,sessionId,logEpoch,seq]` | `null` |
| projects.saveRepository | `[{projectId,repositoryUrl,defaultBranch,workDirectory,expectedRevision,operationId}]` | `null` |
| prompts.save | `[value,expectedRevision]` | `null` |

- `retryMaterial` 在文件或目录读取故障无摘要时允许 `sha256` 为空字符串，仅核对该故障并重读，仍校验归属、路径和已有摘要。
- `retrySession` 依当前页绑定云龙目录及当前本地工作流，按 `readWorkflow` 规则解析目标，仅恢复其绑定的已有原生会话。目标不可用、会话不存在或 `sessionId` 不精确匹配即拒绝；不绕过页面目录、不建替代会话、不改材料、不重放输入。
- `projects.saveRepository` 只更新本页快照已登记且仍有效的云龙项目。`projectId`、`repositoryUrl`、`defaultBranch`、`workDirectory`、`expectedRevision`、`operationId` 均必填，拒绝 `name` 等额外字段，不能创建或重命名项目。仓库地址和默认分支仅供只读代码访问；黄区保存工作目录须将两项均传空字符串，非空拒绝，服务端保留原值；红区两项须有效。文档存储及归档独立于代码配置。
- 准入成员可读项目配置；写前按工号核实本项目开发或内置管理员身份，团队指令编辑权不授予配置写权限。

### Requirement: 5. command 动作与领域门禁

业务命令 SHALL 校验操作编号、业务目标与首次提交的版本基线。

#### Scenario: 幂等回执

- **WHEN** 同一身份以相同操作编号和相同业务参数重试已接纳的命令
- **THEN** 返回原回执，不重复执行。

**回执与版本**

- `command` 回执的 `receipt.operationId`、`receipt.status`、`receipt.error`、`receipt.revision` 分别表示操作编号、处理状态、已接纳操作的失败说明、操作版本。RPC 拒绝走 Promise 错误。完整工作流与 `view.revision` 由 `readWorkflow` 获取，命令不返回 `view` 或顶层 `revision`。
- 唯一 CAS 值为第三参，`action` 拒绝 `expectedRevision`。编辑取表单开始编辑时基线，首次接纳直接读取 workflow owner 版本；普通命令取发起时当前视图版本。先查同编号、目标与参数的已接纳回执，再校验版本；同号异参拒绝。
- 切换阅读视图不改请求目标或幂等摘要，直接传阅读字段在写前拒绝。客户端不自动重发，公开投影不含命令摘要。

**公开动作白名单**

- `addProjectRoleMember`、`removeProjectRoleMember`：管理员提交 `projectId`、`employeeId`、`role`，仅改指定项目开发或测试名单，沿用通用操作编号和工作流版本。
- `reviewDocuments`、`confirmDocumentVersion` 均收 `projectId`、`irId`、操作 ID，不比较第三参工作流 revision。前者另收 `agent`，从工作流捕获接纳时最新已保存文件，按该内容派发独立评审，由原生会话投递结果。
- 后者另收预检 `snapshot`，比对快照并复核当前文件和 SR 依赖，仅确认同一未定版版本和文件。成功操作重试返回原回执，其余快照不匹配或版本已确认均拒绝。工作流存历史清单与正文。

工作台不能创建项目或 Release，IR 增删仅走独立云龙操作，不接受本地增删命令。Agent 回合由 OMP 保存项目文件，预览和评审读实际文件；定版核对预检后仅存同批文件和确认记录为快照。Web 不存材料草稿副本。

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

验收：首次及失效刷新不逐项目查工作流；切范围不复用其他项目工作区或统计；项目统计含未分配 Release 的 IR，无 IR 时为零；旧编辑基线拒绝且不写，已有操作重读后返回原回执；拒绝退役动作和请求键，公开视图及回执无服务端私有字段。

**黄区原文图片**

`readRequirementImage` 仅收本页目录内项目、IR 和原文图片引用。服务端仅读云龙 `/cd-cloud-cloudreq-obp/images/` 下对应 HTTP(S) 图片，默认来源 `https://cloudreq-obp.cd-cloud-cloudreq.tools.huawei.com`，可用 `ZCODE_CLOUDDRAGON_IMAGE_ORIGIN` 指定同路径镜像的完整 origin。不带凭据、不跟随重定向，按现有附件大小上限读取并校验栅格图片字节。来源不符、非该 IR 原文图片或读取失败均报错。

### Requirement: 项目工作目录

项目工作目录配置 SHALL 按项目独立校验并串行保存。

`projects.saveRepository` 校验服务端绝对路径 `workDirectory`、项目归属和独立配置 revision。同一身份、同一操作编号显式重试相同配置时复用成功结果，比对不含 `expectedRevision`。准备共享目录期间仍读原配置。客户端按项目摘要 `workDirectory` 生成项目链接。两区 OMP 在该目录写文件，最新版从目录读，定版历史从数据库快照读。

- 黄区保存不登记红区正文投递，不迁移或删除既有记录；仅通过手动或自动全量交接发送已定版需求正文。
- 红区首次配置或切换实际工作目录时，在同一保存事务登记已接纳正文投递；写入成功才移除对应待投递项，失败保留供重试。

#### Scenario: 配置重试

- **WHEN** 同一身份使用相同操作编号提交不同的工作目录配置
- **THEN** 服务端拒绝复用操作编号。

#### Scenario: 不同项目的配置写权限

- **WHEN** 调用人没有目标项目的开发角色且不是内置管理员，即使持有其他项目开发权限
- **THEN** 服务端在准备目录和提交前拒绝保存，不改变目录、仓库、分支、版本或待投递记录；团队指令仍可由任一准入账号按版本保存。

### Requirement: 6. 拒绝、文件与设置

服务端 SHALL 在访问或写入前拒绝非法请求。

#### Scenario: 非法读取范围

- **WHEN** readFileRange 请求使用负偏移量
- **THEN** 读取前拒绝请求。

未知 path/action、封闭对象多余字段、非法 tuple／身份／归属／版本均在 owner 执行前拒绝，不返回占位成功。失败沿用 RPC Promise 错误，不走 `onDidChange`，不加统一结果 envelope，不依赖 Error 自定义属性跨 RPC 保留。仅向用户保留明确安全的业务说明；未知异常留服务端诊断，不发内部堆栈。

**材料**

- `retryMaterial` 仅重试目标、路径及内容摘要匹配的当前文件；历史正文取所选已确认版本。
- `validateDocumentVersion` 按项目及 IR 读实际文件并校验开发或测试权限，返回检查范围、版本号、文件清单、问题及不透明 `snapshot`。`confirmDocumentVersion` 重读比对，匹配且检查通过才将同批文件存为定版快照。读取、预检及失败均不写项目材料或存草稿。

**文件**

搜索和直接读取均限本区数据目录 `files/` 下共享文件及已发布的共享／项目 Skill 文件。各接口仅收一个请求对象，访问前拒绝多余实参或字段。不公开全量目录索引下载或宿主写盘。

- `file.searchWorkspaceFiles` 仅收 `rootPath`、`query` 和可选 `limit`，拒绝 `workspaceIdentity`、索引刷新 `refresh` 等额外字段。文件提及仍用 `workspaceIdentity` 校验会话归属并隔离前端结果。服务端负责目录或索引新鲜度，按当前可读文件匹配，仅返回文件 `path` 和 `relativePath`（`/` 分隔，末段为文件名），排除目录，未命中返回空结果。
- `file.stat` 仅收 `{ path }`，不回显路径。目录仅返回 `{ type: "directory" }`，文件仅返回 `{ type: "file", size, mtimeMs }`；复制用字节数 `size` 和修改时间 `mtimeMs` 检测读取期间变化。
- `file.checkFilesExist` 收 `{ paths: string[] }`，按请求顺序返回存在的文件及目录原路径字符串。
- `file.readMediaPreview` 仅收 `path`，仅返回媒体类型 `mediaType` 和完整预览 `dataBase64`，不回显路径或总字节数。
- `file.readFileRange` 仅收 `path`、`offset`、`length`。stat.size 与 offset 按 UTF-8 原始字节计；offset、length 须为非负安全整数，非法范围读前拒绝，不取整或从尾倒数。length=0 返回空字节；到达或超过 EOF 返回短或空数组。目录、缺失路径失败，零字节文件成功，next offset 沿原契约。

**设置**

`setting.get` 返回 `AppSettings` 的 Web 投影。`setting.update(patch)` 只收设置补丁，写前拒绝桌面 Provider 的 `expectedAccountSettings` 等额外实参。回读与补丁均排除以下字段，不以默认或空值占位；其余设置及默认值不变：

- 网络、终端、窗口与电源：`httpProxy`、`httpProxyNoProxy`、`httpProxyCaCertPath`、`terminalInheritSystemProfile`、`terminalFontFamily`、`integratedTerminalShell`、`desktopZoomLevel`、`desktopWindowSize`、`desktopChromiumHardwareAccelerationEnabled`、`keepAwakeWhileRunning`、`closeToTrayOnWindows`、`closeToTrayOnWindowsMigrationInitialized`、`closeToTrayLinuxMigrationInitialized`。
- 远程宿主：`sourceServers`、`connectionProfiles`、`sourceServerWorkspaceHistory`、`remoteConversationWorkspaceBySourceServerId`、`remoteStartupAutoReconnectEnabled`、`sourceServerDirectoryMigrationVersion`、`remoteBoundaryOnboardingVersion`、`remoteBoundaryIntroAcknowledgedVersion`。
- 最近项目与恢复：`recentProjects`、`lastActiveWorkspace`、`lastWorkspaceSession`、`lastActiveTabIndex`、`lastActiveTaskByWorkspace`。
- 旧 Agent 工具搜索与记忆：`nativeSearchEnhancementsEnabled`、`toolSearchMode`、`memoryEnabled`。
- 桌面账户连接与运行偏好：`providerFamilyDomain`、`providerFamilyConnectionSelections`、`providerFamilyDomainUpdatedAt`、`providerFamilyDomainMigrated`、`askUserQuestionAutoResolutionEnabled`、`modelIoFullRetentionEnabled`。
- 内置 Agent CLI：`enabledBuiltinAgentCliProviders`。
- 电脑操作入口：`computerUseComposerEntryHidden`。
- 套餐推荐、引导与思考展示迁移：`startPlanRecommendationDismissed`、`onboardingOccupation`、`proactiveSuggestionsEnabled`、`messageStreamShowReasoningMigrationInitialized`。
- 自动归档：`taskAutoArchiveEnabled`、`taskAutoArchiveOlderThanDays`、`taskAutoArchiveResetVersion`。
- 数据目录与首次同步提示：`dataBaseDir`、`settingsSyncFirstRunPromptHandled`。
- 端点覆盖：`zcodeEndpointOrigin`。

浏览器按 Web 协议重连，WebSocket 地址取启动配置，不归设置服务管理。AIReq 项目入口不读桌面恢复设置。Web 不切换桌面账户连接或向 Agent 同步桌面偏好；会话选模用当前入口只读目录，命令、技能、模型仍由各目录接口提供。无自动归档设置，归档事实与恢复行为、思考与 Todo 展示偏好不变。

严格校验整个 patch 后一次合并写入本区 SQLite，重启沿用；部分更新不补默认，混入非法值则原子失败。不改变浏览器本地 store 归属，不自动广播。语言沿用 locale/localePreference，外观用正式 theme 和 12—20 整数字号 uiFontSizePx。

新页固定从钴蓝日间主题启动。顶栏主题按钮和外观设置共用状态，仅接受钴蓝日间或动效主题及这两种广播。`state:theme` 只同步会话内外观，本页主动选择优先。

**广播**

`broadcast.send` 仅收一个含 `channel`、`payload` 的对象，`broadcast.onMessage` 返回同形事件。额外实参、`sourceWindowId` 等额外字段在广播前拒绝，不产生事件。服务端按连接确定来源，不下发来源，发送连接不接收自身广播。

参数版本、幂等和事件时序见[连接身份](../aireq-connection-identity/spec.md)，不得为表中没有版本／操作标识的接口添加虚构保证。
