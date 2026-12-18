# 当前开发地址验收（显式选择，不属于默认 E2E）

本流程查看开发者**已经运行**的 `bun run dev` 地址，区别于默认 Playwright 套件自己启动的隔离实例。它不会启动、停止、重启或部署服务，不修改部署或模型配置，也不注入浏览器状态。记录实际观察，不把隔离 E2E 的结果当作当前地址的证据。本文不是验收通过记录。

## 前置：由实例所有者确认

- 先确认实际 Web origin、区域、当前实例启动命令与时间，以及前端服务和后端的对应关系。开发入口默认监听所有本机接口，Vite 输出本机真实 IPv4 的 Network 地址；显式配置也可能只监听回环。黄红区开发默认 Web/API 都是 `9332`/`9334`；并行实例通过各自文件的 `webPort`、`apiPort` 使用不同的地址，不能用端口推断区。没有已运行并明确获准的地址就记录「阻塞」，不要启动、重启、猜测或探测其它地址，也不改用隔离 E2E 地址冒充实际地址。
- 整个实例必须只含合成资料，并确认使用开发入口的隔离 `data`、`workspace`、OMP profile 和 home，以及本地 VidaiMock；黄区应是离线云龙。匿名 Chat 最近会话在实例内共享，新的浏览器上下文**不**隔离服务端历史。若不能确认没有实际会话、账号、业务记录、用户目录或模型凭据，连登录页也不打开。不得输入真实工号、凭据或资料，不用公司云龙、外部模型、个人 OMP profile 或已有浏览器登录态。
- 开始前让所有者确认是否允许在这个 fixture-only 实例留下合成会话。关闭浏览器不会回滚服务端；个人 Chat 虽支持永久删除空闲主会话，验收不授权删除。不同 Playwright 项目分别用新建的合成工作目录；不要打开他人的会话、原地修改启动器生成的文件、直接编辑 SQLite/日志、清空实例或为验收重启。不能接受合成留存则不发送，相关用例记「阻塞」。
- AIReq 每个区单独确认。只可用该区已有的合成登录和合成项目／IR；不得为补证据做跨区同步、导入资料、改设置、改变角色或写业务记录。一侧没有合成入口或数据，就只记录该侧实际可达的安全页面，其余标「阻塞」。

## 记录实例身份

在某个运行标识的 `result.md` 中记录每个区的 origin、启动时间及已保存的启动日志中 Vite 的 Web 地址、后端「Web 服务已启动」区与端口。记录该进程启动所用 checkout 的提交和 `package.json` 版本（开发服务器还要注明是否有未提交改动），以及实际加载 OMP SDK 归档的 SHA-256 和其 `omp-sdk.json` 的 `version`。本地 SDK 准备目录是 `.zcode-runtime/sdk/cache/<sha256>/runtime/`；只用能和这次启动对应的归档与缓存，不用最新修改的归档猜测。记录开发 OMP profile 的隔离根、`agent/config.yml` 的默认／Task 模型角色、`agent/models.yml` 的供应商和回环模型地址，以及实际使用的 VidaiMock 版本证据。`127.0.0.1:9337` 是整机共用的模型地址，不是待验收的 Web origin；模型进程可能早于当前应用启动并在应用退出后继续运行，不能用应用启动记录推断模型已经重启或加载了新配置。只摘录上述非敏感字段，不复制完整配置、环境或日志，不新增或使用调试端点。

在同一实际 origin 的 DevTools Network 中，确认页面主文档、本次加载的前端入口以及已有 `/ws/chat` 或 `/ws` 连接的地址对应上述启动记录；记录请求路径及可见连接结果，不导出包含载荷的 HAR。`/api/v1/client/configs` 可作为已有的 API 连通性佐证，它不证明构建、SDK 或 profile 版本。仅看到相同端口、代码里的版本或页面能打开都不能证明运行身份；证据对不上则身份记「阻塞」，且不提交任何内容。

## 打开独立取证浏览器

`test/live-dev/capture.ts` 不是 Playwright spec，不被 `bun run test:e2e` 执行。它只用标准 Playwright Chromium 打开显式提供的已有地址并截取操作者所见页面，不判定通过，也不发送消息。需已有 Playwright 完整 Chromium（有头浏览器，区别于仅安装 Chromium headless shell 的默认 E2E）。以下是以后获准取证时使用的参数模板；在仓库根目录替换 `<实际…>` 和 `<同一运行标识>`，没有默认地址。运行标识只含小写字母、数字、连字符。

```text
bun test/live-dev/capture.ts --origin <实际黄区HTTP-origin> --zone yellow --project desktop --run-id <同一运行标识> --confirm-fixture-only
bun test/live-dev/capture.ts --origin <实际黄区HTTP-origin> --zone yellow --project galaxy-s9-plus --run-id <同一运行标识> --confirm-fixture-only
bun test/live-dev/capture.ts --origin <实际红区HTTP-origin> --zone red --project desktop --run-id <同一运行标识> --confirm-fixture-only
```

桌面视口为 1440×900，唯一模拟手机是 Playwright 标准 `Galaxy S9+` 描述符（320×658 CSS 像素，启用移动端和触控，保留描述符原有 DPR 和 UA）。桌面在同一黄区窗口先完成 Chat、再在原标签页前往黄区 `/`；模拟手机只取 Chat，红区只取桌面 AIReq，不重复 Chat。没有安全的红区不执行第三行。需要截图时，在取证终端输入不重复的名称，并在五秒内切回原标签页保持现场状态；空行关闭浏览器。每张 PNG 带有同名 JSON（实际页面地址与时间），`browser` 是保留名称，不能覆盖记录浏览器信息的 `browser.json`。不能截取外部 origin，不要在这个窗口导航到其它站点或打开实际数据。

## Chat：黄区 `/chat`，桌面与 Galaxy S9+

1. **项目布局和状态**。每个 Playwright 项目在经确认的开发工作区根下新建自己的两处合成目录 `alpha`、`beta`（放在含运行标识及项目名的新目录内）。在 Alpha 放入仅从开发工作区根复制的 `parent-tool.txt`、`child-tool.txt`、`child-second-tool.txt`；不要覆盖其它文件。新会话中，桌面只能在输入区上方找到「选择项目」；手机在聊天中无此按钮且不留空位，从页头进入「最近会话」，在侧栏找到「选择项目」。弹层显示默认或近期目录，点「选择其他目录…」才显示路径输入。填 Beta 不应用就关闭，确认 Alpha 未被改变（先用「应用」选中 Alpha）。应用不发送消息；手机返回聊天后保留已选目录和未发送草稿。切换 Beta 后再切回 Alpha，验证当前新草稿选项正确，未打开旧会话。截图 `chat-new`、`chat-project-picker`；手机另截 `chat-recent`。截图应使实际布局与所选合成路径或选中项可见。
2. **普通发送和默认状态**。清除未发送试验文字，在 Beta 新会话保留默认 `vidaimock-e2e/zcode-chat`，使用页面发送按钮原样发送 `Chat E2E restore anonymous conversation 01`。应看到正文和单个 `VidaiMock E2E response.`，回复结束后停止按钮消失。新草稿无上下文状态；回复后工具栏圆环与发送按钮同排，桌面悬停或聚焦、手机点按，可见模型及原生上下文（该开发模型窗口为 32,768）、缓存命中率 `5.26%`，无虚构的工作模式。截图 `chat-normal`、`chat-default-status`。从 Beta 最近会话重开同一消息，不再发送，确认标题工作目录只读、历史仍属于 Beta；截图 `chat-restored`。
3. **真实 Task 和两个独立子代理**。新建 Alpha 会话，仍保留默认模型，原样发送 `E2E delegate to child.`（含英文句号）。父对话完成后展开工作过程，确认只有一条「2 个子代理 · 2 个已完成」摘要，展开查看两个真实 `Task` 条目，核对父回复 `VidaiMock E2E agent finished.`；代理切换栏可分别选择两个已完成子代理，看到各自的 `VidaiMock E2E child finished.` 和 `VidaiMock E2E second child finished.`，不会混入另一子代理或父对话正文，也不继承父状态。切回主代理确认原正文与父会话状态。截图 `chat-task-parent`、`chat-task-child-1`、`chat-task-child-2`（如需分别展示父回复和工作过程，增截 `chat-task-parent-tools`）。只在本次新建的 Alpha 中核对真实落盘：`parent-agent-output.txt` 为 `E2E_PARENT_AGENT_WROTE`，`child-agent-output.txt` 为 `E2E_FIRST_CHILD_WROTE`，`child-second-agent-output.txt` 为 `E2E_SECOND_CHILD_WROTE`（每文件一行）；记录三处独立输出及实际截图。只看到供应商回复文字不能证明 Task 执行。

## AIReq：实际可达的黄／红区 `/`，桌面

1. 记录各区实际入口与登录页截图 `aireq-entry`。仅在前置已确认的合成实例输入合成工号（标准离线 fixture 为黄区 `a00000001`；红区合成管理员 `g00000000`）。从项目选择器选合成项目，点「查看 … 的全部需求」，截图 `aireq-requirements`。标准 fixture 可查看「协作平台开发」下 `IR20990101000003`「明确需求延期的通知范围」；红区可用的是部署上**已存在**的合成 IR，不要求两区相同。
2. 黄区从合成 IR 打开「讨论需求」，红区打开「讨论方案」；核对实际页面 URL 的 `aireqIr`、IR 标题、区域对应的 Agent 以及输入/导航。截图 `aireq-discussion`。观察默认状态：保留原工具栏与入口，未获得原生上下文时不造零，状态圆环出现时展开，记录默认 OMP 状态面板的实际模型、上下文以及 SDK 确实提供的其它字段。不得用另一个区、旧会话、固定预设或手填数据补状态。使用该区已有、明确属于合成 fixture 的讨论回合查看有效上下文；没有可用的原生状态就只记录实际空态，将有上下文的面板取证标「阻塞」。不为产生上下文而向当前部署写入讨论。截图 `aireq-default-status`（在记录中说明是空态还是原生状态面板）。

## 留证与收尾

在 `.zcode-runtime/live-dev-acceptance/<运行标识>/result.md` 写实例身份及逐项结果，证据分区放在 `<区域>-<Playwright 项目>/`。每个用例一行：

```text
实际 origin | 区 | Playwright 项目/视口 | 页面/用例 | 通过/失败/阻塞 | 实际结果或阻塞原因 | 截图、同名 JSON 及其它证据的相对路径
```

未访问的页面不留伪造截图；将身份不明、实例不可达、无合成数据、只读能力前置不足和真实复现失败区分开。截图确认未含用户数据再保留或分享。关闭取证浏览器，记录本轮合成会话和工作目录留存；不要删改原生日志，也不要移除仍供该会话使用的目录。合成数据只在所有者按其独立 fixture 环境的生命周期退役时处置。

此流程的安卓证据只覆盖 Chromium 里 **Galaxy S9+ 描述符**的视口、触控与页面布局。真实手机、实际系统软键盘/IME、厂商浏览器、OEM 视口与安全区行为必须另在实机记录，不能把浏览器模拟或截图标成已经通过实机验收。
