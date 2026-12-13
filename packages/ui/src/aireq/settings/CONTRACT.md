# AIReq 设置

`AIReqSettingsPage` 由 shell 受控传入 active、section、返回动作与定位请求。侧栏为外观、项目配置和 AI 配置；AI 配置提供 Agent 追加指令。分区沿用 appearance/projects/personalization。

本模块拥有未保存的逐 Agent 指令与项目配置 编辑草稿；共享业务归 AIReq 数据源。外观使用浏览器偏好。设置搜索仅注入当前可达字段，命中先消费导航门禁，再对挂载行滚动、聚焦和高亮，不恢复其他产品分区。

唯一 guard 管理保存并离开、丢弃或取消；壳导航、返回、历史、项目切换、退出、页签与快捷键共用它。Ctrl/Cmd+S 与按钮共享当前草稿、忙态和 UTF-8 字节门禁。保存失败留页保留输入，后台重读不推进脏草稿基线。

Agent 指令的页脚可显式确认放弃当前分区的全部本地草稿。继续编辑或 Esc 回到页脚入口并保留输入，确认才调用该表单原有的丢弃动作并将焦点送回正文；不结算导航。

全部准入成员可提交团队指令，保存与放弃前列出涉及角色。指令提交草稿基线的 expectedRevision；后台通知和重读均不自动重放写入。旧讨论保留原指令，后续新讨论和新评审采用新指令。需求默认四章模板把场景和待确认事项放在需求详情中，不作为定版门槛。

项目配置仅本项目开发成员及内置管理员可改，黄区仅工作目录，红区另含仓库与默认分支。编辑使用打开时的 project.revision，同输入重试沿用 operationId。

项目弹窗草稿归 `AIReqProjectSettings`，以 `onDraftActionsChange` 接入同一 guard；关闭、Esc、遮罩、取消和快捷键使用最新动作，保存中不能退出或重复提交。无写权限时仅可查看已配置字段，不展示后端配置目录。

已有技能通过输入器调用，设置中无制作、发布或搜索入口。正文复用原生 SettingsFrame 内容列，补充说明与明细通过原生 details 收拢，控件与提交规则不受影响。

完整规则见 `openspec/specs/aireq-tools-settings/spec.md`；公开契约及发布边界见 `openspec/specs/aireq-contract-design/spec.md`。
