# Proposal

## Why

OMP SDK 已能管理团队模式，但个人 Chat 的命令入口拒绝 `/team`。用户需要能在电脑和手机上启动团队任务，换设备后继续同一会话。

## What Changes

- 电脑浏览器、手机浏览器和安卓 App 共用 `/team` 补全、开启、带任务启动、状态展示与退出确认。
- 保护尚未发送的任务，防止重复切换或未经确认停止工作。只对个人主会话开放，不改变普通新会话默认模式。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `web-agent-chat`：个人主会话的团队命令、跨端恢复和安全退出。

## Impact

涉及个人 Chat 命令目录、原生会话服务、OMP SDK 会话生命周期、v4 回执与状态投影、共用输入区和安卓内置资源。保留现有连接和历史隔离，不修改 AIReq 讨论或增加原生安卓命令通道。
