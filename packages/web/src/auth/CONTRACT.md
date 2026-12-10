# 浏览器工号入口

唯一 owner 是每个浏览器标签页的 EmployeeEntry controller；登录页填写公司账号并用于白名单准入。顶栏显示姓名和白名单中的完整工号。连接与普通 AIReq 请求显式携带已校验工号，用于身份留痕、幂等、项目角色和用户／客户端草稿及原生会话隔离。业务操作按项目角色、对象和版本门禁校验。在线人员只读投影来自已连接的工号与来源 IP，各工号共享同源 `/ws` 项目和配置；合法身份／clientId、参数、对象及会话归属、版本、幂等与阶段门禁仍须校验。不能将工号写进 v4 帧。

使用 sessionStorage `zcode:employee-number` 保存当前标签页的登录账号。恢复缓存和提交输入都先去除首尾空白并统一为小写，再匹配一个英文字母加完整工号，或 9 位纯数字。工号可为 8 位数字或 `wx` 加 7 位数字，保留前导零；非法缓存清除，非法输入原位提示。存储失败可继续当前页使用，并明确提示刷新不能恢复。退出/切换清除该键、撤销入口代次、关闭当前连接并回到输入页；不删除服务器数据、浏览器外观或模型/工具凭据。UI user 只是当前工号的展示投影，不另建业务数据分区。

工号草稿和格式反馈由 `EmployeeEntry` 表单持有，不写入入口 controller。空值或格式不合法时「进入工作台」不可用；普通输入过程中不提前报错，粘贴或离开字段后若非空且不合法，在字段下显示可访问的格式错误，继续编辑时清除提示。合法工号可用按钮或回车提交，提交仍按同一规则校验，连接与存储接口不变。浏览器验收覆盖空值、普通输入半成品后失焦、粘贴错误格式、修正错误及回车进入工作台。

登录页、帮助与普通业务页面不携带演示／mock 环境说明或后端来源身份；真实能力限制集中记录在 `docs/specs/aireq/contract-design.md#发布边界` 的上线限制及 `docs/architecture/backend-topology.md` 的后端替换契约。字段说明、格式错误、连接失败与存储失败按实际事实提示，不用常驻内部说明替代正式失败语义。

进入后的工号展示与退出／切换复用既有侧栏账户入口；入口组件不渲染顶部操作者栏，
不改变主界面的全高布局。连接、保存恢复和共享数据语义不受展示位置影响。

```mermaid
stateDiagram-v2
    [*] --> Restore
    Restore --> Entry: 无已存工号
    Restore --> Connecting: 恢复格式合法工号
    Entry --> Connecting: 提交工号 / 保存 / 连接
    Connecting --> Active: 首次连接成功
    Connecting --> Failed: 首次连接失败
    Connecting --> Denied: 白名单拒绝
    Active --> Denied: 当前账号失去准入
    Failed --> Connecting: 重新连接 / 沿用同一账号
    Denied --> Connecting: 同账号重新连接或提交新账号
    Denied --> Entry: 切换账号 / 清保存 / 回到空输入
    Connecting --> Entry: 切换账号 / 清保存 / 关闭旧尝试
    Failed --> Entry: 切换账号 / 清保存 / 关闭旧尝试
    Active --> Entry: 退出或切换 / 清保存 / 卸载 / 关闭
```

连接生命周期唯一 owner 为 main.tsx bootstrap。EmployeeEntry 复用当前 ThemeHeroVisual（显式主题，无伪造 store）、Input/Button 和主题 token。标题沿用工作台名称“AI 需求协作”，副标题说明需求澄清、方案评审与正式文档交付，页脚仅保留 ZCode 品牌。标题上方不设独立头像装饰；格式与无需密码的说明常驻于可编辑输入框下方，与输入框左对齐。输入错误、持久化错误和首次连接错误使用错误表面及对应前景，正常字号错误信息在浅色与动效主题内均须达到 4.5:1 对比度。

首次连接期间仍展示居中的入口和只读账号，通过状态文本说明正在连接。白名单拒绝时，在同一入口显示拒绝原因并聚焦、选中可编辑的当前账号。改成其他有效账号后，按回车或点击「进入工作台」提交，走新账号的连接代次。沿用被拒账号时仍可手动「重新连接」。其他首次连接失败保留「重新连接」「切换账号」，焦点进入「重新连接」。切换按钮清除保存账号、废止旧尝试并聚焦空输入。白名单拒绝后等待用户提交，网络恢复事件不重连被拒的账号。验收覆盖刚提交及缓存账号被拒后原地编辑、同账号重试、已连接账号失去准入和普通连接失败。

```mermaid
sequenceDiagram
    participant Owner as main连接owner
    participant WS as 当前连接
    WS-->>Owner: close / connect失败
    Owner->>Owner: 核对attempt代次、标记断线
    Owner->>Owner: finally清除connecting
    Owner->>Owner: 安排唯一退避timer
    Owner->>WS: 新attempt连接
    WS-->>Owner: 成功
    Owner->>Owner: 新accessor / 新Root / fresh订阅
```

登录入口校验工号格式，并呈现白名单拒绝原因。Provider 配置、API Key、MCP OAuth 等模型／工具凭据仍由各自服务负责。
