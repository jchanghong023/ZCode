# project-storage

[项目服务](../project/contract.ts)从[项目类型定义](./repository-contract.ts)读取项目树、会话引用和目录类型。浏览器只能读取当前连接可访问的项目与会话，或查询已有会话所属的项目。

`ProjectRepositoryContract` 保留仓储接口声明，当前 Web 服务没有对应的 SQLite 仓储实现。该声明不提供项目写入、归档、置顶或迁移能力。
