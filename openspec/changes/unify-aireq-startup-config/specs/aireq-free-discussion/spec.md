## MODIFIED Requirements

### Requirement: 唯一工作目录

开发与生产服务 SHALL 使用实际数据目录下的 discussion 作为自由讨论唯一工作目录。前端不显示目录字段、不提供选择器，也不能覆盖服务端目录。

#### Scenario: Windows 目录含空格

- **WHEN** 在 Windows 上使用含空格的数据目录，discussion 目录尚不存在
- **THEN** 自动创建完整目录，所有自由讨论使用该目录。普通 Chat、IR 讨论及项目工具的目录选择保持原状。

#### Scenario: 无法建立目录

- **WHEN** 指定路径已是文件或服务进程无法创建目录
- **THEN** 启动明确报错，不静默回退到其他目录。

#### Scenario: 目录往返

- **WHEN** 从目录 A 重启到 B，再重启回 A
- **THEN** 在 B 仅列出 B 的会话，旧的 A 会话标识不能用于打开、订阅或发送。切回 A 可恢复其原会话，日志不迁移、不复制。
