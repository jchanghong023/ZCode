# 数据、备份与诊断

Windows 示例在已安装的 `aireq.exe` 所在目录用 PowerShell 执行。Linux 见[红区部署](deployment.md#linux-红区部署)。

## 产品根内容与移动

[产品根](configuration.md#产品根与环境变量)与程序分离，包含配置、`yellow/`、`red/` 分区数据、日志、缓存和默认备份。家庭交换目录默认为根内独立的 `exchange/`。

停机移动：先停止本产品全部适用实例，复制整个产品根到新位置，再把 `--root` 或对应环境变量指向新位置后启动。配置中的相对路径随根一起移动；绝对路径、外部工作目录、项目与共享文档、`OMP_CONFIG_ROOT` 和 OMP 原生个人历史需自行安排与保留，不能只复制产品根来备份个人原生历史。旧目录不会自动删除。

## 手动备份与恢复

只在显式请求时备份和恢复，不设定时自动备份。备份以停止写入后的同一代数据为界，包含产品配置、数据库（含配对回滚日志）、团队会话记录、附件与已发布文件副本、工作目录（位于产品根内时）、待投递／已接纳交接状态和 AIReq 离线云龙库；备份清单记录产品、区、数据格式、文件大小与 SHA-256、排除项和被跳过的目录链接。**不包含**日志、缓存、已有备份、家庭 `exchange` 目录中的文件、外部传输工具与日志、外部工作区／项目／共享文档、OMP 原生配置与个人历史。

```powershell
# 停机后任选一条备份；默认输出到 <产品根>/backups/
.\aireq.exe backup --root "C:\AIReq 数据" --zone yellow
.\aireq.exe backup --root "C:\AIReq 数据" --zone yellow --output "D:\aireq-backups\2026-12-20"
```

仅在需要恢复时执行。先核对备份来源；从目录恢复必须带 `--confirm`：

```powershell
.\aireq.exe restore --root "C:\AIReq 数据" --zone yellow --input "D:\aireq-backups\2026-12-20" --confirm
```

- `stop`、`restart`、`backup`、`restore` 默认不中断任务。备份和恢复需要独占实例：目标仍运行时默认报告忙；可用 `--wait` 等待任务结束后停止，或用 `--force` 明确中断，二者互斥。
- 家庭模式须先停另一区（不带 `--zone` 的 `stop` 可停止两区），再用 `--zone` 指定备份或恢复的区。
- 恢复先在目标文件系统暂存并校验每个文件的产品、区域、大小和摘要，再原子换入；失败时撤回已换入的文件并恢复原数据，不会自动重放业务写命令。链接、未登记文件、缺失文件、损坏备份或错误产品／区域的备份都会被拒绝。
- 恢复黄区备份后，发送序号可能落后于已发送或红区已接收的水位；在人工核对红区显示的已接收水位前，黄区发送会保持暂停。停止黄区并核对后执行下列命令清除暂停并设置新的发送序号（不需要 `--input`／`--confirm`）：

```powershell
.\aireq.exe restore --root "C:\AIReq 数据" --zone yellow `
  --sent-watermark 12 --received-watermark 11 --next-sequence 13
```

`--sent-watermark` 不得低于本地记录的高水位，`--next-sequence` 必须高于发送和接收水位；确认后须启动黄区才继续交接。该操作不建立红区向黄区的反向链路，也不静默复用旧编号。

## 日志、启动诊断与诊断包

- 运行日志固定为四个文件：`<产品根>/[区/]logs/debug_aireq.log`、`info_aireq.log`、`warn_aireq.log`、`error_aireq.log`，附产品、版本和区域；单文件达到 50 MB 时清理到 40 MB 以内，不生成备份文件。`aireq --root <目录> logs [--zone ...]` 只打印日志目录，不启动应用。
- 启动失败时写入独立的启动诊断：Windows 为 `%LOCALAPPDATA%\AIReq\startup.log`，Linux 为 `${XDG_STATE_HOME:-$HOME/.local/state}/aireq/startup.log`。每条记录包含版本、产品、区域、操作、阶段及受控错误原因，不记录凭据或业务正文；Windows 安装程序自身失败诊断写入 `%LOCALAPPDATA%\aireq\setup.log`。
- 诊断包用 `doctor` 导出，默认写入 `<产品根>/diagnostics/diagnostics-<时间>-<标识>.json`，也可用 `--output <文件>` 指定；家庭双区指定 `--output` 时必须同时指定 `--zone`。诊断包含程序版本、运行状态、配置摘要、系统环境、外部依赖检查（工作区、交换目录、交接工具/日志、云龙、SDK、模型）及近期启动和服务日志的受控字段；配置损坏或后台已停止时仍可导出可得信息和缺失原因。诊断包不能代替业务回执。
