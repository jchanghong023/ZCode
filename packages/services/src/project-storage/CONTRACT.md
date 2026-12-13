# project-storage

[项目服务](../project/contract.ts)从[项目类型定义](./repository-contract.ts)读取项目树、会话引用和目录类型。浏览器只能读取当前连接可访问的项目与会话，或查询已有会话所属的项目。

`ProjectRepositoryContract` 是项目组织态仓储的接口声明，含项目保存、删除、归档、置顶、任务迁移与 worktree 任务查询等方法。当前 Web 服务没有对应的 SQLite 实现，浏览器契约也不暴露这些写入；不要按本模块清单寻找可调用的仓储。
