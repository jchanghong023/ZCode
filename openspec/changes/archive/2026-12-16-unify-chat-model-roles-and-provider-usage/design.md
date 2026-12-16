# Design

## Context

安卓设置与会话共用硬编码四行，浏览器分离主模型与角色。角色覆盖按整表替换；AIReq 运行中禁止修改，独立评审锁定 slow。OMP 自己拥有角色解析、配置优先级、执行时点及额度报告。聊天连接共享同一运行用户环境，不能把凭据或原始报告传给界面。

## Goals / Non-Goals

**Goals:** 统一选择器，区分全局写入、临时选择和只读额度；保持会话隔离，支持运行中提交。

**Non-Goals:** 不另建账号、配置库、配额计算器或后台轮询；不改变子代理显示、评审调度、身份和服务器连接。

## Decisions

1. 复用个人模型服务 getModelLevels / setModelLevel，角色与候选来自所连 SDK 的已知角色和兼容类型，版本覆盖全部角色与来源。逐项校验来源、版本、候选和档位，串行写入 OMP 并重读；不能绕过项目高优先级覆盖。显示解析结果而非将引用、主模型或 reviewer 名称当成角色模型。只读设置页面不把继承值固化。
2. 在个人模型服务增加 getProviderUsage，按服务器当前环境列举配置账号并关联 OMP 用量报告。首次打开或手动刷新才查询，遵循 SDK 缓存、退避及最小间隔。按共享标识去重；只根据明确比例或同单位总量和用量算剩余。脱敏在服务端完成，只投影提供商、匿名账号、周期、数量、单位、时间和状态；不转发原始错误、元数据和凭据。旧缓存标时，无法判因时不冒充额度耗尽。切换服务器丢弃旧结果。
3. 共用选择器从会话服务读取当前工作区解析的四行及覆盖标记，不让 AIReq 调用个人设置。新个人草稿在首发提交；已有个人会话、已绑定讨论逐项提交。default 走 switchModelConfig，其余走 switchRoleModels，按当前版本保留全部未改动覆盖。恢复按当前区、目录和最新配置重新解析，不能仅复用创建时绑定值。思考默认与恢复整行分开。
4. 原生会话服务统一串行校验、提交和通知；将个人临时切换机制用于可编辑讨论，去除执行与评审锁，不削弱只读、身份和版本校验。活会话按 SDK 临时选择和角色覆盖更新，不能仅写快照等待下轮。失败不发布虚假选择；旧回合结束、迟到快照不能覆盖新配置。已启动评审独立持有启动时的模型。

~~~text
Personal settings --> Chat model service --> OMP profile --> read back
Personal quota    --> Chat model service --> OMP usage   --> redacted view
Composer --> SessionRuntime --> check identity + revision --> OMP session
                                                          |
UI <-- snapshot / event <-- commit session configuration <-+
Review start --> committed slow + current OMP profile --> independent review
~~~

## Risks / Trade-offs

- 共享入口可改运行用户默认值：设置明确标注影响范围，AIReq 不暴露个人接口，安卓服务器设置保持独立。
- 部分供应商不可查或报告过期：逐项展示状态和时间，不跨单位累加，不让单项失败遮蔽其他结果。
- 并行变更涉及相同规格的完整段落：归档前对齐 show-mobile-subagent-models 和 align-web-product-decisions，保留其他已生效行为，不能以旧段落覆盖。

## Migration Plan

同步发布契约、服务、浏览器与安卓包，无需迁移旧角色表。先验收隔离服务及客户端，再归档。回退时配套回退服务与客户端，保留原生配置及用户已保存的角色，不重写历史。
