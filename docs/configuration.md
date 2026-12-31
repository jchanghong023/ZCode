# 配置与环境变量

[部署指南](deployment.md) · [备份与恢复](operations.md) · [源码启动](../README.md#快速开始)

## 产品根与环境变量

产品根按“命令行显式指定 `--root` > 本产品专属环境变量 > 当前用户默认目录”的顺序选择；指定了不可用的路径会明确失败，不会改用空目录。安装程序、管理程序、后台程序、管理和维护 CLI 共用同一规则。

| 归属 | 环境变量 | 默认位置 | 说明 |
| --- | --- | --- | --- |
| AIReq 产品根 | `AIREQ_CONFIG_ROOT` | `~/.aireq` | 环境变量必须为绝对路径；根内保存 `aireq.yaml` 及适用数据 |
| OMP 原生环境 | `OMP_CONFIG_ROOT` | 按 OMP 原生规则 | 外部原生配置与个人历史，不接入团队会话，不是产品根；备份时另行安排 |

- 产品根不能与程序目录、`OMP_CONFIG_ROOT` 或 OMP 原生默认目录重叠；用于正式部署的根不能通过目录链接指向别处，区数据目录、自由讨论目录和家庭交换目录同样不能是链接。
- 开发启动不继承 `AIREQ_CONFIG_ROOT`，默认使用仓库内开发沙箱；传 `--root` 时仅用该目录下的 `.zcode-runtime/dev-config/aireq/` 和 `.zcode-runtime/dev/`，不共用顶层正式配置、项目工作区或交换目录。
- `OMP_SDK_ZIP`、`OMP_SDK_SHA256` 和 `VIDAIMOCK_BIN` 只影响源码开发／构建时的 SDK 与模型替身选择；发布成品内嵌 SDK。`OMP_CONFIG_ROOT` 与 `OMP_PROFILE` 沿用 OMP 原生规则，模型与凭据由 OMP 管理，不写进产品配置或本文环境变量表。
- 网页头像构建变量 `VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE` 可在构建前通过 `.env.local` 配置，未配置时显示通用头像。

## 配置文件字段

AIReq 读取产品根内的严格 UTF-8 YAML 配置 `aireq.yaml`，不叠加环境变量覆写、`.env` 或其他配置文件。相对路径按配置文件所在目录解析；`dataDir` 仅用于源码内部 `--config`，`webPort`、`redWebPort` 仅用于源码开发双端口，单端口生产部署不接受它们。字段参考模板见 [aireq.example.yaml](../aireq.example.yaml)，空根首次启动会自动生成最小配置。

| 字段 | 适用 | 说明 |
| --- | --- | --- |
| `product` | AIReq | 如填写，只接受 `aireq`；不是产品选择项 |
| `host` | AIReq | 监听地址，默认 `0.0.0.0`；不接受空白或路径字符 |
| `apiPort` | AIReq | 后端 HTTP/API/WebSocket 端口；默认 `9336`，家庭红区见 `redApiPort`；`9337` 保留给 VidaiMock |
| `workspace` | AIReq | Agent 工作目录，默认数据目录下的 `workspace`；根外工作目录不计入备份 |
| `profile` | AIReq | OMP Profile 名（合法小写名）；省略则沿用 OMP 原生规则；不保存凭据 |
| `computer` | AIReq | 同时控制 OMP 浏览器与计算机工具；Windows 默认开启，Linux 默认关闭；不写回 OMP 原配置；启动输出显示实际值 |
| `mode` | AIReq | `company`（公司环境）或 `home`（家庭测试）；Windows 安装默认公司，Linux 离线固定公司红区 |
| `zone` | AIReq | `yellow` 或 `red`；Linux 离线固定红区；家庭配置记录黄区入口，红区进程显式选 `--zone red` |
| `redApiPort` | AIReq 家庭 | 家庭红区端口，默认 `9436`；仅 `mode: home` 可用 |
| `redWorkspace` | AIReq 家庭 | 家庭红区工作目录；仅 `mode: home` 可用 |
| `useClouddragon` | AIReq 公司黄区 | 公司黄区默认使用正式云龙；设为 `false` 可禁用。红区与家庭模式不接受 `true`；家庭黄区固定使用内置离线云龙 |
| `appendAdmins` | AIReq | 本次启动追加管理员的公司账号字符串列表，去空格、转小写并去重；保留在文件中时每次启动都会重新授权，移除后须重启才撤销；不写数据库 |
| `exchange` | AIReq | 交接目录。家庭默认 `<产品根>/exchange`，必须位于产品根内且独立于 `yellow/`、`red/`；公司默认写入各自区的 `outbox/` 或读取 `inbox/`。家庭根不接受链接 |
| `dataDir` | 内部 `--config` | 仅源码内部文件用法；正式产品根的数据位置由 `--root` 决定 |
| `webPort`、`redWebPort` | 开发 | 仅开发网页与 API 双端口，或内部 `--config` 联调；单端口成品拒绝 |

公司黄区使用 [GreeneTransClient 标准路径](architecture/greenetrans-client.md)，不能改配。工具缺失或非 Windows 环境发送失败，不会改用家庭目录。

配置校验失败（非法 YAML、重复键、锚点/别名、未知字段、端口冲突、禁用字段或路径重叠）时不会覆盖原配置，也不会以默认值启动。管理入口区分已保存的期望值与实际运行值；运行中的实例需要重启才生效。

修改配置使用 `aireq config validate --file <候选 YAML>` 与 `config save --file <候选 YAML> [--restart [--wait|--force]]`：保存前对将使用的监听地址做实际端口预检（端口被占用返回冲突 `3`，不覆盖原配置；已运行实例沿用原地址时跳过该区检查；预检通过不保证稍后仍空闲）。普通保存只原子替换根内配置，不自动重启；带 `--restart` 时按原运行集停止、替换并重启（切换 `mode` 时按新模式的适用区启动），有在途任务时须选 `--wait` 或 `--force`。候选启动失败会报告真实失败，恢复原配置并尝试恢复原运行实例。GUI 的「保存并重启」调用同一规则。

同时使用多个管理入口时，可从 `config show --json` 取得 `configRevision`，用 `config save --file <候选 YAML> --expected-revision <读取时版本>` 提交。若配置已被改动，命令返回冲突，不覆盖他人设置。保存并重启失败时，原文件与原先实际运行的参数分别恢复，尚未生效的设置不会因此提前启用。

## 家庭双区

AIReq 的 `mode: home` 是一次安装、独立运行黄红两区的部署方式，适用于 Windows 公司外测试和个人环境；它与公司环境使用同一套业务和交接规则：

- 黄区和红区各有独立端口、数据目录（`<产品根>/yellow`、`<产品根>/red`）和运行状态，可单独启停、重启、查询和备份；停止一区不影响另一区。
- 家庭黄区使用内置离线云龙示例库（`<产品根>/yellow/clouddragon.sqlite`）；首次使用提供示例项目、需求、版本和评论，允许增删数据，仅显式重置才恢复示例。正常重启和升级不会重置。已有的 `aireq clouddragon` 命令管理该离线库，详见[云龙 CLI 实现参考](architecture/clouddragon-cli.md)。
- 家庭黄区向红区写交接包时，在家庭 `exchange` 目录完成原子发布，红区自动扫描导入；不要求人工复制，业务规则与公司传输相同。手工使用正式包时仍使用真实 OMP 配置和模型，离线云龙只替代云龙。
- 家庭管理操作不带 `--zone` 时默认作用于两区（如 `status`、`stop`）；备份、恢复和带 `--output` 的 `doctor` 必须显式选 `--zone`。
