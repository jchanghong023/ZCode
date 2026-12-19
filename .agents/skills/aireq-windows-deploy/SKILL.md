---
name: aireq-windows-deploy
description: 在 Windows x64 上为 AIReq 打包两文件离线 ZIP，安装、升级或验证原生 Windows 服务；用户明确要求操作登录桌面时，可改为登录后自动启动同一程序。仅打包时不动在线实例。
---

# AIReq Windows 部署

从用户要求确定目标机器、区、目录和交付范围。完整部署默认“打包 → 检查 → 按现场选择首次安装或升级 → 验证”。已有指定发布包则直接验包；只要 ZIP 就到验包为止。只询问无法从现场判断、会影响服务或数据的选择。不要把在构建机上完成打包说成在另一台机器上部署成功。

以仓库根目录的 [AGENTS.md](../../../AGENTS.md)、[README](../../../README.md#服务离线-zip)、[部署说明](../../../docs/architecture/backend-topology.md#离线包与系统服务) 和当前 [服务命令](../../../packages/server/src/production/managed-service/cli.ts) 为准。目标机只需发布包和 Windows 系统组件，不要求源码、Bun 或 SDK。所有路径传绝对路径，PowerShell 用调用运算符 `&` 和独立参数，原生命令后立即检查 `$LASTEXITCODE`，非零不进入下一步。

## 1. 在构建机打包

- 使用当前工作区，不切分支、不拉取远端、不丢弃改动。检查固定 Bun 版本、依赖和 Windows x64；依赖缺失才按 README 初始化。需要 `tar.exe`、Windows PowerShell 5.1 和 .NET Framework 4.x。
- SDK 优先 `OMP_SDK_ZIP`，否则 `.zcode-runtime/sdk/omp-sdk-win32-x64.zip`。按 AGENTS.md 处理缺失和不兼容。核对设置的 `OMP_SDK_SHA256` 或发布方摘要；本地已有包若只有实测摘要，应说明仅作一致性校验。不要把重算值当作发布方校验，也不要在不匹配时替换期望值。
- 在仓库根目录运行；`$SdkZip` 和 `$SdkSha256` 是上述选定值。默认重建前端。不用普通 `bun run build`、源码启动或旧 dist 代替离线发布。

```powershell
$version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
$Zip = Join-Path $PWD "dist\aireq-$version-win32-x64-$(Get-Date -Format yyyyMMdd-HHmmss).zip"
bun run build:prod $SdkZip $SdkSha256 $Zip
if ($LASTEXITCODE -ne 0) { throw 'AIReq 打包失败' }
$ZipHash = (Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash
tar.exe -tf $Zip
if ($LASTEXITCODE -ne 0) { throw 'ZIP 清单读取失败' }
```

确认只有根目录的 `aireq.exe` 和 `aireq.yaml`，构建内置 SDK 加载与会话写入权检查通过。只打包时报告 ZIP 路径、大小、摘要及验证范围。

## 2. 在目标机识别实例，先验包再停服

1. 用 `Get-CimInstance Win32_Service` 查询 `aireq-yellow`、`aireq-red` 的 State、StartMode、StartName、ProcessId。结合已知安装目录、现有配置、服务日志和端口进程判断归属。当前 SCM 宿主不是直接的 EXE，不能把 PathName 中的 cmd 或 PowerShell 当成应用路径。需要时按 [Windows 注册解析](../../../packages/server/src/production/managed-service/windows.ts) 只读解析注册信息，不执行、不回显注册命令。
2. 对已知程序用 `& $Exe status --config $Config` 记录原路径、区、实际账号、端口、数据和工作目录、原运行状态。**status 按配置路径匹配**，传错路径也会显示未安装，必须与 SCM 交叉核对。同名未知服务、注册无法识别、另一实例占端口或归属不明，不覆盖、不强杀。检查同一程序是否还有手动进程或计划任务；只处理明确授权迁移的那一项，不影响另一区。
3. 本机部署和升级默认使用 `D:\AIREQ`。已安装时先核对实际注册路径，未经明确授权不迁移、不新建第二份。其他机器首次安装按用户指定目录，否则可选 `C:\AIREQ`。示例布局：`$Root\app\aireq.exe`、`$Root\app\aireq.yaml`、`$Root\data`、`$Root\workspace`。把发布 ZIP 以唯一文件名放在 `$Root`，校验传输前后的 SHA-256。不要直接覆盖解压。
4. 使用现成 ZIP 时，`$ZipHash` 取用户提供的可信摘要；没有时取源 ZIP 的 SHA-256，仅证明复制一致，不证明来源。只执行来自可信来源的包。技能目录为 `$SkillDir`，`$Root` 须已创建，`$TargetZip` 为目标机 ZIP。用 [暂存脚本](scripts/Stage-AIReqPackage.ps1) 验包。新旧 EXE 可能显示同一版本，比较文件摘要。

```powershell
$stage = & (Join-Path $SkillDir 'scripts\Stage-AIReqPackage.ps1') -Zip $TargetZip -Root $Root -ExpectedSha256 $ZipHash
& $stage.Executable --version
if ($LASTEXITCODE -ne 0) { throw '程序版本检查失败' }
& $stage.Executable --licenses | Out-Null
if ($LASTEXITCODE -ne 0) { throw '许可信息检查失败' }
```

目标机只有 ZIP 或禁止执行脚本时，不更改执行策略。核对摘要，用 `tar.exe -tf $TargetZip` 确认恰好两个预期根文件，拒绝重复条目、链接、子目录和路径穿越，再用 `tar.exe -xf $TargetZip -C $StageDir aireq.exe aireq.yaml` 解压到全新空目录。核查文件为常规文件并执行相同版本、许可证和摘要检查。后续用实际暂存路径替代脚本输出。

有构建环境时可按部署说明运行离线包隔离验收。确认目标服务操作已获用户授权；只在安装、启停等确需提升的步骤使用管理员 PowerShell。用户要求原生服务时，不改用计划任务、登录启动项或临时前台进程。用户明确要求登录后启动、让 AIReq 与登录桌面同会话运行时，走 D。下文 `$Exe` 为正式应用程序绝对路径，`$Config` 为该实例配置绝对路径。

## 3. 选择部署路径

### A. 首次安装（目标区确无注册）

- 将暂存 EXE 放入正式 app 目录。只在没有本机配置时复制模板；已有未注册部署先核实并保留其配置和数据。若已有 EXE，先备份。核实配置路径和全部父目录无重解析点，程序及配置不得允许其他普通用户篡改或替换，当前服务账号可读程序和配置、可写数据与工作目录。仅在部署范围内修正权限，不放宽整个盘或给 Everyone 写权限。
- 下面是全新黄区示例，路径相对配置文件，不是调用目录。离线必须指定程序目录外的 dataDir，无 webPort；红区另选目录、配置和空闲端口。不要写账号、OMP 根、密码或模型密钥。

```yaml
zone: yellow
apiPort: 9336
dataDir: ../data
workspace: ../workspace
```

- 默认监听所有网卡，个人 Chat 无登录保护。说明访问范围；当前桌面账号若属于管理员组，工具可能拥有管理员权限。按需求限制在可信网络。保留既有 host、profile 和 OMP 用户历史，不强制改回环或切换模型。
- 从用户当前桌面会话提升安装。自动绑定当前桌面账号，首次 Windows 凭据窗口需本人输入登录密码而非 PIN；提前提醒用户，不在聊天、脚本、命令行或日志中接收密码。用户取消或验证失败时停止重复尝试，不改用 SYSTEM。未注册成功就不要报告自启。

```powershell
& $Exe install --config $Config
if ($LASTEXITCODE -ne 0) { throw '服务注册失败' }
& $Exe start --config $Config
if ($LASTEXITCODE -ne 0) { throw '服务启动失败' }
& $Exe status --config $Config
```

`install` 只注册，`start` 才启动。若安装成功但启动失败，检查注册和日志，修正原因后重试 start，不要反复 install。

### B. 同一服务原位升级（优先）

- 对照原运行值与磁盘 YAML，识别重启将激活的配置差异。分别核对两区注册指向的 EXE，不能仅凭 status 判断程序路径。若共用 EXE 而只授权升级一区，不能原位覆盖；按 C 把目标区迁移到独立程序目录，保持配置绝对路径，并在操作前后核验另一区 PID 和可用性。
- 先用暂存版 `status --config` 核对能识别原注册。兼容且路径、区、账号不变，不卸载、不再输入密码。若包与已部署 EXE 摘要相同且配置未变，直接验证；已停止且要求启动则 start。
- 记录配置摘要，保留原 ZIP、EXE 和配置。告知短暂中断，等正在执行的任务结束；用**旧版** `& $Exe stop --config $Config`，确认 SCM 已停止且端口已释放。停服后备份受影响的数据（含 SQLite、附件和原生日志）；共享 OMP 历史在服务账号的 OMP 根，不能把 SQLite 当作完整备份。
- 暂存目录与 EXE 同卷时用 `[IO.File]::Replace($stage.Executable, $Exe, (Join-Path $stage.Directory 'previous.exe'))` 原位替换并保留回退文件。核对新 EXE 摘要与 `$stage.ExeSha256` 一致、配置摘要未变。不要覆盖 YAML、清空目录或改动工作文件。按原绝对配置路径执行内置 start、status。仅替换文件而未重启不算升级生效。

### C. 旧注册不兼容或明示迁移

先确认旧程序确属目标实例、原版可用、备份完整，说明重新注册需要系统凭据。旧版能管理时，用旧版匹配的命令 stop、uninstall，再换程序，按 A 注册和启动。保留原配置、工作目录和业务数据；账号变更可能改变可见历史。旧版无法识别时先诊断，不删除未知服务或盲改注册表。若新机无旧服务且无源码，不在目标机安装构建工具。

### D. 登录后启动（明确要求在登录桌面运行）

- 仍使用同一两文件离线包。已有匹配的 EXE 且配置无需变更时直接复用；不更换安装目录、网页入口、端口、账号、数据目录或工作目录。登录前不提供服务；登录会话锁屏时，不承诺桌面操作可用。
- 为指定桌面账号注册任务计划：触发器为该用户登录，主体使用 `Interactive` 和 `Limited`，不要保存密码或使用“无论用户是否登录都运行”。动作直接执行 `$Exe --config $Config`（将实际配置绝对路径正确加引号），工作目录沿用实例的工作目录。禁用运行时限，重复触发不启动第二份。核对任务名和绝对路径，不覆盖不明任务。
- 同一实例从原生服务迁移时，先登记新任务，再停止旧服务并禁用其自动启动；确认原端口释放后，立即启动新任务验证，不必退出登录。核对实际进程路径、监听进程与当前桌面的会话 ID、指定用户的登录触发器和 `/`、`/chat`、`/api/v1/client/configs`。同会话不等于做过截图或点击验收；只有真实执行后才报告对应结果。
- 新任务失败时，停止并移除本次创建的任务，恢复旧服务原启动类型和运行状态。用户要求只保留登录后启动时，新任务验证通过后，用旧 EXE 的 `uninstall --config` 删除该实例的原生服务注册；不删除程序目录、配置或数据。最后复验任务仍运行、旧注册不存在、访问地址不变；未实际重新登录则说明登录触发器已核对但未实测重新登录。

## 4. 验收与回退

- 原生服务交叉核对内置 status 和 SCM：目标区 Running、自动启动、实际账号和路径正确。登录后启动用 D 的任务与会话检查，不以服务 status 判断是否在线。用 `Get-NetTCPConnection -State Listen -LocalPort $Port` 追踪监听进程，确认不是旧进程。以实际可访问的主机地址检查 `/`、`/chat`、`/api/v1/client/configs` 的内容与返回码；0.0.0.0 是监听地址，不是访问地址。需要时验证 WebSocket。
- 网页可达不等于聊天成功。按仓库测试规则验证；仅用户明确指定真实模型实测时，按其授权用新会话临时选定模型，不改全局设置。检查首轮、追问、重开续聊和实际用量记录，不发送业务材料。不把浏览器测试称为安卓真机测试。
- 失败先查 `%ProgramData%\AIReq-<区>\startup.log`、实际数据目录的 `aireq-service.log`、Windows 服务事件。1053 且无启动日志时核对宿主启动格式；能连接但聊天约 10 秒失败时核对发布包的 OMP 会话线程检查。只输出脱敏事实。
- 原位升级失败：确认目标服务停止，恢复备份 EXE 和原配置，恢复原运行状态并复验。重注册失败按原版注册方式恢复；涉及不兼容的数据迁移时先保留现场，不自动覆盖新增数据。回退不能完成时报告具体阻塞、备份位置和当前可用性。验证前不删回退文件。
- 报告新装或升级、ZIP 与安装路径、服务名、账号、访问地址、配置是否保留、已验证和未验证项。自动启动设置不等于重启实测，未经要求不重启电脑。
