# Spec Delta

## ADDED Requirements

### Requirement: 云龙需求操作与定版来源校验

工作台服务 SHALL 根据连接工号、当前项目角色、区域和目标归属校验每次写入。新增和删除只在黄区通过云龙执行，正式删除接口待正式确认；独立云龙 Mock 验收不得作为正式接口证据。

#### Scenario: 云龙请求归属

- **WHEN** 用户在黄区创建或删除一条需求
- **THEN** 仅项目开发、测试或内置管理员可提交。创建校验项目、需求域及非空标题；删除由服务端定位该项目下的需求域和业务号。相同操作编号不得重复写入，不同参数不得复用；未确认时提供回查而不自动重发。

#### Scenario: 区分删除回执和目录核对

- **WHEN** 同一项目的完整云龙目录不再包含目标业务号
- **THEN** 有可靠写入回执才返回 `confirmed`；没有可靠回执返回 `absent`，只表示目录已核实。目录回读失败或仍有目标时返回 `pending`。已接纳操作保留原编号回执，不自动重放。

#### Scenario: 伪造正文或目标

- **WHEN** 客户端传入任意全文、非定版版本、错误目标或不存在的分条
- **THEN** 拒绝且不写评论；原批次补发仍按原定版快照生成。普通评论走独立操作。

#### Scenario: 核对后恢复文件

- **WHEN** 提交恢复目标、历史版本、文件及停止或失败时记录的内容基线
- **THEN** 工作流只允许本项目有确认权的成员恢复当前区域自有材料，逐次复核归属和内容，拒绝越界、过期和红区需求正文。成功后重读文件，不改变已确认快照。

## MODIFIED Requirements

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
| model-selection | getView                                                                      | 无          |

AIReq 的七个频道在 `/ws` 连接上复用同一二进制传输。独立聊天 `/chat` 通过 `/ws/chat` 连接，只公开 Agent、ModelSelection 的 Web 成员，以及[提及候选](../web-agent-chat/spec.md#requirement-装配接口与状态)使用的 `file.searchWorkspaceFiles` 和 `project.readTree`。文件查询除 `rootPath`、`query`、`limit` 外，续聊可带 `sessionId`、`workspaceIdentity`，本机历史项目草稿可带 `historyProjectSessionId`；按原生会话目录规则校验后只返回相对路径，不开放其他文件方法。该连接的 `project.readTree()` 只返回个人 Chat 可访问的目录分组及会话，不受侧栏最近列表的条目数限制，也不读取 AIReq 项目或会话。父会话范围内的子对话能力见[发布边界](#requirement-发布边界)。

浏览器构建只提供 AIReq `/` 与个人 `/chat`。旧 `/remote` 路径和 `remote` 查询参数不触发专门的跳转、登录或远端连接。

Git、文件监听、MCP 同步、独立媒体预览、client-config RPC、skills RPC、任务分组、跨宿主附件转移不属于公开服务。保留 HTTP configs 和原生技能目录，工作台可引用已有技能，不公开制作接口。受管 worktree、插件、终端等纯类型或通用展示组件存留不授权对应 RPC。

Web 不提供 `system` 或 `subagents` 服务声明与代理，不读取宿主主目录，不加载子代理目录。工作区目录继续使用业务工作区标识及路径；子代理工作记录从父会话帧投影展示。

Web 不公开 `provider-settings`。AIReq 和 `/chat` 通过 `model-selection.getView` 读取模型目录，不订阅目录事件。供应商条目不包含 `templateId`；供应商的 `config` 只包含可选的 `logo`、`api` 和 `access`，不下发分组、可见性规则或模型 ID／排序配置。`config.api` 只投影 `type`，不下发 `baseUrl` 或 `headers`；`config.access` 只投影访问类型和套餐展示字段，不下发 `apiKey` 或 `apiKeyManagementUrl`。Web 发送遥测保留模型与供应商 ID，不上报端点主机名。候选供应商、模型和会话参数的运行可用性以 OMP 为准；Web 选择器按 `providers[].models` 显示候选和顺序，不因缺少可选的 `config.api` 隐藏候选。模型配置不另返回 `enabled`。模型的 `config.optionSpecs` 只包含 `reasoningLevel.values`，用于展示思考档位；`config.properties` 只包含 `inputFormat.supportsImage`，用于展示图片能力。运行中的上下文窗口由会话用量快照提供。

`model-selection.getView` 可无参调用，或接收一个 `{ selection }` 参数；第二个实参在读取目录前拒绝。`selection` 为 `null` 时和无参查询一样使用当前入口的默认选择；非空选择只包含 `providerId`、`modelId` 和可选的 `options.reasoningLevel`。请求及嵌套对象中的额外字段在读取目录前拒绝，响应只使用校验后的选择。

`file` 的 descriptor、浏览器代理和服务端共用 `WebFileService`。`stat({path})` 对目录只返回 `{type: "directory"}`，对文件只返回 `{type: "file", size, mtimeMs}`；`size` 为字节数，缺失路径拒绝。

`project` 的 descriptor、浏览器代理和服务端共用 `WebProjectService`；仓储 DTO 不扩大 Web 查询参数或投影。

Web 的 `project.resolveSessionDirectories` 只接收一个会话引用对象，字段为 `taskId`、`workspacePath` 和可选的 `workspaceIdentity`。第二个实参及对象中的 `hostId` 等额外字段均在查询前拒绝。只返回 `{ projectId }`。服务端仍校验会话归属、路径和稳定身份；文件提及在校验后只搜索当前工作区，不查询附加目录。

Web 的 `project.readTree()` 不接收参数；传入 `hostId` 或其他实参时拒绝请求。顶层只返回 `{ projects, tasks }`。`projects` 条目只包含 `id` 和 `name`；`tasks` 条目只包含 `taskId`、`title`、`workspacePath`、`workspaceIdentity`、`createdAt`、`updatedAt` 和 `projectId`。会话提及按 `projectId` 分组，搜索关键词使用前端当前 Agent 类型；会话范围、排序和权限校验不变。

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

`bootstrap` 无业务创建副作用，返回 `contractVersion`、opaque `backend.id`、`capabilities.workflowCommands`、可选 `initialProjectId`、提示词 `saved/revision`、`projects.workspaces`。`projects.workspaces` 以项目 ID 为键，与同项目的 `readWorkflow.workspace` 同源，包含 `identity`、`kind` 及可选 `path`、`error`。初始化和元数据失效只读一次 bootstrap；浏览器不拼接身份、不用旧值覆盖不可用结果，也不猜测省略的默认项目。显式分享链接优先。响应不返回导航、私人草稿、服务注册清单或后端配置；刷新不覆盖未保存的提示词草稿。

AIReq bootstrap 业务契约版本以 `AIREQ_CONTRACT_VERSION` 为准，预检返回签字范围及对应文件清单。bootstrap 能力中的 `canSendToRedZone`、`canAccessCloudComments` 和 `canEditCloudRequirements` 分别决定全量交接、云龙评论和 IR 字段编辑入口。`canDeleteCloudRequirements` 仅在黄区且云龙支持删除时为真，不替代用户权限校验。`canConfigureProjectRepository` 仅在红区为 true，决定项目设置中的仓库字段。浏览器要求服务端返回相同的契约版本。该版本与原生 Agent 的 Protocol v4 独立。工作流修订号用于适用 CAS 的写入，文档版本号由该需求的材料与确认事实决定。

追加指令使用共享的工作流角色清单，包含 `requirements`、`requirements-review`、`solution` 和 `solution-review`。

工作流首次按项目、IR 和目标 Agent 返回可访问的讨论会话引用时，原子绑定 OMP 默认模型与当时已保存的追加指令。评审在接纳时读取追加指令。目录加载、无 IR 的项目投影和需求详情不绑定配置；右侧材料区只读项目投影。稳定会话 ID 预先分配，未绑定的目录条目不具有运行时模型。后续保存不改写已绑定会话、已接纳执行或历史报告，绑定本身不推进工作流写入 revision。提示词快照是已保存的追加指令。原生会话投影提供当前模型、思考档位和角色模型覆盖。

`readWorkflow` 返回 `{view,session?,workspace}`，将业务投影、IR 级原生会话引用与同源工作区配对。读取与恢复会话共用 `AIReqWorkflowTarget`，仅接纳可选 `projectId`、`irId`、`discussionPhase`；省略 `discussionPhase` 时使用本区 Agent。普通讨论不按项目角色准入。SR 链接仍可在浏览器定位文档，但 SR、阅读路径及历史版本不随工作流或命令请求往返。

`clearDiscussionHistory` 接收 `[workflowTarget, sessionId, logEpoch, seq]`，目标必须明确指向本区当前讨论。原生服务比较日志代际和水位，拒绝忙碌或已变化的会话。成功返回 `null`，提交后的 v4 快照以新 `logEpoch` 和 `historyReset: true` 表示新的聊天记录和输入历史范围。业务工作流引用和修订号保持原值。

`proposals.syncToRedZone` 只接收空参数 `[]`。手动同步要求至少拥有一个项目的开发角色，内置管理员可执行。服务端在请求接纳时固定该页已加载的云龙目录；没有已加载目录时拒绝，不额外发起读取，也不等排队执行时重读页面快照。同步范围不受当前项目、Release、筛选、分页或列配置影响。固定目录只决定交接范围和云龙字段。提交给传输端口时，按项目组 ID 和 IR 业务号读取最新定版快照；正文、版本、确认信息必须来自同一快照，不读草稿。任一项目读取失败或应发布的定版快照不可读取，整次同步失败，不交接部分结果。

交接仅包含项目组 ID 和名称、快照内的 IR 业务字段（含原始完整描述、所属 PI、进展、人员和创建时间）及可选的最新已定版 `requirements.md` 完整正文，不携带仓库配置、评论、其他材料、历史版本或会话。接收端按项目组 ID 和 IR 业务号更新目录与只读需求正文，保留红区方案材料；未附正文不触发文件删除。回执 `status`、`projectCount`、`count`、`documentCount` 表示实际交接状态和项目、IR、需求文档数。

服务端每 5 分钟使用云龙目录读取端口和同一传输端口执行自动全量同步，不修改页面快照。自动任务和手动任务串行，已有自动任务尚未完成时不再入队；失败只记录日志，下一周期继续。同页进行中的手动同步复用该次结果，不新增公开操作或持久的去重保证。

`proposalTable.readPreferences` 和 `proposalTable.savePreferences` 只访问当前连接工号的列配置。列键由共享契约定义，必须至少一个且不能重复。排序字段必须可见，默认排序允许在创建时间降序时隐藏该列。列配置键 `owner` 保留为当前责任人列，继续应用已保存的可见性和顺序；需求提出人使用独立键 `requester`。迁移写入使用 `initializeOnly`，服务端已有记录时返回该记录。可选 `autoFit` 标记精简配置会按表格宽度显示进展、停留时间、工作量和开发及测试责任人，显式为 false 表示自定义配置。

`projects.refreshSnapshot` 以 `[workflowTarget]` 请求更新当前页面的云龙快照，并按当前目标返回与 `readWorkflow` 相同的投影。普通工作流读取、详情读取和通知造成的重读复用该页旧目录，叠加当前本地业务状态，不因刷新在途而切换。只有项目目录及其全部项目的 IR 均读取成功，刷新才替换该页快照；失败拒绝请求并保留原快照。首次普通读取可展示部分成功的目录和项目，所选项目读取失败且没有可用数据时返回错误。云龙读取共享并发请求及完成后 3 秒结果缓存，但各页面独立采纳版本。WebSocket 的可选 `pageId` 与重连保留窗口见[连接身份](../aireq-connection-identity/spec.md#requirement-1-身份来源)。

`readRequirementDetails` 按项目组 ID 和 IR 业务号返回页面快照中的原始描述、字段名和可读值。数组和对象以 JSON 字符串返回。详情及字段编辑回执的 `detail.operationHistory` 按时间倒序返回本区平台操作，包含操作类型、实际操作者账号、可用的姓名与工号和时间，以及字段变更列表或需求文档版本号。新写入的属性编辑及定版快照保存操作当时的姓名和工号，旧记录在详情投影时使用平台目录补齐。目录快照仅用于校验 IR 归属和读取详情字段，历史由服务端读取平台持久化记录。属性编辑使用云龙本次写入回执的 `before` 和 `changed`，需求文档定版复用黄区确认快照。历史不会随黄区到红区交接。同一项目的 `ir list --all` 可返回多个需求域，目录保留每条 IR 自己的需求域。评论使用独立的 `requirementComments.list`、`requirementComments.add` 和 `requirementComments.delete`；服务端按当前页快照校验项目与 IR 归属并取得该 IR 的需求域，再调用云龙。评论列表按云龙返回顺序投影，缺少有效 ID 的条目以 `id: null` 返回。评论新增和删除只由用户显式操作发起。

`requirementComments.addDocumentPart` 每次提交一条文档分段评论。请求携带目标、已定版版本、批次标识与分条序号，不接受浏览器提供的任意正文。服务端用对应定版快照重建分段，每条含标识最多 10,000 个 UTF-16 代码单元。成功返回该条的 `AIReqRequirementComment`，写入和回执语义与普通评论相同。服务端只在黄区处理：先按当前页目录核验 IR 归属并取得需求域，再检查调用者为目标项目的开发成员或内置管理员。仅有测试角色不授权该操作。

`allowlist.read`、`allowlist.import` 和 `allowlist.export` 仅可由内置管理员调用。导入接收 XLSX 字节、替换标志和当前名单版本，提交完整名单后断开不再准入的连接。人员下拉通过 `directory.searchPeople` 按关键词查询最多 30 条在册身份及姓名。

`requirementComments.add` 的业务错误仅在服务端确认该次未写入时带 `retryable: true`。缺失或未知的写入回执只能通过读到对应评论来确认写入，不能用空回读证明未写入。

`requirements.editableFields` 使用云龙 `ir fields` 的 `data.fields` 投影可编辑系统字段，把 `current` 转为业务接口的 `value`，并校验 `business_no` 和 `domain.id`。浏览器在表格行进入视口后按 IR 读取可编辑字段，单个连接最多并行四次元数据读取。`requirements.editField` 接受 IR 目标和 `{field, value, format, expected}`，只允许黄区写入已绑定页面目录内的 IR。读取可编辑字段和提交编辑都要求目标项目的开发或测试角色，内置管理员可执行。服务端同一时刻只接纳该 IR 的一次编辑，回读元数据验证字段和当前值。当前值仍等于 `expected` 时，进展使用 `ir update --process` 单独提交，其他字段按格式使用 `--field` 或 `--field-json`。返回 `{status, detail, target}`，状态为 `confirmed`、`conflict` 或 `unconfirmed`。详情为经定位校验后回读的云龙 IR，换域后目标以 CLI 的新业务号为准。没有可用回读时请求失败。写入结果未知后只读回核对；单人字段的门户回读可用白名单工号匹配「姓名 工号」。页面提交回读快照后刷新工作流投影。

IR 编辑器优先展示选择型控件。健康状态、开发跟踪状态、网络安全标识、所属领域使用可用的枚举，写入使用云龙字段元数据的值。缺少确认的枚举选项时显示当前值及不可用提示。分解与代码开发始终使用布尔选择。PI 和迭代从当前项目、需求空间内全部已同步 IR 补齐；PI 按 ID 去重并显示名称，迭代以当前 PI 关联，PI 保存回读后迭代使用新范围。需求空间用可搜索选择。微服务提供可信选项时使用可搜索选择，字段元数据确认数组类型时可多选。日期用日期控件，描述用保留原稿的富文本编辑器。保存、冲突、回读及权限仍由原字段流程负责。桌面浏览器验收覆盖无选项状态、PI 与迭代联动、日期和枚举保存。

AIReq 工作区 `kind` 仅为 `proposal`（已登记项目）或 `unavailable`。切换对象需匹配新目标的读取结果；对象未就绪不借前一个对象的工作区。历史文档通过工作流的已确认快照读取。AIReq 不自建原生 UI 状态或输入预测帧；现用原生会话仍走 Protocol v4。

工作流读取失败通过 RPC 拒绝返回，`view` 不含通用 `error` 字段。工作区和单份材料的错误仍随各自的投影返回。

项目和 IR 来自云龙；`view.releases` 按各项目快照内的 `pi` 分组，名称取 `piName`，不提供独立 Release 录入。每项提供 `id`、`projectId`、`title`、`createdAt` 和统计字段。`view.projectRequirementCounts` 按项目 ID 提供相同的统计字段，项目级别包含未分配 Release 的 IR。`requirementCount` 是总数，`completedRequirementCount` 统计云龙状态为「完成」的 IR，`confirmedRequirementCount` 统计至少有过一次正式需求正文定版的 IR，每个 IR 只计一次。详情、材料与会话按查询项目返回。项目 IR 的可选 `irDocument` 提供正式需求文档的正文保存时间、版本号和最近有正式 IR 正文的确认版本。两区需求正文路径均为 `docs/areq/<ir-id>/requirements.md`。正文内容变化才更新时间，同版草稿连续保存也可更新。红区只接纳有定版依据的正文与对应版本信息，不拿草稿保存时间代替定版来源。

项目摘要只含 `id`、`name`、`revision`、`defaultBranch` 和可选的 `repositoryUrl`、`workDirectory`、`domains`。黄区按项目提供需求域的编号与可用名称，包含暂无 IR 的需求域，不把新建入口限制在已有需求的项目。`workDirectory` 是共享文档链接的配置路径，和浏览器使用的逻辑工作区不同；内部存储元数据不下发。命令回执返回实际操作者工号 `actorEmployeeId`，不下发身份对象或 `clientId`；幂等记录不作为工作流历史下发。`readWorkflow.view.requirements` 返回当前项目的全部需求，包含可用的云龙进展 `process` 和人员字段 `delivererOwner`（当前责任人）、`owner`（需求提出人）、`seId`（设计责任人）、`de`（开发责任人）、`te`（测试责任人），不含录入来源或重复的文件清单，当前文件统一从 `view.materials` 读取。可选 `cloudFields` 携带当前快照中用于额外列表列的云龙字段，按共享白名单投影为字符串、数字、布尔值或字符串数组。数组保留各选项用于多选筛选，其他复合值转换为可读字符串。列配置继续使用原有列键，`release`、`date` 和 `process` 的页面文案为「PI」「创建时间」和「进展」。

`view.projectRoleMembers` 包含全部项目的角色成员记录，每行含 `projectId`、`employeeId` 和 `role`；角色页按所选项目过滤。`view.roleAdministrator` 来自当前连接身份。

`view.materials` 提供当前文件。每条需求的 `documentVersion` 包含当前版本号和可选确认记录。已确认的早期版本通过 `documentHistory` 提供完整材料、SR 清单和确认记录。`documentReviews` 提供按需评审状态、报告、评审角色、版本号和快照是否过时。

`onDidChange` 发送 `presence(snapshot)`、`workflow`或 `prompts`，不携带通用顶层元数据。收到 `workflow` 或 `prompts` 时，浏览器重读 bootstrap 并通知工作流订阅方刷新。连接恢复通过重读取得当前事实。

`readPresence` 和 `presence` 事件复用 `{ revision, rows }` 快照。在线人数由前端按 `rows[].employeeId` 去重计算，不随快照重复下发。

### Requirement: 4. AIReq 操作登记

服务端 SHALL 按登记的参数、目标和权限执行操作。

#### Scenario: 私有技能会话

- **WHEN** 旧客户端尝试打开技能制作会话
- **THEN** 拒绝该退役操作；已发布技能仍可从会话中调用。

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
| requirementComments.addDocumentPart | `[{projectId,irId},{version,batchId,part}]` | `AIReqRequirementComment` |
| requirements.create | `[{projectId,domainId,title,operationId}]` | 已确认的云龙编号或待核对状态 |
| requirements.delete | `[{projectId,irId,operationId}]` | `confirmed` 确认删除、`absent` 仅核实目录无目标，或 `pending` 待核对 |
| documents.restore | `[{projectId,irId,version,path,expected,operationId}]` | 成功返回 `null`，失败拒绝 |
| requirementComments.delete          | `[{projectId,irId},commentId]`                                                         | `null`                                    |
| validateDocumentVersion             | `[{projectId,irId}]`                                                                   | `AIReqDocumentValidation`                 |
| command                             | `[action,{projectId?,irId?},expectedRevision]`                                         | `AIReqWorkflowResult`                     |
| retryMaterial                       | `[{projectId,releaseId,irId,path,sha256}]`                                             | `boolean`                                 |
| retrySession                        | `[workflowTarget,sessionId]`                                                           | `null`                                    |
| clearDiscussionHistory              | `[workflowTarget,sessionId,logEpoch,seq]`                                              | `null`                                    |
| projects.saveRepository             | `[{projectId,repositoryUrl,defaultBranch,workDirectory,expectedRevision,operationId}]` | `null`                                    |
| prompts.save                        | `[value,expectedRevision]`                                                             | `null`                                    |

关键输入语义：

- `retryMaterial` 在文件或目录读取故障没有摘要时允许 `sha256` 为空字符串，仅用于核对该故障和重读，不跳过归属、路径或已有摘要校验。

- `retrySession` 使用当前页绑定的云龙目录和当前本地工作流，按与 `readWorkflow` 相同的规则解析 `AIReqWorkflowTarget`，只恢复该目标绑定的已有原生会话。`sessionId` 必须精确匹配，不匹配、目标不可用或会话不存在时拒绝，不绕过页面目录、不创建替代会话、不修改材料或重放输入。
- `projects.saveRepository` 只更新当前页快照中已登记且仍有效的云龙项目；`projectId`、`repositoryUrl`、`defaultBranch`、`workDirectory`、`expectedRevision`、`operationId` 均必填，不接受 `name` 或其他额外字段，也不能创建或重命名项目。仓库地址与默认分支用于只读代码访问。黄区页面保存工作目录时将两个仓库字段都传空字符串，服务端保留已有仓库值；黄区拒绝提交非空仓库值。红区保存要求两项有效。文档存储及归档独立于代码配置。
- 项目配置写入前按工号核实本项目开发或内置管理员身份；准入成员可读取项目配置，不因能编辑团队指令获得项目配置写权限。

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

项目和 Release 不能在工作台创建。IR 增删通过独立云龙操作执行，不接受绕过云龙的本地增删命令。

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

黄区保存工作目录不登记红区正文投递，也不迁移或删除既有记录；只有已定版的需求正文通过手动或自动全量交接送往红区。红区首次配置或切换实际工作目录时，在同一保存事务中登记已接纳正文的投递；成功写入后才移除对应待投递项，失败保留供重试。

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

**拒绝、文件与设置的适用规则与边界**

未知 path/action、额外封闭字段、非法 tuple／身份／归属／版本在 owner 执行前拒绝；不返回占位成功。请求失败通过原 RPC 的 Promise 错误语义返回，不走 `onDidChange`，不新增统一结果 envelope，也不依赖 Error 自定义属性必定跨 RPC 保留。只有显式安全业务说明对用户保留，未知异常留服务端诊断，不下发内部堆栈。

`retryMaterial` 仅重试当前文件，目标、路径和内容摘要必须匹配当前材料。历史正文由所选的已确认版本提供。

`validateDocumentVersion` 按项目与 IR 读取实际文件并校验开发或测试权限，返回检查范围、版本号、文件清单、问题及不透明 `snapshot`。`confirmDocumentVersion` 重新读取文件比对该标识，只有匹配且检查通过才把这批文件存为定版快照。读取、预检及失败结果不写项目材料，也不存草稿材料。

Web 文件接口只接收一个请求对象；搜索、读取属性、批量存在检查、媒体预览和分段读取均在访问文件前拒绝额外实参或对象字段。分段读取的请求对象只包含 `path`、`offset` 和 `length`。

服务仅向文件接口提供本区数据目录中 `files/` 下的共享文件和已发布的共享／项目 Skill 文件。文件搜索与直接读取使用相同的路径边界。Web 设置在补丁验证通过后写入本区 SQLite，重启继续使用已保存值。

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

严格 patch 全部验证后一次合并，partial 不补默认，混合非法输入原子失败。语言沿 locale/localePreference，外观沿正式 theme 与 12—20 整数字号 uiFontSizePx。该服务不改变浏览器本地 store owner，也不自动发送广播。`state:theme` 只同步会话内外观。当前页面已有主动选择时，该选择优先于广播。AIReq 新页面固定从钴蓝日间主题启动。AIReq 顶栏主题按钮与外观设置共用同一主题状态，只接受钴蓝日间或动效主题。工作台也只接收这两种主题的广播。

Web 的 `broadcast.send` 只接收一个含 `channel` 和 `payload` 的对象，事件 `broadcast.onMessage` 返回同一形状。额外实参、`sourceWindowId` 及其他额外字段在广播前拒绝，不产生事件。来源由服务端按连接确定，不向接收端下发；发送连接不接收自己的广播。

参数版本、幂等和事件时序见[连接身份](../aireq-connection-identity/spec.md)，不得为表中没有版本／操作标识的接口添加虚构保证。
