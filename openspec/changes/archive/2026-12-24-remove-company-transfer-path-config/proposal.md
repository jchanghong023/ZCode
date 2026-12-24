# Proposal

## Why

公司黄区的单向传输工具只有一种正式形态：Windows 上固定安装的 GreeneTransClient。现场机器已按标准路径安装，`C:\Program Files (x86)\GreeneTransClient\GreeneTransClientTool.exe` 与 `%APPDATA%\GreeneTrans\log.txt` 可直接调用，但部署配置仍要求人工填写 `transferTool`、`transferLog`。缺填时每次自动交接都失败（现场日志累计 596 次「公司交接工具或日志路径未配置。」），而填写错误只会推迟到发送时才暴露，等于把固定安装事实变成部署负担。

## What Changes

- **BREAKING**：删除 `aireq.yaml` 的 `transferTool`、`transferLog` 字段；公司黄区固定使用 GreeneTransClient 的 Windows 标准安装位置，不再提供工具与日志路径配置。
- 这两个字段出现在配置文件中时按未知字段拒绝启动，不再静默接受。
- 管理界面删除「单向传输程序」「单向传输日志」输入项，保留「正式云龙」等公司黄区既有设置。
- 诊断包继续报告单向传输工具与日志的可用性，改为检查固定标准位置，不读取配置值。
- 非 Windows 的公司环境无法发送：仍明确失败并说明原因，不回退到家庭目录交接。

## Capabilities

### New Capabilities

- `aireq-company-transfer`: 公司黄区单向传输通道的工具位置、发送确认与失败表达。

### Modified Capabilities

（无）

## Impact

- 配置契约：`packages/server/src/production/product-config.ts`、`options.ts`、`managed-service/shared.ts`。
- 传输适配：`packages/server/src/aireq/greene-transfer.ts`（新增固定安装位置解析）、`handoff-sender.ts`、`production/aireq-host.ts`。
- 诊断：`packages/server/src/production/maintenance/diagnostics.ts`。
- 管理界面：`scripts/windows/ManagerWindow.cs`。
- 文档与示例：`README.md`、`aireq.example.yaml`、`docs/architecture/backend-topology.md`、`docs/architecture/greenetrans-client.md`、`NOTICE.md`、`DECISIONS.md`。
- 测试：`test/ut/server-ops/deployment-config.test.ts`、`test/ut/server-exchange/file-exchange.test.ts`。
