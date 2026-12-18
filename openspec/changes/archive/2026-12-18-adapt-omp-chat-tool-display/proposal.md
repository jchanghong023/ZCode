## Why

OMP 的 Eval 记录没有代码和输出，通用失败原因无法定位问题，委派卡与实际执行者难以对应。

## What Changes

保留布局，按工具展示操作、目标、结果和失败原因；统一实时、重开和子会话记录。

## Capabilities

### Modified Capabilities
- web-agent-chat: 个人聊天和 TUI 历史展示工具事实。
- aireq-conversation: 各业务讨论与子对话共用安全展示规则。

## Impact

原生会话投影、工具卡和桌面浏览器验收，不改变执行与权限。
