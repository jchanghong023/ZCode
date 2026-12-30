# aireq-company-transfer Specification

## Purpose

公司黄区通过固定安装位置的单向传输工具发送交接包。明确工具或日志不可用时的失败处理、重试和诊断信息，避免误用家庭目录交接。

## Requirements

### Requirement: 公司单向传输使用固定标准安装位置

公司黄区单向传输 MUST 使用 GreeneTransClient 的 Windows 标准路径，MUST NOT 接受 YAML、管理界面或启动参数指定的路径：

- 程序：`C:\Program Files (x86)\GreeneTransClient\GreeneTransClientTool.exe`
- 日志：`%APPDATA%\GreeneTrans\log.txt`

#### Scenario: 标准安装环境无需配置即可发送

- **WHEN** 公司黄区自动或手动交接
- **THEN** 服务按上述路径调用工具，不读取程序或日志路径配置

#### Scenario: 配置中残留路径字段被拒绝

- **WHEN** 公司黄区的 `aireq.yaml` 含 `transferTool` 或 `transferLog`
- **THEN** 启动或保存配置失败，指出非法字段，不回退到默认值

#### Scenario: 家庭模式不接入公司工具

- **WHEN** 使用家庭测试模式
- **THEN** 交接走本地目录，不调用公司工具，无需程序或日志路径

### Requirement: 传输工具不可用时明确失败

工具缺失、平台不支持或工具无法启动时，发送 MUST 失败并记录具体原因，MUST NOT 改投家庭交换目录或报成功。

#### Scenario: 工具缺失

- **WHEN** 公司黄区发送时标准位置缺少可执行程序
- **THEN** 本区交接状态显示发送失败及工具启动失败原因，发件包按原编号保留待重试

#### Scenario: 非 Windows 公司环境

- **WHEN** 公司环境在非 Windows 平台发送
- **THEN** 发送失败，说明公司单向传输仅支持 Windows，不写家庭交换目录

### Requirement: 诊断报告固定传输依赖

`doctor` 诊断包 MUST 分别报告标准路径下程序和日志的可用性，不导出两者的路径配置字段；缺失或不可读时 MUST 说明原因。

#### Scenario: 公司环境导出诊断

- **WHEN** 已安装 GreeneTransClient 的公司黄区导出诊断包
- **THEN** 程序和日志均显示可用，不含两者的配置字段

#### Scenario: 工具未安装

- **WHEN** 标准位置缺少程序或日志
- **THEN** 诊断包标明缺失项不可用并说明原因
