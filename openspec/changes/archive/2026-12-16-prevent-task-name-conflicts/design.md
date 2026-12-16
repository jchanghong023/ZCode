# Design

## Context

当前 SDK 的 AgentOutputManager 只扫描当前日志目录。Task 直接分配名称，执行器 reserveLaunch 却拒绝其他代际仍持有的标识。不能使用 parentTaskPrefix：它会让 SDK 将主会话当成子会话。

## Goals / Non-Goals

只协调当前服务的分配，不删除、抢占或改名旧 Agent，不复制任务、不重放执行。不改 TUI、SDK 归档或缓存。

## Decisions

在父会话存活期间，对其独立输出管理器的分配方法做实例级协调。调用原生分配器取得候选，再同步检查同一 SDK 注册表与尚未释放的本地分配。冲突时只换候选。会话结束时清除本地占位；原生注册表仍独立决定实际占用。父会话原生行拥有失败事实，名册只读投影，界面只负责选择及文案。

~~~mermaid
sequenceDiagram
  participant P as 父会话
  participant A as OMP 分配器
  participant R as 同进程登记
  participant V as 子对话视图
  P->>A: 请求任务名称
  A->>R: 检查候选并占位
  R-->>A: 若冲突，用原生规则分配下一个
  A-->>P: 唯一标识，原生启动一次
  P->>V: 按调用和分配投影状态与安全原因
  P->>R: 释放本会话占位
~~~

仅依据失败结果或有结构化任务配对的后台交付辨认原因；不展示错误原文。历史投影版本升级保留同日志用量。重复、歧义和迟到结果不改变其他任务。断线和读取错误仍使用原反馈。

## Risks / Trade-offs

独立进程和外部 SDK 启动不受本地协调控制，仍可能被原生拒绝；如实报告，不自动重试。SDK 升级时用真实会话验证分配器入口。
