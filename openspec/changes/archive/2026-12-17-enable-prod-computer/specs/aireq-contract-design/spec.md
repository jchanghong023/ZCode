# Spec Delta

## ADDED Requirements

### Requirement: 生产启动统一控制浏览器和计算机操作

系统 SHALL 根据 `bun run prod` 是否携带 `--computer` 统一设置本次 OMP 会话的浏览器操作和计算机操作初始状态，覆盖原配置但不写入持久配置，并在启动终端分别显示两项状态。

#### Scenario: 指定参数

- **WHEN** 使用 `bun run prod -P glm --computer` 启动
- **THEN** 会话使用 glm 配置，两项均开启，终端显示「浏览器操作：开启，计算机操作：开启」

#### Scenario: 不指定参数

- **WHEN** 去掉该参数重新启动
- **THEN** 即使 OMP 原配置已开启，两项也均关闭，终端显示「浏览器操作：关闭，计算机操作：关闭」
