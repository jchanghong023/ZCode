# aireq-company-transfer Specification

## Purpose

定义公司黄区单向传输通道使用的工具位置、发送失败表达与诊断口径，使公司环境发送交接包不需要人工配置工具或日志路径。

## Requirements

### Requirement: 公司单向传输使用固定标准安装位置

公司黄区的单向传输 MUST 使用 GreeneTransClient 在 Windows 的标准安装位置：程序为 `C:\Program Files (x86)\GreeneTransClient\GreeneTransClientTool.exe`，日志为 `%APPDATA%\GreeneTrans\log.txt`。系统 MUST NOT 通过 YAML 配置、管理界面或启动参数接受工具或日志路径。

#### Scenario: 标准安装环境无需配置即可发送

- **WHEN** 公司黄区以自动或手动方式发起交接
- **THEN** 服务直接使用固定程序与日志路径调用传输工具，不读取任何工具或日志路径配置项

#### Scenario: 配置中残留路径字段被拒绝

- **WHEN** 公司黄区的 `aireq.yaml` 写入 `transferTool` 或 `transferLog`
- **THEN** 启动或保存配置失败，并指出这些字段不是可接受字段，不以默认值继续

#### Scenario: 家庭模式不接入公司工具

- **WHEN** 部署为家庭测试模式
- **THEN** 交接继续使用本地目录投递，不调用公司传输工具，也不需要工具或日志路径

### Requirement: 传输工具不可用时明确失败

传输工具不存在、平台不支持或无法启动时，本次发送 MUST 以失败结束并记录可诊断原因；系统 MUST NOT 改用本地家庭交换目录投递，也不得报告发送成功。

#### Scenario: 工具缺失

- **WHEN** 公司黄区发送时标准安装位置没有可执行工具
- **THEN** 本区交接状态为发送失败，附工具启动失败原因，发件包保留在原编号下等待重试

#### Scenario: 非 Windows 公司环境

- **WHEN** 公司在非 Windows 平台运行时发起发送
- **THEN** 本次发送明确失败并说明公司单向传输仅在 Windows 环境可用，不写家庭交换目录

### Requirement: 诊断报告固定传输依赖

`doctor` 导出的诊断包 MUST 按固定标准位置报告单向传输工具与日志的可用性；路径缺失或不可读时 MUST 给出对应原因，且不导出配置中不存在的路径字段。

#### Scenario: 公司环境导出诊断

- **WHEN** 在已安装 GreeneTransClient 的公司黄区导出诊断包
- **THEN** 交接工具与日志两项显示可用，且不包含工具或日志配置字段

#### Scenario: 工具未安装

- **WHEN** 标准位置缺少工具或日志
- **THEN** 诊断包将对应依赖标为不可用并给出原因
