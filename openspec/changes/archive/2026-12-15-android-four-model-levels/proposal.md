## Why

安卓的模型选择分散，用户无法看到继承后实际模型和思考强度。

## What Changes

仅安卓合并聊天框入口，并在设置页提供共享的四级模型选择。默认配置写入 OMP；临时覆盖限会话。点选立即生效。

## Capabilities

### Modified Capabilities

- web-agent-chat: 安卓四级默认值与当前会话操作。
- aireq-conversation: 明确独立双入口规则的安卓例外。

## Impact

安卓宿主、个人 Chat 客户端和服务、v4 会话投影和 OMP SDK。浏览器与 AIReq 保留原入口。
