import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  getUnitDefinition,
  linuxManager as manager,
} from "../../../packages/server/src/production/managed-service/linux.js";
import type {
  RuntimeValues,
  ServiceBinding,
  Zone,
} from "../../../packages/server/src/production/managed-service/shared.js";

// Every host boundary is replaced, including fs access to /etc, account checks and subprocesses.
const os = vi.hoisted(() => ({
  exec: vi.fn<(command: string, args: string[]) => Promise<{ stdout: string }>>(),
  access: vi.fn(),
  lstat: vi.fn(),
  open: vi.fn(),
  readFile: vi.fn(),
  unlink: vi.fn(),
  verifyConfig: vi.fn(),
  readRuntime: vi.fn(),
}));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(
    () => {
      throw new Error("unexpected process execution");
    },
    {
      [Symbol.for("nodejs.util.promisify.custom")]: os.exec,
    },
  ),
}));
vi.mock("node:fs/promises", () => ({
  access: os.access,
  lstat: os.lstat,
  open: os.open,
  readFile: os.readFile,
  unlink: os.unlink,
}));
vi.mock("../../../packages/server/src/production/managed-service/runtime.js", () => ({
  verifyLinuxConfigAccess: os.verifyConfig,
  readRuntime: os.readRuntime,
}));

const executable = "/opt/AI Req/aireq";
const yellow: ServiceBinding = {
  zone: "yellow",
  configPath: resolve("fixture/yellow.yaml"),
  runAs: "operator",
};
const red: ServiceBinding = {
  zone: "red",
  configPath: resolve("fixture/red.yaml"),
  runAs: "operator",
};
const runtime: RuntimeValues = {
  host: "127.0.0.1",
  port: 9436,
  root: "/sandbox/yellow",
  workspace: "/sandbox/work",
  discussionDirectory: "/sandbox/yellow/talk",
};
const name = (zone: Zone) => `aireq-${zone}.service`;
const path = (unit: string) => `/etc/systemd/system/${unit}`;
const ownName = name(yellow.zone);
const ownPath = path(ownName);
const missingUnit = "LoadState=not-found\nActiveState=inactive";

function errno(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}
function commandError(code: number, stderr: string, stdout = "") {
  return Object.assign(new Error("isolated subprocess failed"), { code, stderr, stdout });
}

type File = { contents: string; ino: bigint; ctimeNs: bigint; open: boolean };
const disk = new Map<string, File>();
const loaded = new Map<string, string>();
const enabled = new Set<string>();
const running = new Set<string>();
const workspaces = new Set<string>();
const jobs: string[] = [];
const faults = new Map<string, () => void>();
let nextInode: bigint;
let uid: number;
const realGeteuid = Object.getOwnPropertyDescriptor(process, "geteuid");

function createFile(contents: string, open = false): File {
  return { contents, open, ino: nextInode++, ctimeNs: 1n };
}
function fileAt(file: string) {
  const entry = disk.get(file);
  if (!entry) throw errno("ENOENT", `missing fixture ${file}`);
  return entry;
}
function metadata(file: File) {
  return { dev: 1n, ino: file.ino, ctimeNs: file.ctimeNs, isFile: () => true };
}
function seed(config: ServiceBinding, active = false) {
  const unit = name(config.zone);
  const contents = getUnitDefinition(config, executable);
  disk.set(path(unit), createFile(contents));
  loaded.set(unit, contents);
  enabled.add(unit);
  if (active) running.add(unit);
}
function failNext(job: string, effect: () => void) {
  faults.set(job, effect);
}
function properties(unit: string, contents: string) {
  const runAs = /^User=(.+)$/m.exec(contents)?.[1];
  const managedArgs = /^ExecStart=:\/usr\/bin\/env -- "([^"]+)" (--managed-run [\w-]+)$/m.exec(
    contents,
  );
  if (!runAs || !managedArgs) throw new Error(`invalid test unit at ${path(unit)}: ${contents}`);
  return [
    "LoadState=loaded",
    `ActiveState=${running.has(unit) ? "active" : "inactive"}`,
    `UnitFileState=${enabled.has(unit) ? "enabled" : "disabled"}`,
    `FragmentPath=${path(unit)}`,
    `User=${runAs}`,
    "Type=notify",
    "MainPID=0",
    `ExecStart={ path=/usr/bin/env ; argv[]=/usr/bin/env -- ${managedArgs[1]} ${managedArgs[2]} ; ignore_errors=no ; start_time=now }`,
  ].join("\n");
}

beforeEach(() => {
  for (const state of [disk, loaded, enabled, running, workspaces, faults]) state.clear();
  jobs.length = 0;
  nextInode = 1n;
  uid = 0;
  Object.defineProperty(process, "geteuid", { configurable: true, value: () => uid });
  os.lstat.mockImplementation(async (file: string) => metadata(fileAt(file)));
  os.readFile.mockImplementation(async (file: string) => fileAt(file).contents);
  os.unlink.mockImplementation(async (file: string) => {
    fileAt(file);
    disk.delete(file);
  });
  os.open.mockImplementation(async (file: string, flags: string) => {
    if (flags !== "wx") throw new Error("expected exclusive unit creation");
    if (disk.has(file)) throw errno("EEXIST", "File exists");
    const entry = createFile("", true);
    disk.set(file, entry);
    return {
      stat: async () => metadata(entry),
      chmod: async () => {
        entry.ctimeNs++;
      },
      writeFile: async (contents: string) => {
        entry.contents = contents;
        entry.ctimeNs++;
      },
      close: async () => {
        entry.open = false;
      },
    };
  });
  os.exec.mockImplementation(async (command, args) => {
    if (command === "id") return { stdout: "1001\n" };
    if (command === "runuser") {
      const account = args[1];
      const executable = args[3];
      const target = args.at(-1);
      if (account !== yellow.runAs || !target) throw commandError(1, "invalid fixture account");
      if (executable === "/usr/bin/mkdir" && target === runtime.workspace) workspaces.add(target);
      else if (
        executable !== "/usr/bin/test" ||
        (target === runtime.workspace && !workspaces.has(target))
      ) {
        throw commandError(1, `cannot access ${target}`);
      }
      return { stdout: "" };
    }
    if (command !== "systemctl") throw new Error(`unexpected executable ${command}`);
    const action = args.find((argument) => !argument.startsWith("--"));
    const unit = args.at(-1)!;
    if (action === "show") {
      const contents = loaded.get(unit);
      if (contents === undefined) throw commandError(4, "unit not found", missingUnit);
      return { stdout: properties(unit, contents) };
    }
    if (!action) throw new Error("missing systemctl action");
    const job = action === "daemon-reload" ? action : `${action} ${unit}`;
    jobs.push(job);
    const fail = faults.get(job);
    faults.delete(job);
    fail?.();
    switch (action) {
      case "daemon-reload":
        loaded.clear();
        for (const [file, entry] of disk) {
          if (entry.open) throw commandError(1, "unit file is still open");
          loaded.set(file.slice(file.lastIndexOf("/") + 1), entry.contents);
        }
        break;
      case "enable":
        enabled.add(unit);
        break;
      case "disable":
        enabled.delete(unit);
        break;
      case "start":
        running.add(unit);
        break;
      case "stop":
        running.delete(unit);
        break;
      default:
        throw new Error(`unexpected systemctl action ${action}`);
    }
    return { stdout: "" };
  });
});

afterEach(() => {
  vi.resetAllMocks();
  if (realGeteuid) Object.defineProperty(process, "geteuid", realGeteuid);
  else Reflect.deleteProperty(process, "geteuid");
});

const install = () => manager.install(yellow, executable, runtime);
const inspect = () => manager.inspect(yellow.zone);

it("安装后可查询配置、初始状态和开机启动，且重复安装不覆盖原文件或影响另一服务", async () => {
  seed(red, true);
  await install();
  await expect(inspect()).resolves.toMatchObject({
    config: yellow,
    state: "stopped",
    enabled: true,
  });
  expect(workspaces.has(runtime.workspace)).toBe(true);
  const installed = fileAt(ownPath);
  await expect(install()).rejects.toThrow(/aireq-yellow\.service 已安装/);
  expect(disk.get(ownPath)).toBe(installed);
  expect(jobs).toEqual(["daemon-reload", `enable ${ownName}`]);
  await expect(manager.inspect(red.zone)).resolves.toMatchObject({
    config: red,
    state: "running",
    enabled: true,
  });
});

it.each([
  [
    "非 root 安装",
    () => {
      uid = 1001;
    },
    /不能安装 aireq-yellow\.service.*root/,
  ],
  [
    "账号不存在",
    () => {
      os.exec.mockRejectedValueOnce(commandError(1, "no such user: operator"));
    },
    /无法验证 Linux 服务账号.*no such user: operator/,
  ],
  [
    "账号解析为 root",
    () => {
      os.exec.mockResolvedValueOnce({ stdout: "0\n" });
    },
    /UID 不得为 0/,
  ],
  [
    "coreutils 不可用",
    () => {
      os.access.mockRejectedValueOnce(errno("EACCES", "Permission denied"));
    },
    /\/usr\/bin\/env.*coreutils.*Permission denied/,
  ],
  [
    "服务账号无法读取配置",
    () => {
      os.exec
        .mockResolvedValueOnce({ stdout: "1001" })
        .mockRejectedValueOnce(commandError(1, "permission denied"));
    },
    /服务账号 operator 无法按所需权限访问 .*yellow\.yaml/,
  ],
] as const)("%s时给出诊断，不创建或激活服务", async (_scenario, prepare, diagnostic) => {
  prepare();
  await expect(install()).rejects.toThrow(diagnostic);
  expect(disk.has(ownPath)).toBe(false);
  expect(jobs).toEqual([]);
});

it.each([
  [{}, "./aireq", /绝对可执行文件路径/],
  [{}, "/opt/ai\nreq", /不含控制字符/],
  [{ runAs: "1001" }, executable, /不能使用数字 UID/],
  [{ runAs: "%i" }, executable, /需要有效的非 root Linux 账号/],
] as const)(
  "拒绝把无效账号或可执行文件路径写入 unit (%j, %s)",
  async (overrides, binary, diagnostic) => {
    await expect(manager.install({ ...yellow, ...overrides }, binary, runtime)).rejects.toThrow(
      diagnostic,
    );
    expect(os.exec).not.toHaveBeenCalled();
    expect(disk.has(ownPath)).toBe(false);
  },
);

it("systemd 尚未载入磁盘上已有的同名 unit 时，仍不覆盖或清理它", async () => {
  const foreign = createFile("[Service]\nExecStart=/other/tool");
  disk.set(ownPath, foreign);
  await expect(install()).rejects.toThrow(/无法安装 aireq-yellow\.service.*File exists/);
  expect(disk.get(ownPath)).toBe(foreign);
  expect(jobs).toEqual([]);
});

it("首次 reload 失败会清理 unit，保留原因并允许直接重试", async () => {
  failNext("daemon-reload", () => {
    throw commandError(1, "manager temporarily unavailable");
  });
  await expect(install()).rejects.toThrow(
    /无法安装 aireq-yellow\.service.*daemon-reload.*manager temporarily unavailable/,
  );
  expect(disk.has(ownPath)).toBe(false);
  expect(jobs).toEqual(["daemon-reload", "daemon-reload"]);
  await expect(inspect()).resolves.toBeUndefined();
  await install();
  await expect(inspect()).resolves.toMatchObject({ config: yellow, enabled: true });
});

it("enable 部分完成后失败会撤销开机启动、删除 unit 并重新载入", async () => {
  failNext(`enable ${ownName}`, () => {
    enabled.add(ownName);
    throw commandError(1, "could not create remaining links");
  });
  await expect(install()).rejects.toThrow(
    /无法安装 aireq-yellow\.service.*enable.*could not create remaining links/,
  );
  expect(jobs).toEqual([
    "daemon-reload",
    `enable ${ownName}`,
    `disable ${ownName}`,
    "daemon-reload",
  ]);
  expect(enabled.has(ownName)).toBe(false);
  expect(disk.has(ownPath)).toBe(false);
  await expect(inspect()).resolves.toBeUndefined();
});

it("回滚开机启动失败仍尝试移除 unit，诊断同时保留原始失败和清理失败", async () => {
  failNext(`enable ${ownName}`, () => {
    throw commandError(1, "target link conflict");
  });
  failNext(`disable ${ownName}`, () => {
    throw commandError(1, "cannot remove link");
  });
  await expect(install()).rejects.toThrow(
    /enable.*target link conflict；清理失败：.*disable.*cannot remove link/,
  );
  expect(disk.has(ownPath)).toBe(false);
  await expect(inspect()).resolves.toBeUndefined();
});

it("reload 时 unit 被替换甚至保持相同内容，也不启用或删除替换文件", async () => {
  let replacement: File | undefined;
  failNext("daemon-reload", () => {
    replacement = createFile(fileAt(ownPath).contents);
    disk.set(ownPath, replacement);
  });
  await expect(install()).rejects.toThrow(/同名服务 aireq-yellow\.service 不属于此 AIReq 区/);
  expect(disk.get(ownPath)).toBe(replacement);
  expect(jobs).toEqual(["daemon-reload"]);
});

it("enable 报错前 unit 被原子替换时，回滚不 disable 或删除替换文件", async () => {
  const replacement = createFile(getUnitDefinition(yellow, executable));
  failNext(`enable ${ownName}`, () => {
    disk.set(ownPath, replacement);
    throw commandError(1, "enable interrupted by unit replacement");
  });
  await expect(install()).rejects.toThrow(/enable interrupted by unit replacement/);
  expect(disk.get(ownPath)).toBe(replacement);
  expect(jobs).toEqual(["daemon-reload", `enable ${ownName}`]);
});

it("enable 失败前被管理员就地更新的 unit 不应被回滚删除", async () => {
  const updated = "[Service]\nExecStart=/admin/replacement";
  failNext(`enable ${ownName}`, () => {
    const entry = fileAt(ownPath);
    entry.contents = updated;
    entry.ctimeNs++;
    throw commandError(1, "enable interrupted");
  });
  await expect(install()).rejects.toThrow(/enable interrupted/);
  expect(disk.get(ownPath)?.contents).toBe(updated);
  expect(jobs).toEqual(["daemon-reload", `enable ${ownName}`]);
});

it("start 超时和 stop 拒绝均保留真实已登记状态、命令诊断和重试能力", async () => {
  seed(yellow);
  failNext(`start ${ownName}`, () => {
    throw commandError(1, "start operation timed out");
  });
  await expect(manager.start(yellow.zone)).rejects.toMatchObject({
    reason: "service-manager-command-failed",
    commandExit: 1,
    message: expect.stringMatching(/systemctl start 失败.*start operation timed out/),
  });
  await expect(inspect()).resolves.toMatchObject({ state: "stopped", enabled: true });
  await manager.start(yellow.zone);
  await expect(inspect()).resolves.toMatchObject({ state: "running", enabled: true });

  failNext(`stop ${ownName}`, () => {
    throw errno("ENOENT", "systemctl executable disappeared");
  });
  await expect(manager.stop(yellow.zone)).rejects.toMatchObject({
    reason: "service-manager-command-failed",
    message: expect.stringMatching(/systemctl stop 失败.*systemctl executable disappeared/),
  });
  await expect(inspect()).resolves.toMatchObject({ state: "running", enabled: true });
  await manager.stop(yellow.zone);
  await expect(inspect()).resolves.toMatchObject({ state: "stopped", enabled: true });
});

it("卸载的 stop 失败不会取消开机启动或删除配置，重试成功不动另一服务", async () => {
  seed(yellow, true);
  seed(red, true);
  failNext(`stop ${ownName}`, () => {
    throw commandError(1, "stop refused");
  });
  await expect(manager.uninstall(yellow.zone)).rejects.toThrow(/systemctl stop 失败.*stop refused/);
  await expect(inspect()).resolves.toMatchObject({ state: "running", enabled: true });
  expect(jobs).toEqual([`stop ${ownName}`]);
  await manager.uninstall(yellow.zone);
  await expect(inspect()).resolves.toBeUndefined();
  expect(disk.has(ownPath)).toBe(false);
  await expect(manager.inspect(red.zone)).resolves.toMatchObject({
    config: red,
    state: "running",
    enabled: true,
  });
});

it.each(["stop", "disable"])("卸载期间 %s 后原文件被就地替换时，拒绝继续操作", async (action) => {
  seed(yellow, true);
  const foreignContents = "[Service]\nExecStart=/admin/replacement";
  failNext(`${action} ${ownName}`, () => {
    const entry = fileAt(ownPath);
    entry.contents = foreignContents;
    entry.ctimeNs++;
  });
  await expect(manager.uninstall(yellow.zone)).rejects.toMatchObject({
    reason: "service-ownership-mismatch",
  });
  expect(fileAt(ownPath).contents).toBe(foreignContents);
  expect(jobs).toEqual(
    action === "stop" ? [`stop ${ownName}`] : [`stop ${ownName}`, `disable ${ownName}`],
  );
});

it("卸载无法删除 unit 时保留路径和系统原因，权限恢复后可以再次卸载", async () => {
  seed(yellow, true);
  os.unlink.mockRejectedValueOnce(errno("EACCES", "Read-only system unit directory"));
  await expect(manager.uninstall(yellow.zone)).rejects.toThrow(
    /无法移除 .*aireq-yellow\.service.*Read-only system unit directory/,
  );
  await expect(inspect()).resolves.toMatchObject({ state: "stopped", enabled: false });
  await manager.uninstall(yellow.zone);
  await expect(inspect()).resolves.toBeUndefined();
});

it("卸载也需要 root，权限不足不应先停掉服务", async () => {
  seed(yellow, true);
  uid = 1001;
  await expect(manager.uninstall(yellow.zone)).rejects.toThrow(
    /不能卸载 aireq-yellow\.service.*root/,
  );
  expect(jobs).toEqual([]);
  await expect(inspect()).resolves.toMatchObject({ state: "running", enabled: true });
});

it("查询权限错误即使带有部分状态也不能误判为服务未安装", async () => {
  os.exec.mockRejectedValueOnce(
    commandError(1, "Access denied", "LoadState=loaded\nActiveState=inactive"),
  );
  await expect(manager.start(yellow.zone)).rejects.toMatchObject({
    reason: "service-manager-command-failed",
    commandExit: 1,
    message: expect.stringMatching(/systemctl show 失败.*Access denied/),
  });
  expect(jobs).toEqual([]);
});

it.each([
  ["ActiveState=inactive", /无法读取 aireq-yellow\.service 的 LoadState/],
  ["LoadState=bad-setting", /systemd 无法载入 aireq-yellow\.service：LoadState=bad-setting/],
  ["LoadState=loaded", /缺少 ActiveState/],
] as const)("不完整或加载失败的 systemd 状态不允许启停 (%s)", async (fields, diagnostic) => {
  seed(yellow);
  const baseline = properties(ownName, fileAt(ownPath).contents)
    .split("\n")
    .filter((line) => !/^(LoadState|ActiveState)=/.test(line));
  os.exec.mockResolvedValueOnce({ stdout: [...baseline, fields].join("\n") });
  await expect(manager.stop(yellow.zone)).rejects.toThrow(diagnostic);
  expect(jobs).toEqual([]);
});

it("无法读取 unit 的磁盘身份时禁止启停并报告路径和底层错误", async () => {
  seed(yellow);
  os.lstat.mockRejectedValueOnce(errno("EACCES", "Permission denied"));
  await expect(manager.start(yellow.zone)).rejects.toThrow(
    /无法读取 .*aireq-yellow\.service.*Permission denied/,
  );
  expect(jobs).toEqual([]);
});
