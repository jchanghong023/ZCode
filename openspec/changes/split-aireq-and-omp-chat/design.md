# Design

## Context

目标与交付物见 [提案](proposal.md)。依据为 [产品决策](../../../DECISIONS.md)，下表是源码观察，不是成品验收结果。

| 目前耦合的位置 | 对重构的约束 |
| --- | --- |
| `packages/server/src/production/server.ts` 先开业务库、探测模型，再同时装配工作流与个人聊天；自由讨论直接使用 `chatServices` | 只改网址仍会创建另一产品的数据，模型异常也可能阻止启动 |
| `packages/server/src/native/zcodeAgent.ts` 直接导入业务身份、存储、技能和错误；`chat/service.ts` 注入 TUI 历史 | 不能仅换两个入口文件；共用会话执行与选择会话来源必须分离 |
| `packages/web/vite.config.ts`、`scripts/build-production.ts` 按两页打包，Android 地址处理和 E2E 固定黄区 `/chat` | 构建依赖、路由、发现、下载、测试地址、应用显示名须一起切换 |
| `aireq/service.ts` 用进程内串行队列；`catalogue-source.ts` 已取定版快照；`file-exchange.ts` 覆盖固定文件即返回完成 | 复用已定版选择与红区恢复，不把本地写完当发送确认。主规格仍允许草稿，须显式修改 |
| `workflow-document-actions.ts` 以预检和实际文件复核定版；`zone-receiver.ts` 与 `workflow.ts` 已分离接纳、投递 | 用同一事务登记交接意图；不能仅在 UI 增加“已核对”复选框 |
| `scripts/aireq-windows-desktop.cs` 已有互斥、进程组与诊断；Linux `managed-service/linux.ts` 依赖 root 和系统级 systemd | Windows 复用桌面生命周期能力，Linux 改为普通用户进程，不把系统服务包一层命令继续调用 |

## Goals / Non-Goals

**Goals:**

- 每一产品一个可独立验证的依赖图；每个部署实例只有一个业务写入者。共享代码不共享进程内单例、实例目录或个人历史。
- 同一事实只提交一次：配置期望值不等于实际运行值，发送确认不等于接收，接收不等于文件可读，文件可读不等于开发已核对。
- 先用可交付宿主验证最可能阻断方案的外部条件，再并行做产品、工作流及平台交付。每个阶段有可从外部观察的退出条件。

**Non-Goals:**

- 不重写 OMP，不建设第二套模型、工具、审批或桌面调度系统；不做微服务、多机选主、双向同步、自动更新或自动备份。
- 不迁移旧应用，不留双栈入口、兼容别名、旧 APK 协商层。不自动清理旧目录，不删除外置项目、外部数据根或 OMP 原生配置和历史；本次最终验收只显式移除已确认归属的旧安装程序目录。不重画已有业务界面。

## Decisions

### 1. 一个仓库，两组装配入口，共享深模块

沿用 Bun、TypeScript、React/Vite、Hono、现行包公开入口及 v4 会话协议。将产品差异留在编译入口，不把所有功能编进一个包再靠运行配置隐藏。AIReq 的黄红区和公司／家庭是同一产品的部署差异，不是四个前端变体。

```mermaid
flowchart TD
  A[AIReq 网页] --> B[AIReq 宿主]
  C[OMP Chat 网页与安卓] --> D[OMP Chat 宿主]
  B --> W[团队工作流和项目材料]
  W --> E[目录与交接]
  B --> T[团队会话来源]
  D --> P[个人 TUI 会话来源]
  T --> N[共用原生会话模块]
  P --> N
  N --> O[OMP SDK]
  B --> M[配置、诊断与管理契约]
  D --> M
```

图中共用模块指复用代码，每个实例独立加载。目标目录按职责收敛，不为每个文件新增包：

| 位置（相对仓库） | 维护源与约束 |
| --- | --- |
| `packages/web`、`packages/ui`、`android-chat` | 两个独立 HTML/Vite 输入和输出清单；提取共用会话视图与连接接口。团队自由讨论不能引用个人入口初始化；安卓只导入个人聊天公开入口及原生桥 |
| `packages/server/src/aireq`、`chat` | 各自的路由、依赖装配、身份及会话来源。团队保留工作流、目录、权限与交接；个人保留 TUI、个人角色、额度、发现和原生会话占用 |
| `packages/server/src/native`、`production` | 会话模块拥有行、附件、队列、回执与订阅；抽出实例存储、SDK 装载、发布副本。将团队专有的身份绑定、材料变化、评审接入移回团队模块；个人索引留在个人模块 |
| `packages/services`、`shared`、`client`、`rpc` | 分组公开 descriptor、校验、DTO 与连接能力；复用传输，不导出全产品万能接口。浏览器不导入服务端实现 |
| `scripts/`、平台宿主、`test/` | 构建以产品清单为输入；启动、打包和用例都从产品及实例选择入口。登记包 exports、架构策略、测试发现路径与禁止依赖，防止公共桶文件重新拉入对方 |

`SessionRuntime` 不再导入工作流身份或 `ProductionStore` 业务初始化。由装配入口传入实例存储和会话来源，来源负责列出、恢复、创建和取得写权；用户发送、停止、审批、工具和子代理仍走真实 SDK。团队按区、项目、IR、讨论类型定位，自由讨论使用独立的区内集合；个人按 SDK 原生日志定位，不复制日志。即使工作目录相同，来源也不能互换。文件交付由会话模块按实例及会话登记不可变副本，只有个人聊天与自由讨论注册发布工具，删除提交后链接立即失效。

### 2. 接口切换与独立发布

- 各构建仅输出一个 `/`，旧 `/chat` 和 `/chat/` 在静态回退之前拒绝。保留 `/ws` 业务通道、`/ws/chat` 个人通道这两个独立地址，各只在其产品注册。自由讨论使用 AIReq 工号连接下独立的团队会话作用域，不借用匿名 Chat；下载复用现有 HTTP 文件路径但按本产品发布登记解析。桌面、手机和 APK 同批切换地址、握手、发现和下载路径。发现只在可供局域网访问的个人宿主启用。
- 个人产品继续沿用 `profile: glm`、默认全网卡、回环／真实 IP／代理下同一运行账号会话可见性。Android 裸 IP 默认端口与个人成品统一为 9335，完整地址保留显式端口，发现返回实际端口。AIReq 公司黄区及独立红区默认 9336，家庭红区默认 9436。开发和验收端口隔离且避开模型端口。端口是可配置默认值，不参与会话归属。
- 保留团队的工作流角色校验。管理默认模型通过团队专用读写操作调用 OMP 配置能力，按管理员身份和读取版本提交，拒绝过期写入；不下发凭据，不给普通用户开放个人全局写方法。提供商目录、启停和凭据仍归 OMP，不在工作台暴露。会话选模不回写默认值。统一的 `computer` 参数同时传给两项 SDK 设置，不写回用户配置。
- 业务契约版本与原生 v4 分离。`proposals.syncToRedZone` 继续按当前页无参发起，返回本次编号和接纳事实；新增 `handoff.readStatus`、`proposals.acknowledgeBasis` 与团队模型配置读写。操作登记、参数形状、能力、权限、提交及通知与消费者同批落地。客户端按实例重读，重连不重放写入。个人 Web 及 APK 识别当前个人协议，不兼容明确提示安装匹配版本，不保留旧协议。
- 每个产品有独立的版本来源，同一产品的安装器、管理窗口、CLI、日志、网页及 APK 引用同一发布标识。构建记录提交、Bun、SDK 版本与摘要、网页摘要、契约和数据格式版本。清单的 `commit` 是构建时工作树的 `HEAD` 基线；若构建包含未提交改动，仅凭该字段不能复现包，不把它当作完整源码快照。AIReq 的 Windows 与 Linux 可复用同一份已验收网页；不得复用另一产品的网页目录。APK 从个人聊天同源代码构建本地页面。不是给两个 ZIP 改名。

### 3. 实例管理与平台生命周期

以产品、规范化根目录和 AIReq 区定位实例。CLI、GUI 共用同一组管理命令和配置校验；启动入口一次解析后传递不可变配置。运行实例通过本机管理通道返回真实版本、进程代次、就绪、地址、活动任务、内存、最近失败和交接摘要。Windows 使用当前用户命名管道，Linux 使用本机用户临时目录的 Unix socket，不在 NFS 上创建 socket，不新增浏览器调试接口。跨进程响应校验实例标识和代次；只读命令不启动后端或重新提交任务。

建议命令面：安装器 `install/upgrade/repair/uninstall`；已部署程序 `run/start/status/stop/restart/config/backup/restore/doctor`，Windows 另有 `autostart`。`--root`、`--zone`、`--json`、`--wait`、`--force` 按操作适用。CLI 帮助列出所需参数；结构化 stdout 区分操作结果、实例状态和错误码，stderr 留给诊断。退出码 0 表示命令已完成（查询可成功返回已停止），2 为输入错误，3 为忙或冲突，1 为执行失败；无交互时缺参数立即退出，不能等弹窗。安装/启动返回成功前须证明目标已就绪；部分实例失败逐项报告，不冒充全部成功。

```mermaid
stateDiagram-v2
  [*] --> 已停止
  已停止 --> 启动中: 显式启动或登录
  启动中 --> 运行中: 存储和监听就绪
  启动中 --> 失败: 配置或必要资源不可用
  运行中 --> 排空中: 确认等待或强制停止
  排空中 --> 已停止: 关闭写入者及监听
  运行中 --> 恢复中: 异常退出
  恢复中 --> 启动中: 未超过连续失败上限
  恢复中 --> 失败: 达到上限
  失败 --> 启动中: 修正后显式启动
```

- Windows：在已有 C# 无窗口启动器基础上，使用系统原生桌面控件与托盘，共用当前用户常驻管理进程和进程组，不引入 Electron 或网页管理服务器。单 EXE 内含离线负载；无参打开安装界面，指定命令不弹窗。每产品一份安装登记，每用户桌面一份管理实例；家庭环境管理两区各一个独立后台。安装位置、快捷方式与卸载登记归安装器；自启以系统实际开关为准。关闭窗口释放窗口资源，不停后台。应用内存按归属进程的私有工作集去重汇总；管理进程只算一次，不递归计入外部浏览器及 TUI。采集不完整时标明不可用，不伪报零。
- Windows 小窗口优先显示状态、版本、运行时长、内存、地址和启停操作；AIReq 增加区选择、云龙模式及交接结果，家庭双区能单独操作。配置、日志、数据目录、备份恢复及诊断作为次级操作。登录启动不弹窗，失败在托盘和管理窗口可见。电脑业务操作始终打开浏览器。
- Linux：离线目录中用同一程序的前台、监督和工作模式。后台启动脱离控制终端，重定向标准流，等就绪回执；前台用于观察。普通账号启动和停止，不写系统目录，不依赖 `systemctl --user`、crontab 或容器。选择监督进程而非单纯 `nohup`，以支持有限重启及状态查询。主机重启后由人工或外部脚本拉起；系统策略清理整组会话是现场验收条件，不以忽略 SIGHUP 作为实测证据。
- 停止、更新和恢复先询问活跃任务，未确认不改变现场。选择等待后暂停新写入、定时生产和新 Agent 回合，允许在途工作结算；强停显式中断并记录未决状态。关闭发现、导入监听、SDK 写者、数据库及日志后才允许替换。意图停止不触发重启；异常按实例有限重启（初始策略：五分钟内最多三次），不自动重发原生命令。云龙／模型探测失败只影响依赖它的操作，不影响本地历史。端口冲突、数据库不可用则启动失败。

### 4. 数据根、备份与故障定位

`--root` > 产品专属环境变量 > 用户默认目录。自定义安装位置通过启动入口显式传递所选根；未指定路径时不以工作目录猜测。产品配置文件归根目录，程序目录可替换。AIReq 在根内按 `yellow/`、`red/` 存储数据库、团队日志、工作文件、发布副本、交接及恢复状态，家庭交换目录显式共享；OMP Chat 根只保存自身配置、投影、回执、附件和副本。产品运行日志保留四级限额，附产品、版本和区域。产品内记录相对路径，外部工作目录与 `OMP_CONFIG_ROOT` 保持外部引用；移动后重算内部地址，丢弃旧运行标记，不能误认正在运行的旧进程。

保留单写 SQLite 与回滚日志而非多机数据库。红区逐项验证 NFS 的排他锁、持久写、同目录更名、重开恢复以及 SDK 附件路径；不以本地 WAL 或持久化本地镜像替代共享盘要求。无需跨机接管。若锁或持久性不能成立，应明确拒绝危险写入并阻断发布，不把异常解释为无历史。

手动备份以停止写者后的同一代数据为界，记录产品、区、格式、文件清单、校验值及外部排除项，包含接收水位、待投递正文和发布登记配对的文件，不包含日志、缓存、备份自身或外部目录。恢复先在同一文件系统暂存校验，目标存在时明确确认，失败切回原目录，不跟随目录链接删除外部资料。恢复到较早黄区序号时，须与红区显示的水位人工核对，显式设置高于已发和已收水位的下一序号后才恢复发送，不引入反向链路或静默复用旧编号。卸载只按产品所有权清理。

启动前失败写入当前用户可定位的独立启动诊断，运行中以现有 `createServiceLogger` 和 UI 日志记录阶段、版本、操作标识及脱敏原因。诊断包导出状态、配置摘要、系统依赖检查和相关日志；配置损坏、后端已停时仍能导出可得信息及缺失原因。不能用诊断日志代替持久业务回执。

### 5. 交接和红区依据

```mermaid
sequenceDiagram
  participant Y as 黄区工作流
  participant S as 交接发送者
  participant F as 公司工具或家庭目录
  participant R as 红区接收者
  participant P as 红区项目工作流
  Y->>Y: 定版快照、回执与待发送标记同事务提交
  Y->>S: 提交后唤醒，另有定时和手动触发
  S->>S: 固定目录，取最新定版，登记编号与摘要
  S->>F: 提交不可变全量包
  F-->>S: 仅发送方可核实的结果
  F->>R: 单向送达，允许重复与跳号
  R->>R: 暂存校验，提交目录、水位、依据及待投递项
  R->>P: 写只读需求文件，校验后标记落地
  P->>P: 依据变化撤销旧核对，开发明确核对后方可定版
```

- 黄色工作流的定版事务只写持久待发送代次，不等待外部工具。串行发送者合并自动触发；仅清除已覆盖的代次，期间再次定版不丢失。每五分钟主动读取完整目录，手动任务固定接纳时完整页面目录，轮到执行时读取定版快照。缺项目或已定版快照不可读整包拒绝。过旧的排队目录不得复活已删除的 IR：若已被更新的完整目录交接取代，显式标记被取代并要求刷新，不偷偷切换手动范围。
- 一个发送编号对应一份不可修改的内容、摘要和唯一文件名；写临时文件并持久化后同目录更名。发送适配器只做投递与取证。公司用 `GreeneTransClientTool.exe`，根据提交后的日志区间、唯一文件及配对的 `STOR` 和 `226` 判断；进程退出、同名历史、日志轮换或无法唯一关联都不算确认。家庭写入指定收件目录后原子发布，不使用假成功。明确失败自动重试；结果未知时先核对原编号，不盲重放外部写入，下一轮可用新编号发送最新全量包。未决包不被后续写覆盖。
- 红区先恢复已有暂存，再扫描收件目录。重复同包无副作用，同号异摘要拒绝，迟到包不回退；完整校验后可跳过中间版本。保留现有“先存正文、事务提交水位和队列、再落地”的恢复顺序。目录按项目组 ID 和 IR 业务号更新；仅完整包缺项移出列表，保留本区成果。无正式正文不得利用遗留磁盘文件绕过门禁。正文投递按目标和当前依据校验，迟到投递不能覆盖新版，验证成功才清队列。
- 依据标识为项目、IR、黄区定版号和正文摘要；传输序号不是需求版本。分别记录已接纳依据、实际落地依据、开发核对依据及方案定版时的依据快照。首次有效落地后可开始；已有依据变化才需显式核对。重复接收同版不清核对；同文新版本仍须核对。新依据未落地时保留阅读与故障提示，阻止基于旧文件新开写入或定版，不清除在途讨论成果。
- `proposals.acknowledgeBasis` 按当前开发权限、目标、依据及操作 ID 提交，保留核对人和时间。方案写入入口及原生命令在服务端校验依据；定版预检绑定依据与实际文件，再提交时重新核对最新依据、投递、核对状态、角色和快照。冲突返回当前事实，不能沿用旧预检或自动重试。确认事务保存当时依据及全部方案材料，旧版不漂移。只变更需求依据时也要允许形成绑定新依据的新方案版本。

### 6. 并行变更与验证边界

`append-startup-administrators` 和 `make-deployment-failures-diagnosable` 已同步归档。其余主规格仍有草稿交接、黄区个人聊天、双入口 ZIP 等旧约定，不能据此恢复已拆除的入口。以下按产品决策和当前实现明确合并归属；列出用例不等于已取得全部运行证据。

| 并行变更 | 唯一条款归属与合并边界 | 用例保留及新验证目标 |
| --- | --- | --- |
| `align-web-product-decisions` | 本变更负责重叠的 19 块：`aireq-connection-identity` 的身份来源、重连；`aireq-contract-design` 的公开范围、服务入口、操作登记、command 门禁、项目工作目录、拒绝／文件／设置；`aireq-conversation` 的会话配置与验收；`aireq-proposals` 的全量同步、入口权限、材料版本；`aireq-section-navigation` 的项目总览；`aireq-tools-settings` 的模型范围；`aireq-unified-side-pane` 的文档版本；`web-agent-chat` 的页面、安卓与验收。保留同源账号／退出换号、项目权限、默认分工和曾定版统计、只读对照与恢复、共享回执和现有输入行为。云龙 IR 增删不走 `command`：仅黄区经独立云龙操作，核验项目权限、需求归属及删除能力；未知回执不重放，未确认公司能力不开放。云龙全文评论仅取定版，保留独立普通评论，不等同跨区发送。不恢复技能制作 RPC，已有技能照常调用。原变更负责云龙业务用例、已有技能、材料恢复及尚未完成的独立输入、工具、回执细节；本变更负责定版触发、传输证据、红区落地与核对、两产品连接发布。原 `aireq-proposals/验收` 须与正式依据门禁对齐，不得让仅目录或遗留正文按旧场景放行。 | 保留 `test/e2e/aireq-entry-cross-tab.spec.ts`、`aireq-settings-roles.spec.ts`、`aireq-navigation-documents.spec.ts`、`aireq-document-restore.spec.ts`、`aireq-requirement-mutation.spec.ts` 和 `test/st/requirement-mutations.test.ts`，继续走 AIReq `/`、`/ws` 和隔离云龙，正式删除未证实不算通过。`test/st/catalogue.test.ts`、`queued-handoff.test.ts`、`zone-transfer.ts` 和 `test/e2e/aireq-sync.spec.ts` 保留全目录、仅草稿、V1 定版＋V2 草稿、排队取最新定版、回执未知与接收恢复；发送侧改查本区编号和确认事实，红区查接纳、投递、依据；保留交接不新增云龙评论，全文评论定版取证继续在 `catalogue.test.ts`。`test/st/proposal.test.ts`、`test/e2e/aireq-delivery-review.spec.ts` 保留权限、SR 和历史，改用已落地的 V1／V2 与开发核对。个人场景改用 OMP Chat `/`，不恢复旧 APK 兼容验收。 |
| `add-aireq-free-discussion` | 本变更 `aireq-conversation/自由讨论与团队历史` 是唯一团队会话来源；合并固定区内工作目录及失败语义、最近 20 条、时间／状态、首次接纳建记录、跨成员操作和草稿隔离、停止及后台恢复。旧 `aireq-free-discussion` 的目录和共享原生历史条款不得作为第二来源；`unify-aireq-startup-config` 对其目录的修改一并纳入区根规则。顶栏及「最近讨论」仅列 IR 的规则合入 `aireq-section-navigation/导航与范围`，与 align 的键盘、落点规则合并；桌面时间／状态与手机呈现的不变规则归 `web-agent-chat` 的个人列表条款，团队复用显示规则而非索引。原 `web-agent-chat/黄区与 TUI 共用历史` 由本变更删除，TUI 双向续写仅归个人条款；「装配、接口与状态」「验收」只留产品拆分后的合并版本。 | `test/st/free-discussion.test.ts`、`test/e2e/aireq-free-discussion.spec.ts` 及其 seed 改在 AIReq `/`、带工号 `/ws` 上验证团队记录；保留 A/B/A 根隔离、20 条／排序、共享／并发、时间和未读、首发、附件、子代理、草稿、离开门禁及重连；将同目录 TUI 互通断言改成不列出／不读／不写，独立的个人续写保留在 `test/e2e/chat-shared-history.spec.ts`，目标从黄区 `/chat` 改为 OMP Chat `/`；`test/ut/web/chat-session-activity-time.test.ts` 的本地日期断言不变。 |
| `add-chat-file-downloads` | 本变更 `aireq-conversation/普通聊天的文件交付` 唯一定义两类聊天适用范围、副本与会话归属和删除语义；`aireq-contract-design/已发布聊天文件下载` 保留一份 HTTP wire 条款作为引用目标，按产品实例更新原在途文本，不再在 `web-agent-chat` 归档三份旧的双产品行为块。保留 `publish_file`、多文件 ZIP、真实工具结果、同链接不可变字节与附件响应、丢失提示、未提交不可读、取消／失败删除保留、成功删除立即及重启后失效。`web-agent-chat/页面与会话` 由本变更整合，个人设备按当前连接下载。 | `test/st/http.test.ts`、`chat-file-storage.test.ts` 保留 HTTP 字节、响应头、同名、未知标识、缺失、删除及迟到发布；同源下载仍用 `/api/v1/chat/files/{id}`，各以所属产品地址验证直连、开发代理及成品同源，异产品、异区或异实例链接不可解析。`test/e2e/chat-file-downloads.spec.ts` 改用个人 `/` 的桌面／触控上下文，`aireq-free-discussion.spec.ts` 的下载与 `aireq-file-download-boundaries.spec.ts` 的拒绝仍在 AIReq `/`，扩展正式评审边界。Android `android-chat/e2e/chat-app.spec.ts` 改用个人独立服务的当前连接，验证地址切换、失败候选、历史和真实字节；局域网及远程下载实机另取证。 |
| `unify-aireq-startup-config` | `product-data-lifecycle` 唯一定义产品根优先级、根内单文件、校验和实际／待生效值；`product-deployment` 唯一定义 Windows 登录与 Linux 用户态管理。旧 `aireq-startup-config` 的程序旁默认、唯一 `--config`、旧 `dataDir` 推导、按配置路径注册系统服务及离线 ZIP 登录入口不并存。保留严格单文件、不暗合并、错误定位、开发隔离、按运行账号解析 OMP、设置变化须校验重启等相容规则；身份来源并入本变更，管理员权限归已归档的 `append-startup-administrators`，不在本变更或 unify 中另立管理员主规格块。`aireq-contract-design/发布边界` 和 `生产启动统一控制浏览器和计算机操作` 以本变更为准：Windows 默认开、显式关；无桌面 Linux 默认不开；一次设置两项且不写 OMP 原配置。 | `test/ut/server-ops/deployment-{config,options}.test.ts` 保留非法 YAML、空格、拒绝旧配置覆盖、隔离和目录冲突，输入改为 `--root`、产品环境变量与根内文件，分别验证 Windows、Linux 与外部 OMP 根。`managed-deployment.test.ts` 中坏配置仍可查询／停止、双区不串及端口／数据冲突改测产品／根／区实例管理；系统注册、sudo、开机自启及程序旁 YAML 断言不迁移。`test/e2e/run.ts`、`test/st/launcher/backend.ts` 移除共用黄区个人宿主目标，改用隔离的两区和个人端口及根，不读取正式配置。 |
| `append-startup-administrators`（已归档） | 已归档并由归档合并唯一落入主规格：`aireq-connection-identity/启动追加管理员` 使用 `appendAdmins` 启动配置，废弃原 `--append-admin`；项目角色和系统白名单引用该管理员来源。保留规范化去重、内置管理员、全项目权限、白名单及角色操作、实际人员投影、仅实例本次生效、不写库、移除后重启撤权；仅适用 AIReq，个人 Chat 保持匿名。本变更不再重复定义，也不把旧参数写回。 | 归档保留 `test/ut/server-access/startup-administrators.test.ts`、`test/e2e/aireq-startup-administrators.spec.ts`、`aireq-system-allowlist.spec.ts` 的授权、未配置实例及普通账号限制；这是已完成归档的历史验收，不再作为本变更待执行目标或独立合并来源。 |
| `upgrade-bun-windows-aot` | 保留其独立 `aireq-contract-design/Windows x64 AOT 离线宿主` 构建约束：固定 Bun、匹配发布方 SDK、临时解包、不修改 SDK 输入、不回退非 AOT。`product-deployment` 只拥有成品形式和验收目标，不再另写一份 AOT 规则。原两产品共用宿主的网页取证换成两个 EXE 安装后的各自根页。Linux CentOS 7 适配及 NFS 是另一个验收门槛。 | 保留 `test/ut/server-startup/sdk-archive-validation.test.ts` 的归档和原生模块验证；`scripts/build-production.ts` 的 AOT 编译路径从单个合并产物迁至两产品宿主。原待执行的隔离产物用例改用两个 EXE 真正安装后的宿主，分别取证内嵌原生模块、写权争用／释放、磁盘扩展和本产品 `/`。静态校验、旧 ZIP、Linux 或源码能启动均不替代。 |
| `make-deployment-failures-diagnosable`（已归档） | `aireq-service-logs` 主规格已定义「默认可用的启动诊断」和「关键操作诊断可关联」。本变更仅补充分产品、区内定位和导出，保留现有日志上限、错误归因与脱敏要求。 | `test/ut/server-ops/{startup-diagnostics,managed-cli}.test.ts`、`test/ut/server-startup/{production-failure,http-diagnostics}.test.ts`、`test/st/{http,chat-file-storage}.test.ts`、`test/e2e/web-connection-diagnostics.spec.ts` 覆盖启动阶段、脱敏和受损副本；两平台成品单独核对目录、配置和监听失败，诊断不代替业务回执。 |

上述核对覆盖本变更 11 份增量，其中 `product-data-lifecycle`、`product-deployment` 是新增能力。仍在途的五项并行变更涉及同名条款、不同名的语义交叉及对尚未归档条款的修改，不能用严格校验代替合并审查。

个人端不采用 align 中把最近列表收为五组、每组五条，或前台亮屏解锁仍发送完成通知的待归档表述。前者保留当前列表上限十组、每组四条，后者保留完成当刻不发通知、不新响和不补发、不影响已响铃声。依据分别是 `native/zcodeAgent.ts` 的个人列表常量和 `android-chat/app/src/main/java/com/zcode/chat/ChatReminder.kt` 的前台分流。APK 模拟器不代替真实设备对后台和锁屏的验证。

**归档约束。** 归档或同步前按最新主规格逐「能力／需求名」对比完整块，不按 Markdown 段落最后写入者取胜。以表中归属合并相容的正文、场景和链接，验证消费者后才可落入主规格一次。若原变更先归档，本变更须以新主规格重整增量，显式替换或移除已经过时的条款（包括按需退役 `aireq-free-discussion`、`aireq-startup-config` 的旧块及引用），不能留下并行来源；若本变更先归档，原变更必须先移出已吸收或已淘汰条款、以新基线只重写独立需求，再验收归档。`append-startup-administrators` 已归档，其管理员条款、项目角色及系统白名单中由该变更确定的主规格块只由该归档合并拥有；本变更不得重复落地或把旧 `--append-admin` 参数写回。特别检查 `web-agent-chat` 的 Purpose、`导航与范围`、下载 HTTP 条款、云龙增删门禁及只读依据门禁；仅调整归档顺序不能解决这些冲突。未取得相应变更的协调更新和验收前，不同步／归档冲突增量，不代勾、不删除或归档其他变更。

### 7. 增量与消费者验收索引

下列 ST、E2E 文件分别位于 `test/st/`、`test/e2e/`。文件名指向消费者断言，不表示该文件或能力的所有场景均已运行。目标设备、安装成品和实际通路按右列任务单独取证；任何未覆盖、未运行或阻塞的场景不计通过。

| 增量 | 自动化消费者对照 | 成品验证或证据缺口 |
| --- | --- | --- |
| `aireq-connection-identity` | `aireq-entry-cross-tab.spec.ts`：准入、同源账号、换号／退出；`free-discussion.test.ts`：身份、工号归因、回执；`aireq-free-discussion.spec.ts`、`aireq-sync.spec.ts`：恢复订阅、断线只读核对、不重放。 | AIReq 工号与个人匿名身份用各自宿主验证。 |
| `aireq-contract-design` | `http.test.ts`、`chat.test.ts`、`conversation.test.ts`：公开成员、握手、订阅、文件边界；`catalogue.test.ts`、`queued-handoff.test.ts`、`zone-transfer.test.ts`、`team-models.test.ts`：工作台接入、操作登记、门禁与回执；`aireq-settings-roles.spec.ts`、`project-workspace.test.ts`：项目配置、角色和补投；Windows 隔离新进程与 `test/ut/server-ops/deployment-options.test.ts` 核对启动联合开关。 | 3.2 已有证据：两产品各实际端口的通道、身份、订阅和私有方法隔离及互相拒绝均由 ST 与浏览器验证；用户重启前后本机 UDP 仅归 OMP Chat 进程，nonce 已真实验证。发布渠道见 9–11。 |
| `aireq-conversation` | `aireq-conversation.spec.ts`、`aireq-discussion-{input,reset,scout}.spec.ts`、`aireq-delivery-review.spec.ts`、`zone-transfer.test.ts`：原生模式、工作记录、清空、评审与依据门禁；`free-discussion.test.ts`、`aireq-free-discussion.spec.ts`：团队历史、成员、输入与附件；`chat-background.test.ts`：断开后结算；`proposal-agents.test.ts`、`http.test.ts`、`chat-file-downloads.spec.ts`：评审不提供发布、普通聊天副本、下载及删除边界。 | 主子会话执行用隔离 SDK 验证，不以个人客户端冒充工作台。 |
| `aireq-proposals` | `catalogue.test.ts`、`queued-handoff.test.ts`、`aireq-sync.spec.ts`：全量目录、只传定版、事务触发及补发；`zone-transfer.test.ts`：接纳恢复、补投、删除只移出目录；`proposal.test.ts`、`aireq-delivery-review.spec.ts`：角色、预检并发、依据核对、定版和历史；7.4 独立家庭桌面验收串联 V1 定版、V2 草稿与 V2 定版。 | 1.4／6.4 须实际公司工具、日志及收件落点。 |
| `aireq-section-navigation` | `aireq-navigation-documents.spec.ts`：项目总览、版本、筛选和曾定版；`aireq-sync.spec.ts`、`aireq-red-handoff-status.spec.ts`：两区进度、未知结果、时间、统计、坏包、待投递和恢复。 | 公司渠道发送与接收仍须独立取证。 |
| `aireq-service-logs` | `test/ut/server-ops/{log-rotation,data-recovery}.test.ts`、`product-startup.test.ts`、`cloud-startup.test.ts`、`http.test.ts`：按级写入、默认故障诊断、脱敏及停机导出。 | 9.3／10.3 的成品诊断和恢复不以源码或夹具代替。 |
| `aireq-tools-settings` | `team-models.test.ts`、`aireq-team-models.spec.ts`：权限、配置冲突、临时模型、恢复默认和在途评审；`aireq-discussion-input.spec.ts`、`product-startup.test.ts`：会话四行及实际档位、模型故障不阻断历史。 | 家庭两宿主与成品管理配置按 9.3／9.4 验证。 |
| `aireq-unified-side-pane` | `aireq-delivery-review.spec.ts`、`aireq-document-restore.spec.ts`、`aireq-sync.spec.ts`、`zone-transfer.test.ts`：并发确认、只读对照与恢复、最新和历史依据及阅读定位。 | 7.4 家庭桌面从 V1 到 V2 同一链路核对变化提醒、核对人、再次定版及旧版原文，并逐一比对 11 个 SR 文件。 |
| `product-data-lifecycle` | `test/ut/server-ops/{deployment-options,data-recovery,managed-cli}.test.ts`、`data-recovery.test.ts`：根选择、生效值、移动、备份排除、恢复和旧水位拒绝；`test/ut/windows-setup/setup.test.ts`：保留数据、识别外部引用。 | 9.3／9.5／10.3 须核对成品管理、升级／卸载和目标共享盘。 |
| `product-deployment` | `test/ut/server-ops/managed-cli.test.ts`、`test/ut/engineering-release/windows-manager.test.ts`、`test/ut/windows-setup/setup.test.ts`：管理协议、排空、安装与托盘夹具；`aireq-sync.spec.ts`：家庭本地交接；`test/ut/engineering/clouddragon-mock-mutations.test.ts`：离线云龙重启和显式重置。 | 6.5 隔离验证两份 AIReq 程序载荷以 SDK 19.8.2→19.8.6 同根重开，离线库修改、删除项和原会话均保留，仅显式重置恢复示例；不算安装器升级。11.5 及 11.6 的本机证据见下文；公司通路、实际目标系统及锁屏另行取证。 |
| `web-agent-chat` | `chat.spec.ts`、`http.test.ts`：个人根页、匿名准入、旧地址和错产品通道拒绝；`chat-shared-history.spec.ts`：TUI 双向、写权、根和代理；`chat-{team,subagent,skill-attachments,file-downloads,provider-usage,receipt}.spec.ts`、`chat-background.test.ts`：桌面和触控浏览器行为及断开后结算。`test/ut/web/android-chat-address.test.ts`、`android-chat/e2e/{chat-app,file-download}.spec.ts`：APK 地址、连接和文件交付。 | 4.5 用干净 Android 36 模拟器安装测试 APK 核对名称、根地址、实际端口及故障提示；4.3／4.4 的同实例换 IP、锁屏通知、实际设备和下载另行取证。原「黄区与 TUI 共用历史」由错路由拒绝及团队历史与 TUI 隔离验证。 |

**本机全新安装与独立启停（11.5）。** 清理旧便携程序和自启，保留外部资料，分别用安装 EXE 创建两套安装和独立产品根。修正普通停机后，分别卸载旧程序、保留数据并从最终包重新安装。AIReq 黄区 0.1.0（安装包 SHA-256 前缀 `4461561a`）和 OMP Chat 0.2.0（`3f389c6f`）分别使用默认停止和启动命令，另一产品的进程、运行代次和 HTTP 响应均不变。两款各有一份托盘、开始菜单、卸载和启用的登录登记。

**最终包实际重启登录（11.6）。** 2026-12-20 用户重启电脑，16:55:13 进入 Windows 桌面。Shell-Core 9707／9708 记录分别在 16:55:52 和 16:55:54 发起两款产品的登录启动，启动进程与对应托盘父进程逐一匹配。检查时未手动启动服务。两款状态均为 `running`，分别使用 `.aireq`（公司黄区，TCP 9336）和 `.omp-chat`（TCP 9335），UDP 39635 仅归 OMP Chat，红区 9436 未监听。Chromium 实测两个 `/` 均返回 200，账号框和消息框可编辑，旧 `/chat` 及错产品通道返回 404。黄区项目目录读取失败，登录恢复不代表正式云龙或跨区交接通过。

11.1 静态检查范围：仓库根 `bun run typecheck`、`bun run test:ut:typecheck`、`bun run test:st:typecheck`、`bun run lint`（含 Hooks，未改忽略路径）和 `bun run architecture:check --changed` 均通过；lint 有一项既有告警。E2E／ST／Android 分别指向产品入口；旧页面 `/chat`、`/chat/` 保留的是拒绝断言，不与有效的 `/ws/chat`、下载 API 混同。此索引不替代 11.2 跨端回归或 11.3 成品验收。

## Risks / Trade-offs

- [CentOS 7 不是通用 Linux x64] → `baseline` 不是系统兼容证明。Windows 和 Linux 候选产物已使用同次官方 OMP SDK 19.8.6（提交 `a8f972c7`）与 Bun 1.5.0。Linux 实际 ZIP 在 CentOS 7.9 WSL2 普通用户（UID 99）加载内嵌 SDK 并取得、释放临时会话写权，自检两次退出 0；宿主与实际原生插件最高 GLIBC 符号要求为 2.17，CLI 工作文件备份和恢复已验证。实际目标 CPU／内核、NFS、SSH 断开和 SDK Agent 文件工具回合未验证；现有 VidaiMock 二进制要求 `GLIBC_2.34`，未改用真实模型取证。
- [公司工具仅有发送侧说明] → 先用获准的隔离样本核实文件名、真实收件落点、日志关联和部分写入；不能对应时保持未知，正式通路未验收。家庭目录只证明业务逻辑。
- [Windows 登录桌面、锁屏、安卓后台取决于系统] → 分别验证真实登录、注销、锁屏、提醒及断网；不承诺锁屏输入成功。不能用启动开关或模拟器截图代替设备证据。
- [共享根删除、恢复与外部项目交叉] → 仅管理明确属于产品的文件，拒绝覆盖外部根，备份列出不包含的资源。切换实例或恢复期间不得重放 Agent 写操作。

## Migration Plan

1. 先隔离验证平台与外部依赖，再完成共享接口、产品装配及独立测试入口。分产品内部开发，不对用户发布过渡二合一包。
2. 并行完成会话与业务、交接、实例管理、Windows 和 Linux 交付；以家庭完整链路汇合，再按实际渠道验收。发布前清除旧入口、旧部署路径和失效说明，登记受影响的规格与测试。
3. 首次切换使用新安装与新数据根，不导入旧数据库、旧任务和配置；个人产品直接沿用原生 OMP。一般切换演练停止旧实例并保留原目录。用户当前 Windows 电脑的最终验收单独执行：确认旧安装及目录归属，有登记的先正常卸载，旧便携部署先停实例并移除对应自启；仅已确认属于旧安装的程序目录不备份直接删除，外置项目、外部数据根及 OMP 原生配置和历史不动。核对旧进程、自启、安装登记与授权范围内旧程序均无残留后，分别用两款安装 EXE 全新安装 AIReq 黄区与 OMP Chat，给各自分配新产品根、独立端口和 `/` 入口，确认分别启停后可并行运行。不用覆盖、升级、修复或解包代替。先准备红区接收端，再启用黄区发送端；个人 EXE 与 APK 配套交付。
4. 首次发布失败停止新实例，撤销本次创建的自启及入口，保留现场，不把新数据写回旧格式。仅在旧安装及原目录仍完整时才能恢复旧实例；本次明确不备份删除的旧安装不承诺回退。以后同产品升级失败恢复上一套匹配的程序与配置，数据格式不兼容时仅经确认恢复匹配的人工备份。未通过的成品不发布，未获证据的场景不标通过。
5. 用户当前 Windows 的安装检查只查看运行状态和实际自启登记，不重启或注销用户。安装验收完成后由用户本人重启并重新登录；再验证两个服务未被手工拉起而各自恢复。登记存在不代表已经通过实际重启验收。
