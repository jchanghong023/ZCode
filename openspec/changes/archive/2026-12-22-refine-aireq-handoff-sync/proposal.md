# Proposal

## Why

黄区目前每五分钟无条件生成并投递一份完整交接包，即使用户内容没有任何变化。当前数据量下每份约 1.1 MB，包又作为不可变证据保留且没有清理策略，导致 `handoff-outgoing` 持续增长（约 13 MB/小时）；传输工具未配置时，失败重试同样每五分钟落一份新包。定时任务的本意是定期检查一致性，而不是无条件重复发送。

## What Changes

- 服务端仍每五分钟检查一次完整目录，但只有内容与上次已确认交接不同，或上一次发送未确认时，才生成并发送新的交接包；内容未变化的自动检查不再消耗编号、不落盘、不调用传输工具。
- 手动「同步全部项目到红区」保持无条件发送，不因内容未变而跳过。
- 已结束（已确认、失败、未知）的交接包按保留策略清理，仅保留最近 5 份；待确认或待恢复的包不清理。数据库回执保留，用于状态与恢复判断。
- 同步更新产品决策、规格、架构说明和帮助文案中“每五分钟自动全量交接”的表述。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `aireq-proposals`: 黄区到红区的全量同步从“每五分钟无条件发送”改为“每五分钟检查、内容变化或上次未确认时发送”，并增加交接包保留策略。
- `aireq-contract-design`: 自动同步的触发与去重语义随上述规则调整。

## Impact

- `packages/server/src/aireq/handoff-sender.ts`：按 `source` 区分触发方式，记录已确认内容摘要、跳过未变化的自动发送、清理已结束的旧包。
- `packages/server/src/aireq/file-exchange.ts`：提供与交接包一致的稳定内容摘要（不含序号）。
- 测试：`test/ut/server-exchange/file-exchange.test.ts` 增加跳过与保留策略用例；现有手动、失败重试、恢复用例保持通过。
- 文档：`DECISIONS.md`、`docs/README.md`、`docs/architecture/backend-topology.md`、`docs/briefings/business-context-and-usage.md`、`packages/server/src/aireq/CONTRACT.md`、`packages/ui/src/aireq/shell/AIReqWorkflowHelp.tsx`。
