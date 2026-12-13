# Web Agent 聊天界面

`/chat` 从 `main.tsx` 按同源装配 `@zcode/web/chat` 的聊天界面。`ChatApp` 管理选择与提交，服务 hooks 管理连接和只读会话投影。Agent 服务拥有已提交的会话事实。其他宿主可装配同一界面，提供稳定的连接工厂、页头附加操作和草稿范围；切换服务端按目标重新挂载，宿主保存地址，公共界面不保存部署配置。服务握手与公开方法在各宿主保持一致。

`@`、`#` 与 `$` 复用原生输入器。连接 hook 提供当前 `/ws/chat` 的文件和会话查询，Skill 沿用 OMP 命令目录。服务端校验查询范围；编辑器只将选择写入草稿。

页面演进限于本模块的装配和交互。使用 `@zcode/ui/web-chat-view` 获取 ZCode 原生渲染部件。入口、隔离、时序和验收见 [Web Agent 聊天规格](../../../../openspec/specs/web-agent-chat/spec.md)。
