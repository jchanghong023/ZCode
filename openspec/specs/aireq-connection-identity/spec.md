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

**身份来源的适用规则与边界**

AIReq 使用公司账号登录，并在连接前检查系统白名单。人员页面显示白名单中的工号。独立 Chat 使用匿名客户端 ID。

Web entry 持有连接生命周期，首次连接读取持久 `getV4ClientId()` 并固定；工号来自 `EmployeeEntry`。AIReq identity、WebSocket、v4 握手与命令共用同一 clientId。浏览器每次页面加载生成独立的 `pageId`，重连沿用。服务端以工号、clientId 和 `pageId` 绑定页面云龙快照，最后一个连接断开后保留 30 分钟供重连。不传 `pageId` 时仅在当前连接内保留快照，不跨连接复用。

`AIReqIdentity` 仅含 employeeId/clientId：

- employeeId 使用公司账号，格式为一个英文字母加完整工号，或 9 位纯数字。工号可为 8 位数字或 `wx` 加 7 位数字。导入和登录接受大写字母，进入连接前统一为小写。
- clientId 为非空白字符串，长度不超过 200；不额外假定必须为 UUID。
- 额外身份字段拒绝。`/ws` 查询只接受必填 `employeeId`、`clientId` 和 UUID 形式的可选 `pageId`，每项最多出现一次；场景参数拒绝。`pageId` 不是身份字段或凭据。

服务端在升级前验证业务身份；`getConnectionServices` 冻结连接身份，后续 bootstrap/call 的 employee/client 精确匹配，原生命令 envelope.clientId 也匹配。项目树与目录解析通过同一身份读取。请求局部上下文使用 `AsyncLocalStorage`，不用全局可变工号。

独立聊天页面 `/chat` 使用 `/ws/chat`，连接查询只接受 UUID 形式的 `clientId`，不接收工号或 `pageId`，不共享 AIReq 目录快照。

服务绑定地址由 `ZCODE_SERVER_HOST` 控制，根启动命令默认 `0.0.0.0`。产品页面、HTTP/API 和两个 WebSocket 入口均不按请求的 `Host`、`Origin` 或连接对端 IP 准入，网络可达性由部署路由与防火墙约束。在未配置公开来源时，使用其他 Host 和非同源 Origin，配置接口仍返回正常 JSON；`/ws` 和 `/ws/chat` 在各自查询与业务身份有效时仍可建立二进制连接。工号和项目角色仍由业务层用于准入、留痕和业务权限判断。
根启动命令 `bun run dev` 与 `bun run prod` 默认监听本机所有接口，网页开发服务输出本机真实 IPv4 地址；真实 IP 与回环地址访问页面、HTTP/API 和 WebSocket 得到相同内容，黄区 Chat 共用的 TUI 会话范围也不因地址或代理方式而改变。

工作流按项目、IR 和会话校验业务归属，记录执行时的工号，方案评审和文档确认按当前项目名单校验，普通讨论不受名单限制。Release 用于项目版本范围和归属校验，不是会话键。

### Requirement: 启动追加管理员

AIReq SHALL 支持根内启动配置中的 `appendAdmins` 字符串列表，仅对当前进程追加管理员，并保留内置管理员 `g00000000`；旧 `--append-admin` 单项参数按启动配置规则拒绝。

#### Scenario: 本次启动追加多个管理员

- **WHEN** dev、prod 或离线程序启动时配置多个有效公司账号
- **THEN** 列表按 trim 和小写规范化并去重，所有追加账号均可进入工作台、管理系统白名单和项目角色，并拥有全部项目的开发与测试权限；浏览器根据当前账号的服务端 roleAdministrator 显示相应操作。

#### Scenario: 配置无效

- **WHEN** 任一追加账号为空或不符合公司账号格式
- **THEN** 启动失败并指出 appendAdmins 字段无效，不开放服务监听。

#### Scenario: 移除追加名单后重新启动

- **WHEN** 删除 `appendAdmins` 后重新启动服务
- **THEN** 先前追加账号不再是管理员，准入与项目权限重新按系统白名单和项目角色判断，内置管理员继续有效，数据库中不保存追加管理员名单。

#### Scenario: 追加账号的人员信息

- **WHEN** 追加管理员在系统白名单中有人员记录，或名单被替换
- **THEN** 已有记录时姓名与工号沿用白名单；无记录时沿用现有账号回退显示，不伪造人员记录；本次启动管理员权限不因白名单替换撤销。

### Requirement: 项目角色

只有管理员 SHALL 有权添加或删除项目角色成员。

#### Scenario: 普通用户接口写入项目角色被拒

- **WHEN** 非管理员连接的工号通过接口调用 addProjectRoleMember 或 removeProjectRoleMember
- **THEN** 工作流拒绝写入且名单保持不变，普通用户的添加与删除按钮保持禁用并提示通过项目负责人向管理员申请。

**项目角色的适用规则与边界**

准入工号可从顶栏「权限管理」进入「项目角色」。开发名单和测试名单各显示「名称」「工号」两列，删除操作位于工号列末尾。名称由当前系统白名单提供，缺少名称显示「—」。顶栏显示一行「名称 工号」。内置管理员用 `g00000000` 登录，顶栏显示「管理员 00000000」。白名单更新后按同一来源重读名称。所有准入用户均可查阅两个名单，并能看到添加和删除按钮。普通用户的操作按钮禁用，页面说明通过项目负责人向管理员申请所需角色。管理员在对应表格选择成员，确认后删除指定成员。同一工号可同时属于两个名单，同一项目的同一角色下工号唯一。

管理员包括内置账号 `g00000000` 和本次启动按根内 `aireq.yaml` 的 `appendAdmins` 追加的公司账号，在所有项目都拥有开发和测试权限。其他工号的权限来自该项目名单。所有人可进入本区的需求或方案讨论、查阅文档，黄区用户可发起需求评审。开发和测试均可评审方案和确认最新版；聊天不依据项目角色准入。服务按当前账号对应的工号校验项目角色，确认记录使用实际提交时的工号。

角色管理在项目选择器和名单之间显示当前工号在所选项目的角色与可执行操作。摘要区分开发、测试、开发与测试、未加入名单，以及管理员继承的开发与测试权限；按该项目的有效角色说明方案评审和确认最新版是否可用。角色摘要复用现有 `hasProjectRole` 和已读取的名单投影，不增加状态所有者或接口。名单若包含当前工号，其行显示「本人」，管理员继承权限不产生虚构名单行。

项目页标题、项目选择器、权限摘要及各名单的标题、操作入口和搜索框固定在滚动区域之外。开发和测试列表各有搜索框，按中文名、英文名、工号或账号做不区分大小写的包含匹配。筛选只影响对应名单，修改搜索回到该列表顶部，切换项目清空两处搜索。没有匹配项时显示对应提示。开发和测试列表可独立滚动，各表表头保持在列表顶部。浏览器验收核对长名单滚动时各控件的位置，并覆盖独立搜索、清空和未匹配状态。

管理员可以从开发名单或测试名单的「添加」左侧导入 XLSX。文件沿用系统白名单的六列、格式、大小限制及空部门跳过规则。每行的账号和工号必须匹配当前系统白名单中的同一人，姓名及其他字段仍从白名单显示。服务端在完整解析后重新核对项目和名单，在工作流中一次性追加到所选项目及角色。已在该角色的成员跳过，返回新增和跳过数量。格式或匹配错误指出所在工作表及行，整批不写入。浏览器验收覆盖两种角色、重复提交、错误行导致整批拒绝，以及普通用户不能导入。

工作流持有名单。所有用户从 `readWorkflow.view.projectRoleMembers` 读取有效成员。只有管理员连接可执行 `addProjectRoleMember` 或 `removeProjectRoleMember`。工作流按项目、角色、工号和当前版本校验，成功后记录操作者并通知所有连接重读；接下来提交的开发／测试操作使用更新后的名单。连接恢复只重读。

```mermaid
sequenceDiagram
  participant U as 工作台用户
  participant W as 工作流
  participant A as 管理员
  U->>W: 读取开发和测试名单
  W-->>U: 返回同一名单与当前权限
  A->>W: 按项目、角色和工号添加或删除
  W->>W: 核对管理员身份及动作版本并提交
  W-->>U: 通知名单变化并重读
```

验收覆盖不同身份看到同一名单与按钮、管理员添加和删除、普通用户通过接口写入被拒、双角色独立、重复添加和过期操作被拒、跨项目隔离，以及成员移除后角色写入不再可用。浏览器分别用普通、单角色、双角色和管理员工号核对摘要、本人行与名单编辑按钮；切换至同一用户角色不同的项目后，摘要和能力随所选项目更新。

### Requirement: 系统白名单

AIReq SHALL 按部署实例维护各项目共用的系统白名单。

#### Scenario: 未准入账号

- **WHEN** 非管理员的账号不在白名单中且尝试连接工作台
- **THEN** 升级前拒绝连接，提示账号未加入白名单并聚焦账号框。

**系统白名单的适用规则与边界**

「权限管理」提供管理员专用的「系统白名单」。名单由 AIReq 服务持久化，按部署实例生效，各项目共用。每次进入工作台按公司账号精确匹配，内置管理员 `g00000000` 和本次启动按 `appendAdmins` 追加的管理员均为例外。HTTP 在 AIReq WebSocket 升级前检查，拒绝时在入口说明账号未加入白名单，并聚焦可编辑的账号框，用户可原地更正后提交。已连接且被移除的账号断开后也返回同一入口。个人 Chat 使用自己的连接规则。白名单中账号重新分配给另一工号时，旧连接断开。

白名单页面固定页头、导入导出、搜索和分页区，只在表格区域滚动人员。表头在滚动区顶部固定。翻页从新一页顶部开始，修改搜索回到结果第一页顶部，分页控件固定在表格下方。浏览器验收检查长名单滚动及翻页时，页头、搜索、表头和分页区位置保持稳定。

两个管理员页面先后导入时，旧名单版本不能覆盖新名单。导入失败后可在弹窗重新读取最新名单，保留所选文件和替换选项；重读不执行导入。管理员核对后须再次明确提交，服务端仍校验版本。

管理员可导入公司 XLSX。按工作表第一行的表头匹配「账号、工号、中文名、英文名、昵称、部门」，有「群组」列时跳过该列。跳过部门为空或只有空白字符的行，忽略完全没有名单列的附注工作表。被跳过的行不校验账号和工号，也不参与查重。只匹配到部分名单列时整批拒绝，并列出工作表及缺失列。导入以流式方式先校验 ZIP 条目数量、单项和累计实际解压大小，校验通过后才解析 Excel。工号接受任意 8 位数字（包括 `00`、`30`、`60` 开头）或 `wx` 加 7 位数字，以字符串保存。数值单元格按 8 位补前导零，`wx` 工号以文本导入，完整保留前缀和数字。浏览器验收使用虚构名单验证两种工号导入和文本导出，并用大写的 `hwx` 格式账号登录、刷新后恢复，核对顶栏和在线名单中的完整工号。导入文件内出现重复工号或不合法行时整批拒绝，并指出工作表和行号，账号与工号的格式错误分别指出对应字段。合并导入按工号添加或更新；确认替换后以文件中有部门的有效行作为整份名单，没有可导入的成员时拒绝。操作按名单版本校验，只有完整解析且版本匹配时写入。导出为 XLSX，工号为文本，六列按上述顺序排列。导出的文件可再次导入，部门为空的旧记录仍按同一规则跳过。浏览器验收覆盖有部门和空部门混排，及全部为无部门行时拒绝替换。

项目开发和测试名单的添加操作、IR 可写人员字段通过同一份白名单人员目录选择，支持按账号、工号、中文名、英文名或昵称搜索。人员列表、下拉选项和在线名单显示工号。白名单 XLSX 保留账号和工号两列。角色保存和 IR 人员写入在服务端复核新选账号仍在名单内；项目角色绑定工号，按当前白名单投影登录账号；账号变更后角色随人员生效，旧账号复用时不会继承权限。旧角色首次迁移按已有白名单绑定；无法识别人员的旧角色需重新添加。关联责任人多选保留云龙既有结构化人员条目，支持明确移除，新增项仍须来自白名单。

验收使用虚构人员数据，覆盖带群组列的公司格式、数字工号的补零、导出去除群组列及回导、重复行整批拒绝、合并与替换、非管理员拒绝、移除后断开，内置管理员保留准入、旧账号复用时不继承角色、缺列与超限文件整批拒绝，以及编辑关联责任人时保留既有条目。

### Requirement: 2. 工作区与会话

会话服务 SHALL 隔离工作区及不同身份的私有草稿。

#### Scenario: 切换工号后的草稿隔离

- **WHEN** 同一浏览器从工号 A 切换到工号 B 后查看未发送正文与附件
- **THEN** 工号 B 看不到工号 A 的未发送正文、附件与输入历史，而已发送内容按会话权限仍可共享读取并显示原提交人。

**工作区与会话的适用规则与边界**

opaque backend.id/workspaceIdentity 用于隔离，不用于来源展示或产品模式分支。会话服务优先使用非空 workspaceIdentity，否则由主机及规范工作路径生成稳定身份；wire 完整 workspace 引用同时含 workspacePath/workspaceKey。调用方不得另造与实际请求不一致的 key。

浏览器的工作区请求使用当前 WebSocket 的基础服务，不按工作区另行注册桌面远程主机连接。显式带有旧远程目标或远程会话 ID 的工作区不回退到当前后端；只有稳定 `workspaceIdentity` 的工作区照常请求并按该身份隔离。

Web 命令以外层请求的工作区为准，拒绝 `envelope.workspace`；服务端派生内部工作区引用。命令、分页、会话、附件及订阅继续检查业务绑定与 workspace。Project 树仅投影当前业务及该连接身份可访问的会话，不枚举宿主目录或他人的私有草稿。

原生会话绑定与项目目录从 workflow owner 的即时只读查询取得最小事实；绑定查询无需逐项目重读完整 workflow，目录一次取得项目工作区及 canonical 会话映射。查询只复制所需结果，不缓存另一份目录、不改变 revision、状态或事件。公开资格仍由当前项目及 IR 的 canonical 引用裁决，故障会话过滤、私有草稿 actor 与 Skill 私有归属、workspace 精确匹配继续在原边界执行；轻投影不能替代这些校验。

浏览器的 SR 选择只定位文档。工作流读取与会话恢复按项目、IR 和 Agent 定位原生会话，不接收 SR。

`origin:"realUser"` 行使用接纳时已校验的 clientId；引导和跟进在实际交付时保留原命令和提交人。实时帧、快照与分页读取同一行事实。

已发送的消息、附件和评审结果按各 Agent 会话的权限共享。未发送正文、附件和输入历史按工号、客户端、工作区及会话隔离。

验收使用两个工号和两个浏览器会话，核对已发送内容的共享读取、发送人显示、切工号后的草稿隔离及同工号在不同浏览器中的草稿隔离。

### Requirement: 3. 相互独立的版本

业务契约、协议、材料、会话与投影 SHALL 使用各自的版本标识。

#### Scenario: 客户端契约版本不匹配时拒绝装配

- **WHEN** 客户端的 AIREQ_CONTRACT_VERSION 与服务端 bootstrap 业务契约版本不匹配
- **THEN** 服务端拒绝装配 bootstrap，各版本标识保持各自独立用途而不互相替代。

**相互独立的版本的适用规则与边界**

| 版本或标识                    | 含义                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `AIREQ_CONTRACT_VERSION=49`   | bootstrap 业务契约版本；客户端版本不匹配则拒绝装配                           |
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
- `projects.saveRepository` 以当前页快照中的现有项目 ID 为目标，不接收项目名或创建参数。按实际工号、clientId 和 operationId 去重；同 ID 同配置先复用结果，同 ID 不同配置拒绝。`expectedRevision` 不进入摘要，只在首次写入时比对被编辑项目的配置 revision。Skill 预览另用会话、目标、预览 revision 与 operationId，不共享全局事务号。
- `prompts.save` 只有 expectedRevision，没有 operationId。
- `skillDesign.saveDraft` 没有请求 CAS／operationId，按提交顺序覆盖可编辑字段，不覆盖会话补充记录。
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

`projects.refreshSnapshot` 只在完整云龙目录读取成功时替换该页快照；在途普通读取与失败后的读取仍使用旧快照。首次普通读取可以取得部分成功结果，所选失败项目若没有可用数据则报错。其他页面与自动同步不改变已绑定的快照。`retrySession` 按 `readWorkflow` 同源的页面目录和当前工作流校验目标。空参数 `proposals.syncToRedZone` 在接纳时固定当前页已加载的云龙目录，无目录则拒绝；提交给传输端口时才取当前需求材料。同页在途请求可复用结果，不承诺永久去重或 exactly-once。

连接关闭或出错终结旧 pending 请求。重连替换 accessor、attachment 和订阅，保留同一工号生命周期中的组件挂载、store、正文与附件草稿，重新绑定广播且入站偏好只应用一次。有限退避后可显式重连，退出工号终止旧连接尝试。重连只订阅与重读，不自动重放 create/send/save/confirm mutation。

### Requirement: 6. 原生 topic

服务端 SHALL 按连接校验订阅归属。

#### Scenario: 跨连接重订阅被拒

- **WHEN** 一条连接对属于另一连接的订阅发起 resync 或 unsubscribe
- **THEN** resync 返回 fault.subscription.notOwned，非本连接 unsubscribe 被幂等忽略且不删除他人订阅。

**原生 topic的适用规则与边界**

- conversation 的 seq/logEpoch 属于 SessionRecord。
- 快照 fromSeq=0、toSeq=当前水位，不推进；增量 `(fromSeq,toSeq]` 每条发布推进一次，同 topic 订阅者使用相同区间。
- conversation 随投影推进，即使暂无订阅者。
- 每次订阅生成新 subscriptionId；`createZCodeAgentConnectionScope` 只路由本连接所属帧。同一连接对同一目标的新订阅在确认后替换投影并释放不同 ID 的旧订阅，不等待旧订阅退订才交付新首帧；同一 ID 不退订。重连重新订阅，不复用旧 ID。
- 跨连接 resync 为 `fault.subscription.notOwned`，未知订阅为 `fault.subscription.unknownSubscription`；非本连接 unsubscribe 幂等忽略，不删除他人订阅。
- conversation 按会话及 workspace 隔离。服务端释放工作区后，迟到 turn 不重新创建会话或启动下一队列项。只有[个人 Chat](../web-agent-chat/spec.md#requirement-装配接口与状态) 的空闲主会话可确认后永久删除，AIReq 讨论和子对话不提供删除命令。

### Requirement: 7. 浏览器 ID 与附件摘要

浏览器 SHALL 在非回环局域网 HTTP 环境中仍能生成标识与完整附件摘要。

局域网非 loopback HTTP 不能依赖 crypto.randomUUID/subtle。普通浏览器 UUID 使用 shared createUuid 的 getRandomValues 路径，不改写全局 crypto，不改变命令／操作 ID 分配和显式重试时点。附件仍提交完整字节 `sha256:<hex>`：安全上下文用 WebCrypto，其他支持环境用浏览器 SHA-256 实现，不放宽服务端校验。

#### Scenario: 非安全上下文下的 UUID 与附件摘要生成

- **WHEN** 客户端通过局域网非 loopback HTTP 访问且无法使用 crypto.randomUUID/subtle
- **THEN** UUID 经 shared createUuid 的 getRandomValues 路径生成、全局 crypto 与命令／操作 ID 分配不变，附件摘要仍为完整字节 sha256:<hex> 且服务端校验不放宽。

### Requirement: 8. 二进制与协议接线

客户端和服务端 SHALL 使用相同的二进制协议与帧组装规则。

#### Scenario: v4 首帧经通知路径发送

- **WHEN** v4 hello/initialize 完成后客户端订阅 conversation
- **THEN** ACK 与 owned notification 分离，首帧经现有 response 后通知路径发送且客户端重组 wire 帧后才应用逻辑帧。

**二进制与协议接线的适用规则与边界**

同源 `/ws` 使用 `@zcode/rpc` 的 SocketProtocol。`connectViaWebSocket` 用 ArrayBuffer 包装 ISocket，收到 Channel Initialize 后返回 RemoteServiceAccess。替换后端须实现相同字节格式：

- 帧头固定 13 字节：type:u8、id:u32BE、ack:u32BE、payloadLength:u32BE，普通消息 type=1；跨 message 半帧与粘包按 `packages/rpc/src/protocol.ts`，不增加透明重放。
- payload 的 header/body 序列化、类型标签、VQL 长度、UTF-8 与二进制 marker 按 `serialization.ts`，不能替换成自定义 JSON。
- 服务端为每条连接装配 ChannelServer，客户端在收到 Initialize 后发起调用。
- 请求 ID 对应当前连接，Promise success/error、取消、事件 listen/fire/dispose 按 channels.shared/channelClient/channelServer。
- ProxyChannel 方法实参为数组；onXxx 为 Event，onDynamicXxx(arg) 为参数化 Event，释放监听即退订，不作为普通 Promise 方法。

v4 hello/initialize 后订阅 conversation，ACK 与 owned notification 分离；首帧经现有 response 后通知路径发送。wire complete/fragment 使用 shared wire-codec/wire-assembler 的尺寸、校验与 typed fault，客户端重组后才应用逻辑帧。

### Requirement: 9. 附件传输

附件服务 SHALL 校验分块、完整性和读取权限。

#### Scenario: 超过分块上限

- **WHEN** 上传声明 4097 块而其余元数据有效
- **THEN** 服务端在开始阶段拒绝上传。

**附件传输的适用规则与边界**

附件通过 begin/chunk/commit/abort/read，不经宿主路径转移。begin 绑定 actor、session、workspace、文件名、MIME、总字节／块数及 SHA-256；协议和原生会话服务统一限制为每个附件最多 20 MiB、4096 块，每块不超过 512 KiB。其余元数据有效时，声明 4096 块可开始上传，4097 块须在开始时拒绝。块按序提交，相同已接纳块可复用但不可改写；commit 校验完整大小与 `sha256:<hex>` 后返回 ref。

发送采用同一真实字节。abort 不删除已被行、队列或提升项采用的字节；读取核实 workspace／会话／采用行和可见性。其他操作者只可读取已发布共享会话真实采用的附件，不可读取私人暂存。`attachmentReadV4` 的 `offset` 非负、`limit` 为 1—512 KiB，返回 `dataBase64`、`mediaType` 和 `totalBytes`。请求偏移加分片解码后的字节数小于总字节数时继续读取；到达或超过末尾则没有下一片。会话已删除不能因读取重建。
