# Spec Delta

## Purpose

让运维人员在固定位置按严重程度查看 AIReq 最新运行记录，避免服务重启、多进程和长时间运行导致文件数量与磁盘占用持续增长。

## ADDED Requirements

### Requirement: 单套服务固定四个文件

AIReq SHALL 在项目根目录的 `logs/`（离线部署为数据目录下的 `logs/`）按级别独立写入，不按区域、进程或日期拆分。

#### Scenario: 并发写入与重启

- **WHEN** 同一套服务的多个进程启动、写入不同级别并重启
- **THEN** 服务日志目录中只有 debug_aireq.log、info_aireq.log、warn_aireq.log、error_aireq.log，每条记录只进入相应文件，重启不清空已有内容

### Requirement: 保留最新内容

单文件 SHALL 最多占用 10 × 1024 × 1024 字节，不生成轮转副本。

#### Scenario: 连续写入超过上限

- **WHEN** 追加后将超限
- **THEN** 从最早记录开始淘汰，保留可容纳的最新完整记录，不影响其他级别

#### Scenario: 单条超长

- **WHEN** 单条记录自身超过上限
- **THEN** 保留有效 UTF-8 结尾内容，文件不超限
