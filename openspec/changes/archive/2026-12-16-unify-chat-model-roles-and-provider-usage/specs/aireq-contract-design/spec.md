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

## ADDED Requirements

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
