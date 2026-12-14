## Context

沿用现有安卓深色主题和右上齿轮。设置页直接列四行；聊天弹出四行；详细选择是搜索、供应商筛选、最近使用、型号和支持的档位。

## Decisions

设置 → Chat 模型服务校验单行与版本 → OMP Settings 写入并 flush → 新实例重读 → 展示。主代理 default，审查 slow，执行 task，轻量 smol；保留其他显式 OMP 角色和专用配置，未配置的交由 OMP 自身解析。会话 → 草稿或带版本 v4 switchModelConfig / switchRoleModels → SessionRuntime 提交 → 快照刷新；只覆盖变更行。角色使用 SDK 模型选择符含可选思考后缀。配置服务只供 Chat，不向 AIReq 暴露写入。安卓通过共享 Chat 受控入口接入，不按后端类型分支。

## Risks

配置由同运行账号共享，设置页标明作用范围。禁止提交任意文件、供应商凭据和配置项。拒绝陈旧写入，失败不显示成功，断线不重放。
