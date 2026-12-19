# 后端服务与部署拓扑

本文记录当前实现、状态所有者和部署限制。精确公开面见[契约设计](../../openspec/specs/aireq-contract-design/spec.md)，浏览器接线、身份与顺序见[连接身份](../../openspec/specs/aireq-connection-identity/spec.md)。

## 1. 运行拓扑

黄区和红区使用同一服务实现、HTTP 契约与 v4 投影，分别保存本区 SQLite 和业务会话。两区个人 Chat 都使用运行账号的 OMP 原生历史，Agent 由真实 OMP SDK 执行。[启动说明](../../README.md#开发与产品入口)列出各区入口和联调目录。

```text
web/main.tsx → @zcode/client → 同源 /ws 二进制 Channel RPC
  → server/http.ts：SocketProtocol + ChannelServer + 显式成员白名单
  → AIReq 工作流：项目、材料、评审、SQLite 与云龙 CLI
  → 原生会话适配：转发输入，投影 OMP SDK 的对话与状态
  → 模型目录、文件与应用设置等辅助服务
```

服务使用 `createHttpServer`，按监听地址配置绑定；HTTP 与 WebSocket 不校验请求的 `Host`、`Origin` 或部署令牌。每条 WebSocket 独占 socket、协议、ChannelServer、固定身份 facade 和 agent connection scope；关闭只释放连接资源和订阅，不销毁共享业务 owner。HTTP 层不复制业务或重放账本；server 返回可由调用者 `stop()` 的 Bun server。

启动配置的 `appendAdmins` 列表为本进程追加管理员，保留内置 `g00000000`，不写业务数据库。名单保留在文件中时每次启动都会重新授权；撤销临时权限须从对应区的文件中删除账号并重启。权限来源和准入由 AIReq 服务统一判断，浏览器读取当前账号的权限投影。

AIReq 页面使用 `/ws` 和工号身份。独立聊天页面 `/chat` 使用 `/ws/chat` 和匿名客户端身份，单独装配 Agent 与模型目录，不访问 AIReq 公开频道。

项目录入来自云龙。只有页面目录中已登记且仍有效的项目可更新配置。两区均校验服务端绝对工作目录与项目配置版本，并按操作编号幂等裁决。黄区只接受工作目录修改，拒绝非空仓库地址或默认分支；红区同时校验仓库地址和默认分支。本地服务准备共享文档目录，红区接收黄区定版的需求正文。详见[项目工作目录](../../openspec/specs/aireq-contract-design/spec.md#requirement-项目工作目录)。

运行时为 Bun，pnpm 管理依赖；`node:*` 为 Bun 兼容 API，不是独立 Node.js 后端。联调使用服务启动入口；具体命令见[开发与产品入口](../../README.md#开发与产品入口)及[构建与部署](../../README.md#构建与部署)。

根 `dev`、`prod` 启动命令默认读取仓库根的 `aireq.yaml`；用 `--config <路径>` 显式选择另一份文件，不叠加其他配置。`host` 缺省绑定所有网卡（`0.0.0.0`），`apiPort` 和 `webPort` 分别控制后端和 Web 监听。生产可用 `profile` 选择 OMP 配置；显式值优先，缺省沿用运行账号的 OMP 原生规则。凭据由 OMP 自身管理，不放进部署文件。开发只使用隔离的 VidaiMock 和 OMP 配置。

### 离线包与系统服务

离线包包含主程序、配置模板和内嵌的网页及许可。Windows 包另含无窗口启动器，放入当前用户的「启动应用」即可随登录运行。升级只替换可执行文件，保留配置和外部数据。

包内配置显式包含 `computer: true`；省略也默认开启 OMP 浏览器和计算机工具。设为 `computer: false` 后重启可关闭，实际设置显示在启动输出中。

前台直接执行 `aireq.exe`（Windows）或 `./aireq`（Linux），默认读取程序同级的 `aireq.yaml`，与终端所在目录无关。也可传 `--config "<路径>"`：相对参数从终端所在目录解析，文件里的相对路径从该文件的目录解析。离线配置须填写 位于程序目录之外的 `dataDir`，工作目录默认 `dataDir/workspace`，自由讨论固定在 `dataDir/discussion`；只用 `apiPort`（默认 `9336`）同时提供网页、HTTP API 和 WebSocket，填写 `webPort` 会报错。`--help`、`--version`、`--licenses` 和独立 `clouddragon` 工具不要求启动配置。`--version` 报告应用及 SDK 版本。用包内 `clouddragon` 操作黄区的离线库时，把 `ZCODE_CLOUDDRAGON_MOCK_DB` 指向该实例 `dataDir` 下的 `clouddragon.sqlite`；这是独立工具的库位置，不是服务启动参数。

服务命令用同样的 `--config` 规则选择部署文件。例如在 Linux 执行 `sudo ./aireq install --config /etc/aireq/yellow.yaml`。后续操作使用同一登记路径；两区不得共用登记路径、数据目录或端口。

- `install`：提升权限注册配置路径和区，自动绑定 发起 sudo 的普通用户，启用开机自启但不立即启动。程序仅允许受信任的管理员修改；先准备服务账号可读写的工作与数据目录，并授予配置文件读取权限。Linux 配置文件和各级父目录须归 root 所有、群组和其他用户不可写，路径不得经过符号链接（建议放在 `/etc/aireq/`）。管理员组成员运行服务时可能具有管理员权限，应限制未受信用户访问个人 Chat。
- `start`：系统服务管理器以登记账号重新读取文件，Web 监听就绪才成功；文件损坏、身份变化或冲突都会阻止本次启动。重复启动不重启已运行的服务。
- `status`：显示安装和运行状态、登记路径、账号、实际监听地址（运行时）和日志位置；不会把未重启的配置变化当成已生效。
- `stop`：仅关闭选中服务的监听和本区持久存储，保留开机自启。
- `uninstall`：停止并移除选中服务，取消开机自启，不删除程序、配置或业务数据。

修改端口、`workspace` 等运行值后须重启才生效；更换区、账号或配置路径须重新注册。配置文件损坏或丢失时仍可按原登记路径执行 `status`、`stop` 和 `uninstall`。两区若使用相同的 OMP 根及自由讨论目录，可能共享原生日志，需隔离时使用不同讨论目录或运行用户。

离线部署的运行日志位于生效的 `dataDir/logs/`，源码启动时位于项目根目录的 `logs/`。所有进程共用 `debug_aireq.log`、`info_aireq.log`、`warn_aireq.log` 和 `error_aireq.log`。每个文件达到 50 MB 时清理到 40 MB 以内，优先保留最新完整记录，不生成备份。调试输出关闭时调试文件可以为空。

配置读取、目录和监听准备失败，或运行日志无法写入时，收集以下独立诊断；不必临时开启 debug：

| 启动方式 | 默认诊断位置 |
| --- | --- |
| Windows 登录启动器 | `%LOCALAPPDATA%\AIReq\desktop-startup.log` |
| Windows 离线前台或源码启动 | `%LOCALAPPDATA%\AIReq\startup.log` |
| Linux 离线前台、源码启动或 `install` / `start` 命令前置检查 | 执行命令账号的 `${XDG_STATE_HOME:-$HOME/.local/state}/aireq/startup.log` |
| Linux systemd 服务进程 | 对应服务单元的 journal，按 `status` 所示位置收集 |

启动诊断包含版本、操作、阶段和已知的错误码或原因。查看运行故障时，优先收集同一时段的 `warn_aireq.log` 与 `error_aireq.log`；跨区交接另收集两区的 `info_aireq.log`，按交接序号核对发送、接纳与落地。

```mermaid
sequenceDiagram
    participant CLI as aireq CLI
    participant OS as systemd
    participant Web as AIReq 服务
    CLI->>OS: install 登记文件路径与账号并启用开机自启
    CLI->>OS: start （或由系统开机触发）
    OS->>Web: 以登记账号启动并读取已登记的文件
    Web-->>OS: 监听就绪
    OS-->>CLI: 已运行
    CLI->>OS: stop
    OS->>Web: 请求关闭
    Web-->>OS: 监听和数据存储关闭
```

Linux systemd 验收：安装后查询为已安装、自动启动、尚未运行；启动后从另一终端查询监听状态，关闭原终端后 `/` 与 `/chat` 仍可访问；同区再次启动不创建第二个进程；端口冲突不得报告启动成功；停止后监听关闭，另一分区仍可用，重启宿主且不登录时服务自动恢复；卸载后状态为未安装，下次开机不再启动，原持久数据仍在。只允许在隔离且授权的验证主机启用开机自启或重启。

#### 离线包隔离验收（不安装系统服务）

在 Windows x64 和 Linux x64 分别使用对应 ZIP。打包时已用编译后的程序执行 `--check-embedded-sdk`；下面另外检查解压后的部署行为。把代码保存为临时文件 `offline-smoke.ts`，运行 `bun --no-env-file offline-smoke.ts "<ZIP 路径>"`。脚本只操作新建的临时目录和一个动态回环端口，独立配置 OMP，不发送模型请求、不注册服务。Windows 使用系统 `tar.exe`，Linux 需有 `unzip`。

```ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const zip = resolve(Bun.argv[2]);
const windows = process.platform === "win32";
const root = await mkdtemp(join(tmpdir(), "aireq offline "));
const app = join(root, "app");
const caller = join(root, "caller");
const other = join(caller, "other config");
const active = join(app, "aireq.yaml");
const executable = join(app, windows ? "aireq.exe" : "aireq");
const desktopLauncher = join(app, "aireq-desktop-launcher.exe");
const local = join(root, "local");
const state = join(root, "state");
const startupLog = windows ? join(local, "AIReq", "startup.log") : join(state, "aireq", "startup.log");
const desktopLog = join(local, "AIReq", "desktop-startup.log");
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|temp|tmp|tmpdir)$/i.test(key),
    ),
  ),
  HOME: root,
  USERPROFILE: root,
  LOCALAPPDATA: local,
  XDG_STATE_HOME: state,
  OMP_CONFIG_ROOT: join(root, "omp"),
  PORT: "9337", // 旧部署环境变量不得覆盖 YAML
};

function command(program: string, args: string[]) {
  const result = spawnSync(program, args, { cwd: caller, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 15_000 });
  if (result.error) throw result.error;
  return result;
}

function extract(upgrade = false) {
  const files = upgrade ? (windows ? ['aireq.exe', 'aireq-desktop-launcher.exe'] : ['aireq']) : [];
  const result = windows
    ? command("tar.exe", ["-xf", zip, "-C", app, ...files])
    : command("unzip", ["-oq", zip, ...files, "-d", app]);
  assert.equal(result.status, 0, result.stderr);
}

function rejected(args: string[], expected: RegExp) {
  const { status, stdout, stderr } = command(executable, args);
  assert.ok(status !== null && status !== 0, `${stdout}\n${stderr}`);
  assert.match(`${stdout}\n${stderr}`, expected);
}

async function websocket(url: string) {
  const socket = new WebSocket(url);
  try {
    await new Promise<void>((ok, fail) => {
      socket.addEventListener("open", () => ok(), { once: true });
      socket.addEventListener("error", () => fail(new Error(url)), { once: true });
      const timeout = AbortSignal.timeout(3_000);
      timeout.addEventListener("abort", () => fail(new Error(url)), { once: true });
    });
  } finally {
    socket.close();
  }
}

try {
  for (const dir of [other, join(root, "work"), env.OMP_CONFIG_ROOT, app]) {
    await mkdir(dir, { recursive: true });
  }
  extract();
  const files = windows
    ? ["aireq-desktop-launcher.exe", "aireq.exe", "aireq.yaml"].sort()
    : ["aireq", "aireq.yaml"].sort();
  assert.deepEqual((await readdir(app)).sort(), files);
  assert.match(await Bun.file(active).text(), /zone: yellow/);
  await rm(active);
  const licenses = command(executable, ["--licenses"]);
  assert.equal(licenses.status, 0, licenses.stderr);
  assert.match(licenses.stdout, /ZCode LICENSE/);
  assert.match(licenses.stdout, /OMP native notices/);
  await Bun.write(join(caller, "aireq.yaml"), "unexpected: true\n");
  for (const args of [["--help"], ["--version"], ["clouddragon", "--help"]]) {
    const result = command(executable, args);
    assert.equal(result.status, 0, result.stderr);
  }
  const version = command(executable, ["--version"]).stdout.trim();
  rejected([], /aireq\.yaml/); // 不读取调用目录的文件，也不使用示例
  const configurationFailure = await Bun.file(startupLog).text();
  assert(configurationFailure.includes(`version=${version}\t`));
  assert.match(configurationFailure, /stage=config\b.*\bcode=ENOENT\b/);
  if (windows) {
    assert.notEqual(command(desktopLauncher, []).status, 0);
    const log = await Bun.file(desktopLog).text();
    assert(log.includes(`version=${version}\t`));
    assert.match(log, /stage=config\b.*\bcode=ENOENT\b/);
  }

  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port;
  const config = (parent: string, data: string) =>
    `host: 127.0.0.1\napiPort: ${port}\nworkspace: ${parent}/work\n` +
    `dataDir: ${data}\n`;
  const defaults = config("..", "../default-data");
  await Bun.write(active, config("..", "../occupied-port-data"));
  try {
    const { status } = command(executable, []);
    assert.ok(status !== null && status !== 0);
    const log = await Bun.file(startupLog).text();
    assert(log.includes(`version=${version}\t`));
    assert.match(log, /stage=listen\b.*\bcode=EADDRINUSE\b/);
  } finally {
    await probe.stop(true);
  }
  await Bun.write(active, defaults);
  const selected = join("other config", "deploy.yaml");
  await Bun.write(join(caller, selected), config("../..", "../../explicit-data"));

  const origin = `http://127.0.0.1:${port}`;
  async function foreground(args: string[], data: string, useLauncher = false) {
    let backendPid: number | undefined;
    const child = Bun.spawn([useLauncher ? desktopLauncher : executable, ...args], {
      cwd: caller,
      env,
      stdout: "inherit",
      stderr: "inherit",
    });
    const get = (path: string) => fetch(origin + path, { signal: AbortSignal.timeout(1_000) });
    const api = "/api/v1/client/configs";
    try {
      for (let retry = 0; retry < 100 && child.exitCode === null; retry++) {
        const response = await get(api).catch(() => undefined);
        if (response?.ok) break;
        await Bun.sleep(100);
      }
      assert.equal((await (await get(api)).json()).code, 0);
      for (const [path, page] of [["/", "AIReq"], ["/chat", "Agent 聊天"]]) {
        const response = await get(path);
        assert.equal(response.status, 200);
        const html = await response.text();
        assert(html.includes("<title>" + page));
        const src = html.match(/<script type="module"[^>]*src="([^"]+)"/)?.[1];
        assert(src);
        const js = await get(src);
        assert.match(js.headers.get("content-type") ?? "", /javascript/);
        assert((await js.arrayBuffer()).byteLength > 0);
      }
      const id = crypto.randomUUID();
      await websocket(`ws://127.0.0.1:${port}/ws?employeeId=g00000000&clientId=${id}`);
      await websocket(`ws://127.0.0.1:${port}/ws/chat?clientId=${id}`);
      assert(await Bun.file(join(root, data, "aireq.sqlite")).exists());
      if (useLauncher) {
        const log = await Bun.file(desktopLog).text();
        assert(log.includes(`version=${version}\t`));
        const pid = /operation=write-log\tstage=log-init\tpid=(\d+)\t/.exec(log)?.[1];
        assert(pid);
        backendPid = Number(pid);
      }
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
      if (backendPid !== undefined) {
        const { status, stderr } = command("powershell.exe", [
          "-NoProfile", "-NonInteractive", "-Command",
          `$p = Get-Process -Id ${backendPid} -ErrorAction SilentlyContinue; if ($p -and -not $p.WaitForExit(10000)) { exit 1 }; exit 0`,
        ]);
        assert.equal(status, 0, stderr || "登录启动器关闭后，后端未按预期退出");
      }
    }
  }

  await foreground([], "default-data");
  await Bun.write(active, defaults + "webPort: 9335\n");
  rejected([], /webPort/);
  await Bun.write(active, config("..", "./inside"));
  rejected([], /dataDir/);
  await foreground(["--config", selected], "explicit-data"); // 默认文件仍无效，不会合并
  await Bun.write(active, defaults);
  assert.deepEqual((await readdir(app)).sort(), files);
  extract(true);
  assert.equal(await Bun.file(active).text(), defaults);
  if (windows) {
    const data = "blocked-log-data";
    await mkdir(join(root, data));
    await Bun.write(join(root, data, "logs"), "阻止创建日志目录");
    await Bun.write(active, config("..", `../${data}`));
    await foreground([], data, true); // 日志不可写但服务仍能工作；启动器必须即时保留这条失败
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log("离线包验收通过");
```

## 2. 权威状态

| 状态                                             | 唯一所有者                                       | 边界                                 |
| ------------------------------------------------ | ------------------------------------------------ | ------------------------------------ |
| 项目与 IR 来源字段、按 PI 派生的 Release         | 云龙；连接 owner 持有页面读取快照                | 普通读取复用已绑定目录               |
| 项目仓库配置、角色、SR、当前材料、文档版本和评审 | `aireq/project-settings.ts`、`aireq/workflow.ts` | UI 重读与页面目录合并后的投影        |
| 讨论初始模型与追加指令                           | `aireq/agent-models.ts`、`personalization.ts`    | OMP 提供模型，bootstrap 提供追加指令 |
| 已有技能目录与调用 | OMP | 输入器只选择和引用 |
| 原生会话、执行、队列、计划、用量与 Task          | OMP SDK                                          | 会话服务转发输入并投影实际状态       |
| 会话投影水位、回执与附件事务                     | 原生会话服务                                     | Composer 只拥有未发送草稿与引用      |
| 通用应用设置                                     | 持久化设置服务                                   | 不与 AIReq 模型／提示词共用版本      |

服务端校验身份、参数和项目角色，再提交并通知。原生执行绑定对象和会话。材料变化更新当前未确认版本，或在上一版已确认时开启下一版。服务端提供只读文件检查。定版再次校验完整性与格式，通过后在同一事务保存当前全部文件。按需评审绑定发起时的文件快照。

黄区按环境接入真实云龙 CLI 或[独立离线云龙 CLI](clouddragon-cli.md#家庭开发机)，共用进程输出解析和数据校验。角色、材料及项目仓库配置由 AIReq 工作流维护。

云龙读取合并并发请求，完成后的结果共享 3 秒。项目可以包含多个需求域，评论定位保留并使用各 IR 自己的需求域。连接 owner 按工号、客户端和可选 `pageId` 保留页面快照，最后一个连接断开后仍可在 30 分钟内复用；没有 `pageId` 的快照只属于当前连接。首次普通读取可取得部分成功的目录，刷新必须等项目目录及所有 IR 列表完整成功才替换该页快照。刷新在途、失败或其他页面刷新均不更换本页普通读取的目录，本地材料和配置仍反映当前事实。

### 业务数据与材料

项目需求总数包括未分配 PI 的 IR；Release 仅由当前目录中的 IR 按 PI 归组，并统计其中状态为「完成」和正式需求正文至少定版过一次的需求数。后续草稿不撤销「曾定版」统计，同一 IR 不重复计数。

专用测试项目与 IR 由隔离的云龙依赖提供，工作台不增删项目。IR 增删仅在独立离线云龙中验收，正式删除接口待正式确认。角色、材料、文档版本和既有项目的仓库配置由业务操作维护。确认快照保存正文、摘要和大小；依赖清单使用纯 JSON，由右侧文档区按对应版本绘制依赖图。

## 3. 当前实现能力

- AIReq 在本区 SQLite 持久化材料、版本、角色和配置。模型目录来自 OMP 投影。
- 两个讨论入口与按需评审使用真实 OMP 执行，评审报告通过发起评审的对话投影展示。
- 原生会话提供握手、快照、增量、分页、命令决定查询、草稿退回确认与附件事务。AIReq 与 `/chat` 采用同一规则引导当前执行、按目标停止，并将尚未交付的输入退回原发送者草稿。AIReq 业务材料和聊天回复分别提交。详见[聊天命令和会话配置](../../openspec/specs/aireq-conversation/spec.md#requirement-聊天命令和会话配置)。
- AIReq 讨论使用原生 `requirements`；个人 Chat 沿用普通聊天默认行为，选模意图由 OMP 决定是否接纳。请求范围见[公开契约](../../openspec/specs/aireq-contract-design/spec.md#requirement-2-原生-agent-精确公开成员)，不以 accepted 或空目录掩盖错误。
- File 只读已公开的材料与 Skill 文件；Project 提供按业务目标定位的项目树及会话目录解析，不提供通用宿主目录浏览。
- 思考、Todo 和子代理记录来自 OMP 实际执行。Web 不公开桌面 Agent 进程或独立会话生命周期控制。

既有技能由原生会话或工作区的 OMP 目录提供，Web 不提供私有制作、预览及发布流程。已发布的技能文件保留。

## 4. HTTP、资源与访问控制

| 接入面                          | 当前行为                                                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/`、`/chat`                    | 静态托管的 AIReq 与聊天页面，不要求登录、部署令牌或认证 cookie                                                                                                                                         |
| `/ws`                           | 校验工号、客户端业务身份及可选 `pageId`；不校验部署令牌，仅二进制 Channel RPC，文本消息以 1003 关闭                                                                                                    |
| `/ws/chat`                      | 校验 UUID `clientId`；不校验部署令牌，仅限聊天公开方法，不按用户或网络来源准入，使用同一二进制协议                                                                                                                                   |
| `GET /api/v1/client/configs`    | 兼容 HTTP 接口，独立于 RPC 配置服务，当前 Web 不消费。读取 [`config/default.json`](../../config/default.json)，以 `Cache-Control: no-store` 返回 `{code:0,data:{configs:{feedbackUrl:…}}}`；不要求认证 |
| `GET /api/v1/chat/files/{id}`   | 按发布标识下载本区单个文件副本，返回原文件名、字节长度和附件内容，不缓存。不接受磁盘路径，不要求登录；会话删除后返回 404。双端口使用网页的 `/api` 代理，离线部署直接使用同源端口。 |
| `POST /api/v1/telemetry/events` | 严格 shared `ui`／`arms` 信封；清洗副本交诊断后返回 202 空响应；非法 JSON／字段 400，内部失败安全 500；不要求认证                                                                                      |
| 静态托管                        | 配置 staticRoot 后启用；HTML `no-cache`，带内容哈希 assets 一年 immutable，其他资源重新校验；支持 HEAD、br/gzip/identity 与 `Vary: Accept-Encoding`                                                    |
| SPA fallback                    | 不覆盖 `/api/` 或 `/ws` 及其子路由；拒绝目录穿越、盘符路径及 `.map`；没有可接受编码返回 406                                                                                                            |

浏览器标签页图标由 `packages/web/index.html` 内嵌 PNG 提供，静态发布目录不提供根路径的 `favicon.ico` 文件。

只读材料摘要和大小取自实际正文的 UTF-8 字节。

遥测 202 仅表示本服务诊断接纳，不表示第三方上传或持久化；无公开读取和重试队列。文件媒体返回字节或浏览器可达 URL，不能把服务器磁盘路径／`file://` 放入浏览器资源地址；跨源资源需 CORS，HTTPS 页面不能混用 HTTP 媒体。

应用的监听地址、端口和工作目录取自所选启动文件，不由终端环境或 `.env` 覆盖。离线包的静态资源始终来自内嵌清单。

页面、HTTP/API 与 WebSocket 的网络可达性由部署路由与防火墙约束。静态资源宿主与 Vite 入口均不限制请求 Host；服务端不因 Origin 拒绝请求。浏览器端仍按同源连接，AIReq 继续执行工号白名单和业务权限检查。详情见[连接身份](../../openspec/specs/aireq-connection-identity/spec.md#requirement-1-身份来源)及[发布边界](../../openspec/specs/aireq-contract-design/spec.md#requirement-发布边界)。

在线名单记录接入进程看到的实际 TCP 对端。根启动命令为 Vite 与后端生成同实例的临时转发凭据；Vite 用套接字对端覆盖内部地址头，后端验证该凭据后再采用此地址。外部反代接入时显示代理地址；不读 `X-Forwarded-For`。内部凭据仅校验地址来源，不参与用户登录或本机 TUI 历史范围判断。

## 5. 数据隔离与联调

黄区与红区各持有自己的 SQLite、工作目录、业务会话和交接目录。需求共创列配置按工号保存；工作流向已配置项目的共享文档目录发布当前材料。业务角色仍由工作流校验；工号是连接自报的业务身份标识，`clientId` 不是凭据。不变更现有部署网络安全、OMP 配置或账号凭据规则。

黄区向红区手动全量同步在接纳时固定该页已加载的目录，没有目录则拒绝；提交给传输端口时读取各 IR 最新已定版需求快照，不发送草稿或草稿元数据。每 5 分钟的自动任务读取云龙目录，不替换页面快照，与手动任务串行。红区按项目组 ID 和 IR 业务号导入交接文件，缺少随附正文不删除文件，导入副本不覆盖红区自有文件。不提供额外红区 RPC、持久交接队列或跨重启 exactly-once 保证。

开发与自动化验收使用同一后端、真实 OMP SDK 和隔离的应用数据、OMP 配置及工作目录。模型请求使用官方本地 VidaiMock；所需云龙依赖可选隔离的真实 CLI 或独立离线 mock CLI。浏览器验收使用真实浏览器，不能以替换页面或服务实现代替。详见[测试说明](../testing/unit-test-quality.md)。

## 6. 源码依据

- `packages/server/src/production/entry.ts`：服务入口。
- `packages/server/src/http.ts`：`publicMembers`、`setupChannelServer`、`createHttpServer`。
- `packages/server/src/aireq/clouddragon.ts`：云龙 CLI 调用、返回校验与业务投影。
- `packages/server/src/aireq/native-business.ts`：AIReq 业务会话与原生执行的绑定。
- 精确原生契约：`packages/services/src/zcode-agent/zcodeAgent.ts`、`packages/shared/src/zcode-protocol-v4/`。
