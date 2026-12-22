# Design

## Context

交接发送由 `HandoffQueue` 串行调度：定版提交后 `wake()`、每 5 分钟定时触发，以及开发成员手动 `manual()`。`fileTransfer(store).publish()` 负责分配序号、生成不可变包、写 `handoff-outgoing`、调用公司工具或在家庭模式写入 `exchange`，最后以 `outgoing-receipt:<序号>` 和 `outgoing-status` 记录结果。状态事实全部在黄区 SQLite；红区按包摘要幂等。

## Goals / Non-Goals

**Goals:**

- 自动周期只负责“检查”，内容未变化且上次已确认时不产生任何新包、序号或工具调用。
- 手动发送、失败重试、结果未知核对、恢复闸门和代次语义保持不变。
- 已结束包的文件数量有上界，且不会删掉待恢复或在途包的证据。

**Non-Goals:**

- 不改变交接包格式、红区接收规则或回执字段。
- 不改动 5 分钟周期本身，也不新增用户可见开关。
- 不重试或复用失败包的同一文件；失败周期仍会生成新包，只在数量上受限。

## Decisions

### 内容摘要由包载荷决定，不含序号

`createTransferPackage()` 的 `data` 含 `sequence`，摘要会随序号变化，不能直接用于比较。新增 `transferContentDigest(snapshot)`，与 `createTransferPackage()` 共用同一 `projects` 投影，只对 `projects` 求 `digestValue()`。这样评论剔除、正文与版本元数据的取舍与真实包完全一致。

替代方案：比较序列化后的整包并忽略 `sequence` 字段。需要复制格式知识，容易与包格式漂移，放弃。

### 只在“自动且已确认内容相同”时跳过

`publish()` 依据已有的 `source`（`automatic`／`manual`）区分触发方式，不新增选项。发送前读取 `outgoing-confirmed-digest`：

- 摘要相同且 `hasOutgoingWork(store)` 为 false → 直接返回当前已确认回执，不分配序号、不落盘、不调用工具；
- 摘要不同，或上次发送未确认（失败、未知、待提交、恢复闸门）→ 正常发送。

成功确认后在同一持久化时机写入 `outgoing-confirmed-digest`。手动发送不传该选项，保持无条件发送。

替代方案：在 `HandoffQueue` 里比较目录对象。目录对象不包含正文与确认历史，无法代表实际交接内容，放弃。

### 已结束包保留最近 5 份，回执不删

每次包结束（`confirmed`/`failed`/`unknown`）后，读取 `outgoing-receipt:*`，按序号倒序保留最近 5 份已结束包；更早的只删除 `handoff-outgoing` 中的包文件，保留回执记录。`outgoing-unresolved:*` 仍存在的序号一律跳过。

替代方案 1：按时间过期清理。需要时钟与后台清理器，且无法约束手动连续发送，放弃。
替代方案 2：只保留最新 1 份。恢复与人工核对时证据过少，放弃。

### 状态与时序

```mermaid
sequenceDiagram
  participant Q as 定时/定版/手动触发
  participant H as HandoffQueue
  participant T as fileTransfer
  participant S as SQLite
  Q->>H: wake() 或 manual(catalogue)
  H->>H: 串行取完整目录并生成快照
  H->>T: publish(snapshot, {source})
  T->>S: 读取 outgoing-confirmed-digest 与 outgoing-status
  alt 自动且摘要相同且无未确认工作
    T-->>H: 返回已确认回执（无新包）
  else 内容变化 / 上次未确认 / 手动
    T->>T: 分配序号并生成不可变包
    T->>S: 写入 pending 回执与未决包
    T->>T: 发布并提交传输
    T->>S: 事务提交最终回执（confirmed 时记录摘要）
    T->>T: 清理最近 5 份之外的已结束包文件
    T-->>H: 返回最终回执
  end
```

## Risks / Trade-offs

- [红区从旧备份恢复后，黄区内容未变会跳过自动重发] → 手动同步始终可用；任何内容变化或发送失败都会触发自动发送；恢复流程要求人工核对并显式设置序号。
- [服务重启后首次自动周期可能多发一次] → 首次没有摘要时按“内容变化”处理，只多发一份，随后恢复跳过。
- [保留 5 份文件可能不足以追溯很久以前的具体包内容] → 回执、序号和最近状态仍在 SQLite；需要长期归档时通过备份获取，不在运行目录无限保留。
- [失败周期仍每 5 分钟生成新包] → 文件数量受 5 份上界约束，且失败原因与状态可见；不引入新的重试协议。

## Migration Plan

无需数据迁移：缺少 `outgoing-confirmed-digest` 的已有部署在升级后的第一个自动周期正常发送一次并记录摘要，之后的未变化周期开始跳过；已有旧包在下一次包结束后按保留策略收敛到 5 份。回滚只需恢复旧程序，新增的 `outgoing-confirmed-digest` 记录对旧程序无副作用。
