import { execFile } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { constants } from "node:fs";
import { access, lstat, open, readFile, unlink } from "node:fs/promises";
import { posix } from "node:path";
import { promisify } from "node:util";
import { StartupError } from "../startup-diagnostics.js";
import { readRuntime, verifyLinuxConfigAccess } from "./runtime.js";
import { encodeConfig, hasControlCharacters, registeredConfig, serviceName } from "./shared.js";
import type {
  RuntimeValues,
  ServiceBinding,
  ServiceManager,
  ServiceRegistration,
  Zone,
} from "./shared.js";

const exec = promisify(execFile);
const unitDirectory = "/etc/systemd/system";
const envExecutable = "/usr/bin/env";
const prerequisite = "Linux 服务需要正在运行的系统级 systemd；安装和卸载需要 root 权限";

function unitName(zone: Zone): string {
  return `${serviceName(zone)}.service`;
}

function unitPath(zone: Zone): string {
  return `${unitDirectory}/${unitName(zone)}`;
}

type ProcessError = Error & { stderr?: string; stdout?: string; code?: string | number };

function commandExit(error: unknown): number | undefined {
  const code = (error as ProcessError | null)?.code;
  return typeof code === "number" ? code : undefined;
}

function execReason(error: unknown): string {
  return (
    (error as ProcessError | null)?.stderr?.trim() ||
    (error instanceof Error ? error.message : String(error))
  );
}

async function systemctl(action: string, ...args: string[]): Promise<string> {
  const options = ["--system", "--no-pager", "--no-ask-password"];
  if (action === "disable") options.push("--no-reload");
  try {
    const { stdout } = await exec("systemctl", [...options, action, ...args], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", SYSTEMD_COLORS: "0" },
    });
    return stdout;
  } catch (error) {
    throw new StartupError(
      /System has not been booted with systemd/.test((error as ProcessError | null)?.stderr ?? "")
        ? "service-manager-required"
        : "service-manager-command-failed",
      `systemctl ${action} 失败（${prerequisite}）：${execReason(error)}`,
      { cause: error, commandExit: commandExit(error) },
    );
  }
}

function unitContent(config: ServiceBinding, executable: string, managedRun: string): string {
  const quoted = `"${executable.replace(/[%"\\]/g, (character) => (character === "%" ? "%%" : `\\${character}`))}"`;
  // systemd rejects backslashes in its executable token. env passes the real absolute path
  // as argv and execs it without a shell or a PID change.
  return [
    "[Service]",
    `User=${config.runAs}`,
    `RuntimeDirectory=${serviceName(config.zone)}`,
    "RuntimeDirectoryMode=0755",
    "UMask=0022",
    "Type=notify",
    "NotifyAccess=all",
    // The ':' prefix disables systemd's dollar expansion, including for env's executable argument.
    `ExecStart=:${envExecutable} -- ${quoted} ${managedRun}`,
    "KillMode=mixed",
    "TimeoutStartSec=90s",
    "TimeoutStopSec=30s",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

export function getUnitDefinition(config: ServiceBinding, executable: string): string {
  return unitContent(config, executable, `--managed-run ${encodeConfig(config)}`);
}

function foreignUnit(zone: Zone): Error {
  return new StartupError(
    "service-ownership-mismatch",
    `同名服务 ${unitName(zone)} 不属于此 AIReq 区，拒绝管理。`,
  );
}

function activeState(state: string | undefined): ServiceRegistration["state"] {
  switch (state) {
    case "active":
    case "reloading":
    case "refreshing":
      return "running";
    case "activating":
      return "starting";
    case "deactivating":
      return "stopping";
    case "inactive":
      return "stopped";
    case "failed":
    case "maintenance":
      return "failed";
    default:
      throw new Error(`无法识别 systemd 的服务状态：${state ?? "缺少 ActiveState"}`);
  }
}

function termination(values: ReadonlyMap<string, string>): ServiceRegistration["termination"] {
  const result = values.get("Result");
  if (!result || result === "success") return undefined;
  const mainCode = values.get("ExecMainCode");
  const status = values.get("ExecMainStatus");
  const kind =
    mainCode === "1" ? "exit" : mainCode === "2" || mainCode === "3" ? "signal" : undefined;
  const code = kind && status && /^\d{1,3}$/.test(status) ? Number(status) : undefined;
  switch (result) {
    case "exit-code":
    case "signal":
    case "core-dump":
    case "timeout":
    case "watchdog":
    case "oom-kill":
    case "resources":
    case "start-limit-hit":
    case "protocol":
      return { result, kind, code };
    default:
      return { result: "other", kind, code };
  }
}

async function queryUnit(zone: Zone): Promise<Map<string, string> | undefined> {
  const name = unitName(zone);
  let output: string;
  let failure: unknown;
  try {
    output = await systemctl(
      "show",
      "--all",
      "--property=LoadState,ActiveState,UnitFileState,FragmentPath,ExecStart,User,Type,MainPID,Result,ExecMainCode,ExecMainStatus",
      name,
    );
  } catch (error) {
    const cause = (error as Error).cause as ProcessError | undefined;
    if ((cause?.code !== 1 && cause?.code !== 4) || typeof cause.stdout !== "string") throw error;
    output = cause.stdout;
    failure = error;
  }
  const values = new Map<string, string>();
  for (const line of output.split("\n")) {
    const equals = line.indexOf("=");
    if (equals < 0) continue;
    const key = line.slice(0, equals);
    if (values.has(key)) throw foreignUnit(zone);
    values.set(key, line.slice(equals + 1));
  }
  const loadState = values.get("LoadState");
  if (
    loadState === "not-found" &&
    values.get("ActiveState") === "inactive" &&
    !values.get("FragmentPath") &&
    !values.get("UnitFileState") &&
    !values.get("ExecStart")
  )
    return undefined;
  if (failure) throw failure;
  if (!loadState) throw new Error(`无法读取 ${name} 的 LoadState（${prerequisite}）。`);
  return values;
}

async function ownedUnit(
  zone: Zone,
): Promise<{ registration: ServiceRegistration; identity: BigIntStats } | undefined> {
  const values = await queryUnit(zone);
  if (!values) return undefined;
  const path = unitPath(zone);
  if (values.get("FragmentPath") !== path) throw foreignUnit(zone);
  if (values.get("LoadState") !== "loaded") {
    throw new Error(
      `systemd 无法载入 ${unitName(zone)}：LoadState=${values.get("LoadState")}（${prerequisite}）。`,
    );
  }

  // systemctl joins argv with spaces, without quoting. Isolate the final two arguments;
  // never decode an apparent flag embedded in the executable path.
  const match =
    /^\{ path=\/usr\/bin\/env ; argv\[\]=\/usr\/bin\/env -- (\/.+) (--managed-run [A-Za-z0-9_-]+) ; ignore_errors=no ; start_time=.+ \}$/.exec(
      values.get("ExecStart") ?? "",
    );
  if (!match) throw foreignUnit(zone);
  let config: ServiceBinding;
  try {
    config = registeredConfig(match[2]!, zone);
  } catch {
    throw foreignUnit(zone);
  }
  if (values.get("User") !== config.runAs || values.get("Type") !== "notify")
    throw foreignUnit(zone);
  const identity = await unitIdentity(path);
  // Refuse a replacement on disk even when systemd is still reporting the old loaded fragment.
  if (
    !identity?.isFile() ||
    (await readFile(path, "utf8")) !== unitContent(config, match[1]!, match[2]!)
  ) {
    throw foreignUnit(zone);
  }
  const state = activeState(values.get("ActiveState"));
  const pid = Number(values.get("MainPID"));
  const runtime = pid > 0 ? await readRuntime(config, pid) : undefined;
  return {
    identity,
    registration: {
      config,
      runtime,
      state,
      enabled: values.get("UnitFileState") === "enabled",
      termination: termination(values),
    },
  };
}

async function unitIdentity(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`无法读取 ${path}（${prerequisite}）：${execReason(error)}`, { cause: error });
  }
}

function sameUnit(current: BigIntStats | undefined, original: BigIntStats): boolean {
  // 管理员原地修改服务时 inode 不变；安装回滚和卸载都不能删除已被接管的配置。
  return (
    current?.dev === original.dev &&
    current.ino === original.ino &&
    current.ctimeNs === original.ctimeNs
  );
}

async function requireUnchangedUnit(zone: Zone, original: BigIntStats): Promise<void> {
  if (!sameUnit(await unitIdentity(unitPath(zone)), original)) throw foreignUnit(zone);
}

async function createUnit(
  config: ServiceBinding,
  executable: string,
  runtime: RuntimeValues,
): Promise<void> {
  const name = unitName(config.zone);
  const path = unitPath(config.zone);
  if (process.geteuid?.() !== 0) throw new Error(`不能安装 ${name}（${prerequisite}）。`);
  if (!posix.isAbsolute(executable) || hasControlCharacters(executable)) {
    throw new Error("systemd 服务需要不含控制字符的绝对可执行文件路径。");
  }
  // Require a name which systemd can use directly, not a numeric UID or a unit specifier.
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*\$?$/.test(config.runAs) || /^\d+$/.test(config.runAs)) {
    throw new Error("User= 需要有效的非 root Linux 账号名称，不能使用数字 UID。");
  }
  let uid: string;
  try {
    uid = (await exec("id", ["-u", "--", config.runAs], { encoding: "utf8" })).stdout.trim();
  } catch (error) {
    throw new Error(
      `无法验证 Linux 服务账号（需要 id 和已存在的非 root 账号）：${execReason(error)}`,
      { cause: error },
    );
  }
  if (!/^[1-9]\d*$/.test(uid))
    throw new Error("Linux 服务需要已存在的非 root 账号（UID 不得为 0）。");
  try {
    await access(envExecutable, constants.X_OK);
  } catch (error) {
    throw new Error(`Linux 服务需要可执行的 ${envExecutable}（coreutils）：${execReason(error)}`, {
      cause: error,
    });
  }
  await verifyLinuxConfigAccess(config);
  for (const [file, permissions] of [
    [config.configPath, ["-r"]],
    [executable, ["-x"]],
    [runtime.root, ["-d", "-r", "-w", "-x"]],
    [runtime.workspace, ["-d", "-r", "-w", "-x"]],
  ] as const) {
    try {
      if (file === runtime.workspace) {
        await exec("runuser", ["-u", config.runAs, "--", "/usr/bin/mkdir", "-p", "--", file]);
      }
      for (const permission of permissions) {
        await exec("runuser", ["-u", config.runAs, "--", "/usr/bin/test", permission, file]);
      }
    } catch (cause) {
      throw new Error(`服务账号 ${config.runAs} 无法按所需权限访问 ${file}。`, { cause });
    }
  }
  if (await ownedUnit(config.zone)) throw new Error(`服务 ${name} 已安装。`);

  const contents = getUnitDefinition(config, executable);
  let identity: BigIntStats | undefined;
  let enabling = false;
  try {
    const file = await open(path, "wx", 0o644);
    try {
      await file.chmod(0o644);
      await file.writeFile(contents, "utf8");
    } finally {
      try {
        // 自己的 chmod/write 也改变 ctime，从仍打开的句柄记录写入后的版本。
        identity = await file.stat({ bigint: true });
      } finally {
        await file.close();
      }
    }
    await systemctl("daemon-reload");
    const loaded = await ownedUnit(config.zone);
    if (!sameUnit(loaded?.identity, identity)) {
      throw foreignUnit(config.zone);
    }
    enabling = true;
    await systemctl("enable", name);
  } catch (error) {
    const cleanupErrors: string[] = [];
    if (identity) {
      if (enabling) {
        try {
          if (sameUnit(await unitIdentity(path), identity)) await systemctl("disable", name);
        } catch (cleanup) {
          cleanupErrors.push(execReason(cleanup));
        }
      }
      try {
        if (sameUnit(await unitIdentity(path), identity)) {
          await unlink(path);
          await systemctl("daemon-reload");
        }
      } catch (cleanup) {
        cleanupErrors.push(execReason(cleanup));
      }
    }
    const cleanup = cleanupErrors.length ? `；清理失败：${cleanupErrors.join("；")}` : "";
    throw new Error(`无法安装 ${name}（${prerequisite}）：${execReason(error)}${cleanup}`, {
      cause: error,
    });
  }
}

async function requireUnit(
  zone: Zone,
): Promise<{ registration: ServiceRegistration; identity: BigIntStats }> {
  const owned = await ownedUnit(zone);
  if (!owned) throw new StartupError("service-not-installed", `服务 ${unitName(zone)} 未安装。`);
  return owned;
}

export const linuxManager: ServiceManager = {
  async currentUser() {
    const user = process.env.SUDO_USER;
    if (!user || user === "root")
      throw new StartupError("config-permissions-invalid", "请从普通用户会话使用 sudo 安装服务。");
    return user;
  },
  async inspect(zone) {
    return (await ownedUnit(zone))?.registration;
  },
  install: createUnit,
  async start(zone) {
    await requireUnit(zone);
    // The blocking start job finishes only after the Type=notify worker reports readiness.
    await systemctl("start", unitName(zone));
  },
  async stop(zone) {
    await requireUnit(zone);
    await systemctl("stop", unitName(zone));
  },
  async uninstall(zone) {
    const { identity } = await requireUnit(zone);
    const path = unitPath(zone);
    const name = unitName(zone);
    if (process.geteuid?.() !== 0) throw new Error(`不能卸载 ${name}（${prerequisite}）。`);
    await systemctl("stop", name);
    await requireUnchangedUnit(zone, identity);
    await systemctl("disable", name);
    await requireUnchangedUnit(zone, identity);
    try {
      await unlink(path);
    } catch (error) {
      throw new Error(`无法移除 ${path}（${prerequisite}）：${execReason(error)}`, {
        cause: error,
      });
    }
    await systemctl("daemon-reload");
  },
};

export async function notifyLinuxReady(zone: Zone): Promise<void> {
  if (!/^[/@]./.test(process.env.NOTIFY_SOCKET ?? "")) {
    throw new StartupError(
      "service-manager-required",
      "服务工作进程必须由系统级 systemd 启动；缺少有效的 NOTIFY_SOCKET。",
    );
  }
  const pid = await systemctl("show", "--property=MainPID", unitName(zone));
  if (pid.trim() !== `MainPID=${process.pid}`) {
    throw new StartupError(
      "service-process-mismatch",
      `服务工作进程必须由系统级 systemd 的 ${unitName(zone)} 启动；MainPID 不匹配。`,
    );
  }
  try {
    await exec("systemd-notify", ["--ready"]);
  } catch (error) {
    throw new StartupError(
      "service-manager-command-failed",
      `systemd-notify --ready 失败（需要 systemd-notify 和有效的系统服务通知套接字）：${execReason(error)}`,
      { cause: error, commandExit: commandExit(error) },
    );
  }
}
