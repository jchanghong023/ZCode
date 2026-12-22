# Spec Delta

## MODIFIED Requirements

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

