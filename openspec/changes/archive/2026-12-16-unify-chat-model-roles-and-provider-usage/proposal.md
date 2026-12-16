# Proposal

## Why

个人聊天无法查看供应商剩余额度。安卓的四个中文级别与 OMP 名称不一致，浏览器和 AIReq 又把主模型、角色分开操作，用户无法直接确认各角色实际使用什么模型。

## What Changes

- 个人聊天电脑浏览器、手机浏览器和安卓 App 在项目列表底部固定提供全部已配置供应商的额度查询、分账号展示和手动刷新。
- 三端页头齿轮直接管理所连 OMP 环境的全部内置及已有自定义角色，不另存默认配置，不提供全局恢复按钮。
- **BREAKING** 个人聊天与 AIReq 黄区需求、红区方案主输入器改为单一模型入口，只显示 default、smol、slow、task；移除独立角色入口和批量修改，保留原有其他角色覆盖。
- 普通回复和评审期间均可逐行切换及恢复最新有效配置。显示实际模型，不猜测，不打断在途执行。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `web-agent-chat`：个人额度、全部角色设置和三端会话入口。
- `aireq-conversation`：共用四行交互、执行中修改与验收。
- `aireq-tools-settings`：讨论与评审的角色生效时机。
- `aireq-contract-design`：个人专属读写与会话模型事实的公开边界。

## Impact

涉及个人 Chat、安卓宿主、共用输入器、会话服务、OMP SDK 接入与客户端契约。AIReq 不开放个人额度和全局设置；不改变身份、历史、业务权限、服务器连接、私有 Skill 或子代理展示。子代理实际模型由 show-mobile-subagent-models 独立负责。
