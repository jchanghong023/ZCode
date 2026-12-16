# Proposal

## Why

个人聊天按项目分组，查找刚更新过的会话需要逐组浏览。用户需要一键隐藏较早的会话。

## What Changes

- 在项目列表底部增加「近 2 小时」筛选按钮，手机上与「提供商额度」同排对齐。
- 开启后只显示最近两小时更新过的会话，隐藏空项目；再次点击恢复原列表。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `web-agent-chat`：个人聊天最近会话支持按更新时间筛选。

## Impact

仅影响个人聊天侧栏和对应浏览器验收。不改变历史读取、服务接口、会话选择或草稿。
