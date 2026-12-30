## MODIFIED Requirements

### Requirement: 唯一工作目录

开发与生产服务 SHALL 仅用实际数据目录下的 `discussion` 作为自由讨论工作目录。前端不显示目录字段、不提供选择器，也不能覆盖该目录。

#### Scenario: Windows 目录含空格

- **WHEN** Windows 数据目录含空格且 `discussion` 不存在
- **THEN** 自动创建完整路径供全部自由讨论使用；IR 讨论及项目工具的目录选择不变。

#### Scenario: 无法建立目录

- **WHEN** 路径已是文件或服务无法创建目录
- **THEN** 启动时明确报错，不静默改用其他目录。

#### Scenario: 目录往返

- **WHEN** 从目录 A 重启到 B，再重启回 A
- **THEN** B 仅列出本目录的会话，不能用 A 的会话标识打开、订阅或发送。切回 A 可恢复原会话；日志不迁移、不复制。
