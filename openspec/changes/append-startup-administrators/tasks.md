## 1. 实现

- [x] 1.1 增加启动参数校验与进程内管理员来源，转发开发／生产参数。
- [x] 1.2 统一服务端准入、角色权限与前端管理员投影。
- [x] 1.3 更新用法与当前契约说明。

## 2. 验证与收口

- [x] 2.1 验证参数格式、重复参数、内置管理员保留及无参数重启撤销追加权限。
- [x] 2.2 浏览器验收追加管理员的白名单管理、项目角色管理与全项目权限，普通账号继续受限。
- [ ] 2.3 执行类型、Lint、架构和变更严格校验；通过后合并主规格并归档。

## 验证记录

- `bun run test:ut ...`：56 个文件、367 项通过（根脚本包含整个 UT 目录，因此实际执行完整工程 UT）。
- `bun run typecheck`：通过。
- `bun run lint`：0 错误；`packages/rpc/src/foundation.ts:242` 有既有 no-this-alias 警告，本次未修改该文件。变更的两个 React 组件在根 Lint 范围内，Hooks 检查未报告问题。
- `openspec validate append-startup-administrators --strict`：通过。
- `bun run architecture:check --changed`：阻塞，既有策略登记的 `packages/services/src/session` 不存在。HEAD 已含该登记且目录同样不存在，本次不修改无关治理配置。
- `bun run test:ut:typecheck`：阻塞，未修改的 `test/ut/remote-data-source.test.ts:237` 向 AIReqWorkflowTarget 传入不存在的 srId 字段；HEAD 中同一语句已存在。
- 架构检查尚未通过，按根规则保留本变更待归档，不提前改写主规格。

- 桌面浏览器 E2E：新增「启动追加管理员可管理白名单和项目角色，未配置的另一实例不授予权限」最终通过（19.7 秒）；同时回归的「管理员添加和删除开发成员，普通成员看到本人角色且名单操作只读」（16.4 秒）和「系统白名单导入导出、人员查询和准入使用同一份名单」（31.8 秒）均通过。全部使用隔离数据与真实浏览器／后端，未调用真实模型。
- `bun run prod --help`：包含 `--append-admin <公司账号>`；`git diff --check`：通过。
