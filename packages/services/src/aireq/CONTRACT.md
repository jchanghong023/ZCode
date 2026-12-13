# AIReq 共享服务契约

**模块边界。** 本模块定义服务 descriptor、共享类型和只读取传入快照的领域函数，不持有可变业务状态；业务事实由服务端所有者维护。

**公开入口。** 通过 `@zcode/services/aireq` 使用 `IAIReqService`：`bootstrap` 读取元数据，浏览器按 [AIREQ_CONTRACT_VERSION](./remote-operations.ts) 核对版本，不匹配时拒绝装配。`call` 承载同文件中 `AIReqRemoteOperations` 登记的业务操作，`onDidChange` 通知投影失效。

**浏览器安全。** 此入口不依赖 React、Node 或实际传输实现。操作登记、校验、权限、持久化与回执规则以 [AIReq 公开契约](../../../../openspec/specs/aireq-contract-design/spec.md) 为准。
