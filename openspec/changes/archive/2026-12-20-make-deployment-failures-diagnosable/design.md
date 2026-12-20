# Design

## Context

运行日志写入器在配置和目录就绪后安装。生产关闭 debug；仅把失败交给回执、浏览器控制台或未归集的 stderr 会丢失诊断。

## Goals / Non-Goals

复用四级运行日志和同源遥测。不改变鉴权、重试、业务状态、会话和文件存储、错误回包或部署配置字段，不增加调试接口。

## Decisions

- 启动入口拥有版本、阶段和早期诊断。当前 Windows 入口为安装器、当前用户登录启动或手动调用的 `<product>-manager.exe` 托管后台／托盘、业务与管理 CLI，以及源码和离线入口；启动失败写入 `%LOCALAPPDATA%\AIReq\startup.log` 或 `%LOCALAPPDATA%\omp-chat\startup.log`，安装器自身写入 `setup.log`。Linux 已取消 systemd 和系统服务，普通用户前台及后台托管进程将启动失败写入 `${XDG_STATE_HOME:-$HOME/.local/state}/aireq/startup.log`，托管进程负责子进程就绪与退出诊断，不能只依赖终端、无人收集的 stderr 或系统日志。各产品运行日志仍在有效产品根的适用区／实例 `logs/` 下按级别写入；运行文件出口失效时仍使用独立启动诊断出口。
- 各操作 owner 在丢失底层原因前记录受控字段；共用服务级错误投影，不写原始错误对象、堆栈或任意外部响应。通用 RPC 记录异常及传输故障，不把所有正常领域拒绝升级为错误，也不记录入参或帧。
- 浏览器以现有同源遥测端口发送有限的阶段和连接结果，失败不阻塞启动和重连。不承诺在服务器不可达时上报。
- 交接沿用包序号。发送和接纳分别记录事实；落地由红区投递 owner 记录，不用没有收到包推测是哪个外部环节丢失。

```mermaid
flowchart LR
  Launch[启动入口] --> Early[独立启动诊断（startup.log / setup.log）]
  Launch --> Server[服务运行]
  Browser[浏览器诊断] --> Server
  Server --> Files[四级运行日志]
  Files -->|写入失败| Early
```

## Risks / Trade-offs

浏览器数据和外部服务响应不可信：只接收受控诊断字段，重复事件限量；已确认的正常取消、已删除副本不被标成异常。高频事件及轮询仅保留必要的变更和失败，不记录每帧、每次重复轮询。
