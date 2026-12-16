# Proposal

## Why

用户切换聊天后，需要知道哪些会话已经回复但还没打开。

## What Changes

最近会话在运行标记的位置显示「未阅读」。只在本页记录，打开清除，刷新重置。

## Capabilities

### Modified Capabilities

- web-agent-chat：新增本页未阅读状态，调整安卓时间显示优先级。

## Impact

现有最近会话变更通知在成功完成时附带会话标识。无需新增接口、已读写入或持久化。
