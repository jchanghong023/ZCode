# Design

## Context

OMP 分别配置计算机和浏览器操作，后端已为会话创建临时配置层。

## Goals / Non-Goals

只改变生产实例的浏览器和桌面初始能力，不改变审批策略或开发入口。

## Decisions

prod 解析无值开关 → 启动终端显示两项状态并将同一个布尔值传给后端 → 会话临时配置层将 browser.enabled 和 computer.enabled 同时设为该值。未传时显式设为 false，避免 OMP 默认启用浏览器。不要修改共享配置文件。

## Risks / Trade-offs

远程用户可能操作服务端真实桌面 → 在使用说明中提示仅在可信环境开启，保留 OMP 审批设置。
