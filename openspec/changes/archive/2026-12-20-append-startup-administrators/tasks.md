## 1. 实现

- [x] 1.1 增加 `appendAdmins` 启动配置校验与进程内管理员来源，开发、生产及离线入口统一接入。
- [x] 1.2 统一服务端准入、角色权限与前端管理员投影。
- [x] 1.3 更新用法与当前契约说明。

## 2. 验证与收口

- [x] 2.1 验证配置列表格式、重复账号、内置管理员保留及移除追加名单后重启撤销权限。
- [x] 2.2 浏览器验收配置追加管理员的白名单管理、项目角色管理与全项目权限，普通账号继续受限。
- [x] 2.3 执行类型、Lint、相关架构检查和变更严格校验，复跑隔离管理员 E2E；核对启动配置契约、其余未归档增量的覆盖风险及场景完整性。

## 验证记录

- `bun run test:e2e test/e2e/aireq-startup-administrators.spec.ts --project=desktop --output=.tmp/append-admin-e2e`：1 项通过（35.1 秒）。隔离黄区、红区和 OMP Chat 实例使用动态端口、独立数据根与本地 VidaiMock，覆盖 `appendAdmins` 管理员管理白名单和项目角色、拥有全项目权限，以及普通账号和未配置该列表的另一实例继续受限；未触碰已部署服务、真实账号或模型凭据。
- `bun run typecheck`：通过。`bun run lint`：0 错误，`packages/rpc/src/foundation.ts:242` 为既有 no-this-alias 警告。`bun run architecture:check --changed`：通过，0 违规。`openspec validate append-startup-administrators --strict`：通过。
- 覆盖检查：`unify-aireq-startup-config` 含有同名 `aireq-connection-identity/启动追加管理员` 条款，`appendAdmins` 的 YAML 配置语义同源；`split-aireq-and-omp-chat` 的设计验收索引将本变更列为该条款归属，并引用其 `appendAdmins` 文件形状，但没有独立同名增量块。归档时须按最终主规格合并，避免旧参数或旧管理员来源反向覆盖。

## Workflow follow-up

- 主控获准归档时将本增量合并到 `aireq-connection-identity` 主规格并归档本变更；本变更不直接修改主规格或自行归档。归档前复核与 `unify-aireq-startup-config` 的同名「启动追加管理员」条款，以及 `split-aireq-and-omp-chat` 设计中的验收索引引用，保留当前实现和全部既有场景。
