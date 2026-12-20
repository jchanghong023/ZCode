# 云龙 CLI 实现参考

用于实现黄区的云龙接入和家庭开发机上的模拟。命令、分页、输出和门户字段目录来自仓库已记录的 CLI 资料。AIReq 如何同步、回写和定版见[需求共创规格](../../openspec/specs/aireq-proposals/spec.md)。

## 安装与登录

### 家庭开发机

在仓库根目录运行 `bun run clouddragon --help` 查看离线 CLI。后续示例中的 `clouddragon` 可替换为 `bun run clouddragon`，也可替换为家庭黄区成品的 `aireq.exe clouddragon [--root <数据根>] [--zone yellow]`（若使用支持家庭黄区的 Linux 包，命令名为 `./aireq`）。源码命令默认使用 `.zcode-runtime/clouddragon.sqlite`，也可用 `ZCODE_CLOUDDRAGON_MOCK_DB` 指定离线库。成品命令只操作所选家庭黄区实例实际使用的离线库，不接受环境变量覆盖库路径，也不能对公司环境或红区执行。AIReq 自身的讨论与文档仍由工作流持有。

验收时在同一项目按域、PI 和进展读取多条 IR，分页与全量结果应一致。在独立进程创建和更新 IR、添加和删除评论，再从另一进程回读。仅对本次创建的离线需求，使用 `bun run clouddragon ir delete <业务号> --project <项目组编号> --domain <需求域编号>` 后核对目录移除，正式删除命令待正式确认。未知参数返回退出码 2，找不到项目、需求或评论返回退出码 1。离线操作只使用本地模拟数据。

新库首次成功执行数据命令时会初始化示例项目、版本、IR 和评论。示例包含 Lander开发（316 条 IR，完成 253 条，分属 8 个版本或未分配）和 Sailor开发（84 条 IR，完成 24 条，分属 4 个版本或未分配）。在「所有项目」核对初始统计时，两个项目分别有 157 条和 51 条未分配版本，需求「曾定版」数均为 0。统计随需求进展和文档定版更新。重启或升级不会补回已删除的样例，也不会覆盖已有修改。已有旧格式的离线库仅按库内 IR 识别现有版本，保留原有内容，不自动补入示例项目；显式重置后才恢复完整示例。

以下操作仅在离线 CLI 中可用。创建项目时须指定项目组 ID 和数字需求域 ID，省略 `--domain-name` 时需求域与项目同名。删除项目会移除它的需求域、版本、IR 和评论；删除版本只把关联 IR 改为「未分配」，不删除 IR 或评论。查版本返回 `data.items`，每项的 `id` 可用在 `ir update --field pi=<ID>`。

```bash
clouddragon project create --project gmockhome --name "家庭验收" --domain 990001
clouddragon release create 990 --project gmockhome --name "验收版"
clouddragon release list --project gmockhome
clouddragon release delete 990 --project gmockhome
clouddragon project delete --project gmockhome
```

要恢复示例，先核对目标库，再显式执行 `demo reset --confirm`。这会清除该离线库内的自定义项目、版本、需求和评论，恢复初始示例；不会重置其他实例、AIReq 工作流或公司数据。源码命令必须通过 `ZCODE_CLOUDDRAGON_MOCK_DB` 指定已初始化的库，重置不会创建新库。成品命令从所选家庭黄区配置定位已初始化的库。

```bash
ZCODE_CLOUDDRAGON_MOCK_DB=/path/to/local/clouddragon.sqlite bun run clouddragon demo reset --confirm
```

```powershell
.\aireq.exe clouddragon --root "C:\AIReq 家庭数据" --zone yellow demo reset --confirm
```

### 公司云龙

`clouddragon-cli` 需要 Python 3.10 或更高版本，以及可访问云龙门户和企业 SSO 的内网环境。安装会自动获取运行时依赖 `httpx`。在 CLI 源码目录运行以下命令。

```bash
pip install .
clouddragon --help
```

也可在 CLI 源码目录的上一级运行 `python -m clouddragon_cli --help`。

| 必填环境变量 | 含义         |
| ------------ | ------------ |
| `w3Account`  | 云龙登录账号 |
| `password`   | 云龙登录密码 |

CLI 从环境变量读取凭据。启动 AIReq 服务时设置这两个变量，CLI 子进程会继承它们。手工运行时可交互输入，避免将密码写入命令历史。

```bash
read -r -p '云龙账号：' w3Account
read -r -s -p '云龙密码：' password
printf '\n'
export w3Account password
clouddragon project list --name 开发
```

```powershell
$env:w3Account = Read-Host '云龙账号'
$env:password = [System.Net.NetworkCredential]::new('', (Read-Host '云龙密码' -AsSecureString)).Password
clouddragon project list --name 开发
```

CLI 使用内置默认项目和 API 入口，HTTP 请求默认超时 20 秒。登录成功后，门户下发的 `prod_cftk` 会话 cookie 按账号缓存在 `~/.clouddragon/session.json`。后续命令复用缓存。会话失效时按[重登和重试](#重登和重试)处理。CLI 当前使用 `verify=False` 关闭 TLS 证书校验，真实凭据应在可信内网使用。门户改版或企业 SSO 策略变化时，可能需要调整 CLI 的 `client.py`。

## 查项目和需求域

命令格式为 `clouddragon <资源> <动作>`。运行 `clouddragon --help` 查看资源，或用 `clouddragon ir list --help` 查看参数及输出。以下命令使用示例项目组 ID、需求域和 IR 业务号。

```bash
clouddragon project list --name 开发
clouddragon domain list --project gexample0001
```

- `project list` 在 `data.items` 返回当前账号可访问的项目。`--name` 按项目名做大小写不敏感的包含匹配。项目项的 `id` 是 `--project` 所需的项目组 ID，`current` 表示本次选中的项目。上游缺少总数时继续翻页，遇到空页或重复页停止。
- `domain list` 在 `data.items` 返回所选项目的需求域。`--domain` 接受需求域的 `id` 或名称。
- 项目或需求域缺少可用标识时，该项的 `id` 为 `null`。

## 全局选项

| 选项                | 含义                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--project VALUE`   | 选择项目，省略时使用内置默认项目。接受项目组 ID 或 URL，显式传入空值会报错。URL 路径须包含完整的字母数字项目 ID，例如 `/project/g123`。 |
| `--timeout SECONDS` | 覆盖本次 HTTP 请求超时，默认 20 秒。                                                                                                    |
| `--compact`         | 输出单行 JSON。                                                                                                                         |
| `--debug`           | 执行失败时向 stderr 额外输出 Python traceback。                                                                                         |
| `--version`         | 使用 `clouddragon --version` 查看版本。                                                                                                 |

`--project`、`--timeout`、`--compact` 和 `--debug` 可放在资源前、资源和动作之间，或动作之后。同一选项重复传入时，最后一次生效。

## 查 IR

```bash
# 取项目内全部 IR
clouddragon --project gexample0001 ir list --all

# 只取指定需求域中处于测试阶段的 IR 的第 2 页
clouddragon ir list --project gexample0001 --domain 900001 --process 测试 --page 2 --page-size 50

# 从列表的 data.domains[].items[].businessNo 取业务号，再查详情
clouddragon ir show IR20990101000001 --project gexample0001 --domain 900001
```

`ir list` 默认取每个选中需求域的第一页，每页 200 条。`--domain` 可重复，省略时查询项目内所有需求域。`--page` 和 `--page-size` 接受从 1 开始的整数。`--all` 自动翻页并按各域内的 IR `id` 去重，与 `--page` 互斥。

每个 `data.domains[]` 条目包含 `id`、`name`、`items`、`count`、`page`、`page_size`、`total` 和 `next_page`。`page_size` 是请求的页大小，`count` 是实际返回条数，`total` 是服务端报告的跨页总数，上游未报告时为 `null`。按域把 `next_page` 传给 `--page`，直到它为 `null`。上游缺少总数时，非空页仍给出下一页，翻到空页为止。使用 `--all` 时由 CLI 翻页并按域内 IR 的 `id` 去重，结果的 `page`、`total` 和 `next_page` 均为 `null`。AIReq 读取项目和全量 IR 时使用紧凑 JSON，完整目录成功后才替换页面快照。

以下是 `--page-size 1` 的响应示例，IR 对象节选了用于定位需求和统计 Release 的字段。

```json
{
  "ok": true,
  "data": {
    "project": "gexample0001",
    "domains": [
      {
        "id": "900001",
        "name": "示例需求域",
        "items": [
          {
            "id": "9000000101",
            "businessNo": "IR20990101000001",
            "domain": "900001",
            "name": "示例需求标题",
            "process": "完成",
            "pi": "10001",
            "piName": "示例 Release"
          }
        ],
        "count": 1,
        "page": 1,
        "page_size": 1,
        "total": 2,
        "next_page": 2
      }
    ]
  }
}
```

`--process` 在服务端按进展筛选，可选 `初始`、`分析`、`开发`、`测试`、`完成`。只需统计各域的完成数时，可用每页 1 条的请求读取 `total`。如果 `total` 为 `null`，使用 `--all` 后读取各域的 `count`。

```bash
clouddragon ir list --project gexample0001 --process 完成 --page-size 1 |
  jq -c '.data.domains[] | {name, count: .total}'
```

按 Release 统计时，先用 `--all` 取得全量数据，再按 `pi` 归组，以 `piName` 显示名称。以下命令只统计已分配 Release 的 IR，项目总数仍包含未分配 `pi` 的 IR。

```bash
clouddragon ir list --project gexample0001 --all --compact |
  jq -c '[.data.domains[].items[] | select((.pi // "") != "")]
    | group_by(.pi)[]
    | {id: .[0].pi, release: .[0].piName, total: length,
       done: (map(select(.process == "完成")) | length)}'
```

`ir show` 接收门户业务号，在 `data.ir` 返回门户原始字段。查看、更新和评论命令均接受 `--domain`，省略时按业务号逐域查找。AIReq 从列表快照取原始描述和详情字段，通过评论命令单独读取评论。

## CLI 输出契约

| 结果     | 输出流 | 退出码 | 内容                                                                                 |
| -------- | ------ | ------ | ------------------------------------------------------------------------------------ |
| 成功     | stdout | `0`    | `{"ok": true, "data": …}`                                                            |
| 执行失败 | stderr | `1`    | `{"ok": false, "error": {"type": "AuthenticationError", "message": "示例错误信息"}}` |
| 参数错误 | stderr | `2`    | 同样的失败结构，`error.type` 为 `ArgumentError`。                                    |

`--help` 和 `--version` 输出纯文本。启用 `--debug` 后，执行失败时 stderr 还会包含 Python traceback。

## AIReq 读取时的字段类型

下表记录服务端适配器实际校验的 JSON 形状，供接入真实 CLI 和编写本地模拟时对照。门户字段目录另行保留 `fieldKey` 和 `useType`。该次门户响应中的 75 个 `fieldType` 均为空，未声明类型的字段应以对应命令的实际返回为准。[服务端解析定义](../../packages/server/src/aireq/clouddragon.ts)

| 命令与位置               | 适配器读取的类型及空值                                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project list` 的 `data` | `project` 为项目组 ID 字符串，`items` 为数组。每项的 `name` 为字符串，`id` 为项目组 ID 字符串或 `null`。                                                                                                |
| `ir list` 的 `data`      | `project` 为项目组 ID 字符串，`domains` 为数组。每个域的 `id` 是数字组成的字符串，`name` 可为字符串、`null` 或省略，`count` 是非负整数，`items` 是 IR 对象数组。                                        |
| IR 必填字段              | `businessNo` 是以 `IR` 开头、后接数字的字符串。`domain` 是数字组成的字符串。`description`、`creator`、`submitter`、`createDate` 均为字符串。                                                            |
| IR 可空字段              | `name`、`process`、`pi`、`piName`、`delivererOwner`、`owner`、`seId`、`de`、`te` 均接受字符串、`null` 或省略。其余门户字段可为任意 JSON 值。                                                            |
| 评论返回                 | `comment list` 的 `data.items` 是 JSON 对象数组，`comment add` 的 `data.comment` 是 JSON 对象。`comment delete` 的成功响应校验 `data` 对象。三者的 `data.project` 可省略，返回时须匹配请求的项目组 ID。 |

项目组 ID 以 ASCII 字母或数字开头，后续可含字母、数字、下划线或连字符。IR 归属校验要求域 ID 唯一、域内 `count` 等于返回条数、每条 IR 的 `domain` 等于外层域 ID，且同一项目内 `businessNo` 唯一。

## 云龙字段与页面列

以下是云龙门户 `field/getAllFields` 响应中的 75 条字段定义，按适用对象分组。名称取自 `fieldName`，键取自 `fieldKey`。本次元数据中的 `fieldType` 均为空。字段定义说明门户的列配置，实际取值时以对应对象 API 的响应为准。

### 需求、子需求和任务

| 页面名称             | `fieldKey`                   | `useType`       |
| -------------------- | ---------------------------- | --------------- |
| 标题                 | `title`                      | `IR,SR,US,Task` |
| 详情                 | `deil`                       | `IR,SR,US,Task` |
| 需求空间             | `domain`                     | `IR,SR,US,Task` |
| PI                   | `pi`                         | `IR,SR,US,Task` |
| 迭代                 | `iterateId`                  | `IR,SR,US,Task` |
| 预估\|卷积工作量     | `estimatedWorkloadManday`    | `IR,SR,US,Task` |
| 预估代码行(KLOC)     | `pmsWorkloadKloc`            | `IR,SR,US,Task` |
| 进展                 | `process`                    | `IR,SR,US,Task` |
| 优先级               | `priorityLevel`              | `IR,SR,US,Task` |
| 健康状态             | `health_degree`              | `IR,SR,US,Task` |
| 微服务               | `serviceName`                | `IR,SR,US,Task` |
| 业务编码             | `businessCode`               | `IR,SR,US,Task` |
| 无需分解原因         | `noBreakReason`              | `IR,SR,US,Task` |
| 是否涉及网络安全     | `industry`                   | `IR,SR,US,Task` |
| 是否需要分解         | `needBreak`                  | `IR,SR,US,Task` |
| 目标用户             | `targetCustomer`             | `IR,SR,US,Task` |
| 无需代码开发原因     | `noDevelopReason`            | `IR,SR,US,Task` |
| 是否需要代码开发     | `needDevelop`                | `IR,SR,US,Task` |
| 需求提出人           | `owner`                      | `IR,SR,US,Task` |
| 设计责任人           | `seId`                       | `IR,SR,US,Task` |
| 开发责任人           | `de`                         | `IR,SR,US,Task` |
| 关联责任人           | `relatedOwner`               | `IR,SR,US,Task` |
| 测试责任人           | `te`                         | `IR,SR,US,Task` |
| 当前责任人           | `delivererOwner`             | `IR,SR,US,Task` |
| 计划开发结束时间     | `developEndTime`             | `IR,SR,US,Task` |
| 需求更新人           | `modifiedBy`                 | `IR,SR,US,Task` |
| 计划测试结束时间     | `testingEndTime`             | `IR,SR,US,Task` |
| 用户期望交付时间     | `expectedImplementationDate` | `IR,SR,US,Task` |
| 需求来源             | `demandSource`               | `IR,SR,US,Task` |
| 关联RR               | `rrBusinessNo`               | `IR,SR,US,Task` |
| 架构元素             | `netype`                     | `IR,SR,US,Task` |
| 创建人               | `creator`                    | `IR,SR,US,Task` |
| 创建时间             | `createDate`                 | `IR,SR,US,Task` |
| 转分析时间           | `turnAnalysisTime`           | `IR,SR,US,Task` |
| 转开发时间           | `completedAnalysisTime`      | `IR,SR,US,Task` |
| 转测试时间           | `turnTestTime`               | `IR,SR,US,Task` |
| 完成时间             | `completedDate`              | `IR,SR,US,Task` |
| 分解状态             | `isDecompose`                | `IR,SR,US,Task` |
| 需求类型             | `subType`                    | `IR,SR,US,Task` |
| 标签                 | `labels`                     | `IR,SR,US,Task` |
| 评论                 | `comments`                   | `IR,SR,US,Task` |
| 下游RR编号           | `pmsRRNumber`                | `IR,SR,US,Task` |
| 所属领域             | `correspondingCategory`      | `IR,SR,US,Task` |
| 是否需要关联微服务   | `isRelatedMicroService`      | `IR,SR,US,Task` |
| 是否需要关联文档     | `isRelatedDoc`               | `IR,SR,US,Task` |
| 是否需要关联架构元素 | `isRelatedArc`               | `IR,SR,US,Task` |
| 硬件单板信息         | `board`                      | `IR,SR,US,Task` |
| 需求分类             | `trustCategory`              | `IR,SR,US,Task` |
| 验证策略             | `verificationPolicy`         | `IR,SR,US,Task` |
| 验证策略描述         | `verificationPolicyDesc`     | `IR,SR,US,Task` |
| PMS(PI)              | `pmsPI`                      | `IR,SR,US,Task` |
| 实际工作量（KLOC）   | `realWorkloadKloc`           | `US`            |
| 实际工作量（人天）   | `realWorkloadManday`         | `US`            |
| 附件                 | `attachment`                 | `IR,SR,US,Task` |
| 系统ID               | `systemid`                   | `IR,SR,US,Task` |
| 基线状态             | `baseline`                   | `IR,SR,US,Task` |
| PMS状态              | `pmsStatus`                  | `IR,SR,US,Task` |
| 网络安全标识         | `pmsNetworkSecurityIdentity` | `IR,SR,US,Task` |
| 需求开发跟踪状态     | `implTracingState`           | `IR,SR,US`      |

### 缺陷（BUG）

| 页面名称     | `fieldKey`           |
| ------------ | -------------------- |
| 标题         | `title`              |
| 描述         | `description`        |
| 需求空间     | `defect2domain`      |
| 提出人       | `defectCreatedBy`    |
| 严重程度     | `severity`           |
| 问题领域     | `problemDomain`      |
| 微服务       | `serviceId`          |
| 发现环境     | `foundEnvironment`   |
| 发现PI       | `foundPi`            |
| 发现迭代     | `foundDefect2Plan`   |
| 期望修复时间 | `expectedRepairDate` |
| 修复PI       | `pi`                 |
| 修复迭代     | `defect2Plan`        |
| 计划修复时间 | `dueDate`            |
| 预估工作量   | `devWorkload`        |
| 健康状态     | `healthDegree`       |

### IR 业务数据的取值

`ir list` 的 `data.domains[].items[]` 和 `ir show` 的 `data.ir` 返回 IR 记录。下面这些记录字段与门户元数据需要一起对照。

| 含义             | IR 记录字段                                    | 说明                                                                                             |
| ---------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 需求编号         | `businessNo`                                   | 门户业务号，用于 `ir show`、`ir update` 和评论命令。内部 `id` 用于门户详情查询。                 |
| 标题             | `name`                                         | IR 记录使用 `name`，列配置元数据使用 `title`。                                                   |
| 描述             | `description`                                  | IR 记录使用 `description`，需求类元数据的「详情」使用 `deil`。                                   |
| 预估／卷积工作量 | `estimatedWorkloadManday`、`sumWorkloadManday` | 元数据用同一列名登记 `estimatedWorkloadManday`，IR 记录另有 `sumWorkloadManday` 表示卷积工作量。 |
| Release 名称     | `piName`                                       | 以 `pi` 分组，使用 `piName` 展示名称。                                                           |
| 提交人           | `submitter`                                    | AIReq 在缺失时显示 `creator`。                                                                   |

当前责任人取 `delivererOwner`，需求提出人取 `owner`，设计、开发、测试责任人分别取 `seId`、`de`、`te`。这些人员字段为空时保留空值。CLI 的 `--owner` 写入 `owner`。

本次门户元数据未提供「停留时间」和「关联任务」的字段。AIReq 列表中的取值规则见[云龙字段与页面列](../../openspec/specs/aireq-proposals/spec.md#requirement-云龙字段与页面列)。

## 创建、更新和删除 IR

工作台在黄区由本项目开发、测试或管理员提交需求。创建后按返回的业务号核对；只有内部 ID 时保留该 ID 待查，不自动重新创建。[需求共创规则](../../openspec/specs/aireq-proposals/spec.md#requirement-黄区需求澄清与云龙对接)

创建或删除结果不明时，先刷新列表核对。如果完整项目目录已找不到原需求，结束删除核对，只提示「已核对：该需求不在项目目录」，不确认是本次操作删除的。仍无法核实时，可以确认风险后放弃本次核对。放弃不会撤销操作，也不会重新提交。创建时填写的内容会保留；再次提交前请检查云龙，避免重复创建。若已确认写入或已核实目录、只是列表刷新失败，请直接刷新。

**删除 IR：待正式确认。** 独立离线云龙 Mock 按项目、需求域和业务号验证删除与目录回读。正式命令及回执未确认，不把离线成功当作正式环境支持。删除评论与删除 IR 是不同操作。

```bash
clouddragon ir create --project gexample0001 --domain "示例需求域" --name "新需求" --priority 高
clouddragon ir fields IR20990101000001 --project gexample0001 --domain "示例需求域"
clouddragon ir update IR20990101000001 --project gexample0001 --process 完成
clouddragon ir update IR20990101000001 --project gexample0001 --developer a00000007
clouddragon ir update IR20990101000001 --project gexample0001 --description "<p>更新后的示例描述</p>"
clouddragon ir update IR20990101000001 --project gexample0001 --field health_degree=风险 --field serviceName=CloudDragon
clouddragon ir update IR20990101000001 --project gexample0001 --field-json 'labels=[{"id":"900001","title":"需求","category":"domain"}]'
```

| 选项                         | 说明                                                                       |
| ---------------------------- | -------------------------------------------------------------------------- |
| `--domain VALUE`             | 需求域 ID 或名称。创建时必填，查询字段和更新时可用于缩小查找范围。         |
| `--name TEXT`                | IR 名称，创建时必填。                                                      |
| `--description HTML`         | 富文本描述，创建时默认使用需求模板。                                       |
| `--priority VALUE`           | 可选 `高`、`中`、`低`，创建时默认 `中`。                                   |
| `--owner USER`               | 需求提出人账号（`owner`），创建时默认当前账号。                            |
| `--current-owner USER`       | 当前责任人（`delivererOwner`）。                                           |
| `--developer USER`           | 开发责任人（`de`）。                                                       |
| `--designer USER`            | 设计责任人（`seId`）。                                                     |
| `--tester USER`              | 测试责任人（`te`）。                                                       |
| `--expected-date YYYY-MM-DD` | 用户期望交付时间（`expectedImplementationDate`），更新时可传空字符串清除。 |
| `--process STATE`            | 更新时设置目标进展，取值与 `ir list --process` 相同。                      |
| `--field KEY=VALUE`          | 按字段键更新，可重复传入。多选自定义字段可用分号分隔各值。                 |
| `--field-json KEY=JSON`      | 按字段键更新 JSON 值，可重复传入。适用于标签、数组、对象、布尔值和数字。   |

`ir create` 返回 `domain`、`id`、`business_no` 和 `ir`。创建已返回内部 ID，但回查失败或暂时找不到 IR 时，命令仍成功退出，`business_no` 为 `null`，原因见 `data.ir.warning`。保留内部 `id`，稍后用 `ir list` 获取对应的 `businessNo`。

`ir update` 至少需要一个更新字段。进展和详情字段需分开提交。结果包含 `business_no`、`item_id`、`changed`、`before` 和服务端回读的 `ir`。`changed` 和 `before` 分别给出变化字段的新值和原值。详情字段使用门户字段名，例如 `priorityLevel` 和 `expectedImplementationDate`。

- 判断是否需要写入及确认回读时，字符串忽略首尾空白。如果所有字段都等价，命令不发起写入，成功返回 `changed: {}` 和 `before: {}`。AIReq 接受该回执且不新增操作历史。
- 计划开发结束时间、计划测试结束时间和用户期望交付时间可按日期提交。回读可能使用同一天的 ISO UTC 零点，例如 `2099-03-01T00:00:00.000Z`，CLI 将其与 `2099-03-01` 视为等价。AIReq 在 CLI 出错后自行回读时仍按现有的原值比较规则核对。
- 即使 IR 或字段元数据省略了 `labels`，也可用 `--field-json 'labels=[…]'` 设置标签，或用 `--field-json 'labels=[]'` 清空。标签缺失或已为空时，清空会成功返回空变更。AIReq 编辑入口仍以 `ir fields` 为准，真实 CLI 是否会在缺失时返回 `labels` 字段行待验证。

真实云龙接受工号或登录名，人员字段回读可能返回「姓名 工号」。修改责任人可能联动当前责任人，已知例子是修改 `de` 时，`delivererOwner` 随之变更。用 `ir show` 核对当前责任人，必要时通过 `--current-owner` 单独调整。**待验证**：真实云龙的 `before`／`changed` 是否包含联动字段。AIReq 操作历史继续以本次写入回执为依据。

离线 CLI 支持上述人员快捷参数。已有 IR 的开发责任人改为非空值时，离线回读会显示更新后的当前责任人。若同一提交显式设置当前责任人，则保留显式值。离线模拟把联动值放在回读的 `ir` 中，`before`／`changed` 仅报告显式提交的变更。这是离线约定。人员值使用虚构账号，保存传入的字符串。

收到 `UpdateUnconfirmedError` 表示门户已接受更新，但回读失败或回读值与请求不同。先用 `ir show` 查询当前状态，再决定是否重试。

`ir fields` 返回 `business_no`、`item_id`、需求域对象 `domain: {id, name}`、可编辑字段数 `count`、只读属性数 `read_only_count` 以及对应的 `fields` 和 `read_only` 数组。可编辑字段包含 `field`、`portal_field`、`label`、`source`、`type`、`required`、`options` 和 `current`，更新时使用 `field`。只读项包含 `field` 和 `value`。离线 CLI 采用相同的响应结构，字段范围和选项由离线目录及当前 IR 决定。

更新接受 `title` 和 `deil`，分别映射到 `name` 和 `description`。`mkscustfield<number>` 的值同时存入 IR 顶层和 `customProps`，已有其他自定义属性保留。自定义多选的 JSON 字符串数组按门户约定以分号连接，回执及回读返回连接后的字符串。只读字段（如 `id`、`businessNo`、`creator`、`modifiedDate`、`baseline`、`sumWorkloadManday`）在写入前以退出码 1 和 `CloudDragonError` 拒绝。`--field process=阶段` 必须单独使用，混用或无效进展返回退出码 2 和 `ArgumentError`。离线换域使用同项目内的目标域 ID 或名称，模拟 IR 保留业务号。

用独立数据库验证多个进程间的写入与 `ir show` 回读，以及参数错误时的整批拒绝。离线 CLI 将原本按 ISO UTC 零点保存的字段继续存为 ISO UTC 零点，并按等价规则核对回读。新建且未设置标签的离线 IR 模拟数据和字段目录都缺少 `labels` 的情形。离线 CLI 模拟门户忽略 `businessCode`、`correspondingCategory`、`trustCategory`、`verificationPolicy`、`implTracingState`、`pmsRRNumber` 和 `industry` 的行为。混合更新时，可写字段仍可回读，未确认字段返回 `UpdateUnconfirmedError`。

## CLI 评论操作

```bash
clouddragon comment list IR20990101000001 --project gexample0001
clouddragon comment add IR20990101000001 "看起来不错" --project gexample0001
clouddragon comment delete IR20990101000001 00000000-0000-4000-8000-000000000001 --project gexample0001
```

AIReq 会显式传入 IR 所属的 `--domain`。服务端新增评论使用 `comment add --domain <域ID> -- <IR业务号> <正文>`，将多行或以短横线开头的正文作为单个参数传入。

`comment list` 在 `data.items` 返回评论，`comment add` 在 `data.comment` 返回新增评论。删除命令接收对应的 `data.items[].id` 或 `data.comment.id` 作为评论 UUID。列表中缺少 UUID 的条目返回 `id: null`。省略 `--type` 时，CLI 从评论列表查询类型，找不到该 ID 时返回 `NotFoundError`。删除不可撤销，执行前先用 `comment list` 核对评论 ID。

## 重登和重试

- 真实 CLI 收到 HTTP 401、403 或 CSRF 校验失败时，按请求尚未处理对待，重新登录后重试一次。
- 响应无法判断是否已执行时，例如返回成功状态却收到 HTML 登录页，真实 CLI 只自动重试查询、IR 更新（含进展）和删除评论。
- 同样的结果未知情形下，创建 IR 和添加评论由 CLI 返回退出码 1 和 `ApiError`，消息含 `not replaying a write`。先分别用需求列表或评论列表核对结果，再决定是否重试。
- 真实 CLI 接受 2xx（含 201、204）。创建仍需返回内部 ID。AIReq 由 CLI 处理 HTTP 级重试。IR 更新未确认时，AIReq 只读回核对，人员值可按白名单工号与门户回读值匹配。只读回的结果或空变更回执均不足以生成属性编辑历史。添加评论结果未知时继续通过回读核对，只有能证明未写入时才允许补发。
- 离线 CLI 直接访问 SQLite，已知总数的域返回实际总数，「时序分析」示例域用于核对缺少总数时翻到空页的结果。离线进程使用本地事务，无门户登录或 HTTP 重试。

## CLI 开发与离线测试

在 `clouddragon-cli` 源码目录运行以下命令。测试使用模拟客户端或 `httpx.MockTransport`，无需访问内网或提供真实凭据。AIReq 的离线 CLI 回归覆盖已知和未知总数的分页、全量结果与分页合并一致、责任人快捷参数及联动回读。

```bash
pip install -e . pytest
pytest
```

在 ZCode 仓库运行 `bun run test:ut`（含 `test/ut/engineering/clouddragon-mock-fields.test.ts`）可验证离线 CLI 的空变更回执、ISO 日期回读及标签缺失场景。
