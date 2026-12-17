## 基本规则

- 判断当前实现以源码、`package.json` 与 `architecture-policy.yaml` 为准。现行文档只描述当前系统，不追加历史补丁、计划流水或相互覆盖的版本，不保留失效命令和文件引用。
- 未明确授权修改时先只读调查，区分源码事实、运行证据与假设。保留无关本地改动，不恢复不在当前产品内的模块。
- 不自动执行远端新鲜度检查或 `git fetch/pull/merge/rebase`。只有用户明确要求才同步远端。

## OpenSpec 需求管理

- [主规格](openspec/specs/)是现行需求的唯一来源。`openspec/changes/<变更名>/` 记录拟议变更，不代表功能已实现；归档记录仅用于追溯。
- 优先使用内置 OpenSpec 工具。仅在没有内置工具时使用系统已安装的 OpenSpec CLI；两者都没有时才安装 CLI。校验失败或项目配置错误不属于工具缺失，不切换工具绕过错误。
- 新增功能、改变产品行为或修改公开接口契约时，先查找并复用对应变更，没有再创建。实现前完成 `proposal.md`、增量规格 `specs/<能力>/spec.md` 和 `tasks.md`，按需编写 `design.md`。明确产品规则、状态所有者、接口和验收场景，不提前改写主规格。
- 修复实现与现行规格不符的 Bug、不改变行为和公开契约的重构、文档纠错或排版、单纯补充测试，无需创建变更。若同时改变需求或公开契约，仍按变更流程处理。
- 实施时按实际进度更新 `tasks.md`。中断后先读取已有变更、任务进度和相关主规格，对照当前实现与验证结果继续，不重复建单。
- 验收以主规格应用本次增量后的要求为准。任务勾选和规格校验不代替实际验收。任务完成、变更严格校验及相关验收均通过后，将增量合入主规格并归档变更，再严格校验受影响的主规格。

## 当前系统

AIReq 仅支持电脑浏览器；UI 验证使用桌面尺寸。按任务从[文档索引](docs/README.md)选读对应规格。产品入口及支持范围见[系统范围](docs/README.md#系统范围)。

## 产品与接口边界

- `bun run prod` 使用 `profile: glm` 的启动配置时，必须保留原有本地会话兼容行为：默认监听所有网卡（`0.0.0.0`）；黄区 `/chat` 必须能列出、打开并续写同一运行用户的原有 OMP TUI 会话。不准按监听地址、访问地址或代理设置隐藏这份历史，也不准要求用户改用回环监听。红区和 AIReq 的既有隔离保持不变。

- 前端与公开接口遵守 [发布边界](openspec/specs/aireq-contract-design/spec.md#requirement-发布边界)。不得引入测试夹具、调试面板、故障注入、固定回复、占位成功或按后端类型分支的运行时代码。
- 不保留模拟 Agent 执行。前端转交业务意图并显示事实；测试通过真实 OMP SDK 连接独立模型替身，仅按场景接入独立的离线云龙。生产诊断与“测试验收”业务不属于测试专用代码。
- 后端替换只更换服务端实现及必要部署配置，不改前端源码／文案／产物、SDK、传输、descriptor、DTO 或 schema，不加适配层或后端专用前端包。
- 保留已有通用控件与图标、`components/ui` 全部内容和已有 `mobile-ui`，即使未引用也不得仅据未使用报告删除。兼容资产不等于手机支持。
- 不恢复当前范围外的产品入口。未经明确要求，不与上游快照或 `base` 做源码／截图对比；不在主工作树切换到旧实现分支。

## 工具链与命令

JavaScript／TypeScript 只用 `mise.toml` 固定的 Bun。`node:*` 与 `@types/node` 是兼容 API／类型，不要求 Node.js。依赖管理使用 `bun x --bun --package pnpm@10.33.2 pnpm <命令>`，不调用系统 pnpm／Corepack shim，不以 `bun install` 替代。

启动与构建见[快速开始](README.md)，依赖诊断和清理见[依赖与清理](README.md#依赖与清理)。自动化测试分为前端 UT、浏览器 E2E 和后端 ST，见[测试说明](docs/testing/unit-test-quality.md)。

需要 OMP SDK 时，优先使用显式 `OMP_SDK_ZIP`，未指定时使用 [README 的当前平台默认本地 ZIP](README.md#开发与产品入口)。仅在选定的本地文件不存在时，从 [OMP SDK 发行页](https://cnb.cool/jchanghong/bin/-/releases) 下载符合本机平台、架构及任务要求的 SDK ZIP；不得使用源码归档、OMP 可执行文件或其他来源的 ZIP。按发布方给出的 SHA-256 核验归档后使用下载后的本地路径。已有本地归档不兼容或摘要不符时报告问题，不将其视为缺失而改用其他版本；发行页无匹配附件或无可核验摘要时也报告，不静默降级。

## 模块与接入

- 跨包使用公开入口。调整模块依赖、公开契约或状态归属时，按需查阅 [AIReq 架构审查](.agents/skills/architecture-governance/SKILL.md)。
- 修改 UI 前读 `DESIGN.md`；领域词汇见 `CONTEXT.md`。组件通过 hooks 访问服务，平台操作使用 `IPlatformService`，不直接调用 `window.zcode`。

## 状态与协议

- 业务事实归 `AIReqService/workflow`；原生会话行、附件、队列、订阅和水位归 `SessionRuntime/NativeZCodeAgentService`。避免重复 owner、多条写路径或用超时掩盖同步问题。
- 服务通过现行 interface／descriptor 注册；UI 新消费方法必须提供同形状服务端实现，不能给 UI 加 mock 分支。
- v4 帧复用 `packages/shared/src/zcode-protocol-v4` 的严格 zod schema，发射前校验，`subscriptionId`／`seq`／`logEpoch` 不可伪造。协议变更同批更新契约、服务和消费者。
- 身份 key 为 `workspaceIdentity?.trim() || workspacePath`；身份隔离与展示路径不可混用。
- 写操作校验并提交后再通知；重连只恢复订阅及重读，不自动重放写操作。明确事件顺序、版本、幂等和迟到结果边界。
- 项目代码源配置和共享文档归业务工作流；实际 Agent 执行归 OMP SDK。未支持能力明确失败，不能空成功。底层目录读取仅只读名称／类型，不构成业务目录入口；系统信息返回安全投影。

## 验证与交付

- 按实际影响选择最小充分验证。UI 行为必须在真实电脑浏览器验证；未执行或受环境限制时如实说明，不用静态检查代替运行证据。
- 前端功能验收使用 `bun run test:e2e`，无需手动打开浏览器。每条非视觉前端验收场景都须对应有消费者可观察断言的 E2E 用例；新增或修改规则时同步维护用例。只有验收范围内的场景全部覆盖并通过，才可判定该范围满足需求；未覆盖、跳过或阻塞不算通过。布局、样式、动效等视觉效果按需人工检查。
- 浏览器 E2E 只连接隔离的后端；`/chat` 使用真实 OMP SDK，VidaiMock 按功能和回合返回模型模板，不替换前端请求、聊天服务、工具执行或子代理。环境与当前覆盖范围见[无头浏览器 E2E](docs/testing/unit-test-quality.md#无头浏览器-e2e)。
- 后端测试与验收凡需调用模型，一律使用隔离的 OMP 配置连接本地 VidaiMock；不使用真实模型或凭据，模拟服务不可用时报告阻塞，不回退真实端点。接入说明见[不调用真实模型的后端联调](docs/testing/unit-test-quality.md#不调用真实模型的后端联调)。
- 代码变更收口一次 `bun run typecheck`、`bun run lint`、`bun run architecture:check --changed`；文档修改只核验相关事实、命令、链接与格式。已有结果仍适用时不重复检查。
- React 组件／hooks 改动必须复核 Hooks Lint，包括缺失、多余和不稳定依赖及调用位置；忽略文件按 [Hooks 检查说明](docs/testing/unit-test-quality.md#react-hooks-检查) 专项检查，不禁用规则或机械补整个对象依赖。
- 不新增占位测试、永久验收 harness、产品调试接口或 window 夹具。测试编写须基于明确需求与消费者可观察行为；没有测试不等于通过。
- 修复 bug 用中文注释说明原因和依据；设计缺陷先对齐，不堆叠兜底。状态／时序方案用图表达 owner 和事件顺序。
- PR／交付说明包含真实背景、行为变化、根因证据与实际验证，不根据模块或时间接近推断归因，不把文档规则当已完成证据。
- Zustand 广播字段防回环，局部草稿不冒充服务端事实；含 JSX 的 hooks 使用 `.tsx`。

## 日志

UI 使用 `packages/ui/src/logger.ts`，服务使用 `createServiceLogger(scope)`，不直接 `console.log`。高频协议／chunk 用 debug，生命周期用 info，可恢复异常用 warn，不可恢复错误用 error。日志、示例和提交不包含凭据、真实用户数据或内部服务地址。
