# 黄区向红区传送文件（GreeneTransClient）

仅在获准的黄区 Windows 环境中使用。下列命令形状来自仓库原有说明；示例路径须换成已获准传输的非业务样本，样本名必须是本次发送唯一、未复用的文件名。不要使用真实业务材料试传。

## PowerShell

用 `&` 调用带空格的程序路径，整条命令写在一行。PowerShell 不支持用 `^` 续行。

```powershell
& "C:\Program Files (x86)\GreeneTransClient\GreeneTransClientTool.exe" -r "C:\examples\handoff-sample-unique-id.json" -h
```

## cmd.exe

在命令提示符中直接执行这一行，无需添加续行符 `^`。

```bat
"C:\Program Files (x86)\GreeneTransClient\GreeneTransClientTool.exe" -r "C:\examples\handoff-sample-unique-id.json" -h
```

## 黄区如何确认发送

`-h` 用于隐藏弹窗。命令返回后，文件可能仍在后台传输。工具把 FileZilla 日志写到 `%APPDATA%\GreeneTrans\log.txt`（UTF-8、CRLF）。每条记录前有“日期 时间 进程号 会话号”前缀，现场记录形状：

```text
2026-12-21 12:01:19 7904 1 命令: STOR handoff-sample-unique-id.json
2026-12-21 12:01:19 7904 1 响应: 150 File status okay; about to open data connection.
2026-12-21 12:01:29 7904 1 响应: 226 Transfer complete.
```

不能只读取最后几行或仅凭 `226` 确认。须先记录提交前的日志位置，再确认同一份连续日志中、同一“进程号:会话号”下，提交后该唯一文件名的 `STOR` 与完整 `226 Transfer complete.` 能唯一配对。多行响应（如 FEAT 的 `211-...` 及其续行）和 `状态`、`追踪`、`错误` 记录不携带回执；并发会话的响应不能借用，并发本身也不判为交错。历史同名、未结束的历史命令、同一会话交错命令、重复同名提交、日志轮转或截断、半条记录及缺少回执均不能作为成功证据。黄区的发送确认不表示红区收到、文件完整或已导入。

## 适配器接口和取证限制

`packages/server/src/aireq/greene-transfer.ts` 导出 `companyTransferClient()`、`submitGreeneTransfer({ executable, logPath, file, signal? })` 和 `reconcileGreeneTransfer(...)`。公司黄区不提供工具或日志路径配置，`companyTransferClient()` 固定返回 Windows 标准安装位置：程序 `C:\Program Files (x86)\GreeneTransClient\GreeneTransClientTool.exe`，日志 `%APPDATA%\GreeneTrans\log.txt`；非 Windows 返回 `null`，发送明确失败。适配器不改名、不复制，不分配交接编号。通过参数数组直接启动工具，不运行 shell。

- `confirmed`：稳定日志中存在可唯一关联的完整 `STOR`／`226 Transfer complete.`。首次提交时，还须观察到启动器正常退出；退出 0 本身不是证据。
- `failed`：提交前已取消、持久检查点未能保存或其日志起点已失效、工具无法启动，或取得可唯一关联的 FTP 4xx／5xx 明确失败回执。
- `unknown`：提交后取消、工具已启动但异常退出，或日志不可读、轮转、出现交错等导致归因失败，或观察窗口内未取得回执。附不包含实际文件名、日志正文或命令行的 `reason`。同名已出现在历史日志时，不重复提交；未决的旧包不能用重发来核对。

适配器只识别仓库示例对应的 UTF-8 记录形状，最多观察 30 秒，日志超过 8 MiB 时不用于确认。日志必须能证明从提交前到取证后连续：采样可以检出文件替换、缩短和已读边界改写，但不能证明两次采样之间没有发生恢复到原身份和原内容的短暂改写。没有会话标识时，不猜测交错响应的归属。

交接流程可通过 `onCheckpoint(checkpoint)` 在启动工具前持久保存同一编号的 `GreeneTransferCheckpoint`，只保存文件名、日志位置、身份和前缀摘要，不保存原始日志。持久化失败不调用工具。结果未知时，`reconcileGreeneTransfer({ logPath, file, checkpoint, signal? })` 只读核对原区间，不启动工具；无检查点、前缀已改变或仍无可归因回执时，不改判成功、不重发旧包。

## 证据与未验证项

2026-12-22 在获准黄区用唯一命名的非业务样本实际调用工具，确认了工具路径、`-r`／`-h` 参数、日志位置和编码、记录前缀、多行响应与 `状态`／`追踪`／`错误` 记录形状，以及同会话内 `STOR` 与 `226 Transfer complete.` 的配对；适配器对该样本返回 `confirmed`。隔离测试仍只覆盖合成记录与本机替身进程。

未验证：正式工具版本与退出码语义、日志轮转后的具体形状，以及红区收件位置、是否改名、半包可见性、重复送达和最终导入。须用获准非业务样本在红区取证；未取得红区结果前，不把公司通路的完整投递标为可用。
