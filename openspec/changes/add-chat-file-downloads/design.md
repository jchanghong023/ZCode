# Design

## Context

`packages/server/src/chat/service.ts` 用同一个原生会话服务装配个人聊天与限定目录的自由讨论。`native/zcodeAgent.ts` 将两者交给 `chat` 执行域；需求和方案由 `aireq/native-business.ts` 提供业务上下文，属于 `aireq`。`production/omp.ts` 创建或复用 OMP 会话。本地 SDK 的 `createAgentSession` 支持 `customTools` 和 `appendSystemPrompt`。

`production/native-rows.ts` 从实时工具事件读取结果，`production/tui-chat-history.ts` 从原生日志恢复结果。只改前者会导致刷新后入口消失。安卓 APK 加载本地静态页，页面源不是聊天服务器。

## Goals / Non-Goals

- 以原生工具结果为消息事实，以本区发布副本为下载内容。文件字节不进模型上下文、会话行或 WebSocket。
- 不改 OMP、工作模式或工具裁决，不给浏览器增加通用读盘、压缩或发布 RPC。不要求 TUI 自身注册工具，不增加手机 AIReq 页面。

## Decisions

### 按执行域注册，不按目录猜测

仅在创建 `chat` 根会话时合并 `publish_file` 与交付指令，恢复旧会话同样处理，复用中的会话不重复追加。保留其他工具与提示。无需全局插件，避免影响需求、方案、评审和本机 TUI。服务端工具只接受 `{ path: string }`，相对路径按当前执行目录解析。一次调用只处理一个普通文件。多文件由 Agent 在生成阶段先打包，指令明确禁止用连续调用拆分交付；不增加跨回合计数、ZIP 服务或对任意回复文本的识别。

### 发布时复制，下载时不再读取工作目录

```text
Agent --> publish_file --> staged copy --> committed copy
                                   |              |
                                   | failure      v
                                   v          OMP result
                                 discard          |
                                      live / history
                                                  v
browser / app <-- HTTP GET by id <-- download action
```

服务端在本区持久数据根下按随机 UUID 分配独立目录。暂存目录内写固定名内容文件和小型元数据（安全文件名、实际字节数），完整后在同一文件系统重命名，再登记会话归属。失败清理未发布的内容；下载不从请求拼接源路径。相比保留工作路径或硬链接，多一份空间但能抵抗原地覆盖和删除；无需独立数据库或文件服务。

成功才返回结构化 `details`，包含发布标识、名称和大小；受支持的位图另含实际字节签名对应的 `mediaType`。实时和历史共用一个转换逻辑，仅将成功的对应工具结果投影为 v4 `toolResultDisplaySchema` 的 `published_file` 分支，沿用 `output.display`。不保存主机名、端口或下载绝对地址。缺少有效字段时沿用普通工具结果。共享工具行直接呈现文件名、大小和下载操作，不依赖展开详情，不另插消息；业务讨论不渲染该操作。

### 已发布图片在网页内联显示

发布时从暂存副本头部读取实际字节签名，只把 PNG、JPEG、GIF、WebP、BMP、AVIF 记为受支持图片类型，写入工具结果 `details.mediaType`，不按扩展名猜测。SVG、TIFF、HEIC、普通文本及伪装成 `.png` 的文本不进入图片预览；该字段由 v4 `publishedFileDisplaySchema` 的枚举校验。发布副本与数据库记录不新增列，内容仍来自既有的不可变副本；历史投影复用同一工具 `details`，升级前缺少该字段的旧日志保持仅有下载。

网页 `PublishedFileResult` 读取平台提供的同源预览地址 `/api/v1/chat/files/{id}/preview`，在文件名、大小和下载按钮上方直接显示原比例、受限尺寸的图片，点击后用现有 `ImagePreviewDialog` 查看大图；加载失败显示可读说明并保留下载。浏览器构建的 `createWebPlatform` 提供相对地址，`WebChat` 允许宿主覆盖；安卓 APK 的本地打包源没有服务器 `/api` 路由，显式停用预览地址并保持原有下载入口。业务讨论不开启发布结果展示。

```text
browser -- GET /api/v1/chat/files/{id}/preview --> 同一副本校验与会话归属
                                                   | 按实际字节识别受支持位图
                                                   v
                                    200 image/* + inline + nosniff + no-store
非图片 -> 415 可读说明；缺失、不完整或删除后 -> 404；非法标识或查询 -> 400
```

### 发布副本归所属会话管理

发布时由服务端记录所属分区和稳定的主会话标识，复用现有会话存储登记发布标识。不能用文件名、工作目录、连接身份或当前可见的消息判断归属。同一源文件在不同会话发布时各自保存，删除不触碰源路径。

复用 `NativeZCodeAgentService` 的 `deleteSession` 流程，与附件清理共用删除边界。删除期间阻止该会话的新发布提交。删除事务提交时移除该会话的全部发布记录，下载和图片预览只读取仍有有效记录的副本，已分享链接随即返回 404。提交后立即清除对应内容和元数据，不依赖定时清理。未提交删除时不移除副本，取消、拒绝或失败不影响原链接。清理范围包括未加载到页面的历史发布，不新增自由讨论删除入口。

### 复用 HTTP 与平台入口

在 `packages/server/src/http.ts` 增加下载路由，按流返回 `application/octet-stream`、附件文件名（含 UTF-8 `filename*`）、长度和 `nosniff`。错误返回可读说明而非附件。网页通过平台服务使用当前站点的 `/api`，沿用 `packages/web/vite.config.ts` 的代理和离线同源部署。用独立浏览上下文承接下载或错误，保留聊天草稿，不将整个文件读为 Blob。

同文件增加 `GET /api/v1/chat/files/{id}/preview`，与下载共用发布标识格式、分区隔离、副本完整性和会话删除边界。预览仅对实际字节为受支持位图的副本返回 200，`Content-Type` 为该图片实际类型，`Content-Disposition` 为 `inline` 并保留编码文件名，长度、`nosniff`、`no-store` 与下载一致；非图片返回 415 文本说明，不返回图片类型或副本字节。浏览器页面通过 `<img>` 直接读取该同源地址，不在 WebSocket 或页面脚本中搬运图片字节，也不读取服务器路径。

安卓由平台实现取已连接的 `server-address.ts` 规范化地址，不用候选地址或 WebView 本地源。优先复用 `ChatActivity.kt` 已有外部 HTTP(S) 打开方式，交给系统浏览器；无处理应用时明确提示。局域网和远程地址分别验证，远程转发需覆盖下载路由，不能仅转发 WebSocket。安卓本地打包页面没有同源 `/api` 路由，App 显式停用网页图片预览地址，保留既有下载入口。

## Risks / Trade-offs

- 链接可以转发：能访问实例并拿到链接的人可下载，包括来自自由讨论的副本。随机标识不等于授权。工具只用于明确交付的产物，不自动发布工作目录文件。
- 会话存在期间副本占用磁盘，不设过期时间。写盘失败如实返回，不静默淘汰历史副本。删除会话后旧链接不再提供下载，已下载到用户设备的文件不受影响。
- 模型可能不遵循打包指令：工具强制单文件，打包顺序由 Agent 指令指导；验收分别检查模型收到的指令和真实 ZIP 内容，不把模板执行当成所有模型都会遵循的证明。
- 旧发布日志没有图片类型：内联预览只依据发布时写入工具结果 `details` 的实际位图类型；升级前已发布的历史记录保持仅有下载入口，不回读工作目录或补写旧日志。

## Migration Plan

同批发布 HTTP 路由、工具、展示契约、网页和安卓包，无需迁移历史或数据库结构。旧路径保持文本，旧发布日志没有 `mediaType` 时仍可下载但不内联显示。归档前对照 `align-web-product-decisions` 的「页面与会话」完整段落，保留共享历史规则及本次工具例外。回滚时停用新版本并保留副本目录；旧版不提供下载和预览，恢复版本后可再次按标识读取。
