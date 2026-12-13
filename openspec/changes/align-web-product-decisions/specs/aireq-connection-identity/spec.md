# Spec Delta

## MODIFIED Requirements

### Requirement: 1. 身份来源

AIReq SHALL 在建立业务连接前校验公司账号。

#### Scenario: 身份不匹配

- **WHEN** 请求中的身份与连接身份不一致
- **THEN** 服务端拒绝请求。

**身份来源的适用规则与边界**

工作台在受信环境由使用者自报公司账号，连接前核对系统白名单；记录只证明填写的账号，不证明本人操作。固定管理员例外保持不变。人员页面显示白名单中的工号。独立 Chat 使用匿名客户端 ID。

Web entry 持有连接生命周期，首次连接读取持久 `getV4ClientId()` 并固定；工号来自 `EmployeeEntry`。AIReq identity、WebSocket、v4 握手与命令共用同一 clientId。浏览器每次页面加载生成独立的 `pageId`，重连沿用。服务端以工号、clientId 和 `pageId` 绑定页面云龙快照，最后一个连接断开后保留 30 分钟供重连。不传 `pageId` 时仅在当前连接内保留快照，不跨连接复用。

`AIReqIdentity` 仅含 employeeId/clientId：

- employeeId 使用公司账号，格式为一个英文字母加完整工号，或 9 位纯数字。工号可为 8 位数字或 `wx` 加 7 位数字。导入和登录接受大写字母，进入连接前统一为小写。
- clientId 为非空白字符串，长度不超过 200；不额外假定必须为 UUID。
- 额外身份字段拒绝。`/ws` 查询只接受必填 `employeeId`、`clientId` 和 UUID 形式的可选 `pageId`，每项最多出现一次；场景参数拒绝。`pageId` 不是身份字段或凭据。

服务端在升级前验证业务身份；`getConnectionServices` 冻结连接身份，后续 bootstrap/call 的 employee/client 精确匹配，原生命令 envelope.clientId 也匹配。项目树与目录解析通过同一身份读取。请求局部上下文使用 `AsyncLocalStorage`，不用全局可变工号。

独立聊天页面 `/chat` 使用 `/ws/chat`，连接查询只接受 UUID 形式的 `clientId`，不接收工号或 `pageId`，不共享 AIReq 目录快照。

服务绑定地址由 `ZCODE_SERVER_HOST` 控制，根启动命令默认 `0.0.0.0`。产品页面、HTTP/API 和两个 WebSocket 入口均不按请求的 `Host`、`Origin` 或连接对端 IP 准入，网络可达性由部署路由与防火墙约束。在未配置公开来源时，使用其他 Host 和非同源 Origin，配置接口仍返回正常 JSON；`/ws` 和 `/ws/chat` 在各自查询与业务身份有效时仍可建立二进制连接。仅工作台按工号和项目角色执行准入、留痕和业务权限判断。Chat 不设账号、会话成员或网络来源限制，匿名标识只用于区分发送者和回执。
根启动命令 `bun run dev` 与 `bun run prod` 默认监听本机所有接口，Vite 输出本机真实 IPv4 地址；真实 IP 与回环地址访问页面、HTTP/API 和 WebSocket 得到相同内容，黄区 Chat 共用的 TUI 会话范围也不因地址或代理方式而改变。

工作流按项目、IR 和会话校验业务归属，记录执行时的工号，方案评审和文档确认按当前项目名单校验，普通讨论不受名单限制。Release 用于项目版本范围和归属校验，不是会话键。

#### Scenario: 跨标签共享准入账号

- **WHEN** 同一浏览器同一站点的标签页 A 已进入工作台，打开 B 或重启浏览器后再进入
- **THEN** 自动带入已保存的账号，重新检查名单；各标签页的目录、输入和阅读状态仍独立。不能记住账号时不阻断本次进入，明确提示需重新填写。

#### Scenario: 退出、换号与旧连接

- **WHEN** 任一同源标签页显式退出或更换账号
- **THEN** 其他工作台标签页同步结束旧身份并清除旧页面私有状态，退出后重新打开不带入旧账号；换号重新校验，拒绝后不得沿用旧权限或反复重连。已发消息、服务端记录和 Chat 不受影响。

### Requirement: 2. 工作区与会话

会话服务 SHALL 隔离工作区及不同身份的私有草稿。

#### Scenario: 切换工号后的草稿隔离

- **WHEN** 同一浏览器从工号 A 切换到工号 B 后查看未发送正文与附件
- **THEN** 工号 B 看不到工号 A 的未发送正文、附件与输入历史，而已发送内容按会话权限仍可共享读取并显示原提交人。

**工作区与会话的适用规则与边界**

opaque backend.id/workspaceIdentity 用于隔离，不用于来源展示或产品模式分支。会话服务优先使用非空 workspaceIdentity，否则由主机及规范工作路径生成稳定身份；wire 完整 workspace 引用同时含 workspacePath/workspaceKey。调用方不得另造与实际请求不一致的 key。

浏览器的工作区请求使用当前 WebSocket 的基础服务，不按工作区另行注册桌面远程主机连接。显式带有旧远程目标或远程会话 ID 的工作区不回退到当前后端；只有稳定 `workspaceIdentity` 的工作区照常请求并按该身份隔离。

Web 命令以外层请求的工作区为准，拒绝 `envelope.workspace`；服务端派生内部工作区引用。命令、分页、会话、附件及订阅继续检查业务绑定与 workspace。Project 树仅投影当前业务及该连接身份可访问的会话，不枚举宿主目录或他人的私有草稿。

原生会话绑定与项目目录从 workflow owner 的即时只读查询取得最小事实；绑定查询无需逐项目重读完整 workflow，目录一次取得项目工作区及 canonical 会话映射。查询只复制所需结果，不缓存另一份目录、不改变 revision、状态或事件。公开资格仍由当前项目及 IR 的 canonical 引用裁决，故障会话过滤、私有草稿 actor、workspace 精确匹配继续在原边界执行；轻投影不能替代这些校验。

浏览器的 SR 选择只定位文档。工作流读取与会话恢复按项目、IR 和 Agent 定位原生会话，不接收 SR。

`origin:"realUser"` 行使用接纳时已校验的 clientId；引导和跟进在实际交付时保留原命令和提交人。实时帧、快照与分页读取同一行事实。

已发送的消息、附件和评审结果按各 Agent 会话的权限共享。未发送正文、附件和输入历史按工号、客户端、工作区及会话隔离。

验收使用两个工号和两个浏览器会话，核对已发送内容的共享读取、发送人显示、切工号后的草稿隔离及同工号在不同浏览器中的草稿隔离。

### Requirement: 3. 相互独立的版本

业务契约、协议、材料、会话与投影 SHALL 使用各自的版本标识。

#### Scenario: 客户端契约版本不匹配时拒绝装配

- **WHEN** 客户端的 AIREQ_CONTRACT_VERSION 与服务端 bootstrap 业务契约版本不匹配
- **THEN** 浏览器拒绝装配版本不匹配的 bootstrap，各版本标识保持各自独立用途而不互相替代。

**相互独立的版本的适用规则与边界**

| 版本或标识                    | 含义                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `AIREQ_CONTRACT_VERSION`      | bootstrap 业务契约版本；客户端版本不匹配则拒绝装配                           |
| Protocol v4 wire `3`          | hello/clientHello 与二进制 wire 版本                                         |
| snapshot `protocolVersion=1`  | 会话投影格式，不是 wire 版本                                                 |
| workflow revision             | 普通业务写入的 CAS 基线                                                      |
| 文档版本号、预检 `snapshot`   | 版本号描述材料版本；快照标识绑定定版前检查的版本及文件，同版编辑也会改变快照 |
| 项目仓库配置和提示词 revision | 各自的编辑基线，不互相替代                                                   |
| session revision              | 原生命令 CAS                                                                 |
| topic logEpoch/seq            | 投影日志代际与顺序，不是 AIReq bootstrap 水位                                |

AIReq 事件和 bootstrap 不提供全局事件水位，不承诺持久重放或跨重启 exactly-once。在线人员快照的 `revision` 只用于在线人员投影排序。

### Requirement: 4. CAS 与幂等

服务端 SHALL 按操作身份和内容识别重复提交。

#### Scenario: 编号复用

- **WHEN** 以相同操作编号修改业务参数后再次提交 command
- **THEN** 服务端拒绝复用该编号。

**CAS 与幂等的适用规则与边界**

- `command` 按 employee/client/operationId 保存回执，摘要包含业务目标（`projectId`／`irId`）与参数，不包含阅读选择或第三参 `expectedRevision`。同 ID 同内容显式重试返回原回执，同 ID 改内容拒绝。普通写入首次接纳时比对 workflow revision。
- `projects.saveRepository` 以当前页快照中的现有项目 ID 为目标，不接收项目名或创建参数。按实际工号、clientId 和 operationId 去重；同 ID 同配置先复用结果，同 ID 不同配置拒绝。`expectedRevision` 不进入摘要，只在首次写入时比对被编辑项目的配置 revision。
- `prompts.save` 只有 expectedRevision，没有 operationId。
- `clearDiscussionHistory` 使用当前讨论的 `logEpoch` 与 `seq`，只清空确认时的记录。服务端提交后通知订阅者，客户端重连只重读。

原生命令先解析 envelope、核对身份和请求工作区，再按 actor/session/commandId 查决定。相同完整请求返回原 ACK，不因首次成功后的 revision 变化重复执行；同 ID 不同输入拒绝。新命令才校验 `COMMANDS_REQUIRING_BASE_REVISION`。Web 不接纳定位行命令或信封字段 `baseLogEpoch`；订阅恢复仍使用 `logEpoch`。陈旧请求不改变事实、队列或水位。两个入口都可查询同一接纳归属下的决定，不从回执读取回合状态；当前执行事实由会话投影提供。首发使用空会话键。
只有明确未交付的输入可由用户手工重发；重放记录在新命令登记后才消费，查询结果为 unknown 时不触发重放。

accepted 表示已接纳命令，后台执行结果由会话投影提供。无需变化为 noop，未实现为 rejected 与明确 reasonCode。业务命令的重启与去重规则见[服务端契约](../../../packages/server/src/aireq/CONTRACT.md#调用与回执)。

确认版本不比对 workflow revision：提交预检返回的 `snapshot`，只在相同版本及文件仍未定版时按当前规则复核、固定预检范围内的文件并记录确认人及时间。材料漂移或已定版时 RPC 拒绝；快照仍匹配但复核未通过时，`result.documentValidation` 与 `receipt` 同级。评审也不比较 workflow revision，但不提交预检快照，而是捕获接纳时最新已保存材料供独立评审。两者均沿用操作编号去重。

### Requirement: 5. 失效通知与重连

重连 SHALL 恢复订阅并重读事实，不自动重放写入。

#### Scenario: 重连后不自动重放变更操作

- **WHEN** 连接在已接纳 create/send/save/confirm 类变更后断开并重新连接
- **THEN** 重连只替换 accessor、attachment 与订阅并重新绑定广播、重读投影，保留同工号生命周期的草稿，不自动重放先前变更。

**失效通知与重连的适用规则与边界**

`createRemoteAIReqDataSource` 先订阅 onDidChange，再读 bootstrap 和项目 workspace。读取捕获失效代次，期间有事件则丢弃并补读；初始化失败释放订阅。后续 metadata 刷新单 flight，读取期间再失效则继续补读。

事件只失效投影；错误可见，后续读取可修复。刷新不抢占导航、不覆盖 dirty prompt，保存不能清掉保存期间的新编辑。dispose 与读取代次使迟到响应失效。
通用 command 的已接纳业务回执先返回，不被元数据重读失败改写为失败；刷新失败只标记投影失效，不自动重试提交。

`projects.refreshSnapshot` 只在完整云龙目录读取成功时替换该页快照；在途普通读取与失败后的读取仍使用旧快照。首次普通读取可以取得部分成功结果，所选失败项目若没有可用数据则报错。其他页面与自动同步不改变已绑定的快照。`retrySession` 按 `readWorkflow` 同源的页面目录和当前工作流校验目标。空参数 `proposals.syncToRedZone` 在接纳时固定当前页已加载的云龙目录，无目录则拒绝；提交给传输端口时只取最新定版需求快照。同页在途请求可复用结果，不承诺永久去重或 exactly-once。

连接关闭或出错终结旧 pending 请求。重连替换 accessor、attachment 和订阅，保留同一工号生命周期中的组件挂载、store、正文与附件草稿，重新绑定广播且入站偏好只应用一次。有限退避后可显式重连，退出工号终止旧连接尝试。重连只订阅与重读，不自动重放 create/send/save/confirm mutation。
