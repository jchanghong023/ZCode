## Context
TUI 临时选择调用当前 AgentSession.setModelTemporary，不能仅更新下一轮的启动参数。
## Goals / Non-Goals
沿用会话配置和现有默认档位算法，不修改全局配置或创建客户端待执行队列。
## Decisions

```mermaid
sequenceDiagram
  participant A as 安卓
  participant S as 原生会话服务
  participant O as 当前 OMP 会话
  A->>S: 提交选择和会话版本
  S->>S: 校验归属、版本和模型目录
  S->>O: 临时切换主模型或替换会话角色覆盖
  O-->>S: 返回操作结果
  S->>S: 成功后提交会话配置
  S-->>A: 配置变更与回执
  Note over O: 已发请求继续，后续请求读取新设置
```

启动时等当前会话就绪；并发配置写入串行校验，拒绝陈旧版本。运行中的用量通知不撤销已接受的修改。
## Risks / Trade-offs
SDK 与持久化无法跨系统原子提交；失败明确返回，不重放。已发出的请求不重启。
