## Why

安卓手机用户要在紧凑的最近列表中辨认最后工作时间，横屏也希望沿用单栏操作。现有列表只给出排序，宽度达到桌面断点时切换双栏。

## What Changes

- 安卓 App 横竖屏均使用手机单栏，精修输入、阅读、工具、Markdown、侧栏、弹层、键盘和深浅色；保留全部入口与操作。
- 最近会话增加排序所用的 lastActivityAt 毫秒时间，仅安卓展示，运行中优先。不增加分组和请求。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- web-agent-chat: 最近会话投影与安卓手机显示。

## Impact

原生会话服务、公开最近列表条目、个人聊天组件、Android WebView 和相关测试。旧客户端忽略增量字段，旧服务端缺值时不显示时间。浏览器布局及 AIReq 不变。
