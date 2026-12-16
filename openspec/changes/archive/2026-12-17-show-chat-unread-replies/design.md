# Design

## Context

运行结束可能是成功、失败或停止；仅比较两次列表还会漏掉快速回复。安卓传输已用单个回合监听处理原生提醒，不能为列表逐项占用。

## Goals / Non-Goals

只记录页面在线期间收到的完成事实，不回放历史、不同步阅读状态。

## Decisions

复用 onDynamicRecentChatSessionsChanged。成功提交后携带 completedSessionId，其他变更仍为空。只用原有列表重读确定运行状态和排序；页面用会话标识集合独立记录未读，不受筛选影响。

```mermaid
sequenceDiagram
  participant S as 会话服务
  participant P as 个人聊天页面
  participant L as 最近会话
  S->>P: 提交后通知列表变化，正常完成附会话标识
  P->>P: 非当前会话加入未读，打开时移除
  P->>L: 运行中优先，其次未阅读，再显示时间
```

## Risks / Trade-offs

离线期间不补记。旧通知没有完成标识时只刷新列表，不误报。
