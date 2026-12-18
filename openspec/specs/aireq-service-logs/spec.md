# aireq-service-logs Specification

## Purpose

让运维人员在固定位置按严重程度查看 AIReq 最新运行记录，避免服务重启、多进程和长时间运行导致文件数量与磁盘占用持续增长。

## Requirements

### Requirement: 单套服务固定四个文件

AIReq SHALL 在项目根目录的 `logs/`（离线部署为数据目录下的 `logs/`）按级别独立写入，不按区域、进程或日期拆分。

#### Scenario: 并发写入与重启

- **WHEN** 同一套服务的多个进程启动、写入不同级别并重启
- **THEN** 服务日志目录中只有 debug_aireq.log、info_aireq.log、warn_aireq.log、error_aireq.log，每条记录只进入相应文件，重启不清空已有内容

### Requirement: 保留最新内容

单文件 SHALL 在达到 50 × 1024 × 1024 字节时一次清理至最多 40 × 1024 × 1024 字节，不生成轮转副本。

#### Scenario: 连续写入超过上限

- **WHEN** 启动时已有文件或本批写入后的预计大小达到或超过 50 MB
- **THEN** 从最早记录开始淘汰，保留 40 MB 内的最新完整记录，不影响其他级别；未再次达到 50 MB 前只追加

#### Scenario: 单条超长

- **WHEN** 触发清理且最新单条记录自身超过 40 MB
- **THEN** 保留最多 40 MB 的有效 UTF-8 结尾内容
