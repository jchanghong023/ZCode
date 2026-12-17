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
  type LegacyConfig,
  type ServiceBinding,
  type ServiceRegistration,
  type Zone,
} from "../../packages/server/src/production/managed-service/shared.js";
import { windowsManager } from "../../packages/server/src/production/managed-service/windows.js";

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
  await rm(root, { recursive: true, force: true });
});

async function config(path: string, overrides: string[] = []) {
  const zone = path === red ? "red" : "yellow";
  const prefix = path === yellow ? "../" : "./";
  const fields = new Map(
    Object.entries({
      zone,
      account: "aireqsvc",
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

it("requires an install account and rejects old deployment flags and offline webPort before registering", async () => {
  await config(yellow, ["account:"]);
  await expect(command("install")).rejects.toThrow(/account/);
  await expect(runServiceCommand(["install", "--zone", "red"], executable)).rejects.toThrow(
    /--zone/,
  );
  await config(yellow, ["webPort: 19337"]);
  await expect(command("install")).rejects.toThrow(/webPort/);
  expect(manager.install).not.toHaveBeenCalled();
});

it("binds an absolute path and keeps runtime edits out of the service registration", async () => {
  await config(red, ["pwd: ./one discussion"]);
  await command("install", red);
  const { config: binding } = registrations.get("red")!;
  expect(binding).toEqual({ zone: "red", account: "aireqsvc", configPath: red });
  expect(registeredConfig(getUnitDefinition(binding, "/srv/AIReq Install/aireq"), "red")).toEqual(
    binding,
  );

  expect(await command("start", red)).toContain(":19336");
  await config(red, ["apiPort: 19338", "pwd: ./two discussion"]);
  expect(await command("status", red)).toContain("one discussion");
  expect(await command("start", red)).toContain(":19336");
  expect(manager.start).toHaveBeenCalledTimes(1);
  await command("stop", red);
  const restarted = await command("start", red);
  expect(restarted).toContain(":19338");
  expect(restarted).toContain("two discussion");
  await config(red, ["account: another-account"]);
  await command("stop", red);
  await expect(command("start", red)).rejects.toThrow(/account.*登记不符/);
  expect(manager.start).toHaveBeenCalledTimes(2);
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
  const own: ServiceBinding = { zone: "red", account: "aireqsvc", configPath: red };
  const peer: ServiceBinding = { zone: "yellow", account: "aireqsvc", configPath: yellow };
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

it("manages an old single-port snapshot through a matching YAML without adopting its values", async () => {
  const legacy: LegacyConfig = {
    zone: "red",
    account: "original-user",
    dataDir: join(root, "red-data"),
    workspace: join(root, "work"),
    profile: "default",
    host: "127.0.0.1",
    apiPort: 9436,
    useClouddragon: false,
  };
  const payload = Buffer.from(JSON.stringify({ ...legacy, webPort: 9435 })).toString("base64url");
  const parsed = registeredConfig(`--managed-run ${payload}`, "red");
  expect(parsed).toEqual(legacy);
  registrations.set("red", { config: parsed, state: "stopped", enabled: true });
  await config(red, ["apiPort: 19338", "account: unused", "pwd: ./ignored"]);
  expect(await command("status", red)).toContain("旧快照模式");
  expect(await command("start", red)).toContain(":9436");
  await command("stop", red);
  expect(manager.stop).toHaveBeenCalledExactlyOnceWith("red");
});

it("refuses to place a writable data directory inside the offline package", async () => {
  await config(yellow, ["dataDir: ./data"]);
  await expect(command("install")).rejects.toThrow(/dataDir.*程序目录/);
  expect(manager.install).not.toHaveBeenCalled();
});
