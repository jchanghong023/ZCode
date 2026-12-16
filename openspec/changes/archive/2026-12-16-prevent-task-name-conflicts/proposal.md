# Proposal

## Why

个人 Chat 的 Task 在父会话内分配名称，而启动时检查进程共享的注册表。保留供追问的旧子会话可能占用同名标识，导致另一个父会话尚未开始执行就失败。用户只能看见“对话记录不可用”。

## What Changes

- 分配时避开本服务已占用及并发分配中的名字，让 OMP 用自己的编号规则选出唯一名称，不中断原任务。
- 点开失败项时显示安全原因和下一步。已有记录仍可读，没有明确证据时不猜测。重开历史支持同一规则。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `aireq-conversation`：代理命名隔离及失败反馈。
- `aireq-contract-design`：子代理行与已有名册新增可选失败分类。

## Impact

原生会话、v4 行、名册、个人 Chat 与讨论视图。无需替换 SDK，不改模型、计费、主会话与 TUI 兼容、续聊或重试策略。
