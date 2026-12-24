# Tasks

## 1. 配置契约

- [x] 1.1 从 `aireq.yaml` schema 删除 `transferTool`、`transferLog`，让残留字段按未知字段拒绝启动。
- [x] 1.2 删除部署模型、运行值投影与管理界面中的工具、日志路径字段，保留正式云龙设置。

## 2. 传输通道

- [x] 2.1 新增 GreeneTransClient 固定标准位置解析，公司黄区直接使用该程序与日志，家庭模式不接入。
- [x] 2.2 工具缺失、平台不支持时发送明确失败并给出原因，不退化为本地目录投递。

## 3. 诊断

- [x] 3.1 `doctor` 按固定标准位置检查交接工具与日志，不读取已删除的配置字段。

## 4. 文档与测试

- [x] 4.1 更新 README、示例配置、架构与 GreeneTrans 文档、NOTICE 和产品决策，移除路径配置说明。
- [x] 4.2 更新部署配置与发送失败用例，覆盖残留字段被拒绝和固定安装位置行为。

## 5. 验证

- [x] 5.1 运行 `bun run typecheck`、`bun run lint`、`bun run architecture:check --changed` 与 `bun run test:ut`。
