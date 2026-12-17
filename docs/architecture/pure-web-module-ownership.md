# AIReq 模块与依赖检查

Web 入口负责浏览器装配、界面交互和平台操作。client／rpc 负责连接与传输，services／shared 提供公开契约、协议和共享规则，server 承载 AIReq 业务服务及 OMP SDK 适配。具体公开入口、依赖方向和分层以[模块登记](../../architecture-policy.yaml)及各包 manifest 为准。

## 状态与职责

| 模块           | 持有的状态和职责                                                                            |
| -------------- | ------------------------------------------------------------------------------------------- |
| Web 前端       | 当前项目和 Release、页面与浏览历史、右侧标签、未发送草稿。SR 选择只定位文档，不发给工作流。 |
| Web Agent 聊天 | `/chat` 独立入口、最近列表、会话选择和草稿。通过 ZCode 原生显示层和独立 Agent 通道装配      |
| AIReq 工作流   | 项目、Release、IR、SR、材料、文档版本和评审。每个 IR 持有本区可用的 Agent 会话引用。        |
| 原生会话服务   | 用户意图转发、消息与附件投影、订阅、水位及回执；不作 Agent 运行裁决。                       |
| OMP SDK        | Agent 会话及执行事实、工具清单和实现、模型与工作模式、执行权限与限制、审批与恢复。          |

列表、文档区和项目统计来自同一工作流投影。

UI 选择、会话目标绑定、分配关联和连接水位用于正确展示、路由及重订阅，不是 Agent 权限或恢复策略。Agent 运行状态和错误以 SDK 返回为准；Web 与宿主不独立判定工具可用性、权限、限制、审批或运行恢复。工作流负责 AIReq 材料和业务规则，不据此改写 Agent 运行能力。

文件交付是普通聊天的工具扩展：宿主只在个人 Chat 和自由讨论的根会话通过 OMP SDK 注册 `publish_file` 和交付指令；需求、方案和评审不加载该工具。OMP 仍负责工具执行、权限和审批。原生会话服务保存本区副本并管理会话归属，按原生工具结果投影文件名、大小和发布标识；Web 不读服务器路径，由平台通过现有 HTTP 接口下载。

工作流校验原生执行的项目、需求和会话，再接纳材料变更。普通命令以工作流修订号做 CAS；定版使用预检返回的版本与文件快照，核对后按当前规则复核；评审直接捕获接纳时最新已保存材料，只返回意见。确认历史与读取权限见[需求共创](../../openspec/specs/aireq-proposals/spec.md)。

```mermaid
flowchart LR
  UI[Web 前端] -->|业务操作| W[AIReq 工作流]
  UI -->|用户输入和操作意图| N[原生会话服务]
  N -->|转交意图| O[OMP SDK]
  O -->|会话产物、状态和错误| N
  N -->|展示投影| UI
  N -->|材料和执行结果| W
  W -->|按需评审和对话结果| N
  W -->|提交后通知重读| UI
```

黄区和红区可[分别启动](../../README.md#开发与产品入口)，使用同一后端实现、真实 OMP SDK 与[发布边界](../../openspec/specs/aireq-contract-design/spec.md#requirement-发布边界)规定的公开契约。

VidaiMock 和可选的离线云龙 CLI 仅替代各自的外部依赖，不承载应用业务或会话状态。

`web-agent-chat` 与 `aireq-ui` 管理各自的 UI 装配。独立聊天通过[公开入口](../../packages/ui/package.json)使用 ZCode 通用会话部件，其运行行为见[聊天规格](../../openspec/specs/web-agent-chat/spec.md)。

## 检查范围

- 浏览器依赖检查覆盖策略中的浏览器源码目录和包入口，检查 Node 内置模块、原生包、服务端专属入口和服务端源码范围。`@zcode/server` 导出 HTTP 服务实现，不是浏览器契约；浏览器代码不得直接或经再导出、相对路径进入 `packages/server/src` 的服务实现，即使目标文件不依赖 Node。类型也从 `@zcode/services` 或 `@zcode/shared` 的公开契约取得。
- 包入口检查核对 workspace 的 `exports`、`imports` 和资源路径。策略引用的根与入口也必须存在。
- 受管模块按登记检查跨模块导入、允许依赖、层级、循环和文件规模。模块以 `module.ts` 声明依赖，策略中的 `publicEntrypoints` 指向实际接口文件，`CONTRACT.md` 记录约束。

## 命令

| 场景                         | 仓库根命令                                             |
| ---------------------------- | ------------------------------------------------------ |
| 定位一个模块的入口和依赖     | `bun run architecture:context aireq-ui`                |
| 检查当前变更及受影响的依赖方 | `bun run architecture:check --changed`                 |
| 对指定提交比较               | `bun run architecture:check --changed --base <commit>` |
| 策略或检查器变更             | `bun run architecture:check`                           |

上下文命令默认列出相关文件路径。需要连同直接依赖的契约正文一起查看时加 `--full`。

新增受管模块时，在 `architecture-policy.yaml` 登记模块目录、依赖和公开入口，同步模块的 `module.ts` 与 `CONTRACT.md`，再运行全量检查。检查发现违规时返回非零退出码。

增量模式从 Git 取得本地差异和未跟踪文件。比较基线依次取 `--base`、`ARCHITECTURE_BASE`、CI 提供的提交、上游或默认分支的共同祖先，最后回退到 `HEAD`。浏览器边界与包入口仍全量检查。新增文件按当前目录和依赖关系接受检查。删除或移走受管模块最后一份 `module.ts` 或 `CONTRACT.md` 时，增量检查在原文件路径报告缺失。业务验证见[前端 UT 与后端 ST](../testing/unit-test-quality.md)。
