# Proposal

## Why

需要按次统一控制 OMP 浏览器和计算机操作，避免默认开放，并在启动时确认状态。

## What Changes

- 为 `bun run prod` 增加无值参数 `--computer`，同时开启两项能力，并在终端分别显示状态。
- **BREAKING** 不传参数时两项均关闭，不再沿用 OMP 默认开启的浏览器操作。

## Capabilities

### New Capabilities

### Modified Capabilities

- `aireq-contract-design`：生产启动统一控制浏览器和计算机操作。

## Impact

涉及启动帮助、后端 OMP 会话配置和使用说明，不改变 Web 接口。
