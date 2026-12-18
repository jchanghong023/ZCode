## Why

满文件频繁重写会阻塞服务。

## What Changes

单文件达到 50 MB 时清理到 40 MB，留出追加空间。

## Capabilities

### Modified Capabilities

- `aireq-service-logs`：调整清理触发点和保留量。

## Impact

单次清理减少历史留存，降低后续重写频率。
