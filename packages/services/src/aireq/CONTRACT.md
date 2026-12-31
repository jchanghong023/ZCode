# AIReq 共享服务契约

**模块边界。** 本模块定义服务 descriptor、共享类型和只读取传入快照的领域函数，不持有可变业务状态；业务事实由服务端所有者维护。

**公开入口。** 通过 `@zcode/services/aireq` 使用 `IAIReqService`，浏览器连接由 `@zcode/client/aireq` 装配。`bootstrap` 读取元数据，浏览器按 [AIREQ_CONTRACT_VERSION](./remote-operations.ts) 核对版本，不匹配时拒绝装配。`call` 承载同文件中 `AIReqRemoteOperations` 登记的业务操作，`onDidChange` 通知投影失效。通用连接不装配团队频道。

**交接与依据。** `proposals.syncToRedZone` 返回交接编号、统计和当前发送结果，不证明红区已接收。`handoff.readStatus` 只读取当前实例的事实，不发包；刷新或重连后按编号核对。红区需求组的 `basis` 指向当前正式依据；方案定版及历史版本的 `basis` 保留当时采用的依据。开发人员通过 `proposals.acknowledgeBasis` 按该依据编号及操作号提交核对。交接和核对时间使用 Unix 毫秒时间戳。

红区的 `acceptedSequence` 和 `acceptedAt` 表示最后成功接纳，不随最近失败尝试的 `sequence`、`updatedAt` 改变。`pendingProjectReasons` 按项目 ID 给出投递受阻原因。`basisConflicts` 标明项目、IR、保留的 `acceptedVersion` 与本次收到的 `incomingVersion`；仅正式依据冲突的条目沿用本区更早接纳的有效正文，不阻断同一完整包中的其他需求。

**团队模型。** 管理员通过 `teamModels.read` 读取 OMP 配置摘要，通过 `teamModels.update` 携带读取时的配置版本和操作号修改指定角色的默认模型。该角色的模型选择传 `null` 可恢复 OMP 默认规则；过期提交须重新读取，不自动重发。摘要不含提供商条目、地址或凭据，普通成员的临时选择不改全局配置。提供商启停仍由 OMP 管理，不在团队模型操作范围内。

**浏览器安全。** 此入口不依赖 React、Node 或实际传输实现。操作登记、校验、权限、持久化与回执规则以 [AIReq 公开契约](../../../../openspec/specs/aireq-contract-design/spec.md) 为准。
