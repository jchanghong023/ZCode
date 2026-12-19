import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StartupDiagnostics } from "../../../packages/server/src/production/startup-diagnostics.js";
import { linuxManager } from "../../../packages/server/src/production/managed-service/linux.js";
import {
  runServiceCommand,
  serviceHelp,
} from "../../../packages/server/src/production/managed-service/cli.js";
import type { ServiceRegistration } from "../../../packages/server/src/production/managed-service/shared.js";

let root: string;
let executable: string;
let output: string[];
const registrations = new Map<string, ServiceRegistration>();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-managed-cli-"));
  executable = join(root, "aireq");
  registrations.clear();
  output = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    output.push(String(line));
    return true;
  });
  vi.spyOn(linuxManager, "inspect").mockImplementation(async (zone) => registrations.get(zone));
  vi.spyOn(linuxManager, "start").mockResolvedValue(undefined);
  vi.spyOn(linuxManager, "stop").mockResolvedValue(undefined);
  vi.spyOn(linuxManager, "uninstall").mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("未知子命令返回 false 且不触碰服务管理器", async () => {
  await expect(runServiceCommand(["bogus"], executable)).resolves.toBe(false);
  await expect(runServiceCommand([], executable)).resolves.toBe(false);
  expect(linuxManager.inspect).not.toHaveBeenCalled();
  expect(output).toEqual([]);
});

it("帮助请求输出 serviceHelp 并返回 true，不查询服务状态", async () => {
  await expect(runServiceCommand(["status", "--help"], executable)).resolves.toBe(true);
  expect(output).toEqual([`${serviceHelp}\n`]);
  expect(linuxManager.inspect).not.toHaveBeenCalled();
});

it("status 对未安装路径报告未安装，对已登记但终态补上退出分类", async () => {
  await runServiceCommand(["status"], executable);
  expect(output.at(-1)).toContain("未安装");

  const configPath = join(root, "aireq.yaml");
  registrations.set("yellow", {
    config: { zone: "yellow", runAs: "svc", configPath },
    state: "failed",
    enabled: false,
    termination: { result: "exit-code", kind: "exit", code: 2 },
  });
  output.length = 0;
  await runServiceCommand(["status", "--config", configPath], executable);
  const text = output.join("");
  expect(text).toContain("aireq-yellow: failed");
  expect(text).toContain("开机启动: 否");
  expect(text).toContain("账号: svc");
  expect(text).toContain("退出分类: exit-code (exit=2)");
  expect(text).toContain("journalctl -u aireq-yellow.service");
});

it("传入 startup 时标记 managed-cli 来源与命令，status 后停留在 manager 阶段", async () => {
  const startup = new StartupDiagnostics("offline", "v1");
  await runServiceCommand(["status"], executable, startup);
  expect(startup.origin).toBe("managed-cli");
  expect(startup.operation).toBe("status");
  expect(startup.stage).toBe("manager");
});

it("start 对未安装服务先行拒绝，不调用 manager.start", async () => {
  await expect(runServiceCommand(["start"], executable)).rejects.toThrow(/未安装/);
  expect(linuxManager.start).not.toHaveBeenCalled();
});
