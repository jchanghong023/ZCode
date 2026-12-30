## ADDED Requirements

### Requirement: Windows x64 AOT 离线宿主

Windows x64 离线构建 MUST 用 Bun 1.5.0 和调用者指定的兼容 SDK ZIP 将宿主编译为 AOT 机器码。不得修改 ZIP 或现用 SDK，AOT 失败不得退回普通构建。

#### Scenario: 隔离运行最终产物

- **WHEN** 在隔离目录运行上述宿主
- **THEN** 内置原生模块无需构建目录即可加载；会话工作线程可申请写入权、拒绝冲突申请并在释放后重新取得写入权；原网页入口可用。

#### Scenario: 运行时扩展

- **WHEN** 宿主按现有机制加载构建后安装的扩展
- **THEN** 无需重建宿主，扩展即可从磁盘加载并调用内嵌 SDK。
