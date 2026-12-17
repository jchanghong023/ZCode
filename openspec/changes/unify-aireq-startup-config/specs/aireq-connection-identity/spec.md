## MODIFIED Requirements

### Requirement: 1. 身份来源

AIReq SHALL 在建立业务连接前校验公司账号。

#### Scenario: 身份不匹配

- **WHEN** 请求中的身份与连接身份不一致
- **THEN** 服务端拒绝请求。

**身份来源的适用规则与边界**

AIReq 使用公司账号登录，并在连接前检查系统白名单。人员页面显示白名单中的工号。独立 Chat 使用匿名客户端 ID。

Web entry 持有连接生命周期，首次连接读取持久 `getV4ClientId()` 并固定；工号来自 `EmployeeEntry`。AIReq identity、WebSocket、v4 握手与命令共用同一 clientId。浏览器每次页面加载生成独立的 `pageId`，重连沿用。服务端以工号、clientId 和 `pageId` 绑定页面云龙快照，最后一个连接断开后保留 30 分钟供重连。不传 `pageId` 时仅在当前连接内保留快照，不跨连接复用。

`AIReqIdentity` 仅含 employeeId/clientId：

- employeeId 使用公司账号，格式为一个英文字母加完整工号，或 9 位纯数字。工号可为 8 位数字或 `wx` 加 7 位数字。导入和登录接受大写字母，进入连接前统一为小写。
- clientId 为非空白字符串，长度不超过 200；不额外假定必须为 UUID。
- 额外身份字段拒绝。`/ws` 查询只接受必填 `employeeId`、`clientId` 和 UUID 形式的可选 `pageId`，每项最多出现一次；场景参数拒绝。`pageId` 不是身份字段或凭据。

服务端在升级前验证业务身份；`getConnectionServices` 冻结连接身份，后续 bootstrap/call 的 employee/client 精确匹配，原生命令 envelope.clientId 也匹配。项目树与目录解析通过同一身份读取。请求局部上下文使用 `AsyncLocalStorage`，不用全局可变工号。

独立聊天页面 `/chat` 使用 `/ws/chat`，连接查询只接受 UUID 形式的 `clientId`，不接收工号或 `pageId`，不共享 AIReq 目录快照。

服务绑定地址由所选启动配置文件的 `host` 字段控制，根启动命令默认 `0.0.0.0`。产品页面、HTTP/API 和两个 WebSocket 入口均不按请求的 `Host`、`Origin` 或连接对端 IP 准入，网络可达性由部署路由与防火墙约束。在未配置公开来源时，使用其他 Host 和非同源 Origin，配置接口仍返回正常 JSON；`/ws` 和 `/ws/chat` 在各自查询与业务身份有效时仍可建立二进制连接。工号和项目角色仍由业务层用于准入、留痕和业务权限判断。
根启动命令 `bun run dev` 与 `bun run prod` 默认监听本机所有接口，Vite 输出本机真实 IPv4 地址；真实 IP 与回环地址访问页面、HTTP/API 和 WebSocket 得到相同内容，黄区 Chat 共用的 TUI 会话范围也不因地址或代理方式而改变。

工作流按项目、IR 和会话校验业务归属，记录执行时的工号，方案评审和文档确认按当前项目名单校验，普通讨论不受名单限制。Release 用于项目版本范围和归属校验，不是会话键。
