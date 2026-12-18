## MODIFIED Requirements

### Requirement: 保留最新内容

单文件 SHALL 最多占用 50 × 1024 × 1024 字节，不生成轮转副本。

#### Scenario: 连续写入超过上限

- **WHEN** 追加后将超限
- **THEN** 从最早记录开始淘汰，保留可容纳的最新完整记录，不影响其他级别

#### Scenario: 单条超长

- **WHEN** 单条记录自身超过上限
- **THEN** 保留有效 UTF-8 结尾内容，文件不超限
