import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  linuxManager,
  getUnitDefinition,
  notifyLinuxReady,
} from "../../../packages/server/src/production/managed-service/linux.js";
import {
  publishRuntime,
  readRuntime,
  verifyLinuxConfigAccess,
} from "../../../packages/server/src/production/managed-service/runtime.js";
import {
  encodeConfig,
  type ServiceBinding,
} from "../../../packages/server/src/production/managed-service/shared.js";

// 在所有平台注入文件元数据和 systemd 输出，不依赖本机 uid、/run 目录和系统服务。
const os = vi.hoisted(() => ({
  stat: vi.fn(),
  realpath: vi.fn(),
  readFile: vi.fn(),
  lstat: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
  exec: vi.fn<(command: string, args: string[]) => Promise<{ stdout: string }>>(),
}));
vi.mock(import("node:fs/promises"), async (load) => ({ ...(await load()), ...os }));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(
    () => {
      throw new Error("unexpected process execution");
    },
    { [Symbol.for("nodejs.util.promisify.custom")]: os.exec },
  ),
}));
const config: ServiceBinding = {
  zone: "yellow",
  configPath: resolve("etc/aireq/config.yaml"),
  runAs: "aireqsvc",
};
const executable = "/opt/ai req/aireq";
const values = {
  host: "127.0.0.1",
  port: 9436,
  workspace: "/data/work",
  root: "/data/yellow",
  discussionDirectory: "/data/talk",
};
function loaded(overrides: Partial<Record<string, string>> = {}) {
  const properties = {
    LoadState: "loaded",
    ActiveState: "active",
    UnitFileState: "enabled",
    User: config.runAs,
    Type: "notify",
    MainPID: "43",
    Result: "success",
    FragmentPath: "/etc/systemd/system/aireq-yellow.service",
    ExecStart: `{ path=/usr/bin/env ; argv[]=/usr/bin/env -- ${executable} --managed-run ${encodeConfig(config)} ; ignore_errors=no ; start_time=now }`,
    ...overrides,
  };
  return Object.entries(properties)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}
beforeEach(() => {
  os.lstat.mockResolvedValue({ isFile: () => true, dev: 10n, ino: 1n, ctimeNs: 100n });
  os.readFile.mockImplementation(async (path: string) =>
    path.endsWith(".service")
      ? getUnitDefinition(config, executable)
      : JSON.stringify({ pid: 43, configPath: config.configPath, values }),
  );
  os.realpath.mockResolvedValue(config.configPath);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  [1, 0o644],
  [0, 0o664],
  [0, 0o602],
])("配置父目录归属或权限不可信时拒绝部署 uid=%i mode=%i", async (uid, mode) => {
  os.stat.mockResolvedValueOnce({ uid: 0, mode: 0o644 }).mockResolvedValue({ uid, mode });
  await expect(verifyLinuxConfigAccess(config)).rejects.toMatchObject({
    reason: "config-permissions-invalid",
    message: expect.stringContaining("root"),
  });
});
it("配置路径中存在重定向时，即使目标权限正确也拒绝", async () => {
  os.realpath.mockResolvedValue(resolve("other/config.yaml"));
  await expect(verifyLinuxConfigAccess(config)).rejects.toMatchObject({
    reason: "config-permissions-invalid",
    message: expect.stringContaining("符号链接"),
  });
});
it("运行报告只属于指定配置和进程，旧进程、换配置、残缺或非法的报告均不能当作当前状态", async () => {
  await expect(readRuntime(config, 43)).resolves.toEqual(values);
  await expect(readRuntime(config, 45)).resolves.toBeUndefined();
  await expect(
    readRuntime({ ...config, configPath: resolve("other.yaml") }, 43),
  ).resolves.toBeUndefined();
  os.readFile
    .mockResolvedValueOnce("{")
    .mockResolvedValueOnce(
      JSON.stringify({ pid: 43, configPath: config.configPath, values: { ...values, port: 0 } }),
    );
  await expect(readRuntime(config, 43)).resolves.toBeUndefined();
  await expect(readRuntime(config, 43)).resolves.toBeUndefined();
});
it("运行报告只发布公开参数；替换失败时清理临时文件，不误删当前报告", async () => {
  const candidate = { ...values, privateConfig: "not public" };
  os.rename.mockRejectedValueOnce(new Error("cannot publish"));
  await expect(publishRuntime(config, 43, candidate)).rejects.toThrow("cannot publish");
  const [temporary, content] = os.writeFile.mock.calls[0]!;
  const destination = os.rename.mock.calls[0]![1];
  expect(temporary).not.toBe(destination);
  expect(JSON.parse(content)).toEqual({ pid: 43, configPath: config.configPath, values });
  expect(os.rm.mock.calls).toEqual([[temporary, { force: true }]]);
});

it.each([
  ["active", "running"],
  ["reloading", "running"],
  ["refreshing", "running"],
  ["activating", "starting"],
  ["deactivating", "stopping"],
  ["inactive", "stopped"],
  ["maintenance", "failed"],
])("systemd %s 映射成可供启动冲突判断的 %s", async (ActiveState, state) => {
  os.exec.mockResolvedValueOnce({ stdout: loaded({ ActiveState }) });
  await expect(linuxManager.inspect("yellow")).resolves.toMatchObject({
    config,
    runtime: values,
    state,
    enabled: true,
    termination: undefined,
  });
});
it.each([
  ["exit-code", "1", "78", { result: "exit-code", kind: "exit", code: 78 }],
  ["signal", "2", "9", { result: "signal", kind: "signal", code: 9 }],
  ["core-dump", "3", "11", { result: "core-dump", kind: "signal", code: 11 }],
  ["oom-kill", "0", "0", { result: "oom-kill", kind: undefined, code: undefined }],
  ["unexpected", "1", "not-a-number", { result: "other", kind: "exit", code: undefined }],
] as const)(
  "服务失败保留可诊断的退出状态 %s",
  async (Result, ExecMainCode, ExecMainStatus, termination) => {
    os.exec.mockResolvedValueOnce({
      stdout: loaded({
        ActiveState: "failed",
        MainPID: "0",
        Result,
        ExecMainCode,
        ExecMainStatus,
        UnitFileState: "disabled",
      }),
    });
    await expect(linuxManager.inspect("yellow")).resolves.toEqual({
      config,
      state: "failed",
      runtime: undefined,
      enabled: false,
      termination,
    });
  },
);
it.each([
  { User: "other" },
  { Type: "forking" },
  { FragmentPath: "/other/unit" },
  { ExecStart: "/opt/other" },
  { ExecStart: loaded().split("ExecStart=")[1]!.replace(encodeConfig(config), "bad") },
])("拒绝同名但不属于当前部署的服务 %j", async (overrides) => {
  os.exec.mockResolvedValueOnce({ stdout: loaded(overrides) });
  await expect(linuxManager.stop("yellow")).rejects.toMatchObject({
    reason: "service-ownership-mismatch",
  });
  expect(os.exec).toHaveBeenCalledOnce();
});
it("磁盘内容变化、重复字段或无法确认状态时不会误启动", async () => {
  os.exec
    .mockResolvedValueOnce({ stdout: loaded() })
    .mockResolvedValueOnce({ stdout: `${loaded()}\nUser=someone` })
    .mockResolvedValueOnce({ stdout: loaded({ ActiveState: "unknown" }) });
  os.readFile.mockResolvedValueOnce("changed after load");
  await expect(linuxManager.start("yellow")).rejects.toMatchObject({
    reason: "service-ownership-mismatch",
  });
  await expect(linuxManager.inspect("yellow")).rejects.toMatchObject({
    reason: "service-ownership-mismatch",
  });
  await expect(linuxManager.inspect("yellow")).rejects.toThrow(/unknown/);
});
it("区分服务未安装、systemd 不可用和命令报错", async () => {
  os.exec
    .mockRejectedValueOnce({ code: 4, stdout: "LoadState=not-found\nActiveState=inactive\n" })
    .mockRejectedValueOnce({ code: 1, stderr: "System has not been booted with systemd" })
    .mockRejectedValueOnce({ code: 5, stderr: "permission denied" });
  await expect(linuxManager.start("yellow")).rejects.toMatchObject({
    reason: "service-not-installed",
  });
  await expect(linuxManager.inspect("yellow")).rejects.toMatchObject({
    reason: "service-manager-required",
  });
  await expect(linuxManager.inspect("yellow")).rejects.toMatchObject({
    reason: "service-manager-command-failed",
    message: expect.stringContaining("permission denied"),
  });
});
it("就绪通知必须由登记的主进程发出，通知失败不能宣告服务启动成功", async () => {
  vi.stubEnv("NOTIFY_SOCKET", "@test");
  os.exec
    .mockResolvedValueOnce({ stdout: "MainPID=0" })
    .mockResolvedValueOnce({ stdout: `MainPID=${process.pid}` })
    .mockRejectedValueOnce({ code: 1, stderr: "unreachable" });
  await expect(notifyLinuxReady("yellow")).rejects.toMatchObject({
    reason: "service-process-mismatch",
  });
  await expect(notifyLinuxReady("yellow")).rejects.toMatchObject({
    reason: "service-manager-command-failed",
    message: expect.stringContaining("unreachable"),
  });
});
