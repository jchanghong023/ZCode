# 后端服务与部署拓扑

本文记录当前实现、状态所有者和部署限制。精确公开面见[契约设计](../../openspec/specs/aireq-contract-design/spec.md)，浏览器接线、身份与顺序见[连接身份](../../openspec/specs/aireq-connection-identity/spec.md)。

## 1. 运行拓扑

黄区和红区使用同一服务实现、HTTP 契约与 v4 投影，分别保存本区 SQLite 和原生会话，Agent 由真实 OMP SDK 执行。[启动说明](../../README.md#开发与产品入口)列出各区入口和联调目录。

```text
web/main.tsx → @zcode/client → 同源 /ws 二进制 Channel RPC
  → server/http.ts：SocketProtocol + ChannelServer + 显式成员白名单
  → AIReq 工作流：项目、材料、评审、SQLite 与云龙 CLI
  → 原生会话适配：转发输入，投影 OMP SDK 的对话与状态
  → 模型目录、文件与应用设置等辅助服务
```

服务使用 `createHttpServer`，按监听地址配置绑定；HTTP 与 WebSocket 不校验请求的 `Host`、`Origin` 或部署令牌。每条 WebSocket 独占 socket、协议、ChannelServer、固定身份 facade 和 agent connection scope；关闭只释放连接资源和订阅，不销毁共享业务 owner。HTTP 层不复制业务或重放账本；server 返回可由调用者 `stop()` 的 Bun server。

服务端可用可重复的 `--append-admin <公司账号>` 启动参数为本进程追加管理员，保留内置 `g00000000`；配置只在内存中生效，未传参数重启后撤销追加权限。根 dev/prod 启动器与离线前台入口共用参数校验，系统服务安装配置不保存追加名单。权限来源和准入由 AIReq 服务统一判断，浏览器读取当前账号的权限投影。

AIReq 页面使用 `/ws` 和工号身份。独立聊天页面 `/chat` 使用 `/ws/chat` 和匿名客户端身份，单独装配 Agent 与模型目录，不访问 AIReq 公开频道。

项目录入来自云龙。只有页面目录中已登记且仍有效的项目可更新配置。两区均校验服务端绝对工作目录与项目配置版本，并按操作编号幂等裁决。黄区只接受工作目录修改，拒绝非空仓库地址或默认分支；红区同时校验仓库地址和默认分支。本地服务准备共享文档目录，红区接收黄区定版的需求正文。详见[项目工作目录](../../openspec/specs/aireq-contract-design/spec.md#requirement-项目工作目录)。

运行时为 Bun，pnpm 管理依赖；`node:*` 为 Bun 兼容 API，不是独立 Node.js 后端。联调使用服务启动入口；具体命令见[开发与产品入口](../../README.md#开发与产品入口)及[构建与部署](../../README.md#构建与部署)。

生产启动接受 `-P <profile>`（`--profile`）。显式值覆盖继承的 profile，只传给后端进程，在加载 OMP SDK 前设置；未指定时沿用 OMP 的环境和默认规则。Profile 的名称校验、配置、凭据与原生会话目录由 OMP 决定；`-P default` 选择默认 profile。无值或名称非法时启动失败，不回退到默认 profile。AIReq 分区、持久目录和 Web 接口不变；`bun run dev` 不接受此选项，仍使用隔离的 VidaiMock 配置。

验收：在隔离的配置根中为默认及命名 profile 设置不同的本地模型目录，通过 `bun run prod -P <profile>` 启动时，Chat 目录显示命名 profile 的模型而非默认模型，即使环境已指定其他 profile；不传该选项则沿用环境。`-P` 缺值或名称非法时不启动服务。

### 离线包与系统服务

Windows x64 和 Linux x64 的离线发布物为 `aireq-<版本>-win32-x64.zip` 和 `aireq-<版本>-linux-x64.zip`，应用版本为 `0.0.1`。包内分别以 `aireq.exe` 和 `aireq` 为 CLI，内置 Bun 和 OMP SDK，静态资源仍从可执行文件同级的 `web/` 加载。`--version` 分别报告应用与 SDK 版本。保留前台启动和内置 `clouddragon` 命令；开发及源码生产命令不改。

| 命令        | 行为                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `install`   | 用管理员权限或 root 为指定区注册系统服务并启用开机自启，不立即启动。必须显式指定非特权运行账号、绝对数据目录、绝对工作目录和 OMP profile。安装路径须稳定，且只有管理员可修改程序和 `web/`；数据目录与程序分开放置。 |
| `start`     | 由系统服务管理器后台启动，Web 服务监听就绪才成功；重复启动不会创建第二个进程。启动不受控制终端关闭影响，也不需要登录。                                                                                              |
| `status`    | 从系统服务管理器读取安装和运行状态，并报告账号、当前监听地址（运行时）和日志位置；未安装不能报告为运行。                                                                                                            |
| `stop`      | 只请求指定区停止，关闭监听并释放本区持久存储，保留开机自启。                                                                                                                                                        |
| `uninstall` | 停止并移除指定区系统服务，取消开机自启，保留安装文件和持久数据。                                                                                                                                                    |

`--zone` 选中 `yellow`（默认）或 `red`。两区使用独立服务名、数据目录和端口。离线包前台启动和 `install` 都只用 `--apiPort` 指定网页、HTTP API 与 WebSocket 的同源监听端口；未指定时读取 `PORT`，默认 `9336`。`--webPort` 和 `ZCODE_WEB_PORT` 只用于仓库根目录的双端口启动。安装指定的端口、监听地址和身份在手工启动及开机启动时一致；不从执行 `start` 的终端继承临时配置。旧版服务注册不必重装，仍按原 API 端口启动并可正常管理。Windows 使用 SCM，Linux 需要 systemd；是否安装、是否自启以及运行状态以系统服务管理器为准，不使用 PID 文件。Windows 的日志写入本区数据目录，Linux 使用该服务的 journal。管理命令不新增浏览器/RPC 接口。

```mermaid
sequenceDiagram
    participant CLI as aireq CLI
    participant OS as SCM / systemd
    participant Web as AIReq 服务
    CLI->>OS: install 注册并启用开机自启
    CLI->>OS: start （或由系统开机触发）
    OS->>Web: 以安装时指定的账号启动
    Web-->>OS: 监听就绪
    OS-->>CLI: 已运行
    CLI->>OS: stop
    OS->>Web: 请求关闭
    Web-->>OS: 监听和数据存储关闭
```

验收（Windows SCM 和 Linux systemd 各执行）：安装后查询为已安装、自动启动、尚未运行；启动后从另一终端查询监听状态，关闭原终端后 `/` 与 `/chat` 仍可访问；同区再次启动不创建第二个进程；端口冲突不得报告启动成功；停止后监听关闭，另一分区仍可用，重启宿主且不登录时服务自动恢复；卸载后状态为未安装，下次开机不再启动，原持久数据仍在。只允许在隔离且授权的验证主机启用开机自启或重启。

## 2. 权威状态

| 状态                                             | 唯一所有者                                       | 边界                                 |
| ------------------------------------------------ | ------------------------------------------------ | ------------------------------------ |
| 项目与 IR 来源字段、按 PI 派生的 Release         | 云龙；连接 owner 持有页面读取快照                | 普通读取复用已绑定目录               |
| 项目仓库配置、角色、SR、当前材料、文档版本和评审 | `aireq/project-settings.ts`、`aireq/workflow.ts` | UI 重读与页面目录合并后的投影        |
| 讨论初始模型与追加指令                           | `aireq/agent-models.ts`、`personalization.ts`    | OMP 提供模型，bootstrap 提供追加指令 |
| 已有技能目录与调用 | OMP | 输入器只选择和引用 |
| 原生会话、执行、队列、计划、用量与 Task          | OMP SDK                                          | 会话服务转发输入并投影实际状态       |
| 会话投影水位、回执与附件事务                     | 原生会话服务                                     | Composer 只拥有未发送草稿与引用      |
| 通用应用设置                                     | 持久化设置服务                                   | 不与 AIReq 模型／提示词共用版本      |

服务端校验身份、参数和项目角色，再提交并通知。原生执行绑定对象和会话。材料变化更新当前未确认版本，或在上一版已确认时开启下一版。服务端提供只读文件检查。定版再次校验完整性与格式，通过后在同一事务保存当前全部文件。按需评审绑定发起时的文件快照。

黄区按环境接入真实云龙 CLI 或[独立离线云龙 CLI](clouddragon-cli.md#家庭开发机)，共用进程输出解析和数据校验。角色、材料及项目仓库配置由 AIReq 工作流维护。

云龙读取合并并发请求，完成后的结果共享 3 秒。项目可以包含多个需求域，评论定位保留并使用各 IR 自己的需求域。连接 owner 按工号、客户端和可选 `pageId` 保留页面快照，最后一个连接断开后仍可在 30 分钟内复用；没有 `pageId` 的快照只属于当前连接。首次普通读取可取得部分成功的目录，刷新必须等项目目录及所有 IR 列表完整成功才替换该页快照。刷新在途、失败或其他页面刷新均不更换本页普通读取的目录，本地材料和配置仍反映当前事实。

### 业务数据与材料

项目需求总数包括未分配 PI 的 IR；Release 仅由当前目录中的 IR 按 PI 归组，并统计其中状态为「完成」和正式需求正文至少定版过一次的需求数。后续草稿不撤销「曾定版」统计，同一 IR 不重复计数。

专用测试项目与 IR 由隔离的云龙依赖提供，工作台不增删项目。IR 增删仅在独立离线云龙中验收，正式删除接口待正式确认。角色、材料、文档版本和既有项目的仓库配置由业务操作维护。确认快照保存正文、摘要和大小；依赖清单使用纯 JSON，由右侧文档区按对应版本绘制依赖图。

## 3. 当前实现能力

- AIReq 在本区 SQLite 持久化材料、版本、角色和配置。模型目录来自 OMP 投影。
- 两个讨论入口与按需评审使用真实 OMP 执行，评审报告通过发起评审的对话投影展示。
- 原生会话提供握手、快照、增量、分页、命令决定查询、草稿退回确认与附件事务。AIReq 与 `/chat` 采用同一规则引导当前执行、按目标停止，并将尚未交付的输入退回原发送者草稿。AIReq 业务材料和聊天回复分别提交。详见[聊天命令和会话配置](../../openspec/specs/aireq-conversation/spec.md#requirement-聊天命令和会话配置)。
- AIReq 讨论使用原生 `requirements`；个人 Chat 沿用普通聊天默认行为，选模意图由 OMP 决定是否接纳。请求范围见[公开契约](../../openspec/specs/aireq-contract-design/spec.md#requirement-2-原生-agent-精确公开成员)，不以 accepted 或空目录掩盖错误。
- File 只读已公开的材料与 Skill 文件；Project 提供按业务目标定位的项目树及会话目录解析，不提供通用宿主目录浏览。
- 思考、Todo 和子代理记录来自 OMP 实际执行。Web 不公开桌面 Agent 进程或独立会话生命周期控制。

既有技能由原生会话或工作区的 OMP 目录提供，Web 不提供私有制作、预览及发布流程。已发布的技能文件保留。

## 4. HTTP、资源与访问控制

| 接入面                          | 当前行为                                                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/`、`/chat`                    | 静态托管的 AIReq 与聊天页面，不要求登录、部署令牌或认证 cookie                                                                                                                                         |
| `/ws`                           | 校验工号、客户端业务身份及可选 `pageId`；不校验部署令牌，仅二进制 Channel RPC，文本消息以 1003 关闭                                                                                                    |
| `/ws/chat`                      | 校验 UUID `clientId`；不校验部署令牌，仅限聊天公开方法，不按用户或网络来源准入，使用同一二进制协议                                                                                                                                   |
| `GET /api/v1/client/configs`    | 兼容 HTTP 接口，独立于 RPC 配置服务，当前 Web 不消费。读取 [`config/default.json`](../../config/default.json)，以 `Cache-Control: no-store` 返回 `{code:0,data:{configs:{feedbackUrl:…}}}`；不要求认证 |
| `POST /api/v1/telemetry/events` | 严格 shared `ui`／`arms` 信封；清洗副本交诊断后返回 202 空响应；非法 JSON／字段 400，内部失败安全 500；不要求认证                                                                                      |
| 静态托管                        | 配置 staticRoot 后启用；HTML `no-cache`，带内容哈希 assets 一年 immutable，其他资源重新校验；支持 HEAD、br/gzip/identity 与 `Vary: Accept-Encoding`                                                    |
| SPA fallback                    | 不覆盖 `/api/` 或 `/ws` 及其子路由；拒绝目录穿越、盘符路径及 `.map`；没有可接受编码返回 406                                                                                                            |

浏览器标签页图标由 `packages/web/index.html` 内嵌 PNG 提供，静态发布目录不提供根路径的 `favicon.ico` 文件。

只读材料摘要和大小取自实际正文的 UTF-8 字节。

遥测 202 仅表示本服务诊断接纳，不表示第三方上传或持久化；无公开读取和重试队列。文件媒体返回字节或浏览器可达 URL，不能把服务器磁盘路径／`file://` 放入浏览器资源地址；跨源资源需 CORS，HTTPS 页面不能混用 HTTP 媒体。

| 入口变量                 | 含义                                                                |
| ------------------------ | ------------------------------------------------------------------- |
| `ZCODE_SERVER_WORKSPACE` | 默认进程当前目录，不是产品本机目录入口                              |
| `PORT`                   | HTTP 监听端口；开发入口见[启动说明](../../README.md#开发与产品入口) |
| `ZCODE_SERVER_HOST`      | 控制监听接口；根启动命令默认 `0.0.0.0`（所有接口）                  |
| `ZCODE_WEB_STATIC_ROOT`  | 静态目录，设置后启用 SPA fallback                                   |

页面、HTTP/API 与 WebSocket 的网络可达性由部署路由与防火墙约束。静态资源宿主与 Vite 入口均不限制请求 Host；服务端不因 Origin 拒绝请求。浏览器端仍按同源连接，AIReq 继续执行工号白名单和业务权限检查。详情见[连接身份](../../openspec/specs/aireq-connection-identity/spec.md#requirement-1-身份来源)及[发布边界](../../openspec/specs/aireq-contract-design/spec.md#requirement-发布边界)。

在线名单记录接入进程看到的实际 TCP 对端。根启动命令为 Vite 与后端生成同实例的临时转发凭据；Vite 用套接字对端覆盖内部地址头，后端验证该凭据后再采用此地址。外部反代接入时显示代理地址；不读 `X-Forwarded-For`。内部凭据仅校验地址来源，不参与用户登录或本机 TUI 历史范围判断。

## 5. 数据隔离与联调

黄区与红区各持有自己的 SQLite、工作目录、OMP 会话和交接目录。需求共创列配置按工号保存；工作流向已配置项目的共享文档目录发布当前材料。业务角色仍由工作流校验；工号是连接自报的业务身份标识，`clientId` 不是凭据。不变更现有部署网络安全、OMP 配置或账号凭据规则。

黄区向红区手动全量同步在接纳时固定该页已加载的目录，没有目录则拒绝；提交给传输端口时读取各 IR 最新已定版需求快照，不发送草稿或草稿元数据。每 5 分钟的自动任务读取云龙目录，不替换页面快照，与手动任务串行。红区按项目组 ID 和 IR 业务号导入交接文件，缺少随附正文不删除文件，导入副本不覆盖红区自有文件。不提供额外红区 RPC、持久交接队列或跨重启 exactly-once 保证。

开发与自动化验收使用同一后端、真实 OMP SDK 和隔离的应用数据、OMP 配置及工作目录。模型请求使用官方本地 VidaiMock；所需云龙依赖可选隔离的真实 CLI 或独立离线 mock CLI。浏览器验收使用真实浏览器，不能以替换页面或服务实现代替。详见[测试说明](../testing/unit-test-quality.md)。

## 6. 源码依据

- `packages/server/src/production/entry.ts`：服务入口。
- `packages/server/src/http.ts`：`publicMembers`、`setupChannelServer`、`createHttpServer`。
- `packages/server/src/aireq/clouddragon.ts`：云龙 CLI 调用、返回校验与业务投影。
- `packages/server/src/aireq/native-business.ts`：AIReq 业务会话与原生执行的绑定。
- 精确原生契约：`packages/services/src/zcode-agent/zcodeAgent.ts`、`packages/shared/src/zcode-protocol-v4/`。
