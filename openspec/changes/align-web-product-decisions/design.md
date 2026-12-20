# Design

## Context

工作台以工号、项目和区域判定业务权限；个人 Chat 按服务运行账号共享 OMP 历史。多数访谈决定延续现行行为。下方对照表用于界定回归范围，未改写的细则仍见同名主规格。增量中的规则取代相应旧条款，不能将未交付的规则解释为当前线上能力。

## Goals / Non-Goals

**Goals:** 将准入、外部写入、文件写入和定版分别交由有权判断结果的一方处理；同一决定可在端到端场景中核对。

**Non-Goals:** 不重建独立桌面客户端，不把 Chat 变成多人账号系统，不替代云龙项目或版本管理，不向生产产品添加测试开关，不改变底层 OMP 执行授权。不因取消制作入口删除已发布技能或用户资料。

## Decisions

### 账号、工作区与授权

同源浏览器仅持久保存自报账号，当前页监听跨标签变化；退出和切换先撤销旧连接与本地订阅，再按新账号连接。不能把本页目录、草稿、附件和待查命令随账号一起广播。服务端仍逐次按连接绑定的账号查当前工号和项目角色，名单变更不把原账号的权限转给新工号。固定内置管理员为 g00000000。自报记录不是身份证明。

| 操作 | 授权 |
| --- | --- |
| 工作台查阅、讨论、在线详情、修改团队指令、黄区需求评审、黄区普通评论 | 所有准入成员 |
| 维护白名单与项目角色 | 仅固定管理员 |
| 两区项目配置、黄区发送定版全文 | 本项目开发或管理员 |
| 黄区 IR 创建、字段编辑、删除；红区方案评审；本区定版 | 本项目开发、测试或管理员 |
| 黄区手动同步全部项目 | 任一项目开发或管理员，不限本项目 |
| 红区写 IR、需求正文、云龙评论 | 无人可操作；交接接收方只更新已核实的来源 |
| 个人 Chat | 无用户或来源准入，匿名标识不能作为访问权限 |

### 云龙和快照

使用 [云龙命令说明](../../../docs/architecture/clouddragon-cli.md) 中的 ir create；创建结果只有内部 ID 时保留该 ID 回查，不因缺业务号二次创建。删除命令及正式回执**待正式确认**：独立离线云龙 Mock 先提供按项目、需求域与编号删除、再按目录核对的能力。不得向未确认支持的正式环境试探性删除。服务端分别返回「写入及目录已确认」「仅核实目标已不在目录」或「待核对」；网页不判断所连后端类型。仅核实目录时，不允许再次提交同一操作。后续刷新先读取实际目录，再在同一项目完整快照中核对原目标；不查当前筛选结果，不重发删除。


页面目录只在本页主动写入并核实或完整刷新成功时更新，其他页仍独立。请求丢失不重放，操作编号绑定操作者、目标和参数。交接固定接纳时的目录，串行任务执行时由工作流根据确认记录读取最近有正式正文的定版快照。不能用当前文件代替历史，不能把无定版依据的旧包用于方案。云龙全文由服务端按定版快照生成，不信任任意前端字符串，批次绑定版本，普通评论独立。

```mermaid
sequenceDiagram
  participant U as 黄区用户
  participant W as 工作流
  participant D as 已定版快照
  participant R as 红区
  participant C as 云龙
  U->>W: 确认全量交接或定时任务触发
  W->>D: 逐项取最新定版，未定版只交目录
  W->>R: 整包校验提交，保留红区方案
  U->>W: 另行确认单条需求的定版全文
  W->>D: 核对权限、目标和版本，固定批次
  W->>C: 分条追加，未知结果只回查
```

### 人工恢复的实施选择

问题针对团队执行停止或失败，不是撤销任意工具调用。采用已有定版版本作为恢复来源，沿用本项目定版权限，避免新增全量文件备份和旁路写权限；这是实施选择，不是访谈另行指定的新角色。原生会话提供停止或失败及该轮实际写入证据，工作流以受管路径、内容摘要及版本作为恢复基线。无法确认最近写入、执行仍在进行、基线变化或文件不是本区负责的材料时禁止写。核对后提交需要再次比较基线，串行处理并在文件写入成功后通知重读；不覆盖定版记录，不恢复个人 Chat 文件。红区只读约束覆盖助手、恢复及所有普通写路径。

### 客户端与服务边界

工作台服务通过 `canDeleteCloudRequirements` 独立声明当前区域的删除能力，和服务端实际删除使用同一判断。浏览器再结合项目权限展示操作，不按部署类型分支。材料读取失败且无可用摘要时，重试仅核对目标并重读，不把空摘要当作任意文件的匹配条件。

云龙增删的待核对记录归当前页。刷新只读目录；明确放弃只解除对应的未决操作，不撤销云龙请求。下一次主动操作使用新编号，删除仍需正常确认。写入已确认、仅刷新失败时不得借放弃入口重复写入。

个人 Chat 文件搜索在服务端遍历前按目录名排除依赖、版本控制与缓存子树，不扩大读取权限。工具差异预览使用该次改动的坐标，不用当前磁盘文件推断历史位置。

子对话输入器只管理当前目标的待查回执与草稿，不撤销服务端的原请求。

```mermaid
sequenceDiagram
  participant U as 用户
  participant C as 子对话输入器
  participant S as 原生会话服务
  C->>S: 携原命令标识核对
  S-->>C: 结果仍未知
  U->>C: 结束核对
  C-->>U: 提示原消息可能已送达，重发可能重复
  alt 确认且仍为同一待查回执
    C->>C: 解除待查，保留最新文字，忽略旧回执
    U->>C: 主动发送
    C->>S: 使用新命令标识
  else 取消或目标变化
    C->>C: 不改变草稿与回执
  end
```

移除聊天框的内置语音入口和专用识别逻辑；不限制系统输入法听写。拍照区分真实相机能力与普通图片选择，保留原有画图、标注和附件行为。手机接受建议只处理空草稿且不处于输入法组合中的空格，不增加触控入口。

AIReq 按输入框所在分栏的可用宽度排布工具。优先收起模型名称，再按组换行；附件和评审操作靠左，清空与会话状态保持相邻，画图和发送／停止保持在末尾靠右。宽度恢复后工具回到同一行。只调整布局，不改变控件顺序、草稿或会话行为。

公开契约同批升版并删去制作专用操作、事件、预览和页面；调用已有技能使用原目录。列表新默认值仅在没有显式偏好或恢复默认时采用。所有技术排除项集中在接口契约，详细验收程序见[测试说明](../../../docs/testing/unit-test-quality.md)。

## Risks / Trade-offs

- 能连上 Chat 的访问者可读写和删除共享历史。可信局域网、可选外部认证转发是部署选择，不增加产品侧门禁；共享终端退出工作台不能隔离 Chat。
- 没有确认记录的旧正文可能是草稿。保留历史和红区已有方案，但在核实来源前不得把它显示为已定版或用于新的方案依据。
- 已交给浏览器的下载不等于磁盘落地。语音、相机、系统输入法、后台提醒受浏览器和系统能力限制，缺少真机证据单独报告。

## Migration Plan

同步发布工作台和服务端契约，不做旧操作兼容层；旧标签需重载。保留既有账号数据隔离、定版历史、项目配置和 SDK 历史。列偏好按工号保存；旧账号级本机和服务端记录原样保留，不以当前名单推定旧记录归属。只有账号和工号永久保留的内置管理员延续旧配置。正式删除接口未确认时明确不可用。回退时成对回退前后端，保留历史，不回放云龙写入，不恢复草稿外发。

## Open Questions

云龙正式删除的命令、回执和核对方式待正式确认；独立 Mock 的验收不解除这一限制。

## 消费者验收索引

下表按可一起验收的操作映射决策编号。链接是核对入口，不表示一个文件已覆盖该行全部边界；具体断言和未覆盖项以[验收范围](../../../docs/testing/unit-test-quality.md)为准。只在隔离环境验证外部写入，不以网页设备模拟代替系统验证。

| 验收范围 | 决策编号 | 观察结果与独立证据 |
| --- | --- | --- |
| 桌面浏览器、公开边界与关键尺寸 | scope、retired、style、viewport、exact、specDetail | [aireq-navigation-documents](../../../test/e2e/aireq-navigation-documents.spec.ts)、[aireq-settings-structure](../../../test/e2e/aireq-settings-structure.spec.ts)。桌面窗口下列表、分栏和键盘操作；退役 RPC 由 smoke ST 拒绝，视觉效果另查。 |
| 文件副本、临时缩放、诊断 | native、zoom、diag | 下载交由浏览器；缩放刷新重置需人工验证。同站诊断清理见 HTTP ST，不证明文件已落盘。 |
| 匿名共享与访问边界 | chatMobile、audience | [chat-shared-history](../../../test/e2e/chat-shared-history.spec.ts)、[chat-android](../../../test/e2e/chat-android.spec.ts)。跨客户端可见、TUI 续写；模拟设备不等于真机。 |
| 部署与共享目录 | service、profiles、portable | [aireq-document-actions](../../../test/e2e/aireq-document-actions.spec.ts)、[chat-shared-history](../../../test/e2e/chat-shared-history.spec.ts)。核对共享命令、服务运行用户和原生记录；另查部署包、真实系统账号切换与备份。 |
| 准入与角色 | Access0、Access0_b、Access1、Access4、Access4_b、Access5、directory、Access6 | [aireq](../../../test/e2e/aireq.spec.ts)、[aireq-system-allowlist](../../../test/e2e/aireq-system-allowlist.spec.ts)、[aireq-settings-roles](../../../test/e2e/aireq-settings-roles.spec.ts)、[aireq-presence](../../../test/e2e/aireq-presence.spec.ts)。自报、跨标签、名单更新、按工号授权、无角色可讨论；另由权限 ST 核对越权拒绝。 |
| 云龙目录、属性和历史 | Cloud0、Cloud1、Cloud2、refresh、Cloud4、Cloud5、Cloud6、Cloud17、Cloud17_b、Cloud19、Cloud20 | [aireq](../../../test/e2e/aireq.spec.ts)、[aireq-navigation-documents](../../../test/e2e/aireq-navigation-documents.spec.ts)、[aireq-object-identity](../../../test/e2e/aireq-object-identity.spec.ts)。筛选、刷新失败保留、角色字段与工作量、编辑冲突及本页草稿；目录移除留存另查 catalogue ST。 |
| 新增与删除 IR | Cloud3 | 独立离线云龙核对增删后列表、取消、越权及未知回执；正式删除待正式确认。 |
| 定版外发和评论 | Cloud12、Cloud13、Cloud14、postRole、Cloud14_b、Cloud9 | [aireq](../../../test/e2e/aireq.spec.ts)、[aireq-document-actions](../../../test/e2e/aireq-document-actions.spec.ts)、[aireq-sync](../../../test/e2e/aireq-sync.spec.ts)。普通评论与定版全文分开，测试成员不能发全文，红区只读；未知结果不能自动重发。 |
| 目录与定版交接 | Cloud7、Cloud8、Cloud8_b、Cloud10 | [aireq-sync](../../../test/e2e/aireq-sync.spec.ts)、[aireq-delivery-review](../../../test/e2e/aireq-delivery-review.spec.ts)。全部项目及未分配项、接纳与传输时点、无草稿覆盖；排队见 queued-handoff ST，五分钟实时时钟需独立取证。 |
| 成文与独立评审 | Materials0、Materials3、Materials4、srparts、Materials4_b、Materials5、Materials2、Materials15、Materials8、reviewRole、Materials10、Topics2 | [aireq-delivery-review](../../../test/e2e/aireq-delivery-review.spec.ts)、[aireq-document-actions](../../../test/e2e/aireq-document-actions.spec.ts)、[aireq-review-project-context](../../../test/e2e/aireq-review-project-context.spec.ts)、[aireq-insert-original](../../../test/e2e/aireq-insert-original.spec.ts)。核对原文、依赖、检查和确认、评审权限和过期报告；项目文件与快照分离另见 proposal ST。 |
| 默认列表和在线明细 | Desktop0、Desktop1、Desktop6、Desktop7、Desktop8、Desktop9、Desktop10、Desktop11、Desktop2、Desktop13、Desktop14、Desktop5、Desktop18 | [aireq-navigation-documents](../../../test/e2e/aireq-navigation-documents.spec.ts)、[aireq-recent-discussions](../../../test/e2e/aireq-recent-discussions.spec.ts)、[aireq-presence](../../../test/e2e/aireq-presence.spec.ts)、[aireq-presence-headers](../../../test/e2e/aireq-presence-headers.spec.ts)。落点、参与标签、曾定版、分工和筛选、在线详情；单位头像、跨环境地址另取证。 |
| 文档阅读与布局 | Materials13、Materials14、Materials16、Topics17、Topics24 | [aireq-side-pane-defaults](../../../test/e2e/aireq-side-pane-defaults.spec.ts)、[aireq-navigation-documents](../../../test/e2e/aireq-navigation-documents.spec.ts)、[aireq-settings-roles](../../../test/e2e/aireq-settings-roles.spec.ts)。首份材料、手动收起、分栏、代码样式；已有批注和多语言颜色需视觉核对。 |
| 讨论与输入恢复 | Topics1、Topics3、Topics4、Topics5、Topics6、Topics7、recovery、Topics8 | [aireq-discussion-reset](../../../test/e2e/aireq-discussion-reset.spec.ts)、[aireq-discussion-input](../../../test/e2e/aireq-discussion-input.spec.ts)、[aireq-discussion-receipt](../../../test/e2e/aireq-discussion-receipt.spec.ts)、[aireq-conversation](../../../test/e2e/aireq-conversation.spec.ts)。共享清空、草稿边界、建议、排队退回及未知回执核对。 |
| 人工核对及文件恢复 | Topics21、Personal5 | [aireq-discussion-material](../../../test/e2e/aireq-discussion-material.spec.ts)、[chat-tools](../../../test/e2e/chat-tools.spec.ts)。核对停止后文件保留与旧版恢复；个人 Chat 工具卡仅回看，不能替代团队恢复场景。 |
| 代理、提及与状态 | Topics9、Topics11、Topics12、Topics14、Topics18、Topics19、statusView、Topics20 | [aireq-discussion-scout](../../../test/e2e/aireq-discussion-scout.spec.ts)、[aireq-discussion-work](../../../test/e2e/aireq-discussion-work.spec.ts)、[aireq-insert-original](../../../test/e2e/aireq-insert-original.spec.ts)、[aireq-status-late](../../../test/e2e/aireq-status-late.spec.ts)、[chat-composer](../../../test/e2e/chat-composer.spec.ts)。角色、子代理输入、执行详情、补全与原文图片；真实缺失指标不以假值补齐。 |
| 个人历史、附件和手机输入 | Personal1、inherit、Personal2、Personal3、Personal4、Personal10、Personal8、Personal9 | [chat-projects](../../../test/e2e/chat-projects.spec.ts)、[chat-shared-history](../../../test/e2e/chat-shared-history.spec.ts)、[chat-composer](../../../test/e2e/chat-composer.spec.ts)、[chat-controls](../../../test/e2e/chat-controls.spec.ts)、[chat-tools](../../../test/e2e/chat-tools.spec.ts)。短列表、项目继承、两端删除、附件限制、摘要和手机空格；系统输入法另需真机。 |
| 安卓应用与转发 | apk、offsite、remote、Personal15、Personal16、Personal17、Personal19、Personal21、alerts、Personal12、Personal11、Personal13、Personal14 | [chat-android](../../../test/e2e/chat-android.spec.ts)。网页布局模拟不证明 APK 功能；局域网地址发现、验证、直连、旧设备、通知、锁屏及可选外部转发需独立系统验收。 |
| 设置与项目权限 | Config0、Config3、Config4、Config5、Config6、Config10、Config12 | [aireq-settings-structure](../../../test/e2e/aireq-settings-structure.spec.ts)、[aireq-settings-roles](../../../test/e2e/aireq-settings-roles.spec.ts)。主题重置、阅读样式、分区、离开门禁及两区项目配置；系统关闭提示取决于浏览器。 |
| 模型与团队指令 | Config13、modelScope、Config15、Config19、editPrompts、Config21、Config22、noHistory、Config23 | [aireq-settings-roles](../../../test/e2e/aireq-settings-roles.spec.ts)、[aireq-delivery-review](../../../test/e2e/aireq-delivery-review.spec.ts)、[chat-controls](../../../test/e2e/chat-controls.spec.ts)。显式空值、跨角色编辑、权限、冲突、模板与新旧会话；执行选择另见 project-agent-config ST。 |
| 附件与输入工具 | Config24、Config25、Config28、Config36 | [aireq-settings-sketch](../../../test/e2e/aireq-settings-sketch.spec.ts)、[aireq-discussion-input](../../../test/e2e/aireq-discussion-input.spec.ts)、[chat-controls](../../../test/e2e/chat-controls.spec.ts)。画图、选图、相机、语音入口移除和窄分栏操作；系统相机及独立图片下载另验。 |
| 调用已有技能 | Config29、useSkills | [aireq-discussion-input](../../../test/e2e/aireq-discussion-input.spec.ts)、[chat-controls](../../../test/e2e/chat-controls.spec.ts)、[chat-tools](../../../test/e2e/chat-tools.spec.ts)。目录补全、显式调用、读取失败阻止首发；退役路径由 ST 拒绝。 |
| 跨设备验收 | mobileQa | [chat-android](../../../test/e2e/chat-android.spec.ts)、[chat-controls](../../../test/e2e/chat-controls.spec.ts)。桌面与安卓模拟浏览器分别运行；软键盘、锁屏、通知需真机证据。 |

## 验收决策对照

每行表示适用的选择，含保留的预选项；不表示单独审阅或已通过测试。Chat 的无准入决定优先于部署建议；工作台增删 IR 的角色按后续明确选择与字段编辑一致。取消技能制作后的三个制作分支不适用。

### 01 · 产品范围与旧桌面版

[aireq-section-navigation](specs/aireq-section-navigation/spec.md)、[web-agent-chat](specs/web-agent-chat/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| scope · 团队工作台需要在哪些设备上正式可用？ | 只支持电脑浏览器，不恢复独立桌面客户端 |
| retired · 旧桌面版已经移除的功能，需求里还要逐项列出吗？ | 产品需求只写用户可见边界，具体排除清单集中留在接口契约 |
| chatMobile · 个人聊天还要正式支持手机浏览器吗？ | 保留电脑和手机浏览器，核心聊天能力一致 |
| apk · 独立的安卓安装包还算正式产品吗？ | 保留为正式入口，继续写明安卓专属能力和验收 |
| style · 个人聊天的界面应以什么作为验收依据？ | 以当前网页的操作结果和设备适配为准，保留文档明确要求的熟悉交互 |
| native · 用户从网页导出文件，预期到哪一步才算完成？ | 维持浏览器下载副本，明确只是已交给浏览器，不提供本机应用菜单 |
| zoom · 刷新后是否保留网页自己的缩放比例？ | 保持网页临时缩放，刷新恢复默认 |

### 02 · 访问、部署与数据

[aireq-connection-identity](specs/aireq-connection-identity/spec.md)、[web-agent-chat](specs/web-agent-chat/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)、[aireq-proposals](specs/aireq-proposals/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| audience · 多人使用团队工作台时，个人聊天应该向谁开放？ | 个人 Chat 不做任何用户权限或网络准入控制，此项优先于其他访问建议。 |
| offsite · 是否仍要支持从局域网以外连接个人电脑？ | 保留受保护的远程转发方式 |
| remote · 受保护的远程转发也要列入正式验收吗？ | 正式承诺可信局域网，经过身份验证的远程转发作为可选方式 |
| service · 离线交付还需要哪些启动方式？ | 保留两种系统的离线包、手动启动和后台服务 |
| profiles · 后台服务与个人电脑的聊天记录如何区分？ | 保留账号隔离，在使用说明中明确记录归属和备份范围 |
| portable · 项目工作目录与浏览器所在电脑不是同一台时，阅读材料以什么为准？ | 网页是共同入口，开发人员按需复制命令连接共享目录 |
| diag · 网页发生故障时，哪些诊断信息可以交给服务端？ | 仅允许清理后的诊断事件送往本站，不承诺对外上传或长期保存 |

### 03 · 团队账号与权限

[aireq-connection-identity](specs/aireq-connection-identity/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Access0 · 进入工作台时，公司账号需要验证到什么程度？ | 维持受信环境下自报账号加名单校验，进入快，但记录只表明填了谁的账号 |
| Access0_b · 同一台电脑上的网页要记住账号多久？ | 同一浏览器跨标签记住，直到退出；多窗口方便，但共用电脑更易误用 |
| Access1 · 谁拥有全项目管理权限？ | 维持固定内置管理员，首次部署简单，但难区分实际操作者 |
| Access5 · 谁可以增删开发和测试成员？ | 管理员统一维护，项目成员只查看 |
| directory · 谁可以看完整的开发、测试名单？ | 保留已准入人员可查名单 |
| Access4 · 人员换登录账号后，怎么保留项目权限？ | 权限跟工号走，账号变更不转让原权限 |
| Access4_b · 准入名单和项目角色还需要表格批量维护吗？ | 保留表格导入和名单导出，整批校验 |
| Access6 · 未加入项目开发或测试名单的人能参与到哪一步？ | 允许阅读和讨论，保留项目角色对方案评审和定版的限制 |

### 04 · 云龙需求与编辑

[aireq-proposals](specs/aireq-proposals/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Cloud0 · 哪些项目应出现在工作台？ | 继续按名称和项目组编号筛选 |
| Cloud1 · 项目版本从哪里来？ | 继续按已有需求归组，保留未分配入口 |
| Cloud3 · 需求的创建和删除要在哪儿办？ | 直接在黄区工作台提交和删除云龙需求，无需打开云龙网站。 |
| Cloud2 · 云龙移除需求后，原来的讨论和材料在哪看？ | 保持移出列表并留存，不增加日常入口 |
| refresh · 云龙项目列表何时更新？ | 保持页面独立、手动刷新，更新失败保留原数据 |
| Cloud4 · 没有公司网络的电脑是否继续支持离线试用？ | 保留离线试用，和正式数据分开 |
| Cloud5 · 责任人信息为空时，名单应该如何展示？ | 沿用角色分别展示，保留提交人的例外 |
| Cloud6 · 估算工作量和汇总工作量怎么比较？ | 一列显示两值，沿用估算优先 |
| Cloud17 · 在列表快速修改优先级和进展时，何时写回云龙？ | 保留明确提示后的即时写入 |
| Cloud17_b · 谁可以直接改云龙原始需求的字段？ | 黄区开发、测试和管理员都可编辑 |
| Cloud19 · 网页刷新后，要恢复没保存的字段编辑吗？ | 维持本页暂存，明确提醒刷新会清除 |
| Cloud20 · 需求详情的操作历史应说明哪些改动？ | 只列本平台可确认的操作，标清范围 |

### 05 · 云龙评论与跨区交接

[aireq-proposals](specs/aireq-proposals/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Cloud12 · 做方案的红区需要怎样的评论功能？ | 红区不可修改 IR 和需求文档，只接收黄区定版的需求正文。 |
| Cloud13 · 工作台需要提供哪些普通评论操作？ | 保留阅读、新增和确认删除 |
| Cloud14 · 需求正文处于草稿时，能否发到云龙评论？ | 只允许手动发送已定版文档；减少误用，但不方便征求意见 |
| postRole · 谁可以把整篇需求发到云龙评论？ | 保留开发成员和管理员发送全文 |
| Cloud14_b · 保留正文发送功能时，同一份正文再次发送如何处理？ | 保留追加及严格核对，原评论不覆盖 |
| Cloud7 · 黄区多久向红区自动交接一次？ | 继续每五分钟自动交接，并保留手动触发 |
| Cloud8 · 手动交接是发所有项目，还是只发当前范围？ | 保持全量交接，确认时强调全部项目 |
| Cloud8_b · 谁能手动发起跨区交接？ | 维持任一项目开发成员可发起，响应快，但影响范围超出本人项目 |
| Cloud9 · 排队期间又有人改稿，传哪一份？ | 向红区交接及向云龙发送全文均只使用定版版本。 |
| Cloud10 · 红区能提前收到未定版的需求吗？ | 红区只收黄区已定版正文；依据更稳定，但启动方案较迟 |

### 06 · 需求成文、评审与定版

[aireq-proposals](specs/aireq-proposals/spec.md)、[aireq-unified-side-pane](specs/aireq-unified-side-pane/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Materials0 · 谁能直接改正式材料的正文？ | 保留对话改稿，右侧只读 |
| Materials3 · 黄区定版时，需求需要细化到哪一步？ | 维持职责分开，不要求黄区先拆技术小项 |
| Materials4 · 红区要交齐哪些内容才能定版？ | 保留完整材料和依赖检查 |
| srparts · 拆分出的设计小项是否需要单独的编号和前后依赖？ | 保留需求内编号和内部依赖 |
| Materials4_b · 红区交付到哪一步为止？ | 交付方案与测试材料，不替团队执行计划 |
| Materials5 · 谁可以确认最新版成为正式版本？ | 保留开发或测试任一人确认 |
| Materials2 · 定版后，仓库中的文件要不要留下版本标记？ | 维持平台只读快照，不改项目文件 |
| Materials15 · 云龙的原始描述是否也要随正式版本留档？ | 保持原文与正式材料分开 |
| Materials8 · 独立评审是按需使用，还是定版前必经？ | 维持按需评审，不作为定版前提 |
| reviewRole · 谁可以要求助手做一次独立的方案评审？ | 保留项目开发、测试和管理员发起 |
| Materials10 · 改稿以后，之前的评审意见怎么用？ | 保留旧报告及对应内容，由用户按需重评 |
| Topics2 · 正在阅读旧版本时，点击评审应该评哪份？ | 仍评最新保存的内容，按钮写明版本 |

### 07 · 工作台、项目总览与需求表

[aireq-section-navigation](specs/aireq-section-navigation/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Desktop1 · 进入工作台默认从哪里开始？ | 默认项目总览，明确的分享链接仍打开目标 |
| Desktop0 · “最近讨论”是团队动态还是个人足迹？ | 保留可访问的团队讨论和本人参与标记 |
| Desktop6 · 总览里要列多长时间的项目版本？ | 保留近期十二个月和全部需求入口 |
| Desktop7 · “已定版需求数”应该怎样统计？ | 统计至少定版过一次的需求，标明“曾定版” |
| Desktop8 · 需求停留多久需要提醒？ | 保持三十天和九十天两档 |
| Desktop9 · 总览的停留清单和最近更新默认显示多少？ | 维持分档摘要，按需展开 |
| Desktop10 · 第一次打开需求列表时，优先看到什么？ | 默认优先展示进展及开发、测试分工；便于跟进，但标题空间更少 |
| Desktop11 · 需求标题里的重复版本名如何显示？ | 保留有条件省略，详情和搜索显示原题 |
| Desktop2 · 返回列表或切版本时，保留哪些筛选条件？ | 从讨论返回能找回筛选，同一项目切版本仍保留，切项目清空；条件变化从第一页看。 |
| Desktop13 · 多个筛选条件应如何组合？ | 同一列满足任一项，不同列同时满足 |
| Desktop14 · 列顺序和排序偏好跟谁走？ | 按工号跨项目沿用 |
| Desktop5 · 工作台需要显示同事照片吗？ | 保留单位可选头像，未配置不加载照片 |
| Desktop18 · 普通同事能看到多少在线信息？ | 维持所有成员可看完整明细，方便排查但公开更多信息 |

### 08 · 文档阅读与会话布局

[aireq-unified-side-pane](specs/aireq-unified-side-pane/spec.md)、[aireq-conversation](specs/aireq-conversation/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Materials13 · 切项目或版本后，要保留之前打开的文档吗？ | 维持按范围记忆，换账号清空 |
| Materials14 · 进入讨论或第一次生成材料时，右侧文档怎么打开？ | 维持自动展示首份材料，尊重手动收起 |
| Materials16 · 右侧文档最初分配多少宽度？ | 保留两种起始比例，允许手调 |
| Topics17 · 从桌面时代保留的文字批注要支持到哪一步？ | 维持查看旧批注和引用，不承诺网页编辑 |
| Topics24 · 材料里的代码片段需要哪些阅读增强？ | 维持文档、JSON 和 YAML 的颜色区分 |

### 09 · 讨论、消息与助手协作

[aireq-conversation](specs/aireq-conversation/spec.md)、[aireq-proposals](specs/aireq-proposals/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Topics1 · 点进团队讨论时，助手要不要主动开始工作？ | 打开只读，主动操作才开始 |
| Topics3 · “清空聊天记录”影响谁？ | 保留共享清空，并在确认时说清全员影响 |
| Topics4 · 讨论里未发出的文字和附件要存多久？ | 保持本页暂存，不跨刷新 |
| Topics5 · 空输入框按上下键时，要回填哪些历史消息？ | 仅回填本端已发送的文字 |
| Topics6 · 助手回答完，要不要建议下一句？ | 保留可选建议，发送前仍可编辑 |
| Topics7 · 助手工作时，用户还能继续发消息吗？ | 保留执行中追加和排队，按实际状态显示 |
| recovery · 发送结果不明时，用户从哪里继续？ | 保留明确的核对按钮，确认未送达再手动处理 |
| Topics8 · 停止后，尚未交到助手手上的输入怎么处理？ | 退回原发送人的草稿，与正在写的内容分隔 |
| Topics21 · 停止或失败后，助手已经写好的文件怎么办？ | 增加人工核对后恢复旧版本的流程；便于纠错，但需先确认没有后续修改 |
| Topics9 · 团队讨论是否允许换成其他工作模式？ | 团队讨论固定职责，通用任务留给个人聊天 |
| Topics11 · 助手把任务分给其他助手后，要显示多少过程？ | 保留独立对话和工作记录 |
| Topics12 · 用户能否直接向分工助手补充信息？ | 引擎允许时开放文字输入 |
| Topics14 · 主回复结束但分工任务还在跑，怎样提示？ | 保留数量提示，不阻止下一轮 |
| Topics18 · 个人聊天和团队讨论的快捷输入是否要一致？ | 保留两种入口的区别，选择候选只填入草稿 |
| Topics19 · 流式回复是否保留逐字出现的效果？ | 维持按屏幕和偏好区分 |
| statusView · 会话状态面板保留哪些信息？ | 保留完整可展开详情，缺少数据时标明不可用 |
| Topics20 · 从云龙把需求原文插入讨论时，要带图片吗？ | 尽量带上图片，发送前可编辑和移除 |

### 10 · 个人聊天与手机网页

[web-agent-chat](specs/web-agent-chat/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Personal1 · 个人聊天侧栏应该列多少历史？ | 保留短列表和搜索打开旧会话 |
| inherit · 点“新建会话”时，项目从哪里来？ | 保留空草稿继承上个项目，已有草稿不被覆盖 |
| Personal2 · 删除个人聊天时，是否永久删除原始记录？ | 保留确认后永久删除，明确提示两个入口都会受影响 |
| Personal3 · 在旧项目下新建任务，能否沿用原来的文件夹？ | 保留已核实的历史项目入口 |
| Personal4 · 个人聊天每次能发多少文件？ | 保留八个和单文件二十兆的上限 |
| Personal5 · 助手改过的文件，聊天记录里应能做什么？ | 保留只读回看，恢复由项目工具处理 |
| Personal10 · 执行计划要常驻展开吗？ | 默认摘要，按需展开 |
| Personal8 · 手机网页把切换项目放在哪里？ | 保留侧栏选择，给输入和发送留空间 |
| Personal9 · 手机上怎样接受下一句建议？ | 手机只以空格接受下一句建议，不增加任何额外界面。 |

### 11 · 安卓连接与提醒

[web-agent-chat](specs/web-agent-chat/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Personal15 · 安卓手机要自动寻找附近的电脑吗？ | 保留自动发现和手动输入 |
| Personal16 · 手机连电脑时，遇到单位代理或虚拟专网怎么办？ | 保持直连要求，不可用就明确提示 |
| Personal17 · 手动填电脑地址时，要默认补齐端口吗？ | 保留快捷填写，明确展示补齐后的地址并先验证 |
| Personal19 · 第一次切到远程转发连接时，地址从哪来？ | 保留可编辑的预填值，用户验证后才切换 |
| Personal21 · 较旧的安卓系统网页组件还要兼容吗？ | 保留旧设备兼容和原设置 |
| alerts · 安卓要不要在任务完成后发系统提醒？ | 保留系统完成提醒 |
| Personal12 · 安卓要提醒哪些对话的完成情况？ | 只提醒当前主对话 |
| Personal11 · 任务完成的提示音持续多久？ | 正常模式下前台亮屏解锁时不新响、不补响；后台或锁屏已启动的铃声回到前台仍循环至手动停止，遵循系统声音设置 |
| Personal13 · 连续排队的工作什么时候提醒？ | 保留整批完成后提醒一次 |
| Personal14 · 离开安卓聊天界面后还需要提醒吗？ | 保留锁屏和后台提醒，遵守系统权限 |

### 12 · 设置、模型与团队指令

[aireq-tools-settings](specs/aireq-tools-settings/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Config0 · 切换主题后刷新网页，应该用什么配色？ | 保留刷新回日间，写清主题是临时选择 |
| Config3 · 代码块的明暗可以跟页面不一样吗？ | 保留两套独立的代码阅读偏好 |
| Config4 · 动效主题要保留多强的动画？ | 保留可选主题的动画和减少动画规则 |
| Config5 · 点开设置从哪里开始？ | 继续记住最后进入的分区 |
| Config6 · 有没保存的设置时，离开网页该怎么办？ | 保留站内确认，并尽量请求浏览器关闭提醒 |
| Config10 · 哪些项目配置可以在网页上修改？ | 保留黄区只改目录、红区另改仓库和分支 |
| Config12 · 谁可以改项目工作目录等共享设置？ | 限制为本项目开发成员和管理员 |
| Config13 · 新讨论默认使用哪个 AI 模型？ | 沿用服务端默认，不把上次选择带到其他讨论 |
| modelScope · 普通会话里需要多少模型选择权？ | 保留会话内按角色覆盖，默认继承统一配置 |
| Config15 · 评审排队时改变了模型设置，使用哪一次的选择？ | 维持开工时按最新可用设置选择 |
| Config19 · 给不同助手写的团队指令要一起保存吗？ | 保留一起保存或放弃，列出涉及角色 |
| editPrompts · 谁能修改团队共用的助手指令？ | 保留所有准入成员可修改；调整更快，但要避免相互覆盖 |
| Config21 · 团队指令更新后，旧讨论是否立即采用？ | 维持已有讨论不变，后续新讨论及新评审用新规则 |
| Config22 · 助手每查一个问题，默认给多少调研机会？ | 保留默认额度，允许团队按场景改指令 |
| noHistory · 助手调研时，能否用工具翻查其他会话？ | 保留默认禁止翻查和向下传递的要求 |
| Config23 · AI 起草的正式需求采用什么结构？ | 保留四章默认模板，在详情里写场景和待确认事项，不作为强限定版条件 |

### 13 · 图片、语音与技能

[aireq-tools-settings](specs/aireq-tools-settings/spec.md)、[aireq-conversation](specs/aireq-conversation/spec.md)、[web-agent-chat](specs/web-agent-chat/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| Config24 · 电脑浏览器里的“画图”要做成什么入口？ | 保持独立入口和草稿预览 |
| Config25 · 电脑端团队讨论还需要单独的“拍照”吗？ | 电脑工作台以选图、选文件和粘贴为主，有可用相机才单列拍照 |
| Config28 · 语音转文字还属于网页的正式需求吗？ | 所有聊天框均不提供应用内语音输入，不影响系统输入法听写。 |
| Config36 · 图片标注完成后，结果去哪儿？ | 保留按入口区分，标注图和原图分开 |
| Config29 · 网页还需要让用户制作可复用的助手技能吗？ | 取消制作能力的产品要求，仅保留调用已有技能；不再承诺维护制作流程 |
| useSkills · 个人聊天首次发送时，若读不到项目技能清单怎么办？ | 继续拦住首次发送，恢复后由用户重试 |

### 14 · 验收范围与文档精度

[aireq-section-navigation](specs/aireq-section-navigation/spec.md)、[web-agent-chat](specs/web-agent-chat/spec.md)、[aireq-contract-design](specs/aireq-contract-design/spec.md)

| 决策 | 适用规则 |
| --- | --- |
| viewport · 电脑工作台应该保证多小的窗口仍能完整使用？ | 保留 1100 × 700 的小窗口验收，同时覆盖常见更大窗口 |
| exact · 旧版留下的精确像素和动画时长，要继续作为硬性需求吗？ | 保留可用性、无障碍和明确的关键尺寸，装饰细节作为设计参考 |
| mobileQa · 手机网页需要哪些真实设备证据？ | 维持桌面和模拟设备完整覆盖，涉及系统键盘等真机体验时另取证 |
| specDetail · 整理需求后，产品读者需要看到多少工程细节？ | 产品条目写用户动作、结果和例外，技术细节归对应契约或验收说明并互链 |
