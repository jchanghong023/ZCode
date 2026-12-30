# Spec Delta

## MODIFIED Requirements

### Requirement: 1. 身份来源

AIReq SHALL 在业务连接前按系统白名单校验公司账号，保留固定管理员例外。受信环境下工作台用户自报账号，记录仅证明所填账号，不证明本人操作。人员页显示白名单工号。独立 Chat 使用匿名客户端 ID。

#### Scenario: 身份不匹配

- **WHEN** 请求身份与连接身份不一致
- **THEN** 服务端拒绝请求。

#### Scenario: 跨标签共享准入账号

- **WHEN** 已进入工作台后，在同一浏览器打开同站新标签页或重启浏览器再进入
- **THEN** 自动带入已存账号并复查名单，各页目录、输入、阅读状态独立。无法记住账号时仍允许本次进入，明确提示需重新填写。

#### Scenario: 退出、换号与旧连接

- **WHEN** 任一同源标签页显式退出或换号
- **THEN** 其他工作台页同步结束旧身份、清除旧页私有状态。退出后重开不带入旧账号；换号须重验，被拒不得沿用旧权限或反复重连。已发消息、服务端记录和 Chat 不受影响。

**1. 身份来源的适用范围与边界**

Web entry 管理连接，首次连接读取并固定持久 `getV4ClientId()`，AIReq identity、WebSocket、v4 握手和命令共用该 clientId。`AIReqIdentity` 仅接受：

- `employeeId`：来自 `EmployeeEntry` 的公司账号，为一个英文字母加完整工号（8 位数字或 `wx` 加 7 位数字），或 9 位纯数字。导入、登录接受大写，连接前转小写。
- `clientId`：非空白字符串，长度 ≤ 200，不限 UUID。

`/ws` 查询仅接受上述两项必填字段及可选 UUID `pageId`，各限一次，拒绝场景参数。`pageId` 不是身份或凭据，每次加载页面独立生成，重连沿用。服务端按工号、clientId、`pageId` 绑定页面云龙快照，最后一个连接断开后保留 30 分钟供重连；缺 `pageId` 则仅当前连接可用。

服务端升级前校验业务身份，`getConnectionServices` 冻结身份。bootstrap/call 的 employee/client、原生命令的 `envelope.clientId` 须与连接精确匹配。项目树与目录解析共用该身份；请求上下文用 `AsyncLocalStorage`，不用全局可变工号。

部署配置控制绑定地址，根命令 `bun run dev`、`bun run prod` 默认监听所有接口（`0.0.0.0`）。网页开发服务输出本机真实 IPv4；真实 IP 与回环地址访问页面、HTTP/API、WebSocket 内容相同。网络可达性由部署路由和防火墙限制，以上入口不按 `Host`、`Origin` 或对端 IP 准入。未配置公开来源时，即使用其他 Host 和非同源 Origin，配置接口仍返回正常 JSON，查询及业务身份有效即可建立 `/ws` 二进制连接。

工作台按工号和项目角色准入、留痕、授权。工作流按项目、IR、会话校验归属，记录执行时工号；方案评审和文档确认校验当前项目名单，普通讨论不限名单。Release 只用于项目版本范围和归属校验，不作会话键。

### Requirement: 2. 工作区与会话

会话服务 SHALL 按工号、客户端、工作区和会话隔离未发正文、附件及输入历史。已发消息、附件和评审结果按各 Agent 会话权限共享。

#### Scenario: 切换工号后的草稿隔离

- **WHEN** 同一浏览器从工号 A 切到 B 后查看未发正文和附件
- **THEN** B 看不到 A 的未发正文、附件或输入历史；已发内容仍按会话权限共享，显示原提交人。

验收用两个工号、两个浏览器会话，核对已发内容共享、发送人显示、换号及同工号跨浏览器的草稿隔离。

**2. 工作区与会话的适用范围与边界**

- 不透明的 `backend.id`、`workspaceIdentity` 用于隔离，不展示来源或区分产品模式。优先用非空 `workspaceIdentity`，否则按主机和规范工作路径生成稳定身份。wire 完整 workspace 引用须含 `workspacePath` 和 `workspaceKey`，调用方不得另造与请求不符的 key。
- 浏览器复用当前 WebSocket 基础服务，不为工作区注册桌面远程主机连接。显式指定旧远程目标或远程会话 ID 时不回退当前后端；仅有稳定 `workspaceIdentity` 时正常请求并据此隔离。
- Web 命令只认外层请求工作区，拒绝 `envelope.workspace`，由服务端派生内部引用。命令、分页、会话、附件、订阅均校验业务绑定和 workspace。Project 树仅投影当前业务下连接身份可访问的会话，不枚举宿主目录或他人私有草稿。
- 原生会话绑定和项目目录即时只读查询 workflow owner，只复制所需事实，不另缓存目录或改变 revision、状态、事件。查绑定无需逐项目重读完整 workflow；查目录一次取得项目工作区和 canonical 会话映射。轻投影不替代原有校验：当前项目及 IR 的 canonical 引用裁决公开资格，原边界仍过滤故障会话、校验私有草稿 actor 和 workspace 精确匹配。
- 浏览器选 SR 只定位文档。工作流读取和会话恢复按项目、IR、Agent 定位原生会话，不接收 SR。
- `origin:"realUser"` 行用接纳时已校验的 clientId；引导、跟进实际交付时保留原命令和提交人。实时帧、快照、分页读取同一行事实。

### Requirement: 3. 相互独立的版本

业务契约、协议、材料、会话与投影 SHALL 各用独立版本，不互相替代。

#### Scenario: 客户端契约版本不匹配时拒绝装配

- **WHEN** 客户端 `AIREQ_CONTRACT_VERSION` 与服务端 bootstrap 业务契约版本不匹配
- **THEN** 浏览器拒绝装配该 bootstrap，不用其他版本代替。

**3. 相互独立的版本的适用范围与边界**

| 标识 | 用途 |
| --- | --- |
| `AIREQ_CONTRACT_VERSION` | bootstrap 业务契约 |
| Protocol v4 wire `3` | hello/clientHello 与二进制 wire |
| snapshot `protocolVersion=1` | 会话投影格式，非 wire 版本 |
| workflow revision | 普通业务写入 CAS 基线 |
| 文档版本号、预检 `snapshot` | 版本号标识材料版本；快照绑定定版前检查的版本及文件，同版编辑也改变快照 |
| 项目仓库配置和提示词 revision | 各自的编辑基线 |
| session revision | 原生命令 CAS |
| topic logEpoch/seq | 投影日志代际与顺序，非 AIReq bootstrap 水位 |
| 在线人员快照 `revision` | 仅排序在线人员投影 |

AIReq 事件与 bootstrap 不提供全局事件水位，不承诺持久重放或跨重启 exactly-once。

### Requirement: 4. CAS 与幂等

服务端 SHALL 按操作身份和内容识别重复提交。

#### Scenario: 编号复用

- **WHEN** 修改业务参数后用同一操作编号再提交 command
- **THEN** 服务端拒绝复用该编号。

**4. CAS 与幂等的适用范围与边界**

`command` 和 `projects.saveRepository` 按实际工号、clientId、operationId 保存回执或结果。同 ID 同内容显式重试优先返回原值，内容不同则拒绝。`expectedRevision` 不入摘要，仅首次写入比对：

- `command` 摘要含业务目标（`projectId`／`irId`）和参数，不含阅读选择或第三参 `expectedRevision`。普通写入首次接纳时比对 workflow revision。
- `projects.saveRepository` 仅按当前页快照中的现有项目 ID 保存配置，不接收项目名或创建参数；比对该项目配置 revision。

确认版本与评审均按操作编号去重，不比对 workflow revision：

- 确认须提交预检 `snapshot`。材料漂移或已定版则 RPC 拒绝；版本和文件仍匹配且未定版时按当前规则复核，通过后固定预检范围内的文件，记录确认人和时间。复核失败时 `result.documentValidation` 与 `receipt` 同级。
- 评审不提交预检快照，捕获接纳时最新已保存材料供独立评审。

`prompts.save` 只有 `expectedRevision`，无 `operationId`。`clearDiscussionHistory` 按当前讨论的 `logEpoch`、`seq` 仅清空确认时的记录，服务端提交后通知订阅者，客户端重连只重读。

原生命令先解析 envelope、核对身份和请求工作区，再按 actor/session/commandId 查决定。首发用空会话键。完整请求相同则返回原 ACK，不因首次成功后 revision 变化重复执行；同 ID 不同输入则拒绝。仅新命令校验 `COMMANDS_REQUIRING_BASE_REVISION`。Web 拒绝定位行命令和信封字段 `baseLogEpoch`；订阅恢复仍用 `logEpoch`。陈旧请求不改变事实、队列或水位。

两个入口均可查询同一接纳归属下的决定。只有明确未交付的输入可手工重发，新命令登记后才消费重放记录；查询为 unknown 不触发重放。

accepted 只表示已接纳，回合状态和后台执行结果看会话投影，不读回执。无需变化返回 noop，未实现返回 rejected 和明确的 reasonCode。业务命令重启与去重规则见[服务端契约](../../../../../packages/server/src/aireq/CONTRACT.md#调用与回执)。

### Requirement: 5. 失效通知与重连

重连 SHALL 恢复订阅并重读事实，不自动重放写入。

#### Scenario: 重连后不自动重放变更操作

- **WHEN** 接纳 create/send/save/confirm 类变更后断线重连
- **THEN** 只替换 accessor、attachment 和订阅，重新绑定广播、重读投影，入站偏好只应用一次。同一工号生命周期内保留组件挂载、store、正文与附件草稿，不自动重放先前变更。

**5. 失效通知与重连的适用范围与边界**

`createRemoteAIReqDataSource` 先订阅 onDidChange，再读 bootstrap 和项目 workspace。读取时捕获失效代次，期间有事件则丢弃结果并补读；初始化失败释放订阅。后续 metadata 刷新同时最多一个请求在途，期间再失效则继续补读。dispose 和读取代次使迟到响应失效。

事件只使投影失效。刷新错误可见，后续读取可修复；刷新不抢导航、不覆盖 dirty prompt，保存不清除期间的新编辑。通用 command 先返回已接纳回执，元数据重读失败只使投影失效，不改判提交失败或自动重提。

- 首次普通读取允许部分成功，所选失败项目无可用数据则报错。`projects.refreshSnapshot` 仅在完整云龙目录读取成功后替换本页快照；刷新期间及失败后普通读取仍用旧快照。其他页面和自动同步不改变已绑定快照。
- `retrySession` 用与 `readWorkflow` 同源的页面目录和当前工作流校验目标。
- 空参数 `proposals.syncToRedZone` 接纳时固定本页已加载的云龙目录，无目录则拒绝；提交传输端口时只取最新定版需求快照。同页在途请求可复用结果，不承诺永久去重或 exactly-once。

连接关闭或出错即终结旧 pending 请求。有限退避后可显式重连，退出工号终止旧连接尝试。
