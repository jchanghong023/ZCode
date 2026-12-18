# Proposal

## Why

排查同一服务的问题时不应按进程查找日志，长期运行也需要明确磁盘上限。

## What Changes

- 每套 AIReq 使用四个固定级别文件，不按进程、日期或区域拆分。
- 每个文件最多 10 MB，超限保留最新内容，不生成轮转副本。

## Capabilities

### New Capabilities

- `aireq-service-logs`：服务运行日志的目录、分级和容量。

### Modified Capabilities

无。

## Impact

涉及服务日志入口、启动配置和运维说明，不改变业务会话存储、公开协议或模型配置。
