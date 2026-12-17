import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runServiceCommand } from "../../packages/server/src/production/managed-service/cli.js";
import {
  getUnitDefinition,
  linuxManager,
} from "../../packages/server/src/production/managed-service/linux.js";
import {
  assertNoConflict,
  serviceDeployment,
} from "../../packages/server/src/production/managed-service/runtime.js";
import {
  registeredConfig,
  type ServiceBinding,
  type ServiceRegistration,
  type Zone,
} from "../../packages/server/src/production/managed-service/shared.js";
import {
  windowsManager,
  windowsServiceImage,
  parseWindowsImage,
} from "../../packages/server/src/production/managed-service/windows.js";

it("Windows 注册在程序路径包含空格或引号时仍可识别，拒绝篡改", () => {
  vi.stubEnv("SystemRoot", "C:\\Windows");
  try {
    const sid = "S-1-5-21-1-2-3-1001";
    const image = windowsServiceImage("C:\\中文 O'Brien\\aireq.exe", "red", "abc_12", sid);
    expect(image.startsWith('"C:\\Windows\\System32\\cmd.exe" /d /s /c ""C:')).toBe(true);
    expect(parseWindowsImage(image.replace(" /d ", " "), "red")).toBeUndefined();
    expect(image).not.toContain("aireq-service.exe");
    expect(parseWindowsImage(image, "red")).toMatchObject({ payload: "abc_12", sid });
    expect(parseWindowsImage(image, "yellow")).toBeUndefined();
    expect(parseWindowsImage(image.replace("-NoProfile", "-NoExit"), "red")).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

const manager = process.platform === "win32" ? windowsManager : linuxManager;
const registrations = new Map<Zone, ServiceRegistration>();
let root: string;
let executable: string;
let red: string;
let yellow: string;
let output: string[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-managed-test-"));
  executable = join(root, "release", "aireq");
  red = join(root, "red with space.yaml");
  yellow = join(dirname(executable), "aireq.yaml");
  await mkdir(dirname(executable));
  await mkdir(join(root, "yellow-data"));
  await mkdir(join(root, "red-data"));
  await mkdir(join(root, "work"));
  await writeFile(executable, "");
  registrations.clear();
  output = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    output.push(String(line));
    return true;
  });
  vi.spyOn(manager, "currentUser").mockResolvedValue("aireqsvc");
  vi.spyOn(manager, "inspect").mockImplementation(async (zone) => registrations.get(zone));
  vi.spyOn(manager, "install").mockImplementation(async (config) => {
    registrations.set(config.zone, { config, state: "stopped", enabled: true });
  });
  vi.spyOn(manager, "start").mockImplementation(async (zone) => {
    const registration = registrations.get(zone)!;
    registration.runtime = await serviceDeployment(registration.config, dirname(executable));
    registration.state = "running";
  });
  vi.spyOn(manager, "stop").mockImplementation(async (zone) => {
    const registration = registrations.get(zone)!;
    registration.state = "stopped";
    delete registration.runtime;
  });
  vi.spyOn(manager, "uninstall").mockImplementation(async (zone) => {
    registrations.delete(zone);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function config(path: string, overrides: string[] = []) {
  const zone = path === red ? "red" : "yellow";
  const prefix = path === yellow ? "../" : "./";
  const fields = new Map(
    Object.entries({
      zone,
      dataDir: `${prefix}${zone}-data`,
      workspace: `${prefix}work`,
      apiPort: zone === "red" ? "19336" : "19335",
    }),
  );
  for (const line of overrides) {
    const split = line.indexOf(":");
    const key = line.slice(0, split);
    const value = line.slice(split + 1).trim();
    if (value) fields.set(key, value);
    else fields.delete(key);
  }
  await writeFile(path, [...fields].map(([key, value]) => `${key}: ${value}`).join("\n"));
}

async function command(action: string, path?: string) {
  await runServiceCommand(path ? [action, "--config", path] : [action], executable);
  return output.at(-1);
}

it("rejects old deployment flags and offline webPort before registering", async () => {
  await expect(runServiceCommand(["install", "--zone", "red"], executable)).rejects.toThrow(
    /--zone/,
  );
  await config(yellow, ["webPort: 19337"]);
  await expect(command("install")).rejects.toThrow(/webPort/);
  expect(manager.install).not.toHaveBeenCalled();
});

it("binds an absolute path and keeps runtime edits out of the service registration", async () => {
  await config(red, ["dataDir: ./one discussion"]);
  await command("install", red);
  const { config: binding } = registrations.get("red")!;
  expect(binding).toEqual({ zone: "red", runAs: "aireqsvc", configPath: red });
  expect(registeredConfig(getUnitDefinition(binding, "/srv/AIReq Install/aireq"), "red")).toEqual(
    binding,
  );

  expect(await command("start", red)).toContain(":19336");
  await config(red, ["apiPort: 19338", "dataDir: ./two discussion"]);
  expect(await command("status", red)).toContain("one discussion");
  expect(await command("start", red)).toContain(":19336");
  expect(manager.start).toHaveBeenCalledTimes(1);
  await command("stop", red);
  const restarted = await command("start", red);
  expect(restarted).toContain(":19338");
  expect(restarted).toContain("two discussion");
  expect(manager.currentUser).toHaveBeenCalledTimes(1);
  expect(restarted).toContain("账号: aireqsvc");
});

it("服务按安装时的桌面账号启动，管理命令不重新选择提权账号", async () => {
  await config(yellow);
  vi.mocked(manager.currentUser).mockResolvedValueOnce("PC\\desktop-user");
  await command("install");
  expect(await command("start")).toContain("账号: PC\\desktop-user");
  expect(await command("status")).toContain("开机启动: 是");
  expect(manager.currentUser).toHaveBeenCalledTimes(1);
});

it("never retargets a service from its YAML zone; damaged and missing files remain manageable", async () => {
  await config(yellow);
  await config(red);
  await command("install");
  await command("install", red);
  await command("start");
  await command("start", red);
  await config(yellow, ["zone: red"]);
  expect(await command("status")).toContain("aireq-yellow: running");
  await writeFile(yellow, "invalid: [");
  expect(await command("status")).toContain(":19335");
  await command("stop");
  await expect(command("start")).rejects.toThrow(basename(yellow));
  await rm(yellow);
  expect(await command("status")).toContain("aireq-yellow: stopped");
  await expect(command("start")).rejects.toThrow(basename(yellow));
  await command("uninstall");
  expect(await command("status", red)).toContain("aireq-red: running");
  expect(manager.stop).toHaveBeenCalledExactlyOnceWith("yellow");
  expect(manager.uninstall).toHaveBeenCalledExactlyOnceWith("yellow");
});

it("rejects a second registration of the same path, data directory, or port", async () => {
  await config(yellow);
  await command("install");
  await config(yellow, ["zone: red"]);
  await expect(command("install")).rejects.toThrow(/同一个配置文件/);
  await config(yellow);
  await config(red, ["dataDir: ./yellow-data"]);
  await expect(command("install", red)).rejects.toThrow(/数据目录/);
  await config(red, ["apiPort: 19335"]);
  await expect(command("install", red)).rejects.toThrow(/监听端口/);
  expect(manager.install).toHaveBeenCalledTimes(1);
});

it("checks the values of the running peer, even if its YAML now looks non-conflicting", async () => {
  await config(yellow);
  await config(red);
  await command("install");
  await command("install", red);
  await command("start");
  await config(yellow, ["apiPort: 19338", "dataDir: ../future-yellow-data"]);
  await config(red, ["apiPort: 19335"]);
  await expect(command("start", red)).rejects.toThrow(/监听端口/);
  await config(red, ["dataDir: ./yellow-data"]);
  await expect(command("start", red)).rejects.toThrow(/数据目录/);
  expect(manager.start).toHaveBeenCalledExactlyOnceWith("yellow");
  expect(manager.stop).not.toHaveBeenCalled();
});

it("checks a starting peer's published candidate before either worker binds", async () => {
  await config(yellow);
  await config(red);
  const base = dirname(executable);
  const own: ServiceBinding = { zone: "red", runAs: "aireqsvc", configPath: red };
  const peer: ServiceBinding = { zone: "yellow", runAs: "aireqsvc", configPath: yellow };
  const running = await serviceDeployment(peer, base);
  const next = await serviceDeployment(own, base);
  await expect(
    assertNoConflict(
      own,
      next,
      {
        config: peer,
        runtime: { ...running, port: next.port },
        state: "starting",
        enabled: true,
      },
      base,
    ),
  ).rejects.toThrow(/监听端口/);
});

it("Linux binds the sudo caller and rejects root-only installation", async () => {
  if (manager === linuxManager) vi.mocked(manager.currentUser).mockRestore();
  vi.stubEnv("SUDO_USER", "operator");
  await expect(linuxManager.currentUser("yellow")).resolves.toBe("operator");
  for (const user of ["root", undefined]) {
    vi.stubEnv("SUDO_USER", user);
    await expect(linuxManager.currentUser("yellow")).rejects.toThrow(/sudo/);
  }
});

it("refuses installation without a current user", async () => {
  await config(yellow);
  vi.mocked(manager.currentUser).mockRejectedValue(new Error("no session"));
  await expect(command("install")).rejects.toThrow("no session");
  expect(manager.install).not.toHaveBeenCalled();
});

it("refuses to place a writable data directory inside the offline package", async () => {
  await config(yellow, ["dataDir: ./data"]);
  await expect(command("install")).rejects.toThrow(/dataDir.*程序目录/);
  expect(manager.install).not.toHaveBeenCalled();
});
