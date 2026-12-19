## ADDED Requirements

### Requirement: Windows x64 AOT 离线宿主

Windows x64 离线构建 MUST 用 Bun 1.5.0 将宿主编译为 AOT 机器码。构建使用调用者指定的兼容 SDK ZIP，不修改输入归档或现用 SDK，AOT 失败不得退回普通构建。

#### Scenario: 隔离运行最终产物

- **WHEN** 使用用户指定的 SDK ZIP 构建并在隔离目录运行 Windows x64 AOT 宿主
- **THEN** 内置原生模块可正常加载，不依赖构建目录；会话工作线程可申请写入权、拒绝冲突申请并在释放后再次取得写入权；原有网页入口可用。

#### Scenario: 运行时扩展

- **WHEN** 宿主通过现有机制加载构建后安装的扩展
- **THEN** 扩展可从磁盘加载且可调用内嵌 SDK，无需重新构建宿主。
