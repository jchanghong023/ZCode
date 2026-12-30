# 连接身份、版本与顺序 Specification

## Purpose

规定连接身份、工作区隔离、并发写入、订阅恢复与附件传输的边界。

服务清单见[契约设计](../aireq-contract-design/spec.md)，发布与网络可达性见[后端拓扑](../../../docs/architecture/backend-topology.md)。

**源码依据**

- 身份与业务分派：[`identity.ts`](../../../packages/server/src/aireq/identity.ts)、[`service.ts`](../../../packages/server/src/aireq/service.ts)、[`remote-operations.ts`](../../../packages/services/src/aireq/remote-operations.ts)。
- 浏览器连接、装配与失效：[`main.tsx`](../../../packages/web/src/main.tsx)、[`channelWebSocket.ts`](../../../packages/client/src/channelWebSocket.ts)、[`remote-data-source.ts`](../../../packages/ui/src/aireq/shell/remote-data-source.ts)。
- 传输：`packages/rpc/src/{protocol,serialization,proxy-channel,channelClient,channelServer}.ts`。原生 CAS 与 topic：`packages/server/src/native/{runtime,zcodeAgent}.ts`。协议版本及会话投影：`packages/shared/src/zcode-protocol-v4/{core,snapshot,sessions-index}.ts`。

## Requirements

### Requirement: 1. 身份来源

AIReq SHALL 在建立业务连接前校验公司账号。

#### Scenario: 身份不匹配

- **WHEN** 请求中的身份与连接身份不一致
- **THEN** 服务端拒绝请求。

**连接与身份**

Web 入口管理连接，首次连接固定持久的 `getV4ClientId()` 值，供 AIReq 身份、WebSocket、v4 握手及命令共用；工号取自 `EmployeeEntry`。`AIReqIdentity` 仅接受两项：

- `employeeId`：公司账号，9 位纯数字或一个英文字母加完整工号（8 位数字或 `wx` 加 7 位数字）。导入、登录接受大写，连接前转小写。
- `clientId`：非空白字符串，最长 200，不限于 UUID。

`/ws` 查询只允许上述两项（必填）和可选 UUID `pageId`，各限一次，拒绝场景参数。每次加载页面生成独立 `pageId`，重连沿用；它不是身份或凭据。服务端按工号、clientId、pageId 绑定页面云龙快照，最后连接断开后保留 30 分钟；省略 pageId 则只在当前连接保留。

升级前校验业务身份和系统白名单。`getConnectionServices` 冻结身份；bootstrap/call 的 employee/client、原生命令的 `envelope.clientId` 须精确匹配。项目树和目录解析共用该身份；请求上下文用 `AsyncLocalStorage`，不用全局可变工号。

工作流按项目、IR、会话校验归属，记录执行工号。Release 只限定项目版本范围和归属，不作会话键。方案评审和文档确认校验当前项目名单，普通讨论不限名单。

独立 Chat `/chat` 使用 `/ws/chat`，查询仅接受匿名 UUID `clientId`，不接收工号或 pageId，不共享 AIReq 目录快照。

**网络准入**

`ZCODE_SERVER_HOST` 控制绑定地址，根命令 `bun run dev`、`bun run prod` 默认监听所有接口（`0.0.0.0`）。网页开发服务输出本机真实 IPv4。页面、HTTP/API 和两个 WebSocket 入口由部署路由、防火墙限制可达性，不按 Host、Origin 或对端 IP 准入；业务层仍按工号和项目角色准入、留痕、授权。

- 未配置公开来源时，换用其他 Host、非同源 Origin，配置接口仍返回正常 JSON；两入口各自查询和业务身份有效即可建立二进制连接。
- 真实 IP 与回环地址访问页面、HTTP/API、WebSocket 内容相同；地址和代理方式不改变黄区 Chat 共用的 TUI 会话范围。

### Requirement: 启动追加管理员

AIReq SHALL 支持根内 `aireq.yaml` 的 `appendAdmins` 字符串列表，仅对当前进程追加管理员，并保留内置管理员 `g00000000`；旧 `--append-admin` 单项参数按启动配置规则拒绝。

#### Scenario: 本次启动追加多个管理员

- **WHEN** dev、prod 或离线程序启动时配置多个有效公司账号
- **THEN** 账号经 trim、转小写、去重后均可进入工作台、管理系统白名单和项目角色，并拥有全部项目的开发与测试权限；浏览器按服务端返回的当前账号 `roleAdministrator` 显示操作。

#### Scenario: 配置无效

- **WHEN** 任一追加账号为空或不符合公司账号格式
- **THEN** 启动失败并指出 appendAdmins 字段无效，不开放服务监听。

#### Scenario: 移除追加名单后重新启动

- **WHEN** 删除 `appendAdmins` 后重新启动服务
- **THEN** 追加权限失效，按白名单和项目角色重新准入、授权；内置管理员仍有效，追加名单不入库。

#### Scenario: 追加账号的人员信息

- **WHEN** 追加管理员在系统白名单中有人员记录，或名单被替换
- **THEN** 姓名和工号取自白名单，无记录则按账号回退显示，不虚构人员；替换名单不撤销本次启动权限。

### Requirement: 项目角色

只有管理员 SHALL 有权添加或删除项目角色成员。

#### Scenario: 普通用户接口写入项目角色被拒

- **WHEN** 非管理员连接的工号通过接口调用 addProjectRoleMember 或 removeProjectRoleMember
- **THEN** 工作流拒绝写入且名单保持不变，普通用户的添加与删除按钮保持禁用并提示通过项目负责人向管理员申请。

**准入与权限**

所有准入用户可从顶栏「权限管理」进入「项目角色」，查看相同的开发、测试名单和增删按钮。顶栏单行显示「名称 工号」，内置管理员 `g00000000` 显示「管理员 00000000」。两表均为「名称」「工号」两列，删除在工号列末。名称随系统白名单更新重读，缺失显示「—」。

- 内置和本次启动追加的管理员在所有项目兼具开发、测试权限；其余按当前账号的工号查所选项目名单。同项目同角色工号唯一，可兼任两角。
- 所有人可参加本区需求或方案讨论、查阅文档，聊天不限项目角色；黄区用户可发起需求评审。开发、测试均可评审方案和确认最新版，确认记录用实际提交工号。
- 项目选择器与名单间显示当前工号的角色及可执行操作，区分开发、测试、双角色、未入名单和管理员继承双权限，说明能否评审方案、确认最新版。摘要复用 `hasProjectRole` 和已读名单投影，不新增状态所有者或接口。当前工号行标「本人」，不为继承权限虚构行。

**名单操作**

- 页标题、项目选择器、权限摘要及两表标题、操作入口、搜索框固定在滚动区外。两表独立滚动，表头置顶；各自按中文名、英文名、工号或账号做不区分大小写的包含搜索，修改时仅该表回顶，无匹配则提示。切换项目清空两处搜索。
- 工作流持有名单，所有用户通过 `readWorkflow.view.projectRoleMembers` 读取有效成员。管理员在对应表选中成员并确认删除。增删须核对管理员身份、项目、角色、工号和当前版本，拒绝重复添加或过期操作。成功后记录操作者并通知所有连接重读，后续开发／测试操作按新名单校验；恢复连接只重读。
- 管理员可在任一表「添加」左侧导入 XLSX，沿用系统白名单六列、格式、大小限制及空部门跳过规则。每行账号和工号须匹配当前白名单同一人，姓名等信息仍取自白名单。格式或匹配错误标明工作表和行，整批拒绝。服务端完整解析后复核项目和名单，由工作流一次追加到所选项目及角色，跳过该角色已有成员，返回新增、跳过数。

**验收**

- 核对各身份名单与按钮一致、管理员增删、普通用户接口拒写、双角色独立、重复添加和过期操作拒绝、跨项目隔离及移除后不能再以该角色写入。
- 浏览器用普通、单角色、双角色、管理员工号检查摘要、本人行、编辑按钮；同一用户切换不同角色的项目，摘要和能力随之更新。核对长名单滚动时控件位置、独立搜索、清空及无匹配提示；覆盖两角色导入、重复提交、错行整批拒绝及普通用户禁止导入。

### Requirement: 系统白名单

AIReq SHALL 按部署实例维护各项目共用的系统白名单。

#### Scenario: 未准入账号

- **WHEN** 非管理员的账号不在白名单中且尝试连接工作台
- **THEN** 升级前拒绝连接，提示账号未加入白名单并聚焦账号框。

**准入和显示**

AIReq 服务持久化名单。每次进入工作台，HTTP 在 WebSocket 升级前精确匹配公司账号，内置及本次追加管理员除外。被拒者可在入口直接改账号重提；已连接账号被移除时断开并返回该入口。账号改配另一工号时断开旧连接。个人 Chat 独立准入。

「权限管理」中的「系统白名单」仅管理员可用。固定页头、导入导出、搜索和表下分页区；仅人员表滚动，表头置顶。翻页回到新页顶部，改搜索回到结果首页顶部。

**XLSX 导入导出**

1. 流式校验 ZIP 条目数、单项和累计实际解压大小，通过才解析。按各表首行匹配「账号、工号、中文名、英文名、昵称、部门」，忽略「群组」列和无名单列的附注表；只匹配部分列则列出工作表和缺失列，整批拒绝。
2. 部门为空或全空白的行直接跳过，不校验账号、工号或查重。工号存为字符串：任意 8 位数字（含 `00`、`30`、`60` 开头），数值单元格左补零；或文本 `wx` 加 7 位数字，完整保留。文件内工号重复或行不合法则整批拒绝，指出表、行号；账号、工号格式错误分别标明字段。
3. 合并按工号新增或更新；确认替换则以有部门的有效行为全量名单，无可导入成员时拒绝替换。完整解析且名单版本匹配才写入，旧页不得覆盖新版本。失败可在弹窗重读最新名单，保留文件和替换选项，不执行导入；管理员核对后须明确重提，服务端再验版本。
4. 按上述六列顺序导出 XLSX，工号为文本，可回导；旧记录部门为空仍跳过。

**人员与角色**

项目开发、测试成员和 IR 可写人员字段共用白名单目录，按账号、工号、中文名、英文名或昵称搜索。人员列表、下拉选项和在线名单显示工号。服务端写入角色或 IR 人员时复核新选账号仍在名单。关联责任人多选保留云龙已有结构化条目，允许明确移除，新增限白名单人员。

项目角色绑定工号，按当前白名单投影登录账号；改账号后角色随人，旧账号复用不继承。旧角色首次迁移按已有白名单绑定，无法识别者须重加。

**验收（虚构人员）**

- 浏览器核对长名单滚动及翻页时固定区域位置；导入两种工号并以文本导出；用大写 `hwx` 格式账号登录、刷新恢复，核对顶栏及在线名单工号完整。覆盖有无部门混排及全空部门拒绝替换。
- 覆盖带群组列导入、数字补零、去群组导出和回导、合并与替换、重复行／缺列／超限整批拒绝、非管理员拒绝、移除断连、内置管理员保留准入、旧账号复用不继承角色和编辑关联责任人保留旧条目。

### Requirement: 2. 工作区与会话

会话服务 SHALL 隔离工作区及不同身份的私有草稿。

#### Scenario: 切换工号后的草稿隔离

- **WHEN** 同一浏览器从工号 A 切换到工号 B 后查看未发送正文与附件
- **THEN** 工号 B 看不到工号 A 的未发送正文、附件与输入历史，而已发送内容按会话权限仍可共享读取并显示原提交人。

**工作区**

- 不透明的 `backend.id`、`workspaceIdentity` 只作隔离，不展示来源或区分产品模式。会话服务优先用非空 workspaceIdentity，否则按主机和规范工作路径生成稳定身份。wire 的完整 workspace 引用须含 workspacePath 和 workspaceKey，调用方不得另造与请求不符的 key。
- 浏览器复用当前 WebSocket 基础服务，不按工作区注册桌面远程连接。显式指定旧远程目标或远程会话 ID 时不回退当前后端；只有稳定 workspaceIdentity 时正常请求并按它隔离。
- Web 命令只认外层工作区，拒绝 `envelope.workspace`，内部引用由服务端派生。命令、分页、会话、附件、订阅均校验业务绑定和 workspace。Project 树只列当前业务中连接身份可访问的会话，不枚举宿主目录或他人私有草稿。

**会话归属**

原生会话绑定和项目目录由工作流即时只读查询提供。绑定不逐项目重读完整 workflow；目录一次取项目工作区与 canonical 会话映射。只复制所需结果，不另存目录缓存，不改变 revision、状态或事件。公开资格以当前项目及 IR 的 canonical 引用为准；原边界仍须过滤故障会话、核验私有草稿 actor 和 Skill 私有归属、精确匹配 workspace。

浏览器选 SR 只定位文档；工作流读取和会话恢复按项目、IR、Agent 定位原生会话，不接收 SR。`origin:"realUser"` 行用接纳时已校验的 clientId，引导和跟进交付时保留原命令及提交人。实时帧、快照、分页共用行事实。

各 Agent 会话按权限共享已发送消息、附件和评审结果；未发送正文、附件和输入历史按工号、客户端、工作区、会话隔离。用两个工号和两个浏览器会话验收共享读取、发送人显示、切工号及同工号跨浏览器的草稿隔离。

### Requirement: 3. 相互独立的版本

业务契约、协议、材料、会话与投影 SHALL 使用各自的版本标识。

#### Scenario: 客户端契约版本不匹配时拒绝装配

- **WHEN** 客户端的 AIREQ_CONTRACT_VERSION 与服务端 bootstrap 业务契约版本不匹配
- **THEN** 服务端拒绝装配 bootstrap。

| 版本或标识 | 含义 |
| --- | --- |
| `AIREQ_CONTRACT_VERSION=49` | bootstrap 业务契约 |
| Protocol v4 wire `3` | hello/clientHello 与二进制 wire 版本 |
| snapshot `protocolVersion=1` | 会话投影格式，不是 wire 版本 |
| workflow revision | 普通业务写入的 CAS 基线 |
| 文档版本号、预检 `snapshot` | 版本号描述材料版本；快照标识绑定定版前检查的版本及文件，同版编辑也会改变快照 |
| 项目仓库配置和提示词 revision | 各自的编辑基线，不互相替代 |
| session revision | 原生命令 CAS |
| topic logEpoch/seq | 投影日志代际与顺序，不是 AIReq bootstrap 水位 |

AIReq 事件和 bootstrap 不提供全局事件水位，不承诺持久重放或跨重启 exactly-once。在线人员快照的 `revision` 只用于在线人员投影排序。

### Requirement: 4. CAS 与幂等

服务端 SHALL 按操作身份和内容识别重复提交。

#### Scenario: 编号复用

- **WHEN** 以相同操作编号修改业务参数后再次提交 command
- **THEN** 服务端拒绝复用该编号。

**业务写入**

`command` 按 employee/client/operationId 保存回执，`projects.saveRepository` 按实际工号、clientId、operationId 去重。均先查重：同编号同内容显式重试复用结果，改内容则拒绝。`expectedRevision` 不入摘要，仅首次写入校验：

- `command` 摘要含业务目标（projectId／irId）和参数，排除阅读选择与第三参 expectedRevision；普通写入接纳时比对 workflow revision。
- `projects.saveRepository` 只以当前页快照中已有项目 ID 为目标，不接收项目名或创建参数；按配置判重，比对该项目配置 revision。

确认与评审均按操作编号去重，不比对 workflow revision：

- 确认提交预检 `snapshot`。版本或文件漂移、已定版时 RPC 拒绝；否则按当前规则复核，通过后固定预检范围内的文件并记录确认人和时间。不通过时 `result.documentValidation` 与 `receipt` 同级。
- 评审不提交预检快照，捕获接纳时最新已保存材料独立评审。

其他操作：

- Skill 预览用会话、目标、预览 revision 和 operationId，不共享全局事务号。
- `prompts.save` 仅有 expectedRevision，无 operationId。`skillDesign.saveDraft` 无请求 CAS 或 operationId，按提交顺序覆盖可编辑字段，保留会话补充记录。
- `clearDiscussionHistory` 按当前讨论的 logEpoch 和 seq 只清空确认时的记录；服务端提交后通知订阅者，重连只重读。

**原生命令与回执**

先解析 envelope、核对身份和请求工作区，再按 actor/session/commandId 查决定，首发用空会话键。完整请求相同则返回原 ACK，不因成功后 revision 改变而重复执行；同 ID 不同输入拒绝。仅新命令校验 `COMMANDS_REQUIRING_BASE_REVISION`。Web 拒绝定位行命令和信封字段 `baseLogEpoch`；订阅恢复仍用 logEpoch。陈旧请求不改变事实、队列或水位。

两个入口均可查同一接纳归属的决定。`accepted` 仅表示接纳，回合状态和后台执行结果看会话投影，不读回执；无需变化返回 `noop`，未实现返回 `rejected` 和明确的 reasonCode。仅用户可手工重发明确未交付的输入，新命令登记后才消费重放记录，查询为 `unknown` 不重放。业务命令重启与去重见[服务端契约](../../../packages/server/src/aireq/CONTRACT.md#调用与回执)。

### Requirement: 5. 失效通知与重连

重连 SHALL 恢复订阅并重读事实，不自动重放写入。

#### Scenario: 重连后不自动重放变更操作

- **WHEN** 连接在已接纳 create/send/save/confirm 类变更后断开并重新连接
- **THEN** 重连只替换 accessor、attachment 与订阅并重新绑定广播、重读投影，保留同工号生命周期的草稿，不自动重放先前变更。

**读取与失效**

`createRemoteAIReqDataSource` 先订阅 onDidChange，再读 bootstrap 和项目 workspace。读取时捕获失效代次，期间有事件则丢弃结果并补读；初始化失败释放订阅。后续 metadata 刷新同时只跑一次，再失效则继续补读。dispose 和读取代次使迟到响应失效。

事件只使投影失效。刷新错误可见，可由后续读取修复；不改写通用 command 已先返回的接纳回执，不自动重提。刷新不抢导航或覆盖未保存提示词，保存不清除期间的新编辑。

**页面快照**

- 首次普通读取允许部分成功，所选失败项目无可用数据时报错。`projects.refreshSnapshot` 完整读到云龙目录才替换本页快照，刷新中及失败后普通读取仍用旧快照。其他页面和自动同步不影响已绑定快照。
- `retrySession` 用与 `readWorkflow` 同源的页面目录和当前工作流校验目标。
- 空参 `proposals.syncToRedZone` 接纳时固定本页已加载的云龙目录，无目录则拒绝；提交传输端口时才取当前需求材料。同页在途请求可复用结果，不保证永久去重或 exactly-once。

**连接恢复**

关闭或出错终结旧 pending 请求。重连时同工号生命周期内保持组件挂载、store、正文和附件草稿，入站偏好只应用一次。有限退避后可显式重连，退出工号终止旧连接尝试。

### Requirement: 6. 原生 topic

服务端 SHALL 按连接校验订阅归属。

#### Scenario: 跨连接重订阅被拒

- **WHEN** 一条连接对属于另一连接的订阅发起 resync 或 unsubscribe
- **THEN** resync 返回 fault.subscription.notOwned，非本连接 unsubscribe 被幂等忽略且不删除他人订阅。

- conversation 按会话和 workspace 隔离，seq/logEpoch 归 SessionRecord。即使无人订阅也随投影推进。快照 fromSeq=0、toSeq=当前水位，不推进；增量 `(fromSeq,toSeq]` 每次发布推进一次，同 topic 订阅者区间相同。
- 每次订阅（含重连）生成新 subscriptionId。`createZCodeAgentConnectionScope` 只路由本连接的帧。同连接同目标新订阅确认后替换投影，旧 ID 不同才释放旧订阅，交付新首帧不等退订。未知订阅 resync 返回 `fault.subscription.unknownSubscription`。
- 服务端释放工作区后，迟到 turn 不重建会话或启动下一队列项。仅[个人 Chat](../web-agent-chat/spec.md#requirement-装配接口与状态) 空闲主会话可确认后永久删除，AIReq 讨论和子对话无删除命令。

### Requirement: 7. 浏览器 ID 与附件摘要

浏览器 SHALL 在非回环局域网 HTTP 环境中仍能生成标识与完整附件摘要。

附件对完整字节计算 SHA-256：安全上下文用 WebCrypto，其他支持环境用浏览器 SHA-256 实现。不得改变命令／操作 ID 分配和显式重试时点。

#### Scenario: 非安全上下文下的 UUID 与附件摘要生成

- **WHEN** 客户端通过局域网非 loopback HTTP 访问且无法使用 crypto.randomUUID/subtle
- **THEN** UUID 经 shared createUuid 的 getRandomValues 路径生成、不改写全局 crypto，附件摘要仍为 `sha256:<hex>` 且服务端校验不放宽。

### Requirement: 8. 二进制与协议接线

客户端和服务端 SHALL 使用相同的二进制协议与帧组装规则。

#### Scenario: v4 首帧经通知路径发送

- **WHEN** v4 hello/initialize 完成后客户端订阅 conversation
- **THEN** ACK 与 owned notification 分离，首帧经现有 response 后通知路径发送且客户端重组 wire 帧后才应用逻辑帧。

同源 `/ws` 用 `@zcode/rpc` 的 SocketProtocol。服务端逐连接装配 ChannelServer；`connectViaWebSocket` 用 ArrayBuffer 包装 ISocket，收到 Channel Initialize 后返回 RemoteServiceAccess，客户端才可调用。替换后端须保持字节格式：

- 固定 13 字节帧头：type:u8、id:u32BE、ack:u32BE、payloadLength:u32BE，普通消息 type=1。跨 message 半帧与粘包按 `packages/rpc/src/protocol.ts` 处理，不加透明重放。
- payload 的 header/body 序列化、类型标签、VQL 长度、UTF-8 和二进制 marker 遵循 `serialization.ts`，不用自定义 JSON。
- 请求 ID 限当前连接。Promise success/error、取消、事件 listen/fire/dispose 遵循 channels.shared/channelClient/channelServer。
- ProxyChannel 方法实参为数组；onXxx 是 Event，onDynamicXxx(arg) 是参数化 Event，不作普通 Promise 方法，释放监听即退订。
- v4 wire complete/fragment 沿用 shared wire-codec/wire-assembler 的尺寸、校验和 typed fault。

### Requirement: 9. 附件传输

附件服务 SHALL 校验分块、完整性和读取权限。

#### Scenario: 超过分块上限

- **WHEN** 上传声明 4097 块而其余元数据有效
- **THEN** 服务端在开始阶段拒绝上传。

附件只经 begin/chunk/commit/abort/read 传输，不转移宿主路径。

- begin 绑定 actor、session、workspace、文件名、MIME、总字节、块数和 SHA-256。协议和原生会话服务均限制每附件最多 20 MiB、4096 块，每块最多 512 KiB；其他元数据有效时 4096 块可开始。
- 按序提交，相同已接纳块可复用不可改写。commit 校验完整大小和 `sha256:<hex>` 后返回 ref。发送用同一真实字节；abort 不删除行、队列或提升项已采用的字节。
- 读取核验 workspace、会话、采用行和可见性，不重建已删除会话。其他操作者仅可读已发布共享会话实际采用的附件，不可读私人暂存。
- `attachmentReadV4` 要求 `offset` 非负、`limit` 为 1—512 KiB，返回 `dataBase64`、`mediaType`、`totalBytes`。仅当偏移加分片解码字节数小于总字节数时继续读取，否则无下一片。
