---
name: aireq-windows-deploy
description: 构建、部署和验证 Windows x64 的 AIReq 登录启动版。
---

# AIReq Windows 部署

- 以 [部署说明](../../../docs/architecture/backend-topology.md#离线包与系统服务) 和 [服务离线 ZIP](../../../README.md#服务离线-zip) 为准。使用项目固定的 Bun 和 Windows x64 OMP SDK，优先使用显式指定的归档。使用发布方提供的摘要；本地归档只有实测摘要时，校验仅证明归档一致，不证明来源。
- 运行 `bun run build:prod <sdk.zip> <sha256> <output.zip>`。只打包时不动在线实例。确认 ZIP 只有 `aireq.exe`、`aireq-desktop-launcher.exe` 和 `aireq.yaml`，打包自检成功。
- 用 [暂存脚本](scripts/Stage-AIReqPackage.ps1) 将包解压到独立目录，校验主程序和启动器摘要；不要直接覆盖解压。运行暂存主程序的 `--version` 和 `--licenses` 确认产物可运行。
- 首次部署在当前登录用户下，将启动器快捷方式放进 `shell:startup`，指向最终程序目录；工作目录设为实例的工作目录。可在「设置 → 应用 → 启动」开关。启动器从同目录读取配置，在交互桌面后台运行。启动前确认数据目录已配置在程序目录之外，不启动另一个同端口实例。
- 升级先确认快捷方式、监听进程与启动器的归属。等当前任务结束，只停止正在升级的实例；确认端口释放，备份后替换两个可执行文件，保留原配置、启动项和数据。失败恢复旧程序并重启，勿操作另一实例。
- 用同一登录用户启动快捷方式，核对监听进程和启动器位于用户桌面会话，验证 `/`、`/chat`、`/api/v1/client/configs` 及 `dataDir/logs/` 的新日志。未实际注销重登或操作桌面时，不声称已实测这些行为。启动诊断在 `%LOCALAPPDATA%\AIReq\desktop-startup.log`。
