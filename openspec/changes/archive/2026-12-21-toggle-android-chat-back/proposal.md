# Proposal

## Why

安卓聊天主界面未消费系统返回时，原生层可能直接退出。用户需要用系统返回在聊天和项目栏间往返。

## What Changes

- 普通左滑不返回；保留聊天区右滑打开项目栏。
- 系统返回先关闭最上层，否则双向切换，保留当前会话和草稿。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `web-agent-chat`：调整安卓主界面的返回顺序和手势边界。

## Impact

仅涉及安卓聊天导航和模拟器验收，不改变浏览器导航、服务端或协议。
